package nuri.api.schema;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import com.querydsl.jpa.impl.JPAQueryFactory;
import nuri.business.domain.community.CommunityRepository;
import nuri.business.domain.community.CommunityUser;
import nuri.business.domain.community.CommunityUserId;
import nuri.business.domain.community.CommunityUserRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.community.CommunityService;
import nuri.business.service.user.UserService;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import nuri.foundation.core.template.TemplateAssignmentPolicy;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;

/** Actual PostgreSQL locks expose stale membership decisions in either commit order. */
@Tag("schema-validation")
@SpringBootTest
@org.springframework.context.annotation.Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class CommunityDecisionConcurrencyIntegrationTest {
    private static final String USER_ID = "USRCNFRM_00000000001";
    @Autowired private CommunityService service;
    @Autowired private UserService users;
    @Autowired private CommunityRepository communityRepository;
    @Autowired private CommunityUserRepository memberships;
    @Autowired private UserRepository userRepository;
    @Autowired private JPAQueryFactory queryFactory;
    @Autowired private ObjectProvider<TemplateAssignmentPolicy> templateAssignmentPolicy;
    @Autowired private ApplicationEventPublisher eventPublisher;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactionManager;
    @PersistenceContext private EntityManager entityManager;
    @Autowired private javax.sql.DataSource dataSource;
    private long community;
    private String deletedMember;
    private String operator;
    private final java.util.List<String> extraUsers = new java.util.ArrayList<>();

    @BeforeEach
    void prepareRequestedMembership() {
        community = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_cmnty_info (cmnty_nm, reg_se_cd, use_yn)
                VALUES ('회원 결정 경합', 'REGC01', 'Y')
                """, "cmnty_sn");
        jdbc.update("""
                INSERT INTO tb_cmnty_user_map (cmnty_sn, user_id, mbr_stts_cd, mngr_yn, use_yn)
                VALUES (?, ?, 'A', 'N', 'Y')
                """, community, USER_ID);
    }

    @AfterEach
    void removeOwnFixture() {
        SecurityContextHolder.clearContext();
        jdbc.update("DELETE FROM tb_cmnty_user_map WHERE cmnty_sn=?", community);
        jdbc.update("DELETE FROM tb_cmnty_info WHERE cmnty_sn=?", community);
        boolean hasNotificationTable = VendorTestSql.tableExists(jdbc, "tb_user_noti");
        if (deletedMember != null) deleteFixtureUser(deletedMember, hasNotificationTable);
        if (operator != null) deleteFixtureUser(operator, hasNotificationTable);
        for (String extra : extraUsers) deleteFixtureUser(extra, hasNotificationTable);
        extraUsers.clear();
    }

    private void deleteFixtureUser(String esntlId, boolean hasNotificationTable) {
        if (hasNotificationTable) {
            jdbc.update(VendorTestSql.sql(jdbc,
                    "DELETE FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY' AND job_cn::jsonb->>'receiver'=?"), esntlId);
            jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id=?", esntlId);
        }
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", esntlId);
    }

    @Test
    void deletingWithdrawnMemberFlushesMembershipBeforeParentBulkDelete() {
        deletedMember = "CU" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        jdbc.update("""
                INSERT INTO tb_user_info (esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn)
                VALUES (?,?,'unused-fixture-password','회원 삭제 검증','P','N')
                """, deletedMember, deletedMember);
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_cmnty_user_map (cmnty_sn,user_id,mbr_stts_cd,mngr_yn,use_yn,whdwl_ymd)
                VALUES (?,?,'W','N','N',to_char(CURRENT_DATE,'YYYYMMDD'))
                """), community, deletedMember);
        String administrator = jdbc.queryForObject("SELECT user_id FROM tb_user_info WHERE esntl_id=?", String.class, USER_ID);
        var principal = CustomUserDetails.builder().userId(administrator).esntlId(USER_ID)
                .enabled(true).permissions(List.of("USER_DELETE")).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));

        // 실제 UserService→동기 UserDeletionEvent→부모 bulk DELETE의 커밋 경계를 실행한다.
        // 테스트에서 미리 flush하거나 자식 행을 지우면 실제 E2E의 FK 실패를 감춰 버린다.
        users.deleteUser(deletedMember);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_info WHERE esntl_id=?", Integer.class, deletedMember)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_cmnty_user_map WHERE user_id=?", Integer.class, deletedMember)).isZero();
        assertThat(jdbc.queryForObject("SELECT mbr_stts_cd FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id=?",
                String.class, community, USER_ID)).isEqualTo("A");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_cmnty_info WHERE cmnty_sn=?", Integer.class, community)).isEqualTo(1);
    }

    @ParameterizedTest(name = "decision approves={0} while applicant is being deleted")
    @ValueSource(booleans = {true, false})
    void decisionWaitsForApplicantDeletionWithoutDeadlockOrFkError(boolean approve) throws Exception {
        String applicant = "CA" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        extraUsers.add(applicant);
        jdbc.update("""
                INSERT INTO tb_user_info (esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn)
                VALUES (?,?,'unused-fixture-password','가입 신청자','P','N')
                """, applicant, applicant.toLowerCase());
        jdbc.update("""
                INSERT INTO tb_cmnty_user_map (cmnty_sn,user_id,mbr_stts_cd,mngr_yn,use_yn)
                VALUES (?,?,'A','N','Y')
                """, community, applicant);

        var locked = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        String session = "cmnty-dec-del-" + UUID.randomUUID();
        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<Void> deleting = executor.submit(() -> {
                new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                    userRepository.lockForDeletion(applicant);
                    locked.countDown();
                    await(resume);
                    eventPublisher.publishEvent(new nuri.business.service.user.event.UserDeletionEvent(List.of(applicant)));
                    jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", applicant);
                });
                return null;
            });
            assertThat(locked.await(15, TimeUnit.SECONDS)).as("applicant row lock is held").isTrue();
            Future<RuntimeException> decision = executor.submit(() -> {
                authenticate(approve);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, session);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        if (approve) service.approveMember(community, applicant);
                        else service.rejectMember(community, applicant);
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            try {
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                int waiting;
                do {
                    waiting = VendorTestSql.waitingSessions(jdbc, session);
                    if (waiting == 0) Thread.sleep(20);
                } while (waiting == 0 && System.nanoTime() < deadline);
                assertThat(waiting).as("decision waits on tb_user_info row before locking membership").isEqualTo(1);
            } finally {
                resume.countDown();
            }
            deleting.get(20, TimeUnit.SECONDS);
            RuntimeException failure = decision.get(20, TimeUnit.SECONDS);
            assertThat(failure).isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_info WHERE esntl_id=?", Integer.class, applicant)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id=?",
                Integer.class, community, applicant)).isZero();
    }

    @Test
    void lateFirstJoinCannotReplaceACommittedApprovalOrCommitAnotherRequest() throws Exception {
        // Competing first joins for the same applicant serialize on the applicant's tb_user_info lock,
        // so the second join sees the committed 'A' membership and fails with duplicate (409) without
        // committing a duplicate operator notification.
        jdbc.update("DELETE FROM tb_cmnty_user_map WHERE cmnty_sn=?", community);
        jdbc.update("DELETE FROM tb_cmnty_info WHERE cmnty_sn=?", community);
        community = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_cmnty_info (cmnty_nm, reg_se_cd, use_yn)
                VALUES ('최초 가입 경합', 'REGC01', 'Y')
                """, "cmnty_sn");
        operator = "OP" + UUID.randomUUID().toString().replace("-", "").substring(0, 14);
        jdbc.update("""
                INSERT INTO tb_user_info (esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn)
                VALUES (?,?,'unused-fixture-password','가입 알림 운영자','P','N')
                """, operator, operator.toLowerCase());
        jdbc.update("""
                INSERT INTO tb_cmnty_user_map (cmnty_sn,user_id,mbr_stts_cd,mngr_yn,use_yn)
                VALUES (?,?,'P','Y','Y')
                """, community, operator);
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id=?",
                Integer.class, community, USER_ID))
                .as("no membership row ever existed for this applicant in this community").isZero();
        var absent = new CountDownLatch(1);
        var resumeLateJoin = new CountDownLatch(1);
        var id = new CommunityUserId(community, USER_ID);
        var committedLateRequests = new ConcurrentLinkedQueue<NotificationRequestedEvent>();

        // Pause only after the real SELECT FOR UPDATE returned no row. Repository writes, auditing,
        // constraints and the service body remain real; the same transaction spans the observation
        // and save. A mock returning Optional.empty() without querying PostgreSQL would not prove it.
        var observedMemberships = mock(CommunityUserRepository.class, delegatesTo(memberships));
        doAnswer(call -> {
            var found = memberships.findByIdForUpdate(call.getArgument(0));
            assertThat(found).as("the late request really observed an absent membership").isEmpty();
            absent.countDown();
            await(resumeLateJoin);
            return found;
        }).when(observedMemberships).findByIdForUpdate(id);
        ApplicationEventPublisher observedPublisher = event -> {
            if (event instanceof NotificationRequestedEvent notification) {
                // A publication attempt before a later rollback is not a durable duplicate notice.
                TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                    @Override public void afterCommit() { committedLateRequests.add(notification); }
                });
            }
            eventPublisher.publishEvent(event);
        };
        var lateService = new CommunityService(communityRepository, observedMemberships, queryFactory,
                userRepository, templateAssignmentPolicy, observedPublisher);

        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<RuntimeException> firstJoin = executor.submit(() -> {
                authenticateApplicant();
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(
                            status -> lateService.joinCommunity(community, USER_ID));
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            try {
                boolean ready = absent.await(15, TimeUnit.SECONDS);
                if (!ready && firstJoin.isDone()) firstJoin.get(1, TimeUnit.SECONDS);
                assertThat(ready).as("the first join has finished its actual absence query").isTrue();

                String competingSession = "community-competing-first-join";
                Future<RuntimeException> competingJoin = executor.submit(() -> {
                    authenticateApplicant();
                    try {
                        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, competingSession);
                            VendorTestSql.boundLockWait(jdbc, "20s");
                            service.joinCommunity(community, USER_ID);
                        });
                        return null;
                    } catch (RuntimeException failure) {
                        return failure;
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });
                try {
                    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                    int waiting;
                    do {
                        waiting = VendorTestSql.waitingSessions(jdbc, competingSession);
                        if (waiting == 0) Thread.sleep(20);
                    } while (waiting == 0 && System.nanoTime() < deadline);
                    assertThat(waiting).as("the competing join waits on tb_user_info behind the first join").isEqualTo(1);
                } finally {
                    resumeLateJoin.countDown();
                }

                assertThat(firstJoin.get(20, TimeUnit.SECONDS)).isNull();
                RuntimeException failure = competingJoin.get(20, TimeUnit.SECONDS);
                var saved = jdbc.queryForMap(
                        "SELECT * FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id=?", community, USER_ID);
                assertThat(saved.get("mbr_stts_cd")).isEqualTo("A");
                new ConflictResponseProbe().assertDuplicate(failure);
                assertThat(committedLateRequests)
                        .as("only the first join may commit notification requests for the operator")
                        .allSatisfy(event -> assertThat(event.content()).contains("최초 가입 경합"))
                        .filteredOn(event -> operator.equals(event.receiverEsntlId()))
                        .hasSize(1);
                // Verify the real operator received exactly one durable notification (not 0 vacuously, not 2 duplicated).
                if (VendorTestSql.tableExists(jdbc, "tb_user_noti")) {
                    Integer noticeCount = jdbc.queryForObject(
                            "SELECT count(*) FROM tb_user_noti WHERE rcvr_id=? AND noti_ttl_nm='커뮤니티 가입 신청이 들어왔습니다' AND noti_cn LIKE '%최초 가입 경합%'",
                            Integer.class, operator);
                    assertThat(noticeCount).as("exactly one operator notification committed").isEqualTo(1);
                }
            } finally {
                resumeLateJoin.countDown();
                SecurityContextHolder.clearContext();
            }
        }
    }

    @Test
    void newCommunityUserEntityForcesInsertInsteadOfMergingOverExistingApprovedMembership() {
        jdbc.update("UPDATE tb_cmnty_user_map SET mbr_stts_cd='P', mngr_yn='Y', use_yn='Y' WHERE cmnty_sn=? AND user_id=?",
                community, USER_ID);
        CommunityUser duplicate = CommunityUser.builder()
                .id(new CommunityUserId(community, USER_ID))
                .mngrYn("N")
                .mbrSttsCd("A")
                .useYn("Y")
                .build();
        assertThat(duplicate.isNew()).isTrue();
        assertThatThrownBy(() -> new TransactionTemplate(transactionManager).executeWithoutResult(
                status -> memberships.saveAndFlush(duplicate)))
                .isInstanceOf(DataIntegrityViolationException.class)
                .satisfies(failure -> assertThat(
                        VendorTestSql.isUniqueViolation((DataIntegrityViolationException) failure)).isTrue());
        var saved = jdbc.queryForMap(
                "SELECT mbr_stts_cd, mngr_yn FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id=?",
                community, USER_ID);
        assertThat(saved.get("mbr_stts_cd")).isEqualTo("P");
        assertThat(saved.get("mngr_yn")).isEqualTo("Y");
    }

    @Test
    void rejoinWaitsForBatchUserDeletionInAscendingUserOrderWithoutDeadlock() throws Exception {
        String approver = "0A" + UUID.randomUUID().toString().replace("-", "").substring(0, 14); // '0A' < 'CA'
        String applicant = "CA" + UUID.randomUUID().toString().replace("-", "").substring(0, 14);
        extraUsers.addAll(List.of(approver, applicant));
        jdbc.update("""
                INSERT INTO tb_user_info (esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn)
                VALUES (?,?,'unused-fixture-password','승인자','P','N'),
                       (?,?,'unused-fixture-password','재가입자','P','N')
                """, approver, approver.toLowerCase(), applicant, applicant.toLowerCase());
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_cmnty_user_map (cmnty_sn,user_id,mbr_stts_cd,mngr_yn,use_yn,whdwl_ymd)
                VALUES (?,?,'P','Y','Y',NULL),
                       (?,?,'W','N','N',to_char(CURRENT_DATE,'YYYYMMDD'))
                """), community, approver, community, applicant);

        var locked = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        String session = "cmnty-rejoin-del-" + UUID.randomUUID();
        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<Void> deleting = executor.submit(() -> {
                new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                    userRepository.lockForDeletion(approver);
                    userRepository.lockForDeletion(applicant);
                    locked.countDown();
                    await(resume);
                    eventPublisher.publishEvent(new nuri.business.service.user.event.UserDeletionEvent(List.of(approver, applicant)));
                    jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?)", approver, applicant);
                });
                return null;
            });
            assertThat(locked.await(15, TimeUnit.SECONDS)).as("batch deletion holds both user locks in order").isTrue();
            Future<RuntimeException> rejoin = executor.submit(() -> {
                var principal = CustomUserDetails.builder().userId(applicant.toLowerCase()).esntlId(applicant)
                        .enabled(true).permissions(List.of()).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, session);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        service.joinCommunity(community, applicant);
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            try {
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                int waiting;
                do {
                    waiting = VendorTestSql.waitingSessions(jdbc, session);
                    if (waiting == 0) Thread.sleep(20);
                } while (waiting == 0 && System.nanoTime() < deadline);
                assertThat(waiting).as("rejoin waits on tb_user_info before locking membership").isEqualTo(1);
            } finally {
                resume.countDown();
            }
            deleting.get(20, TimeUnit.SECONDS);
            RuntimeException failure = rejoin.get(20, TimeUnit.SECONDS);
            // Both accounts were deleted before rejoin got the lock: expect FK rejection (409), never deadlock (40P01).
            assertThat(failure).isInstanceOf(DataIntegrityViolationException.class);
            assertThat(failure.getMessage()).doesNotContain("40P01");
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id IN (?, ?)",
                Integer.class, community, approver, applicant)).isZero();
    }

    @ParameterizedTest(name = "first decision approves={0}")
    @ValueSource(booleans = {true, false})
    void competingDecisionRechecksStateAfterTheFirstCommit(boolean approveFirst) throws Exception {
        var decided = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        try (var executor = Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> {
                authenticate(approveFirst);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        decide(approveFirst);
                        entityManager.flush();
                        decided.countDown();
                        await(release);
                    });
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            try {
                boolean ready = decided.await(15, TimeUnit.SECONDS);
                if (!ready && first.isDone()) first.get(1, TimeUnit.SECONDS);
                assertThat(ready).as("선행 결정이 DB에 반영되어야 한다").isTrue();
                var second = executor.submit(() -> {
                    authenticate(!approveFirst);
                    try {
                        assertThatThrownBy(() -> new TransactionTemplate(transactionManager)
                                .executeWithoutResult(status -> {
                                    VendorTestSql.nameSession(jdbc, "community-decision-contender");
                                    decide(!approveFirst);
                                })).isInstanceOf(BusinessException.class)
                                .hasFieldOrPropertyWithValue("errorCode", approveFirst
                                        ? CommonErrorCode.INVALID_STATE : CommonErrorCode.RESOURCE_NOT_FOUND);
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });
                try {
                    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                    int waiting;
                    do {
                        waiting = VendorTestSql.waitingSessions(jdbc, "community-decision-contender");
                        if (waiting == 0) Thread.sleep(20);
                    } while (waiting == 0 && System.nanoTime() < deadline);
                    assertThat(waiting).as("선행 결정이 가진 실제 DB 잠금을 기다린다").isEqualTo(1);
                } finally {
                    release.countDown();
                }
                first.get(20, TimeUnit.SECONDS);
                second.get(20, TimeUnit.SECONDS);
            } finally {
                release.countDown();
            }
        }
        var states = jdbc.queryForList(
                "SELECT mbr_stts_cd FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id=?",
                String.class, community, USER_ID);
        if (approveFirst) {
            assertThat(states).containsExactly("P");
        } else {
            assertThat(states).isEmpty();
        }
    }

    @ParameterizedTest(name = "approver is the community operator={0}")
    @ValueSource(booleans = {false, true})
    void approvalWaitsForAConcurrentCloseAndThenLeavesTheRequestPending(boolean byOperator) throws Exception {
        if (byOperator) {
            operator = "CO" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            jdbc.update("""
                    INSERT INTO tb_user_info (esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn)
                    VALUES (?,?,'unused-fixture-password','커뮤니티 운영자','P','N')
                    """, operator, operator);
            jdbc.update("""
                    INSERT INTO tb_cmnty_user_map (cmnty_sn, user_id, mbr_stts_cd, mngr_yn, use_yn)
                    VALUES (?, ?, 'P', 'Y', 'Y')
                    """, community, operator);
        }
        String session = "community-approval-behind-close";
        RuntimeException refusal;
        try (var executor = Executors.newSingleThreadExecutor(); var closing = dataSource.getConnection()) {
            closing.setAutoCommit(false);
            // An uncommitted close holds the community row and raises its version, as the service's locked update does.
            try (var close = closing.prepareStatement(
                    "UPDATE tb_cmnty_info SET use_yn='N', version=version+1 WHERE cmnty_sn=?")) {
                close.setLong(1, community);
                close.executeUpdate();
            }
            Future<RuntimeException> approval = executor.submit(() -> {
                authenticateApprover(byOperator);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, session);
                        service.approveMember(community, USER_ID);
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            try {
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                int waiting;
                do {
                    waiting = VendorTestSql.waitingSessions(jdbc, session);
                    if (waiting == 0) Thread.sleep(20);
                } while (waiting == 0 && System.nanoTime() < deadline);
                // An approval that read the community without the lock would finish here on the still-open state.
                assertThat(waiting).as("the approval waits for the close that holds the community row").isEqualTo(1);
            } finally {
                closing.commit();
            }
            refusal = approval.get(20, TimeUnit.SECONDS);
        }

        // Both admin and operator check active status without loading an unlocked Community entity into L1 cache,
        // so the locked read consistently refuses a concurrent close with RESOURCE_IN_USE(C014).
        assertThat(refusal).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThat(jdbc.queryForObject("SELECT mbr_stts_cd FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id=?",
                String.class, community, USER_ID))
                .as("the request stays pending once the close committed first").isEqualTo("A");
    }

    @Test
    void designateOperatorReadsFreshWithdrawnStateAfterScalarOperatorCheck() throws Exception {
        operator = "CO" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        String coOperator1 = "C1" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        String coOperator2 = "C2" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        extraUsers.addAll(List.of(coOperator1, coOperator2));
        jdbc.update("""
                INSERT INTO tb_user_info (esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn)
                VALUES (?,?,'unused-fixture-password','커뮤니티 운영자','P','N'),
                       (?,?,'unused-fixture-password','공동 운영자 1','P','N'),
                       (?,?,'unused-fixture-password','공동 운영자 2','P','N')
                """, operator, operator, coOperator1, coOperator1, coOperator2, coOperator2);
        jdbc.update("""
                INSERT INTO tb_cmnty_user_map (cmnty_sn, user_id, mbr_stts_cd, mngr_yn, use_yn)
                VALUES (?, ?, 'P', 'Y', 'Y'),
                       (?, ?, 'P', 'Y', 'Y'),
                       (?, ?, 'P', 'Y', 'Y')
                """, community, operator, community, coOperator1, community, coOperator2);

        var checked = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        var targetId = new CommunityUserId(community, operator);
        // 두 구현 모두 호출하는 findByIdForUpdate 직전에 멈춰, 옛 코드(L1 캐시 오염)는 W/N/N 행을 P 로 덮어써 실패하게 만든다.
        var observedMemberships = mock(CommunityUserRepository.class, delegatesTo(memberships));
        doAnswer(call -> {
            checked.countDown();
            await(resume);
            return memberships.findByIdForUpdate(call.getArgument(0));
        }).when(observedMemberships).findByIdForUpdate(targetId);
        var racingService = new CommunityService(communityRepository, observedMemberships, queryFactory,
                userRepository, templateAssignmentPolicy, eventPublisher);

        try (var executor = Executors.newSingleThreadExecutor()) {
            Future<RuntimeException> release = executor.submit(() -> {
                authenticateApprover(true);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(
                            status -> racingService.designateOperator(community, operator, false));
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            try {
                boolean ready = checked.await(15, TimeUnit.SECONDS);
                if (!ready && release.isDone()) release.get(1, TimeUnit.SECONDS);
                assertThat(ready).as("권한 확인 뒤 잠금 조회 직전에 도달해야 한다").isTrue();

                // 관리자가 같은 회원을 먼저 탈퇴·운영자 해제 커밋한다. 공동 운영자가 2명 남아 있으므로
                // 옛 코드가 낡은 L1 엔티티(P/Y)를 읽으면 마지막 운영자 가드를 통과해 W/N/N 을 P 로 덮어쓴다.
                var admin = CustomUserDetails.builder().userId("community-admin").esntlId(USER_ID)
                        .enabled(true).permissions(List.of("COMMUNITY_UPDATE_ALL")).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(admin, null, admin.getAuthorities()));
                service.withdrawMember(community, operator);

                resume.countDown();
                RuntimeException refusal = release.get(20, TimeUnit.SECONDS);
                assertThat(refusal).isInstanceOf(BusinessException.class)
                        .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_STATE);
            } finally {
                resume.countDown();
                SecurityContextHolder.clearContext();
            }
        }

        var row = jdbc.queryForMap(
                "SELECT mbr_stts_cd, mngr_yn, use_yn, whdwl_ymd FROM tb_cmnty_user_map WHERE cmnty_sn=? AND user_id=?",
                community, operator);
        assertThat(row.get("mbr_stts_cd")).isEqualTo("W");
        assertThat(row.get("mngr_yn")).isEqualTo("N");
        assertThat(row.get("use_yn")).isEqualTo("N");
        assertThat(row.get("whdwl_ymd")).isNotNull();
    }

    @Test
    void existsActiveOperatorMatchesOnlyApprovedManagers() {
        String approvedManager = "OP" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        String approvedMember = "MB" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        String requestedManager = "RQ" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        String withdrawnManager = "WD" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        extraUsers.addAll(List.of(approvedManager, approvedMember, requestedManager, withdrawnManager));
        jdbc.update("""
                INSERT INTO tb_user_info (esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn)
                VALUES (?,?,'unused','승인 운영자','P','N'),
                       (?,?,'unused','일반 회원','P','N'),
                       (?,?,'unused','신청 행 운영자표시','P','N'),
                       (?,?,'unused','탈퇴 행 운영자표시','P','N')
                """, approvedManager, approvedManager, approvedMember, approvedMember,
                requestedManager, requestedManager, withdrawnManager, withdrawnManager);
        jdbc.update("""
                INSERT INTO tb_cmnty_user_map (cmnty_sn, user_id, mbr_stts_cd, mngr_yn, use_yn)
                VALUES (?, ?, 'P', 'Y', 'Y'),
                       (?, ?, 'P', 'N', 'Y'),
                       (?, ?, 'A', 'Y', 'Y'),
                       (?, ?, 'W', 'Y', 'N')
                """, community, approvedManager, community, approvedMember,
                community, requestedManager, community, withdrawnManager);

        assertThat(memberships.existsActiveOperator(community, approvedManager)).isTrue();
        assertThat(memberships.existsActiveOperator(community, approvedMember)).isFalse();
        assertThat(memberships.existsActiveOperator(community, requestedManager)).isFalse();
        assertThat(memberships.existsActiveOperator(community, withdrawnManager)).isFalse();
        assertThat(memberships.existsActiveOperator(community, "NON_EXISTENT_USER")).isFalse();
    }

    private void authenticateApprover(boolean byOperator) {
        var principal = byOperator
                ? CustomUserDetails.builder().userId("community-operator").esntlId(operator)
                        .enabled(true).permissions(List.of()).build()
                : CustomUserDetails.builder().userId("community-reviewer").esntlId(USER_ID)
                        .enabled(true).permissions(List.of("COMMUNITY_APPROVE")).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private void decide(boolean approve) {
        if (approve) service.approveMember(community, USER_ID);
        else service.rejectMember(community, USER_ID);
    }

    private static void authenticate(boolean approve) {
        var principal = CustomUserDetails.builder().userId("community-reviewer").esntlId(USER_ID)
                .enabled(true).permissions(List.of(approve ? "COMMUNITY_APPROVE" : "COMMUNITY_REJECT")).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static void authenticateApplicant() {
        var principal = CustomUserDetails.builder().userId("community-applicant").esntlId(USER_ID)
                .enabled(true).permissions(List.of()).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    /** Check the real HTTP error mapping without imposing a new service-level exception wrapper. */
    private static class ConflictResponseProbe extends GlobalExceptionHandler {
        void assertDuplicate(RuntimeException failure) {
            assertThat(failure).as("the late first join must fail as a duplicate")
                    .isInstanceOfAny(BusinessException.class, DataIntegrityViolationException.class);
            if (failure instanceof BusinessException business) {
                assertThat(business.getErrorCode()).isEqualTo(CommonErrorCode.DUPLICATE_RESOURCE);
            } else {
                assertThat(VendorTestSql.isUniqueViolation((DataIntegrityViolationException) failure)).isTrue();
            }
            var response = failure instanceof BusinessException business
                    ? handleBusinessException(business)
                    : handleDataIntegrityViolation((DataIntegrityViolationException) failure);
            assertThat(response.getStatusCode().value()).isEqualTo(409);
            assertThat(response.getBody()).isNotNull();
            assertThat(response.getBody().code()).isEqualTo(CommonErrorCode.DUPLICATE_RESOURCE.getCode());
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(25, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw new AssertionError(failure);
        }
    }
}
