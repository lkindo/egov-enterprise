package nuri.api.schema;

import nuri.business.service.memoreport.MemoReportService;
import nuri.business.service.memoreport.dto.MemoReportDto;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.file.FileMasterRepository;
import nuri.business.domain.memoreport.MemoReportRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.FileAccessPolicy;
import nuri.business.service.file.FileService;
import nuri.business.service.file.dto.FileDto;
import nuri.business.service.memoreport.dto.MemoReportMapper;
import nuri.foundation.core.job.DurableWorkPort;
import nuri.foundation.core.storage.FileStorageService;
import nuri.foundation.core.user.UserDisplayNameLookup;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.aop.support.AopUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.ClassUtils;

import java.util.UUID;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.nio.file.Path;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** 메모 선택 모듈 안에서 수신자·최초 열람과 읽은 본문/첨부 CAS의 실제 PostgreSQL 경합을 검증한다. */
@Tag("schema-validation")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@org.springframework.context.annotation.Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
@RecordApplicationEvents
class MemoReportRecipientIntegrityIntegrationTest {
    @TempDir static Path storageRoot;
    @DynamicPropertySource
    static void storage(DynamicPropertyRegistry properties) {
        properties.add("file.upload.path", () -> storageRoot.toString());
    }

    @Autowired private MemoReportService memoReportService;
    @Autowired private javax.sql.DataSource dataSource;
    @Autowired private jakarta.persistence.EntityManager entityManager;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private ApplicationContext applicationContext;
    @Autowired private ApplicationEvents applicationEvents;
    @Autowired private FileService files;
    @Autowired private FileDetailRepository details;
    @Autowired private FileMasterRepository masters;
    @Autowired private FileStorageService storageService;
    @Autowired private FileAccessPolicy fileAccessPolicy;
    @Autowired private DurableWorkPort durableWork;
    @Autowired private tools.jackson.databind.ObjectMapper objectMapper;
    @Autowired private MemoReportRepository reports;
    @Autowired private UserRepository users;
    @Autowired private MemoReportMapper mapper;
    @Autowired private UserDisplayNameLookup names;
    @Autowired private AttachmentAssignmentPolicy assignment;
    @Autowired private nuri.business.service.deptjob.DeptJobService deptJobService;
    @Autowired private org.springframework.context.ApplicationEventPublisher publisher;

    private String fixtureId;
    private String sender;
    private String active;
    private String waiting;
    private String disabled;
    private String missing;
    private boolean notificationModule;
    private final List<Long> deptTasks = new ArrayList<>();
    private final List<Long> attachmentGroups = new ArrayList<>();
    private final java.util.Set<String> deletedFileIds = new java.util.LinkedHashSet<>();

