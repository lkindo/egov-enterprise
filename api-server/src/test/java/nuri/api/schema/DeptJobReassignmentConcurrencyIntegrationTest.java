package nuri.api.schema;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import nuri.business.domain.deptjob.DeptJobBoxRepository;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.file.FileMasterRepository;
import nuri.business.domain.organization.OrganizationManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.deptjob.DeptJobBoxService;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.deptjob.dto.DeptJobBoxDto;
import nuri.business.service.deptjob.dto.DeptJobDto;
import nuri.business.service.deptjob.dto.DeptJobMapper;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.notification.NotificationService;
import nuri.business.service.user.UserService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.aop.support.AopUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;

/** Actual service/JPA transactions prove reassignment versions and atomic notification storage. */
@Tag("schema-validation")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class DeptJobReassignmentConcurrencyIntegrationTest {

    @Autowired private DeptJobService service;
    @Autowired private DeptJobBoxService boxService;
    @Autowired private UserService userService;
    @Autowired private DeptJobRepository jobs;
    @Autowired private DeptJobBoxRepository boxes;
    @Autowired private UserRepository users;
    @Autowired private FileMasterRepository fileMasters;
    @Autowired private OrganizationManageRepository organizations;
    @Autowired private DeptJobMapper mapper;
    @Autowired private AttachmentAssignmentPolicy attachments;
    @Autowired private ApplicationEventPublisher events;
    @Autowired private NotificationService notifications;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;
    @PersistenceContext private EntityManager entityManager;

    private String fixture;
    private String actor;
    private String actorLogin;
    private String winner;
    private String contender;
    private Long task;

    @BeforeEach
    void createOnlyOwnDisposableFixtures() {
        fixture = "DJ" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        actor = fixture + "R";
        actorLogin = fixture + "L";
        winner = fixture + "W";
        contender = fixture + "C";
        insertUser(actor, actorLogin);
        insertUser(winner, winner);
        insertUser(contender, contender);
        task = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_dept_task_info
                    (dept_task_nm, dept_task_cn, pic_id, frst_rgtr_id, last_mdfr_id, crt_dt, mdfcn_dt)
                VALUES (?, 'original content', ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, "dept_task_sn", fixture, actor, actorLogin, actorLogin);
        authenticateRegistrar();
        assertThat(AopUtils.isAopProxy(service)).isTrue();
        assertThat(AopUtils.isAopProxy(notifications)).isTrue();
        assertThat(storedTask()).containsEntry("version", 0L);
        assertNotificationRecipients();
    }

    @AfterEach
    void removeOnlyOwnFixturesInReferenceOrder() {
        SecurityContextHolder.clearContext();
        jdbc.update(VendorTestSql.sql(jdbc, """
                DELETE FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY'
                  AND job_cn::jsonb->>'receiver' IN (?, ?, ?)
                """), actor, winner, contender);
        jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id IN (?, ?, ?)", actor, winner, contender);
        jdbc.update("DELETE FROM tb_dept_task_info WHERE frst_rgtr_id=?", actorLogin);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?, ?)", actor, winner, contender);
    }

    @Test
    void assigneeNameAndLoginSearchRetainTheMineScope() {
        String displayName = fixture + " 담당자";
        jdbc.update("UPDATE tb_user_info SET user_nm=? WHERE esntl_id IN (?, ?)", displayName, actor, winner);
        VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_dept_task_info
                    (dept_task_nm, dept_task_cn, pic_id, frst_rgtr_id, last_mdfr_id, crt_dt, mdfcn_dt)
                VALUES (?, 'another assignee', ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, "dept_task_sn", fixture + " other", winner, actorLogin, actorLogin);

        var page = org.springframework.data.domain.PageRequest.of(0, 10);
        for (String keyword : List.of(displayName, actorLogin, actor)) {
            assertThat(service.getDeptJobList(null, null, "2", keyword, true, nuri.business.service.deptjob.DeptJobListStatus.ALL, page).getContent())
                    .extracting(DeptJobDto::getDeptTaskSn).containsExactly(task);
        }
        assertThat(service.getDeptJobList(null, null, "2", winner, true, nuri.business.service.deptjob.DeptJobListStatus.ALL, page)).isEmpty();
    }

    @Test
    void latestVersionCommitsOneIncrementAndOneNotification() {
        service.reassignDeptJob(task, winner, 0);

        assertThat(storedTask()).containsEntry("version", 1L).containsEntry("pic_id", winner)
                .containsEntry("dept_task_nm", fixture).containsEntry("dept_task_cn", "original content")
                .containsEntry("frst_rgtr_id", actorLogin);
        assertNotificationRecipients(winner);
        assertThat(jdbc.queryForMap("SELECT noti_ttl_nm, noti_cn, link_url FROM tb_user_noti WHERE rcvr_id=?", winner))
                .containsEntry("noti_ttl_nm", "업무가 배정되었습니다")
                .containsEntry("noti_cn", fixture)
                .containsEntry("link_url", "/smart-toolkit/dept-job/" + task);
    }

    @Test
    void staleVersionRejectsBothAnotherAssigneeAndSameAssigneeWithoutMoreNotifications() {
        service.reassignDeptJob(task, winner, 0);
        Map<String, Object> committed = storedTask();

        for (String requested : List.of(contender, winner)) {
            assertThatThrownBy(() -> service.reassignDeptJob(task, requested, 0))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
            assertThat(storedTask()).isEqualTo(committed);
            assertNotificationRecipients(winner);
        }
    }

    @Test
    void currentVersionAndSameAssigneeCommitNoChangesOrExtraNotification() {
        service.reassignDeptJob(task, winner, 0);
        Map<String, Object> committed = storedTask();

        service.reassignDeptJob(task, winner, 1);

        assertThat(storedTask()).isEqualTo(committed);
        assertNotificationRecipients(winner);
    }

    @ParameterizedTest
    @ValueSource(strings = {"0", "4", "9999999999"})
    void outOfRangeNumericPriorityCanBeReadButMustBeCorrectedBeforeSaving(String legacyPriority) {
        // Noncanonical text cannot survive the approved empty-table transition to NUMERIC(10,0).
        jdbc.update("UPDATE tb_dept_task_info SET prrty_rnk=? WHERE dept_task_sn=?", new BigDecimal(legacyPriority), task);
        Map<String, Object> before = storedTask();
        var read = service.getDeptJob(task);
        assertThat(read.getPrrtyRnk()).isEqualTo(legacyPriority);
        assertThat(read.getVersion()).isZero();

        read.setDeptTaskNm(fixture + " rejected edit");
        read.setDeptTaskCn("must not persist before correction");
        read.setPicId(winner);
        assertThatThrownBy(() -> service.updateDeptJob(task, read)).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(storedTask()).isEqualTo(before);
        assertNotificationRecipients();

        read.setDeptTaskNm(fixture + " corrected");
        read.setDeptTaskCn("corrected content");
        read.setPicId(null); // Existing omitted-assignee behavior preserves the current owner.
        read.setPrrtyRnk("3");
        service.updateDeptJob(task, read);
        assertThat(storedTask()).containsEntry("prrty_rnk", 3L).containsEntry("version", 1L)
                .containsEntry("dept_task_cn", "corrected content").containsEntry("pic_id", actor)
                .containsEntry("frst_rgtr_id", actorLogin);
        assertThat(service.getDeptJob(task).getPrrtyRnk()).isEqualTo("3");
        assertNotificationRecipients();
    }

    @Test
    void invalidPriorityOnCreateLeavesNoTaskOrAssignmentNotification() {
        Long before = jdbc.queryForObject("SELECT count(*) FROM tb_dept_task_info WHERE frst_rgtr_id=?", Long.class, actorLogin);
        var request = DeptJobDto.builder().deptTaskNm(fixture + " invalid")
                .deptTaskCn("must not be created").picId(winner).prrtyRnk("4").build();

        assertThatThrownBy(() -> service.createDeptJob(request)).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_dept_task_info WHERE frst_rgtr_id=?", Long.class, actorLogin)).isEqualTo(before);
        assertNotificationRecipients();
    }

    @Test
    void validStringPriorityBindsAsNumericAndReadsBackAsAString() {
        Long created = service.createDeptJob(DeptJobDto.builder().deptTaskNm(fixture + " priority")
                .deptTaskCn("explicit priority").prrtyRnk("1").build());

        assertThat(VendorTestSql.row(jdbc, "SELECT prrty_rnk,version FROM tb_dept_task_info WHERE dept_task_sn=?", created))
                .containsEntry("prrty_rnk", 1L).containsEntry("version", 0L);
        assertThat(service.getDeptJob(created).getPrrtyRnk()).isEqualTo("1");
        assertNotificationRecipients();
    }

    @Test
    void nullPriorityRemainsNullOnCreateAndClearsTheStoredValueOnUpdate() {
        Long created = service.createDeptJob(DeptJobDto.builder().deptTaskNm(fixture + " null")
                .deptTaskCn("no priority supplied").build());
        assertThat(service.getDeptJob(created).getPrrtyRnk()).isNull();
        assertThat(VendorTestSql.row(jdbc, "SELECT prrty_rnk,pic_id FROM tb_dept_task_info WHERE dept_task_sn=?", created))
                .containsEntry("prrty_rnk", null).containsEntry("pic_id", actor);

        service.updateDeptJob(task, DeptJobDto.builder().deptTaskNm(fixture).deptTaskCn("with priority")
                .prrtyRnk("2").version(0).build());
        assertThat(storedTask()).containsEntry("prrty_rnk", 2L).containsEntry("version", 1L);
        service.updateDeptJob(task, DeptJobDto.builder().deptTaskNm(fixture).deptTaskCn("priority cleared")
                .version(1).build());
        assertThat(storedTask()).containsEntry("prrty_rnk", null).containsEntry("version", 2L)
                .containsEntry("pic_id", actor).containsEntry("dept_task_cn", "priority cleared");
        assertThat(service.getDeptJob(task).getPrrtyRnk()).isNull();
        assertNotificationRecipients();
    }

    @Test
    void assigneeOnlyReassignmentDoesNotRequireCorrectingTheLegacyPriority() {
        jdbc.update("UPDATE tb_dept_task_info SET prrty_rnk='4' WHERE dept_task_sn=?", task);
        assertThat(service.getDeptJob(task).getPrrtyRnk()).isEqualTo("4");

        service.reassignDeptJob(task, winner, 0);

        assertThat(storedTask()).containsEntry("prrty_rnk", 4L).containsEntry("version", 1L)
                .containsEntry("pic_id", winner).containsEntry("dept_task_cn", "original content");
        assertThat(service.getDeptJob(task).getPrrtyRnk()).isEqualTo("4");
        assertNotificationRecipients(winner);
    }

    @Test
    void twoRequestsThatReadVersionZeroCannotBothCommitOrKeepBothNotifications() throws Exception {
        var loaded = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        // Observe only the real initial read. All service writes, listeners and persistence are real.
        var observedJobs = mock(DeptJobRepository.class, delegatesTo(jobs));
        doAnswer(call -> {
            var found = jobs.findById(call.getArgument(0));
            assertThat(found).isPresent();
            assertThat(found.orElseThrow().getVersion()).isZero();
            loaded.countDown();
            await(resume);
            return found;
        }).when(observedJobs).findById(task);
        var lateService = new DeptJobService(observedJobs, boxes, users, organizations,
                mapper, attachments, events);
        var executor = Executors.newSingleThreadExecutor();
        Future<RuntimeException> lateRequest = null;
        try {
            lateRequest = executor.submit(() -> {
                authenticateRegistrar();
                try {
                    var transaction = new TransactionTemplate(transactionManager);
                    transaction.setTimeout(25);
                    transaction.executeWithoutResult(status -> {
                        lateService.reassignDeptJob(task, contender, 0);
                        // A real Hibernate flush (possibly triggered earlier by the notification path)
                        // must detect version zero even though the service's input check accepted it.
                        entityManager.flush();
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            boolean ready = loaded.await(15, TimeUnit.SECONDS);
            if (!ready && lateRequest.isDone()) lateRequest.get(1, TimeUnit.SECONDS);
            assertThat(ready).as("the contender really loaded version zero in its own transaction").isTrue();

            // The real proxied service also accepts v0 and fully commits before T1 resumes.
            service.reassignDeptJob(task, winner, 0);
            Map<String, Object> committed = storedTask();
            assertThat(committed).containsEntry("version", 1L).containsEntry("pic_id", winner);
            assertNotificationRecipients(winner);

            resume.countDown();
            RuntimeException failure = lateRequest.get(20, TimeUnit.SECONDS);
            assertThat(failure).as("the loser fails at actual optimistic persistence, not the DTO version guard")
                    .isInstanceOf(OptimisticLockingFailureException.class);
            assertThat(storedTask()).isEqualTo(committed);
            assertNotificationRecipients(winner);
        } finally {
            resume.countDown();
            if (lateRequest != null && !lateRequest.isDone()) lateRequest.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("worker must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
        }
    }

    @Test
    void createDeptJobWaitsOnBoxRowLockDuringConcurrentBoxDepartmentMove() throws Exception {
        String deptA = fixture + "A";
        String deptB = fixture + "B";
        jdbc.update("INSERT INTO tb_ognz_info(ognz_id, ognz_nm) VALUES (?, ?)", deptA, "부서A");
        jdbc.update("INSERT INTO tb_ognz_info(ognz_id, ognz_nm) VALUES (?, ?)", deptB, "부서B");
        jdbc.update("UPDATE tb_user_info SET ognz_id=? WHERE esntl_id=?", deptA, actor);
        Long boxSn = VendorTestSql.insertKey(jdbc,
                "INSERT INTO tb_dept_job_bx (dept_task_box_nm, dept_id) VALUES (?, ?)",
                "dept_task_box_sn", fixture + " 박스", deptA);

        String application = "deptjob-box-lock-" + fixture;
        AtomicInteger blockerPid = new AtomicInteger();
        var boxLocked = new CountDownLatch(1);
        var releaseMoveCommit = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        Future<RuntimeException> boxMove = null;
        Future<RuntimeException> createAttempt = null;
        try {
            boxMove = executor.submit(() -> {
                var admin = CustomUserDetails.builder().userId("admin").esntlId("ESNTL_ADMIN")
                        .enabled(true).permissions(List.of("DEPT_BOX_UPDATE")).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(admin, null, admin.getAuthorities()));
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        boxService.updateDeptJobBox(boxSn, "admin", DeptJobBoxDto.builder()
                                .deptTaskBoxNm(fixture + " 이동함")
                                .deptId(deptB)
                                .version(0)
                                .build());
                        boxLocked.countDown();
                        await(releaseMoveCommit);
                    });
                    return null;
                } catch (RuntimeException failure) {
                    boxLocked.countDown();
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertThat(boxLocked.await(15, TimeUnit.SECONDS))
                    .as("box move transaction acquires PESSIMISTIC_WRITE lock on DeptJobBox").isTrue();

            createAttempt = executor.submit(() -> {
                authenticateRegistrar();
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        service.createDeptJob(DeptJobDto.builder()
                                .deptTaskBoxSn(boxSn)
                                .deptTaskNm(fixture + " 동시등록")
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(application, blockerPid.get(), "tb_dept_job_bx", createAttempt);

            releaseMoveCommit.countDown();
            assertThat(boxMove.get(20, TimeUnit.SECONDS)).isNull();
            RuntimeException failure = createAttempt.get(20, TimeUnit.SECONDS);
            assertThat(failure)
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM tb_dept_task_info WHERE dept_task_box_sn=?", Long.class, boxSn))
                    .isZero();
        } finally {
            releaseMoveCommit.countDown();
            if (boxMove != null && !boxMove.isDone()) boxMove.cancel(true);
            if (createAttempt != null && !createAttempt.isDone()) createAttempt.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
            jdbc.update("DELETE FROM tb_dept_task_info WHERE dept_task_box_sn=?", boxSn);
            jdbc.update("DELETE FROM tb_dept_job_bx WHERE dept_task_box_sn=?", boxSn);
            jdbc.update("UPDATE tb_user_info SET ognz_id=NULL WHERE esntl_id=?", actor);
            jdbc.update("DELETE FROM tb_ognz_info WHERE ognz_id IN (?, ?)", deptA, deptB);
        }
    }

    @Test
    void createDeptJobWaitsOnUserRowLockDuringConcurrentUserDepartmentMove() throws Exception {
        String deptA = fixture + "A";
        String deptB = fixture + "B";
        String operatorGroup = fixture + "_G";
        jdbc.update("INSERT INTO tb_ognz_info(ognz_id, ognz_nm) VALUES (?, ?)", deptA, "부서A");
        jdbc.update("INSERT INTO tb_ognz_info(ognz_id, ognz_nm) VALUES (?, ?)", deptB, "부서B");
        jdbc.update("UPDATE tb_user_info SET ognz_id=? WHERE esntl_id=?", deptA, actor);
        Long boxSn = VendorTestSql.insertKey(jdbc,
                "INSERT INTO tb_dept_job_bx (dept_task_box_nm, dept_id) VALUES (?, ?)",
                "dept_task_box_sn", fixture + " 박스", deptA);
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_authrt_info
                    (authrt_cd, authrt_nm, authrt_crt_ymd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                VALUES (?, 'User dept lock fixture', to_char(CURRENT_DATE, 'YYYYMMDD'),
                        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                """), operatorGroup);
        jdbc.update("""
                INSERT INTO tb_authrt_user_map
                    (scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                VALUES (?, ?, 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                """, winner, operatorGroup);
        jdbc.update("""
                INSERT INTO tb_authrt_grnt_map
                    (authrt_cd, authrt_type_cd, authrt_grnt_cd, crt_dt, mdfcn_dt, frst_rgtr_id, last_mdfr_id)
                VALUES (?, 'OPERATION', 'USER_DEPT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'SYSTEM', 'SYSTEM')
                """, operatorGroup);

        String application = "deptjob-user-lock-" + fixture;
        AtomicInteger blockerPid = new AtomicInteger();
        var userLocked = new CountDownLatch(1);
        var releaseMoveCommit = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        Future<RuntimeException> userMove = null;
        Future<RuntimeException> createAttempt = null;
        try {
            userMove = executor.submit(() -> {
                var deptAdmin = CustomUserDetails.builder().userId(winner).esntlId(winner)
                        .enabled(true).permissions(List.of("USER_DEPT")).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(deptAdmin, null, deptAdmin.getAuthorities()));
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        userService.moveUsersToDept(List.of(actorLogin), deptB);
                        userLocked.countDown();
                        await(releaseMoveCommit);
                    });
                    return null;
                } catch (RuntimeException failure) {
                    userLocked.countDown();
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertThat(userLocked.await(15, TimeUnit.SECONDS))
                    .as("user move transaction acquires PESSIMISTIC_WRITE lock on tb_user_info").isTrue();

            createAttempt = executor.submit(() -> {
                authenticateRegistrar();
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        service.createDeptJob(DeptJobDto.builder()
                                .deptTaskBoxSn(boxSn)
                                .deptTaskNm(fixture + " 동시등록")
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(application, blockerPid.get(), "tb_user_info", createAttempt);

            releaseMoveCommit.countDown();
            assertThat(userMove.get(20, TimeUnit.SECONDS)).isNull();
            RuntimeException failure = createAttempt.get(20, TimeUnit.SECONDS);
            assertThat(failure)
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM tb_dept_task_info WHERE dept_task_box_sn=?", Long.class, boxSn))
                    .isZero();
        } finally {
            releaseMoveCommit.countDown();
            if (userMove != null && !userMove.isDone()) userMove.cancel(true);
            if (createAttempt != null && !createAttempt.isDone()) createAttempt.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
            jdbc.update("DELETE FROM tb_dept_task_info WHERE dept_task_box_sn=?", boxSn);
            jdbc.update("DELETE FROM tb_dept_job_bx WHERE dept_task_box_sn=?", boxSn);
            jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id=?", winner);
            jdbc.update("DELETE FROM tb_authrt_grnt_map WHERE authrt_cd=?", operatorGroup);
            jdbc.update("DELETE FROM tb_authrt_info WHERE authrt_cd=?", operatorGroup);
            jdbc.update("UPDATE tb_user_info SET ognz_id=NULL WHERE esntl_id=?", actor);
            jdbc.update("DELETE FROM tb_ognz_info WHERE ognz_id IN (?, ?)", deptA, deptB);
        }
    }

    @Test
    void sameBoxAssigneeUpdateAndConcurrentUserDeleteReleaseDoNotDeadlock() throws Exception {
        String application = "deptjob-samebox-user-lock-" + fixture;
        AtomicInteger blockerPid = new AtomicInteger();
        var contenderLocked = new CountDownLatch(1);
        var releaseDelete = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        Future<RuntimeException> deleteFlow = null;
        Future<RuntimeException> updateAttempt = null;
        try {
            assertThat(contender.compareTo(actor)).isLessThan(0);
            deleteFlow = executor.submit(() -> {
                var tx = new TransactionTemplate(transactionManager);
                tx.setTimeout(25);
                tx.executeWithoutResult(status -> {
                    blockerPid.set(VendorTestSql.sessionId(jdbc));
                    users.lockForDeletion(contender);
                    contenderLocked.countDown();
                    await(releaseDelete);
                    users.lockForDeletion(actor);
                    jobs.releasePicByPicIdIn(List.of(contender, actor));
                });
                return null;
            });

            assertThat(contenderLocked.await(15, TimeUnit.SECONDS))
                    .as("delete-flow transaction locks lower esntlId first").isTrue();

            updateAttempt = executor.submit(() -> {
                authenticateRegistrar();
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        service.updateDeptJob(task, DeptJobDto.builder()
                                .deptTaskNm(fixture + " 같은함 인계")
                                .deptTaskCn("content")
                                .picId(contender)
                                .version(0)
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(application, blockerPid.get(), "tb_user_info", updateAttempt);

            releaseDelete.countDown();
            assertThat(deleteFlow.get(20, TimeUnit.SECONDS)).isNull();
            RuntimeException failure = updateAttempt.get(20, TimeUnit.SECONDS);
            assertThat(failure).isInstanceOf(OptimisticLockingFailureException.class);
            assertThat(storedTask()).containsEntry("pic_id", null).containsEntry("version", 1L);
        } finally {
            releaseDelete.countDown();
            if (deleteFlow != null && !deleteFlow.isDone()) deleteFlow.cancel(true);
            if (updateAttempt != null && !updateAttempt.isDone()) updateAttempt.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
        }
    }

    @Test
    void updateDeptJobReleasingAttachmentWaitsOnFileMasterBeforeLockingUser() throws Exception {
        Long fileMasterId = VendorTestSql.insertKey(
                jdbc, "INSERT INTO tb_file_master (use_yn) VALUES ('Y')", "atch_file_sn");
        jdbc.update("UPDATE tb_dept_task_info SET atch_file_sn=? WHERE dept_task_sn=?", fileMasterId, task);

        String application = "deptjob-file-user-lock-" + fixture;
        AtomicInteger blockerPid = new AtomicInteger();
        var fileLocked = new CountDownLatch(1);
        var releaseFileLock = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        Future<RuntimeException> fileAppendFlow = null;
        Future<RuntimeException> updateAttempt = null;
        try {
            fileAppendFlow = executor.submit(() -> {
                var tx = new TransactionTemplate(transactionManager);
                tx.setTimeout(25);
                tx.executeWithoutResult(status -> {
                    blockerPid.set(VendorTestSql.sessionId(jdbc));
                    fileMasters.findByIdForUpdate(fileMasterId);
                    fileLocked.countDown();
                    await(releaseFileLock);
                    // FileService→AttachmentQuota 와 동일한 순서(FileMaster -> User): updateDeptJob 이 User 를
                    // 미리 잡지 않으므로 교착 없이 곧바로 잠근다.
                    users.lockForDeletion(contender);
                    users.lockForDeletion(actor);
                });
                return null;
            });

            assertThat(fileLocked.await(15, TimeUnit.SECONDS))
                    .as("file transaction acquires PESSIMISTIC_WRITE lock on tb_file_master").isTrue();

            updateAttempt = executor.submit(() -> {
                authenticateRegistrar();
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        service.updateDeptJob(task, DeptJobDto.builder()
                                .deptTaskNm(fixture + " 첨부해제 인계")
                                .deptTaskCn("content")
                                .picId(contender)
                                .atchFileSn(null)
                                .version(0)
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(application, blockerPid.get(), "tb_file_master", updateAttempt);

            releaseFileLock.countDown();
            assertThat(fileAppendFlow.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(updateAttempt.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(storedTask()).containsEntry("pic_id", contender).containsEntry("atch_file_sn", null);
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM tb_file_master WHERE atch_file_sn=?", Long.class, fileMasterId))
                    .isZero();
        } finally {
            releaseFileLock.countDown();
            if (fileAppendFlow != null && !fileAppendFlow.isDone()) fileAppendFlow.cancel(true);
            if (updateAttempt != null && !updateAttempt.isDone()) updateAttempt.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
            jdbc.update("UPDATE tb_dept_task_info SET atch_file_sn=NULL WHERE dept_task_sn=?", task);
            jdbc.update("DELETE FROM tb_file_master WHERE atch_file_sn=?", fileMasterId);
        }
    }

    @Test
    void concurrentReverseAttachmentSwapBetweenTwoJobsDoesNotDeadlock() throws Exception {
        long seededFirst = VendorTestSql.insertKey(
                jdbc, "INSERT INTO tb_file_master (use_yn, frst_rgtr_id) VALUES ('Y', ?)",
                "atch_file_sn", actorLogin);
        long seededSecond = VendorTestSql.insertKey(
                jdbc, "INSERT INTO tb_file_master (use_yn, frst_rgtr_id) VALUES ('Y', ?)",
                "atch_file_sn", actorLogin);
        long fileA = Math.min(seededFirst, seededSecond);
        long fileB = Math.max(seededFirst, seededSecond);

        jdbc.update("UPDATE tb_dept_task_info SET atch_file_sn=? WHERE dept_task_sn=?", fileA, task);
        long task2 = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_dept_task_info
                    (dept_task_nm, dept_task_cn, pic_id, atch_file_sn, frst_rgtr_id, last_mdfr_id, crt_dt, mdfcn_dt)
                VALUES (?, 'second content', ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, "dept_task_sn", fixture + " second", actor, fileB, actorLogin, actorLogin);

        String application = "deptjob-file-swap-" + fixture;
        AtomicInteger blockerPid = new AtomicInteger();
        var fileALocked = new CountDownLatch(1);
        var releaseSwap1 = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        Future<RuntimeException> swap1Future = null;
        Future<RuntimeException> swap2Future = null;
        try {
            swap1Future = executor.submit(() -> {
                authenticateRegistrar();
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        fileMasters.findByIdForUpdate(fileA);
                        // DB 행 잠금만 남기고 L1 캐시는 비워 실제 서비스 호출과 동일한 영속 컨텍스트에서 updateDeptJob 을 실행한다.
                        entityManager.clear();
                        fileALocked.countDown();
                        await(releaseSwap1);
                        service.updateDeptJob(task, DeptJobDto.builder()
                                .deptTaskNm(fixture + " 역교체1")
                                .deptTaskCn("original content")
                                .picId(actor)
                                .atchFileSn(fileB)
                                .version(0)
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    fileALocked.countDown();
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertThat(fileALocked.await(15, TimeUnit.SECONDS))
                    .as("swap1 transaction locks lower FileMaster ID first").isTrue();

            swap2Future = executor.submit(() -> {
                authenticateRegistrar();
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        service.updateDeptJob(task2, DeptJobDto.builder()
                                .deptTaskNm(fixture + " 역교체2")
                                .deptTaskCn("second content")
                                .picId(actor)
                                .atchFileSn(fileA)
                                .version(0)
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(application, blockerPid.get(), "tb_file_master", swap2Future);

            releaseSwap1.countDown();
            assertThat(swap1Future.get(20, TimeUnit.SECONDS)).isNull();
            RuntimeException swap2Outcome = swap2Future.get(20, TimeUnit.SECONDS);
            assertThat(swap2Outcome)
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
            assertThat(storedTask()).containsEntry("atch_file_sn", fileB);
            assertThat(VendorTestSql.row(jdbc, "SELECT * FROM tb_dept_task_info WHERE dept_task_sn=?", task2))
                    .containsEntry("atch_file_sn", fileB);
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM tb_file_master WHERE atch_file_sn=?", Long.class, fileA))
                    .isZero();
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM tb_file_master WHERE atch_file_sn=?", Long.class, fileB))
                    .isOne();
        } finally {
            releaseSwap1.countDown();
            if (swap1Future != null && !swap1Future.isDone()) swap1Future.cancel(true);
            if (swap2Future != null && !swap2Future.isDone()) swap2Future.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
            jdbc.update("UPDATE tb_dept_task_info SET atch_file_sn=NULL WHERE dept_task_sn IN (?, ?)", task, task2);
            jdbc.update("DELETE FROM tb_dept_task_info WHERE dept_task_sn=?", task2);
            jdbc.update("DELETE FROM tb_file_master WHERE atch_file_sn IN (?, ?)", fileA, fileB);
        }
    }

    private void assertWaitsOnLock(String application, int blockerPid, String table,
            Future<RuntimeException> waiter) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (System.nanoTime() < deadline) {
            if (waiter.isDone()) {
                RuntimeException earlyOutcome = waiter.get(1, TimeUnit.SECONDS);
                throw new AssertionError("createDeptJob did not wait on " + table + " lock; finished early with " + earlyOutcome);
            }
            if (VendorTestSql.waitsOn(jdbc, application, blockerPid, table)) {
                return;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("Timed out waiting for " + application + " to block on " + table + " held by " + blockerPid);
    }

    private Map<String, Object> storedTask() {
        return VendorTestSql.row(jdbc, "SELECT * FROM tb_dept_task_info WHERE dept_task_sn=?", task);
    }

    private void assertNotificationRecipients(String... expected) {
        assertThat(jdbc.queryForList("SELECT rcvr_id FROM tb_user_noti WHERE rcvr_id IN (?, ?, ?)",
                String.class, actor, winner, contender)).containsExactlyInAnyOrder(expected);
        assertThat(jdbc.queryForList(VendorTestSql.sql(jdbc, """
                SELECT job_cn::jsonb->>'receiver' FROM tb_sys_job
                WHERE job_se_nm='NOTIFICATION_DELIVERY' AND job_cn::jsonb->>'receiver' IN (?, ?, ?)
                """), String.class, actor, winner, contender)).containsExactlyInAnyOrder(expected);
    }

    private void insertUser(String id, String login) {
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', '시험 계정', 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), id, login);
    }

    private void authenticateRegistrar() {
        var principal = CustomUserDetails.builder().userId(actorLogin).esntlId(actor)
                .enabled(true).permissions(List.of()).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(20, TimeUnit.SECONDS)).as("resume the paused real repository read").isTrue();
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw new AssertionError(failure);
        }
    }
}