    @BeforeEach
    void seedOnlyDisposableDatabaseUsers() {
        fixtureId = "MR" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        sender = fixtureId + "S";
        active = fixtureId + "P";
        waiting = fixtureId + "A";
        disabled = fixtureId + "D";
        missing = fixtureId + "M";
        insertUser(sender, "P");
        insertUser(active, "P");
        insertUser(waiting, "A");
        insertUser(disabled, "D");
        authenticate(sender);
        assertThat(AopUtils.isAopProxy(memoReportService)).isTrue();
        // 알림은 선택 모듈이다. 실제 클래스가 포함됐으면 bean과 테이블이 반드시 있어야 한다.
        // 테이블 누락을 '알림 없음'으로 처리하거나 선택 도메인에 Java import를 강요하지 않는다.
        notificationModule = ClassUtils.isPresent("nuri.business.service.notification.NotificationService", getClass().getClassLoader());
        if (notificationModule) {
            var notificationType = ClassUtils.resolveClassName("nuri.business.service.notification.NotificationService", getClass().getClassLoader());
            assertThat(applicationContext.getBeansOfType(notificationType)).hasSize(1);
            assertThat(VendorTestSql.tableExists(jdbc, "tb_user_noti")).isTrue();
        }
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        jdbc.update(VendorTestSql.sql(jdbc, "DELETE FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY' AND job_cn::jsonb->>'receiver' IN (?, ?, ?, ?, ?)"),
                sender, active, waiting, disabled, missing);
        if (notificationModule) {
            jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id IN (?, ?, ?, ?, ?)", sender, active, waiting, disabled, missing);
        }
        jdbc.update("DELETE FROM tb_memo_rpt_info WHERE user_id=?", sender);
        for (Long deptTask : deptTasks) {
            jdbc.update("UPDATE tb_dept_task_info SET atch_file_sn=NULL WHERE dept_task_sn=?", deptTask);
            jdbc.update("DELETE FROM tb_dept_task_info WHERE dept_task_sn=?", deptTask);
        }
        jdbc.update("UPDATE tb_dept_task_info SET atch_file_sn=NULL WHERE frst_rgtr_id=?", login(sender));
        jdbc.update("DELETE FROM tb_dept_task_info WHERE frst_rgtr_id=?", login(sender));
        for (Long group : attachmentGroups) {
            jdbc.update(VendorTestSql.sql(jdbc, "DELETE FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no IN "
                    + "(SELECT file_detail_id::text FROM tb_file_detail WHERE atch_file_sn=?)"), group);
            jdbc.update("DELETE FROM tb_file_detail WHERE atch_file_sn=?", group);
            jdbc.update("DELETE FROM tb_file_master WHERE atch_file_sn=?", group);
        }
        for (String fileId : deletedFileIds) {
            jdbc.update("DELETE FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no=?", fileId);
        }
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?, ?, ?)", sender, active, waiting, disabled);
    }

    private void insertUser(String id, String state) {
        jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd) "
                + "VALUES (?, ?, 'test-only-unusable', '시험 계정', ?, 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))"),
                id, login(id), state);
    }

    @ParameterizedTest
    @ValueSource(strings = {"missing", "A", "D"})
    void unavailableMemoRecipientLeavesNoReportOrNotification(String state) throws InterruptedException {
        assertThatThrownBy(() -> memoReportService.createMemoReport(sender, memo(unavailable(state))))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_memo_rpt_info WHERE user_id=?", Long.class, sender)).isZero();
        assertThat(applicationEvents.stream(NotificationRequestedEvent.class).count()).isZero();
        if (notificationModule) {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_noti WHERE rcvr_id IN (?, ?, ?, ?, ?)",
                    Long.class, sender, active, waiting, disabled, missing)).isZero();
        }
    }

    @Test
    void memoRecipientIsFixedAndInactiveExistingRecipientDoesNotBlockCorrection() {
        long id = memoReportService.createMemoReport(sender, memo(active));
        jdbc.update("UPDATE tb_user_info SET user_stts_cd='D' WHERE esntl_id=?", active);
        var correction = memo(active);
        correction.setRptCn("corrected");
        memoReportService.updateMemoReport(id, sender, correction);
        assertThatThrownBy(() -> memoReportService.updateMemoReport(id, sender, correction))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThatThrownBy(() -> memoReportService.updateMemoReport(id, sender, memo(sender)))
                .isInstanceOf(BusinessException.class);
        assertThat(jdbc.queryForMap("SELECT rptr_id, rpt_cn FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", id))
                .containsEntry("rptr_id", active).containsEntry("rpt_cn", "corrected");
        assertThat(jdbc.queryForObject("SELECT version FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", Integer.class, id))
                .isEqualTo(1);
    }

    @Test
    void memoRegistrationWaitsForConcurrentDeactivationAndRejectsItsCommittedState() throws Exception {
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        try (var blocker = dataSource.getConnection(); var executor = java.util.concurrent.Executors.newSingleThreadExecutor()) {
            blocker.setAutoCommit(false);
            try (var update = blocker.prepareStatement("UPDATE tb_user_info SET user_stts_cd='D' WHERE esntl_id=?")) {
                update.setString(1, active);
                update.executeUpdate();
            }
            String application = fixtureId + "memo";
            var pending = executor.submit(() -> {
                SecurityContextHolder.getContext().setAuthentication(authentication);
                try {
                    return new TransactionTemplate(transactionManager).execute(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        return memoReportService.createMemoReport(sender, memo(active));
                    });
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            try {
                waitForDatabaseLock(application, 1);
            } finally {
                blocker.commit();
            }
            assertThatThrownBy(() -> pending.get(20, TimeUnit.SECONDS))
                    .hasCauseInstanceOf(BusinessException.class);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_memo_rpt_info WHERE user_id=?", Long.class, sender)).isZero();
        }
    }

    @Test
    void concurrentRecipientReadsPreserveExactlyTheFirstReadTime() throws Exception {
        assertThat(VendorTestSql.timestampPrecision(jdbc, "tb_memo_rpt_info", "rptr_inq_dt")).isEqualTo(VendorTestSql.storedTimestampPrecision(6));
        long id = memoReportService.createMemoReport(sender, memo(active));
        // 작성자가 확인해도 수신자 읽음은 생기지 않는다.
        memoReportService.getMemoReport(id);
        assertThat(jdbc.queryForObject("SELECT rptr_inq_dt FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", java.sql.Timestamp.class, id)).isNull();
        try (var blocker = dataSource.getConnection(); var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            blocker.setAutoCommit(false);
            try (var lock = blocker.prepareStatement(VendorTestSql.rowLock("SELECT memo_rpt_sn FROM tb_memo_rpt_info WHERE memo_rpt_sn=? FOR UPDATE"))) {
                lock.setLong(1, id);
                lock.executeQuery().close();
            }
            String application = fixtureId + "read";
            java.util.concurrent.Callable<java.sql.Timestamp> read = () -> {
                authenticate(active);
                try {
                    return new TransactionTemplate(transactionManager).execute(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        MemoReportDto response = memoReportService.getMemoReport(id);
                        assertThat(response.getRptrInqDt()).isNotNull();
                        assertThat(response.getInstructionReadToken()).matches("[a-f0-9]{64}");
                        entityManager.flush();
                        java.sql.Timestamp stored = jdbc.queryForObject("SELECT rptr_inq_dt FROM tb_memo_rpt_info WHERE memo_rpt_sn=?",
                                java.sql.Timestamp.class, id);
                        assertThat(stored).isNotNull();
                        assertThat(VendorTestSql.storedTime(response.getRptrInqDt())).isEqualTo(stored.toLocalDateTime());
                        return stored;
                    });
                } finally { SecurityContextHolder.clearContext(); }
            };
            var first = executor.submit(read);
            var second = executor.submit(read);
            try { waitForDatabaseLock(application, 2); } finally { blocker.rollback(); }
            var firstRead = first.get(20, TimeUnit.SECONDS);
            assertThat(firstRead).isNotNull().isEqualTo(second.get(20, TimeUnit.SECONDS));
            assertThat(jdbc.queryForObject("SELECT rptr_inq_dt FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", java.sql.Timestamp.class, id))
                    .isEqualTo(firstRead);
        }
    }

    @Test
    void deletionWaitsForInstructionAndPreservesTheCommittedReport() throws Exception {
        long id = memoReportService.createMemoReport(sender, memo(active));
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();
        authenticate(sender);
        Integer senderVersion = memoReportService.getMemoReport(id).getVersion();
        var instructionReady = new java.util.concurrent.CountDownLatch(1);
        var releaseInstruction = new java.util.concurrent.CountDownLatch(1);
        var senderAuthentication = SecurityContextHolder.getContext().getAuthentication();
        String application = fixtureId + "delete";
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var instruction = executor.submit(() -> {
                authenticate(active);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        memoReportService.updateDrctMatter(id, "committed instruction", token);
                        entityManager.flush();
                        instructionReady.countDown();
                        try {
                            assertThat(releaseInstruction.await(25, TimeUnit.SECONDS)).isTrue();
                        } catch (InterruptedException interrupted) {
                            Thread.currentThread().interrupt();
                            throw new IllegalStateException(interrupted);
                        }
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            try {
                assertThat(instructionReady.await(15, TimeUnit.SECONDS)).isTrue();
                var deletion = executor.submit(() -> {
                    SecurityContextHolder.getContext().setAuthentication(senderAuthentication);
                    try {
                        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, application);
                            memoReportService.deleteMemoReport(id, senderVersion);
                        });
                        return null;
                    } catch (BusinessException rejected) {
                        return rejected.getErrorCode();
                    } finally { SecurityContextHolder.clearContext(); }
                });
                try { waitForDatabaseLock(application, 1); }
                finally { releaseInstruction.countDown(); }
                instruction.get(20, TimeUnit.SECONDS);
                assertThat(deletion.get(20, TimeUnit.SECONDS)).isEqualTo(CommonErrorCode.RESOURCE_IN_USE);
                assertThat(jdbc.queryForObject("SELECT drctn_mttr FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", String.class, id))
                        .isEqualTo("committed instruction");
            } finally { releaseInstruction.countDown(); }
        }
    }

    /**
     * 사용자 삭제는 메모 보고 행을 지우지 않는다(사용자 FK 없음) — 지워진 작성자를 향한 알림은 알림 표의 사용자 FK 를 어겨 지시 저장과
     * 관리자 삭제를 함께 되돌렸다(2026-11-24). 지워진 당사자는 건너뛰고 남은 당사자에게만 알린다.
     */
    @Test
    void deletedAuthorNeitherRollsBackInstructionNorAdministratorDeletion() {
        long id = memoReportService.createMemoReport(sender, memo(active));
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", sender);
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();

        memoReportService.updateDrctMatter(id, "instruction for a deleted author", token);

        assertThat(reportRow(id)).containsEntry("drctn_mttr", "instruction for a deleted author");
        Integer currentVersion = memoReportService.getMemoReport(id).getVersion();
        authenticate(waiting, "MEMO_RPT_DELETE_ALL");
        memoReportService.deleteMemoReport(id, currentVersion);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", Long.class, id)).isZero();
        if (notificationModule) {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_noti WHERE rcvr_id=?", Long.class, sender)).isZero();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_noti WHERE rcvr_id=? AND noti_ttl_nm=?", Long.class,
                    active, "지시가 달린 메모 보고가 삭제되었습니다")).isEqualTo(1);
        }
    }

    /**
     * 계정 삭제가 아직 커밋되지 않은 사이에 지시를 남기면 — 잠그지 않은 존재 확인은 삭제 앞의 행을 보고 발행했고, 삭제가 먼저 커밋되면
     * 알림 INSERT 의 FK 확인이 실패해 지시가 되돌아갔다(Codex 검토). 사용자 행 잠금이 삭제를 기다렸다가 지워진 작성자를 건너뛴다.
     */
    @Test
    void instructionWaitsForUncommittedAccountDeletionAndSkipsTheDeletedAuthor() throws Exception {
        long id = memoReportService.createMemoReport(sender, memo(active));
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();
        var recipientAuthentication = SecurityContextHolder.getContext().getAuthentication();
        String application = fixtureId + "userdel";
        try (var deletion = dataSource.getConnection(); var executor = Executors.newSingleThreadExecutor()) {
            deletion.setAutoCommit(false);
            try (var delete = deletion.prepareStatement("DELETE FROM tb_user_info WHERE esntl_id=?")) {
                delete.setString(1, sender);
                assertThat(delete.executeUpdate()).isEqualTo(1);
            }
            Future<?> instruction = executor.submit(() -> {
                SecurityContextHolder.getContext().setAuthentication(recipientAuthentication);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        memoReportService.updateDrctMatter(id, "instruction during account deletion", token);
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            try { waitForDatabaseLock(application, 1); } finally { deletion.commit(); }
            instruction.get(20, TimeUnit.SECONDS);
        }
        assertThat(reportRow(id)).containsEntry("drctn_mttr", "instruction during account deletion");
        if (notificationModule) {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_noti WHERE rcvr_id=?", Long.class, sender)).isZero();
        }
    }

    @Test
    void unchangedSnapshotKeepsFirstReadAndPermitsInstructionReplacement() {
        long id = memoReportService.createMemoReport(sender, memo(active));
        assertThat(reportRow(id).get("rptr_inq_dt")).isNull();
        authenticate(active);
        MemoReportDto first = memoReportService.getMemoReport(id);
        Object readAt = reportRow(id).get("rptr_inq_dt");
        assertThat(readAt).isNotNull();
        assertThat(jdbc.queryForObject("SELECT version FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", Integer.class, id))
                .isZero();
        assertThat(first.getInstructionReadToken()).matches("[a-f0-9]{64}");
        assertThat(memoReportService.getMemoReport(id).getInstructionReadToken())
                .isEqualTo(first.getInstructionReadToken());
        memoReportService.updateDrctMatter(id, "first instruction", first.getInstructionReadToken());
        MemoReportDto instructed = memoReportService.getMemoReport(id);
        assertThat(instructed.getInstructionReadToken()).isEqualTo(first.getInstructionReadToken());
        memoReportService.updateDrctMatter(id, "replacement instruction", first.getInstructionReadToken());
        assertThat(reportRow(id)).containsEntry("rptr_inq_dt", readAt)
                .containsEntry("drctn_mttr", "replacement instruction");
        authenticate(sender);
        assertThatThrownBy(() -> memoReportService.updateMemoReport(id, sender, memo(active)))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
    }

    @ParameterizedTest
    @ValueSource(strings = {"body", "title", "date", "attach", "detach"})
    void committedBodyOrGroupChangeRejectsPreviouslyReadTokenWithoutSideEffects(String change) throws Exception {
        long group = upload();
        MemoReportDto original = memo(active);
        if (change.equals("detach")) original.setAtchFileSn(group);
        long id = memoReportService.createMemoReport(sender, original);
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();
        authenticate(sender);
        MemoReportDto correction = memo(active);
        switch (change) {
            case "body" -> correction.setRptCn("body B");
            case "title" -> correction.setRptTtl("title B");
            case "date" -> correction.setMemoRptYmd("20261030");
            case "attach" -> correction.setAtchFileSn(group);
            case "detach" -> correction.setAtchFileSn(null);
            default -> throw new IllegalArgumentException(change);
        }
        memoReportService.updateMemoReport(id, sender, correction);
        authenticate(active);
        assertStaleWithoutSideEffects(id, token);
        MemoReportDto current = memoReportService.getMemoReport(id);
        assertThat(current.getInstructionReadToken()).isNotEqualTo(token);
        memoReportService.updateDrctMatter(id, "read corrected content", current.getInstructionReadToken());
        assertThat(reportRow(id)).containsEntry("drctn_mttr", "read corrected content");
    }

    @Test
    void authorCannotDeleteAMemoAttachmentThroughTheFileApiBeforeOrAfterInstruction() throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        authenticate(sender);
        assertThatThrownBy(() -> files.deleteFile(group, 1))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThat(fileCount(group)).isEqualTo(1);
        assertThat(memoReportService.getMemoReport(id).getAtchFileSn()).isEqualTo(group);
    }

    @ParameterizedTest
    @ValueSource(strings = {"append", "delete", "reuse"})
    void sameGroupMutationIncludingIdenticalNameSizeAndReusedSequenceInvalidatesToken(String mutation) throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        String originalFileId = details.findByFileMasterAtchFileSnAndAtchFileSeq(group, 1).orElseThrow().getId().toString();
        authenticate(active);
        MemoReportDto read = memoReportService.getMemoReport(id);
        assertThat(read.getAttachments()).extracting(FileDto::getFileSn).containsExactly(1);
        authenticate(sender);
        mutate(group, mutation);
        authenticate(active);
        assertStaleWithoutSideEffects(id, read.getInstructionReadToken());
        MemoReportDto current = memoReportService.getMemoReport(id);
        assertThat(current.getAtchFileSn()).isEqualTo(group);
        if (mutation.equals("delete")) {
            assertThat(current.getAttachments()).isEmpty();
        } else if (mutation.equals("reuse")) {
            assertThat(current.getAttachments()).extracting(FileDto::getFileSn).containsExactly(1);
            assertThat(current.getAttachments().getFirst().getOrignlFileNm()).isEqualTo("fixture.txt");
            assertThat(current.getAttachments().getFirst().getFileMg()).isEqualTo(read.getAttachments().getFirst().getFileMg());
            assertThat(details.findByFileMasterAtchFileSnAndAtchFileSeq(group, 1).orElseThrow().getId().toString())
                    .isNotEqualTo(originalFileId);
        } else {
            assertThat(current.getAttachments()).extracting(FileDto::getFileSn).containsExactlyInAnyOrder(1, 2);
        }
        assertThat(current.getInstructionReadToken()).isNotEqualTo(read.getInstructionReadToken());
    }

    @ParameterizedTest
    @ValueSource(strings = {"author", "administrator", "outsider"})
    void nonRecipientsCannotUseEvenAValidTokenAndAdministratorCannotReadPrivateAttachments(String actor) throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();
        Map<String, Object> before = reportRow(id);
        List<Long> effects = effectCounts();
        if (actor.equals("administrator")) {
            authenticate(waiting, "MEMO_RPT_READ", "MEMO_RPT_READ_ALL", "MEMO_RPT_UPDATE_ALL",
                    "MEMO_RPT_INSTRUCT", "FILE_READ_ALL", "FILE_DELETE_ALL");
            MemoReportDto adminRead = memoReportService.getMemoReport(id);
            assertThat(adminRead.getRptCn()).isEqualTo("original");
            assertThat(adminRead.getInstructable()).isFalse();
            assertThat(adminRead.getInstructionReadToken()).isNull();
            assertThat(adminRead.getAttachments()).isNullOrEmpty();
            assertThatThrownBy(() -> files.getFileList(group))
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
            assertThatThrownBy(() -> files.deleteFile(group, 1))
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        } else {
            authenticate(actor.equals("author") ? sender : waiting);
            if (actor.equals("outsider")) {
                assertThatThrownBy(() -> memoReportService.getMemoReport(id))
                        .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
            } else {
                assertThat(memoReportService.getMemoReport(id).getInstructionReadToken()).isNull();
            }
        }
        assertThatThrownBy(() -> memoReportService.updateDrctMatter(id, "forbidden instruction", token))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThat(reportRow(id)).isEqualTo(before);
        assertThat(effectCounts()).isEqualTo(effects);
        assertThat(fileCount(group)).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {"append", "delete"})
    void mutationCommitsBeforeWaitingInstructionWhichThenRejectsOldSnapshot(String mutation) throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();
        var ready = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var blockerPid = new AtomicInteger();
        String application = fixtureId + "cas";
        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<?> writer = executor.submit(() -> {
                authenticate(sender);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        mutate(group, mutation);
                        entityManager.flush();
                        ready.countDown();
                        await(release);
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            Future<CommonErrorCode> instruction;
            try {
                awaitReady(ready, writer);
                instruction = executor.submit(() -> {
                    authenticate(active);
                    try {
                        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, application);
                            memoReportService.updateDrctMatter(id, "must reject", token);
                        });
                        return null;
                    } catch (BusinessException rejected) {
                        assertThat(rejected.getErrorCode()).isEqualTo(CommonErrorCode.CONCURRENT_MODIFICATION);
                        return CommonErrorCode.CONCURRENT_MODIFICATION;
                    } finally { SecurityContextHolder.clearContext(); }
                });
                waitForBlockingPid(application, blockerPid.get(), "tb_file_master", instruction);
            } finally { release.countDown(); }
            writer.get(20, TimeUnit.SECONDS);
            List<Long> effectsAfterMutation = effectCounts();
            assertThat(instruction.get(20, TimeUnit.SECONDS)).isEqualTo(CommonErrorCode.CONCURRENT_MODIFICATION);
            assertThat(reportRow(id).get("drctn_mttr")).isNull();
            assertThat(effectCounts()).isEqualTo(effectsAfterMutation);
            assertThat(fileCount(group)).isEqualTo(mutation.equals("append") ? 2 : 0);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"append", "delete"})
    void instructionCommitsAtReadSnapshotBeforeWaitingFileMutation(String mutation) throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();
        var ready = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var blockerPid = new AtomicInteger();
        String application = fixtureId + "file";
        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<?> instruction = executor.submit(() -> {
                authenticate(active);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        memoReportService.updateDrctMatter(id, "committed at read snapshot", token);
                        entityManager.flush();
                        ready.countDown();
                        await(release);
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            Future<?> writer;
            try {
                awaitReady(ready, instruction);
                writer = executor.submit(() -> {
                    authenticate(sender);
                    try {
                        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, application);
                            mutate(group, mutation);
                        });
                    } finally { SecurityContextHolder.clearContext(); }
                });
                waitForBlockingPid(application, blockerPid.get(), "tb_file_master", writer);
                assertThat(fileCount(group)).isEqualTo(1);
            } finally { release.countDown(); }
            instruction.get(20, TimeUnit.SECONDS);
            authenticate(active);
            if (mutation.equals("append")) {
                // 부모 잠금을 기다리던 업로더도 지시 커밋 이후에는 첨부를 추가할 수 없다.
                assertThatThrownBy(() -> writer.get(20, TimeUnit.SECONDS))
                        .isInstanceOf(java.util.concurrent.ExecutionException.class)
                        .cause().isInstanceOf(BusinessException.class)
                        .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
                assertThat(fileCount(group)).isEqualTo(1);
                assertThat(memoReportService.getMemoReport(id).getInstructionReadToken()).isEqualTo(token);
            } else {
                // 저장소를 직접 바꾼 경우에는 변경 전 토큰이 여전히 거부되어야 한다.
                writer.get(20, TimeUnit.SECONDS);
                assertThat(fileCount(group)).isZero();
                assertStaleWithoutSideEffects(id, token);
            }
            assertThat(reportRow(id)).containsEntry("drctn_mttr", "committed at read snapshot");
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"append", "delete"})
    void detailUsesOneAttachmentQueryWithoutMasterLockDuringInterveningCommit(String mutation) throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        authenticate(active);
        MemoReportDto before = memoReportService.getMemoReport(id);
        var queried = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var reads = new AtomicInteger();
        // Only a rendezvous wraps the real repository. SQL, policies, entities and transaction are production objects.
        FileDetailRepository intercepted = (FileDetailRepository) java.lang.reflect.Proxy.newProxyInstance(
                FileDetailRepository.class.getClassLoader(), new Class<?>[]{FileDetailRepository.class}, (proxy, method, args) -> {
                    Object result;
                    try { result = method.invoke(details, args); }
                    catch (java.lang.reflect.InvocationTargetException failure) { throw failure.getCause(); }
                    if (method.getName().equals("findByFileMaster")) {
                        reads.incrementAndGet();
                        queried.countDown();
                        await(release);
                    }
                    return result;
                });
        FileService observedFiles = new FileService(masters, intercepted, storageService, fileAccessPolicy, durableWork, objectMapper);
        MemoReportService observedMemo = new MemoReportService(reports, users, mapper, names, assignment, observedFiles, publisher,
                VendorTestSql.dialect(jdbc));
        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<MemoReportDto> reading = executor.submit(() -> {
                authenticate(active);
                try {
                    return new TransactionTemplate(transactionManager).execute(status -> observedMemo.getMemoReport(id));
                } finally { SecurityContextHolder.clearContext(); }
            });
            try {
                awaitReady(queried, reading);
                Future<?> mutationCommitted = executor.submit(() -> {
                    authenticate(sender);
                    try { mutate(group, mutation); }
                    finally { SecurityContextHolder.clearContext(); }
                });
                // Finishes while GET still holds its memo lock: a parent FOR UPDATE in GET would block this writer.
                mutationCommitted.get(15, TimeUnit.SECONDS);
                assertThat(fileCount(group)).isEqualTo(mutation.equals("append") ? 2 : 0);
                assertThat(reading.isDone()).isFalse();
            } finally { release.countDown(); }
            MemoReportDto response = reading.get(20, TimeUnit.SECONDS);
            assertThat(reads.get()).isEqualTo(1);
            assertThat(response.getAttachments()).usingRecursiveComparison().isEqualTo(before.getAttachments());
            assertThat(response.getInstructionReadToken()).isEqualTo(before.getInstructionReadToken());
            authenticate(active);
            assertStaleWithoutSideEffects(id, response.getInstructionReadToken());
        }
    }

    @Test
    void rolledBackInstructionKeepsReportNotificationsAndAttachmentUnchanged() throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();
        Map<String, Object> before = reportRow(id);
        List<Long> effects = effectCounts();
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            memoReportService.updateDrctMatter(id, "rolled back instruction", token);
            entityManager.flush();
            assertThat(reportRow(id)).containsEntry("drctn_mttr", "rolled back instruction");
            status.setRollbackOnly();
        });
        assertThat(reportRow(id)).isEqualTo(before);
        assertThat(effectCounts()).isEqualTo(effects);
        assertThat(fileCount(group)).isEqualTo(1);
        assertThat(files.getFileResource(group, 1).getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .isEqualTo("durable fixture");
        memoReportService.updateDrctMatter(id, "retry after rollback", token);
        assertThat(reportRow(id)).containsEntry("drctn_mttr", "retry after rollback");
    }

    @Test
    void missingFileReadPermissionHidesInlineSnapshotAndRevocationRejectsPreviouslyIssuedToken() throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        authenticate(active, "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT");
        MemoReportDto bodyOnly = memoReportService.getMemoReport(id);
        assertThat(bodyOnly.getRptCn()).isEqualTo("original");
        assertThat(bodyOnly.getAttachments()).isNull();
        assertThat(bodyOnly.getInstructionReadToken()).isNull();
        assertThat(bodyOnly.getInstructable()).isFalse();
        Object firstRead = reportRow(id).get("rptr_inq_dt");
        assertThat(firstRead).isNotNull();
        authenticate(active);
        MemoReportDto allowed = memoReportService.getMemoReport(id);
        assertThat(allowed.getAttachments()).hasSize(1);
        assertThat(allowed.getInstructionReadToken()).isNotBlank();
        assertThat(allowed.getInstructable()).isTrue();
        authenticate(active, "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT");
        MemoReportDto revoked = memoReportService.getMemoReport(id);
        assertThat(revoked.getRptCn()).isEqualTo("original");
        assertThat(revoked.getAttachments()).isNull();
        assertThat(revoked.getInstructionReadToken()).isNull();
        assertThat(revoked.getInstructable()).isFalse();
        Map<String, Object> before = reportRow(id);
        List<Long> effects = effectCounts();
        assertThatThrownBy(() -> memoReportService.updateDrctMatter(id, "permission was revoked", allowed.getInstructionReadToken()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThat(reportRow(id)).isEqualTo(before).containsEntry("rptr_inq_dt", firstRead);
        assertThat(effectCounts()).isEqualTo(effects);
        assertThat(fileCount(group)).isEqualTo(1);
    }

    @Test
    void sharedMemoReferencePreventsTheCoreDiscardUsedByCmsReleaseWithoutLosingFilesOrJobs() throws Exception {
        long group = upload();
        long id = attachedMemo(group);
        authenticate(active);
        String token = memoReportService.getMemoReport(id).getInstructionReadToken();
        Map<String, Object> before = reportRow(id);
        List<Long> effects = effectCounts();
        authenticate(sender);
        // CMS release calls this same core path after removing its own reference. The memo reference remains real.
        assertThat(files.discardUnreferencedAttachment(group)).isFalse();
        assertThat(reportRow(id)).isEqualTo(before);
        assertThat(fileCount(group)).isEqualTo(1);
        assertThat(effectCounts()).isEqualTo(effects);
        String fileId = details.findByFileMasterAtchFileSnAndAtchFileSeq(group, 1).orElseThrow().getId().toString();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no=?",
                Long.class, fileId)).isZero();
        assertThat(files.getFileResource(group, 1).getContentAsString(java.nio.charset.StandardCharsets.UTF_8)).isEqualTo("durable fixture");
        authenticate(active);
        memoReportService.updateDrctMatter(id, "reference retained", token);
    }

    @Test
    void detailWaitsForBodyWriterAndReturnsTheBodyAndTokenFromItsCommittedVersion() throws Exception {
        long id = memoReportService.createMemoReport(sender, memo(active));
        var ready = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var blockerPid = new AtomicInteger();
        String application = fixtureId + "get";
        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<?> writer = executor.submit(() -> {
                authenticate(sender);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        MemoReportDto changed = memo(active);
                        changed.setRptCn("committed body B");
                        memoReportService.updateMemoReport(id, sender, changed);
                        entityManager.flush();
                        ready.countDown();
                        await(release);
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            Future<MemoReportDto> reader;
            try {
                awaitReady(ready, writer);
                reader = executor.submit(() -> {
                    authenticate(active);
                    try {
                        return new TransactionTemplate(transactionManager).execute(status -> {
                            VendorTestSql.nameSession(jdbc, application);
                            return memoReportService.getMemoReport(id);
                        });
                    } finally { SecurityContextHolder.clearContext(); }
                });
                waitForBlockingPid(application, blockerPid.get(), "tb_memo_rpt_info", reader);
            } finally { release.countDown(); }
            writer.get(20, TimeUnit.SECONDS);
            MemoReportDto response = reader.get(20, TimeUnit.SECONDS);
            assertThat(response.getRptCn()).isEqualTo("committed body B");
            authenticate(active);
            assertThat(memoReportService.getMemoReport(id).getInstructionReadToken()).isEqualTo(response.getInstructionReadToken());
            memoReportService.updateDrctMatter(id, "read body B", response.getInstructionReadToken());
        }
    }

    /**
     * [2026-11-25 Codex 검토] 작성자 열람은 쓰기 잠금 대신 공유 잠금을 잡는다 — 그래도 진행 중인 첨부 교체를 기다려야 한다. 잠그지 않으면
     * 옛 첨부 번호를 읽은 뒤 교체가 옛 묶음을 지워(마지막 참조) 첨부 조회가 404 가 된다(다른 탭에서 고치는 정상 동선).
     */
    @Test
    void authorDetailWaitsForAttachmentReplacementAndReadsTheCommittedGroup() throws Exception {
        long oldGroup = upload();
        long newGroup = upload();
        long id = attachedMemo(oldGroup);
        var ready = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var blockerPid = new AtomicInteger();
        String application = fixtureId + "author";
        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<?> writer = executor.submit(() -> {
                authenticate(sender);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        MemoReportDto changed = memo(active);
                        changed.setAtchFileSn(newGroup);
                        memoReportService.updateMemoReport(id, sender, changed);
                        entityManager.flush();
                        ready.countDown();
                        await(release);
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            Future<MemoReportDto> reader;
            try {
                awaitReady(ready, writer);
                reader = executor.submit(() -> {
                    authenticate(sender);
                    try {
                        return new TransactionTemplate(transactionManager).execute(status -> {
                            VendorTestSql.nameSession(jdbc, application);
                            return memoReportService.getMemoReport(id);
                        });
                    } finally { SecurityContextHolder.clearContext(); }
                });
                waitForBlockingPid(application, blockerPid.get(), "tb_memo_rpt_info", reader);
            } finally { release.countDown(); }
            writer.get(20, TimeUnit.SECONDS);
            MemoReportDto response = reader.get(20, TimeUnit.SECONDS);
            assertThat(response.getAtchFileSn()).isEqualTo(newGroup);
            assertThat(response.getAttachments()).as("교체된 묶음의 첨부를 읽는다").isNotEmpty();
            assertThat(masters.findById(oldGroup)).as("교체로 마지막 참조가 사라진 옛 묶음은 지워졌다 — 기다리지 않았다면 404 였다").isEmpty();
        }
    }

    /**
     * [2026-11-25 Codex 2차 검토] 작성자 열람은 쓰기 잠금이 아니라 공유 잠금이다 — 한 열람이 트랜잭션을 열어 둔 동안 같은 보고의 다른
     * 작성자 열람이 기다리지 않고 끝난다. 쓰기 잠금으로 되돌리면 두 번째 열람이 첫 트랜잭션이 끝날 때까지(또는 잠금 대기 초과까지) 막힌다.
     */
    @Test
    void authorReadsDoNotWaitForEachOther() throws Exception {
        long id = memoReportService.createMemoReport(sender, memo(active));
        var holding = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        try (var executor = Executors.newFixedThreadPool(2)) {
            Future<?> first = executor.submit(() -> {
                authenticate(sender);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        memoReportService.getMemoReport(id);
                        holding.countDown();
                        await(release);
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            try {
                awaitReady(holding, first);
                Future<MemoReportDto> second = executor.submit(() -> {
                    authenticate(sender);
                    try {
                        return new TransactionTemplate(transactionManager).execute(status -> memoReportService.getMemoReport(id));
                    } finally { SecurityContextHolder.clearContext(); }
                });
                // 첫 열람이 잠금을 쥔 채로 있는 동안 끝나야 한다(잠금 대기 상한 5초보다 짧게 본다).
                assertThat(second.get(3, TimeUnit.SECONDS).getRptCn()).isEqualTo("original");
            } finally { release.countDown(); }
            first.get(20, TimeUnit.SECONDS);
        }
    }

    @Test
    void concurrentDeptJobCreateAndInstructedMemoReportDeleteSharingAttachmentDoNotDeadlock() throws Exception {
        long group = upload();
        long reportId = attachedMemo(group);
        authenticate(active);
        String token = memoReportService.getMemoReport(reportId).getInstructionReadToken();
        memoReportService.updateDrctMatter(reportId, "지시 달린 공유 첨부", token);
        Integer reportVersion = memoReportService.getMemoReport(reportId).getVersion();

        String deptJobApp = fixtureId + "djlock";
        String deleteApp = fixtureId + "mrdel";
        AtomicInteger userBlockerPid = new AtomicInteger();
        AtomicInteger deptJobPid = new AtomicInteger();
        var userLocked = new CountDownLatch(1);
        var releaseUserBlocker = new CountDownLatch(1);
        try (var executor = Executors.newFixedThreadPool(3)) {
            Future<RuntimeException> userBlockerFuture = null;
            Future<Long> deptJobFuture = null;
            Future<RuntimeException> deleteFuture = null;
            try {
                userBlockerFuture = executor.submit(() -> {
                    try {
                        var tx = new TransactionTemplate(transactionManager);
                        tx.setTimeout(25);
                        tx.executeWithoutResult(status -> {
                            userBlockerPid.set(VendorTestSql.sessionId(jdbc));
                            users.findByEsntlIdForUpdate(active);
                            userLocked.countDown();
                            await(releaseUserBlocker);
                        });
                        return null;
                    } catch (RuntimeException failure) {
                        userLocked.countDown();
                        return failure;
                    }
                });

                awaitReady(userLocked, userBlockerFuture);

                deptJobFuture = executor.submit(() -> {
                    authenticate(sender, "DEPT_JOB_CREATE");
                    try {
                        var tx = new TransactionTemplate(transactionManager);
                        tx.setTimeout(25);
                        return tx.execute(status -> {
                            VendorTestSql.nameSession(jdbc, deptJobApp);
                            VendorTestSql.boundLockWait(jdbc, "20s");
                            deptJobPid.set(VendorTestSql.sessionId(jdbc));
                            return deptJobService.createDeptJob(nuri.business.service.deptjob.dto.DeptJobDto.builder()
                                    .deptTaskNm("공유 첨부 업무")
                                    .picId(active)
                                    .prrtyRnk("2")
                                    .atchFileSn(group)
                                    .build());
                        });
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });

                waitForBlockingPid(deptJobApp, userBlockerPid.get(), "tb_user_info", deptJobFuture);

                deleteFuture = executor.submit(() -> {
                    authenticate(waiting, "MEMO_RPT_DELETE_ALL");
                    try {
                        var tx = new TransactionTemplate(transactionManager);
                        tx.setTimeout(25);
                        tx.executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, deleteApp);
                            VendorTestSql.boundLockWait(jdbc, "20s");
                            memoReportService.deleteMemoReport(reportId, reportVersion);
                        });
                        return null;
                    } catch (RuntimeException failure) {
                        return failure;
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });

                waitForBlockingPid(deleteApp, deptJobPid.get(), "tb_file_master", deleteFuture);
            } finally {
                releaseUserBlocker.countDown();
            }
            assertThat(userBlockerFuture.get(20, TimeUnit.SECONDS)).isNull();
            Long taskSn = deptJobFuture.get(20, TimeUnit.SECONDS);
            assertThat(taskSn).isNotNull();
            deptTasks.add(taskSn);
            assertThat(deleteFuture.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_memo_rpt_info WHERE memo_rpt_sn=?",
                    Long.class, reportId)).isZero();
            assertThat(jdbc.queryForObject("SELECT atch_file_sn FROM tb_dept_task_info WHERE dept_task_sn=?",
                    Long.class, taskSn)).isEqualTo(group);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_file_master WHERE atch_file_sn=?",
                    Long.class, group)).isOne();
        } finally {
            releaseUserBlocker.countDown();
            SecurityContextHolder.clearContext();
        }
    }

    @Test
    void concurrentDeptJobAndMemoReportOppositeAttachmentSwapDoNotDeadlock() throws Exception {
        long groupA = upload();
        long groupB = upload();
        long lowGroup = Math.min(groupA, groupB);
        long highGroup = Math.max(groupA, groupB);

        authenticate(sender, "DEPT_JOB_CREATE");
        Long taskSn;
        try {
            taskSn = deptJobService.createDeptJob(nuri.business.service.deptjob.dto.DeptJobDto.builder()
                    .deptTaskNm("교차 첨부 업무")
                    .picId(sender)
                    .prrtyRnk("2")
                    .atchFileSn(lowGroup)
                    .build());
        } finally {
            SecurityContextHolder.clearContext();
        }
        assertThat(taskSn).isNotNull();
        deptTasks.add(taskSn);
        attachedMemo(lowGroup);
        long reportId = attachedMemo(highGroup);

        Integer taskVersion = jdbc.queryForObject(
                "SELECT version FROM tb_dept_task_info WHERE dept_task_sn=?", Integer.class, taskSn);
        Integer reportVersion = jdbc.queryForObject(
                "SELECT version FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", Integer.class, reportId);

        String deptJobApp = fixtureId + "djswap";
        String memoApp = fixtureId + "mrswap";
        AtomicInteger highBlockerPid = new AtomicInteger();
        AtomicInteger deptJobPid = new AtomicInteger();
        var highLocked = new CountDownLatch(1);
        var releaseHighBlocker = new CountDownLatch(1);

        try (var executor = Executors.newFixedThreadPool(3)) {
            Future<RuntimeException> highBlockerFuture = null;
            Future<RuntimeException> deptJobFuture = null;
            Future<RuntimeException> memoFuture = null;
            try {
                highBlockerFuture = executor.submit(() -> {
                    try {
                        var tx = new TransactionTemplate(transactionManager);
                        tx.setTimeout(25);
                        tx.executeWithoutResult(status -> {
                            highBlockerPid.set(VendorTestSql.sessionId(jdbc));
                            masters.findByIdForUpdate(highGroup).orElseThrow();
                            highLocked.countDown();
                            await(releaseHighBlocker);
                        });
                        return null;
                    } catch (RuntimeException failure) {
                        highLocked.countDown();
                        return failure;
                    }
                });

                awaitReady(highLocked, highBlockerFuture);

                deptJobFuture = executor.submit(() -> {
                    authenticate(sender, "DEPT_JOB_UPDATE");
                    try {
                        var tx = new TransactionTemplate(transactionManager);
                        tx.setTimeout(25);
                        tx.executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, deptJobApp);
                            VendorTestSql.boundLockWait(jdbc, "20s");
                            deptJobPid.set(VendorTestSql.sessionId(jdbc));
                            deptJobService.updateDeptJob(taskSn, nuri.business.service.deptjob.dto.DeptJobDto.builder()
                                    .deptTaskNm("교차 첨부 업무")
                                    .picId(sender)
                                    .prrtyRnk("2")
                                    .atchFileSn(highGroup)
                                    .version(taskVersion)
                                    .build());
                        });
                        return null;
                    } catch (RuntimeException failure) {
                        return failure;
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });

                waitForBlockingPid(deptJobApp, highBlockerPid.get(), "tb_file_master", deptJobFuture);

                memoFuture = executor.submit(() -> {
                    authenticate(sender, "MEMO_RPT_UPDATE");
                    try {
                        var tx = new TransactionTemplate(transactionManager);
                        tx.setTimeout(25);
                        tx.executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, memoApp);
                            VendorTestSql.boundLockWait(jdbc, "20s");
                            memoReportService.updateMemoReport(reportId, sender, MemoReportDto.builder()
                                    .rptTtl(fixtureId)
                                    .rptCn("swapped")
                                    .rptrId(active)
                                    .atchFileSn(lowGroup)
                                    .version(reportVersion)
                                    .build());
                        });
                        return null;
                    } catch (RuntimeException failure) {
                        return failure;
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });

                waitForBlockingPid(memoApp, deptJobPid.get(), "tb_file_master", memoFuture);
            } finally {
                releaseHighBlocker.countDown();
            }
            assertThat(highBlockerFuture.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(deptJobFuture.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(memoFuture.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(jdbc.queryForObject("SELECT atch_file_sn FROM tb_dept_task_info WHERE dept_task_sn=?",
                    Long.class, taskSn)).isEqualTo(highGroup);
            assertThat(jdbc.queryForObject("SELECT atch_file_sn FROM tb_memo_rpt_info WHERE memo_rpt_sn=?",
                    Long.class, reportId)).isEqualTo(lowGroup);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_file_master WHERE atch_file_sn IN (?, ?)",
                    Long.class, lowGroup, highGroup)).isEqualTo(2L);
        } finally {
            releaseHighBlocker.countDown();
            SecurityContextHolder.clearContext();
        }
    }

    private static String login(String id) { return id + "L"; }

    private void authenticate(String id, String... permissions) {
        List<String> granted = permissions.length == 0 ? List.of("MEMO_RPT_READ", "MEMO_RPT_INSTRUCT", "FILE_READ") : List.of(permissions);
        var principal = CustomUserDetails.builder().userId(login(id)).esntlId(id).enabled(true)
                .lockAt("N").groups(List.of()).permissions(granted).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private long upload() throws java.io.IOException {
        authenticate(sender);
        long group = files.uploadFiles(List.of(new MockMultipartFile("files", "fixture.txt", "text/plain",
                "durable fixture".getBytes(java.nio.charset.StandardCharsets.UTF_8))));
        attachmentGroups.add(group);
        details.findByFileMaster(masters.findById(group).orElseThrow()).forEach(detail -> deletedFileIds.add(detail.getId().toString()));
        return group;
    }

    private long attachedMemo(long group) {
        authenticate(sender);
        MemoReportDto value = memo(active);
        value.setAtchFileSn(group);
        return memoReportService.createMemoReport(sender, value);
    }

    private void mutate(long group, String mutation) {
        if (mutation.equals("delete") || mutation.equals("reuse")) {
            deletedFileIds.add(details.findByFileMasterAtchFileSnAndAtchFileSeq(group, 1).orElseThrow().getId().toString());
            // 개별 삭제 API 는 개인 귀속 첨부를 지우지 않는다(ADR-0048). 토큰은 묶음이 어떤 경로로 바뀌든 거부해야 하므로
            // FileService#deleteFile 과 같은 부모 잠금을 쥐고 묶음을 바꾼다.
            new org.springframework.transaction.support.TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                masters.findByIdForUpdate(group).orElseThrow();
                details.delete(details.findByFileMasterAtchFileSnAndAtchFileSeq(group, 1).orElseThrow());
            });
        }
        if (mutation.equals("append") || mutation.equals("reuse")) {
            try {
                files.updateFiles(group, List.of(new MockMultipartFile("files", "fixture.txt", "text/plain",
                        "durable fixture".getBytes(java.nio.charset.StandardCharsets.UTF_8))));
                details.findByFileMaster(masters.findById(group).orElseThrow()).forEach(detail -> deletedFileIds.add(detail.getId().toString()));
            } catch (java.io.IOException failure) { throw new java.io.UncheckedIOException(failure); }
        }
    }

    private Map<String, Object> reportRow(long id) {
        return jdbc.queryForMap("SELECT * FROM tb_memo_rpt_info WHERE memo_rpt_sn=?", id);
    }

    private long fileCount(long group) {
        return jdbc.queryForObject("SELECT count(*) FROM tb_file_detail WHERE atch_file_sn=?", Long.class, group);
    }

    private List<Long> effectCounts() {
        long notifications = notificationModule ? jdbc.queryForObject(
                "SELECT count(*) FROM tb_user_noti WHERE rcvr_id IN (?, ?, ?, ?, ?)",
                Long.class, sender, active, waiting, disabled, missing) : 0;
        long intents = jdbc.queryForObject(VendorTestSql.sql(jdbc, "SELECT count(*) FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY' "
                + "AND job_cn::jsonb->>'receiver' IN (?, ?, ?, ?, ?)"), Long.class, sender, active, waiting, disabled, missing);
        long fileJobs = deletedFileIds.stream().mapToLong(fileId -> jdbc.queryForObject(
                "SELECT count(*) FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no=?", Long.class, fileId)).sum();
        return List.of(notifications, intents, fileJobs);
    }

    private void assertStaleWithoutSideEffects(long id, String token) {
        Map<String, Object> before = reportRow(id);
        List<Long> effects = effectCounts();
        long events = applicationEvents.stream(NotificationRequestedEvent.class).count();
        assertThatThrownBy(() -> memoReportService.updateDrctMatter(id, "stale instruction", token))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(reportRow(id)).isEqualTo(before);
        assertThat(effectCounts()).isEqualTo(effects);
        assertThat(applicationEvents.stream(NotificationRequestedEvent.class).count()).isEqualTo(events);
    }

    private static void await(CountDownLatch latch) {
        try { assertThat(latch.await(25, TimeUnit.SECONDS)).isTrue(); }
        catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }

    private static void awaitReady(CountDownLatch ready, Future<?> worker) throws Exception {
        boolean observed = ready.await(15, TimeUnit.SECONDS);
        if (!observed && worker.isDone()) worker.get();
        assertThat(observed).as("선행 트랜잭션의 실제 SQL 완료").isTrue();
    }

    private void waitForBlockingPid(String application, int blockerPid, String table, Future<?> worker) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        boolean waiting;
        do {
            waiting = VendorTestSql.waitsOn(jdbc, application, blockerPid, table);
            if (!waiting && worker.isDone()) worker.get();
            if (!waiting) Thread.sleep(20);
        } while (!waiting && System.nanoTime() < deadline);
        assertThat(waiting).as("해당 선행 트랜잭션 PID가 %s 행 잠금을 막는다", table).isTrue();
    }

    private MemoReportDto memo(String receiver) {
        return MemoReportDto.builder().rptTtl(fixtureId).rptCn("original").rptrId(receiver).version(0).build();
    }

    private void waitForDatabaseLock(String application, int expected) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        int waiting;
        do {
            waiting = VendorTestSql.waitingSessions(jdbc, application);
            if (waiting < expected) Thread.sleep(20);
        } while (waiting < expected && System.nanoTime() < deadline);
        assertThat(waiting).as("실제 PostgreSQL 행 잠금 대기").isEqualTo(expected);
    }

    private String unavailable(String state) {
        return switch (state) {
            case "A" -> waiting;
            case "D" -> disabled;
            default -> missing;
        };
    }
}
