package nuri.api.schema;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import nuri.business.domain.file.FileDetail;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.business.service.file.FileDeletionWorkHandler;
import nuri.business.service.file.FileService;
import nuri.business.service.file.LocalFileDeletionReceiptCleaner;
import nuri.business.service.file.LocalFileStorageService;
import nuri.business.service.file.S3FileDeletionReceiptCleaner;
import nuri.business.service.system.job.DurableJobRetentionScheduler;
import nuri.business.service.system.job.DurableWorkDispatcher;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Actual storage plus PostgreSQL prove that row removal and its intent share a commit boundary. */
@Tag("schema-validation")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class FileDeletionDurabilityIntegrationTest {
    @TempDir static Path storageRoot;
    @DynamicPropertySource
    static void storage(DynamicPropertyRegistry properties) {
        properties.add("file.upload.path", () -> storageRoot.toString());
    }
    @Autowired private FileService files;
    @Autowired private nuri.business.service.file.AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    @Autowired private nuri.business.domain.file.FileMasterRepository masters;
    @Autowired private FileDetailRepository details;
    @Autowired private nuri.business.service.file.FileAccessPolicy accessPolicy;
    @Autowired private nuri.foundation.core.job.DurableWorkPort durableWork;
    @Autowired private tools.jackson.databind.ObjectMapper objectMapper;
    @Autowired private DurableJobRepository jobs;
    @Autowired private FileDeletionWorkHandler handler;
    @Autowired private LocalFileStorageService localStorage;
    @Autowired private LocalFileDeletionReceiptCleaner receiptCleaner;
    @Autowired private DistributedSchedulerLock schedulerLock;
    @Autowired private PlatformTransactionManager manager;
    @Autowired private JdbcTemplate jdbc;
    private String actor;
    private Long master;
    private FileDetail detail;
    private Path physical;
    private UUID committedAliasId;
    private Path committedAliasAnchor;

    @BeforeEach
    void uploadActualFixture() throws Exception {
        actor = "FD" + UUID.randomUUID().toString().substring(0, 8);
        // 업로드의 저장 한도 판정이 업로더의 사용자 행을 잠근다 — 행이 없는 주체의 업로드는 거부된다(ADR-0064).
        jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd) "
                + "VALUES(?,?,'file deletion fixture','!authentication-disabled!','P','N',to_char(CURRENT_DATE,'YYYYMMDD'))"), actor, actor);
        var principal = CustomUserDetails.builder().userId(actor).esntlId(actor).enabled(true).lockAt("N")
                .groups(List.of()).permissions(List.of()).authorizationVersion("file-fixture").build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
        master = files.uploadFiles(List.of(new MockMultipartFile("files", "fixture.txt", "text/plain", "durable fixture".getBytes(java.nio.charset.StandardCharsets.UTF_8))));
        detail = details.findByFileMasterAtchFileSnAndAtchFileSeq(master, 1).orElseThrow();
        physical = storageRoot.resolve(detail.getFileStrgPath()).resolve(detail.getStrgFileNm());
        assertThat(physical).hasContent("durable fixture");
    }

    @AfterEach
    void cleanupOwnFixtures() throws Exception {
        VendorTestSql.dropFailingTrigger(jdbc, "tr_test_file_intent_failure", "tb_sys_job");
        SecurityContextHolder.clearContext();
        if (detail != null) jdbc.update("DELETE FROM tb_sys_job WHERE job_mng_no=?", detail.getId().toString());
        if (committedAliasId != null) jdbc.update("DELETE FROM tb_sys_job WHERE job_mng_no=?", committedAliasId.toString());
        if (committedAliasAnchor != null) {
            assertThat(committedAliasAnchor.normalize().startsWith(storageRoot.resolve(".deletions"))).isTrue();
            Files.deleteIfExists(committedAliasAnchor);
        }
        if (master != null) {
            jdbc.update("DELETE FROM tb_file_detail WHERE atch_file_sn=?", master);
            jdbc.update("DELETE FROM tb_file_master WHERE atch_file_sn=?", master);
        }
        if (actor != null) jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", actor);
    }

    @Test
    void concurrentGeneralAndBoardAppendsWaitOnTheSameMasterBeforeAllocatingSequences() throws Exception {
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        var applied = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        var firstPid = new java.util.concurrent.atomic.AtomicInteger();
        String application = "file-append-contender-" + master;
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> {
                SecurityContextHolder.getContext().setAuthentication(authentication);
                try {
                    new TransactionTemplate(manager).executeWithoutResult(status -> {
                        firstPid.set(VendorTestSql.sessionId(jdbc));
                        appendText("first.txt", "first append", false);
                        details.flush();
                        applied.countDown();
                        try {
                            assertThat(release.await(20, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
                        } catch (InterruptedException interrupted) {
                            Thread.currentThread().interrupt();
                            throw new IllegalStateException(interrupted);
                        }
                    });
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            java.util.concurrent.Future<?> second;
            try {
                boolean ready = applied.await(15, java.util.concurrent.TimeUnit.SECONDS);
                if (!ready && first.isDone()) first.get();
                assertThat(ready).as("first append is flushed while its transaction still holds the parent lock").isTrue();
                second = executor.submit(() -> {
                    SecurityContextHolder.getContext().setAuthentication(authentication);
                    try {
                        new TransactionTemplate(manager).executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, application);
                            appendText("second.txt", "second append", true);
                        });
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });
                long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(15);
                boolean waiting;
                do {
                    waiting = VendorTestSql.waitsOn(jdbc, application, firstPid.get(), "tb_file_master");
                    if (!waiting && second.isDone()) second.get();
                    if (!waiting) Thread.sleep(20);
                } while (!waiting && System.nanoTime() < deadline);
                assertThat(waiting).as("second append waits on the master, before reading the previous maximum").isTrue();
            } finally {
                release.countDown();
            }
            first.get(15, java.util.concurrent.TimeUnit.SECONDS);
            second.get(15, java.util.concurrent.TimeUnit.SECONDS);
        }
        assertThat(jdbc.queryForList("SELECT atch_file_seq FROM tb_file_detail WHERE atch_file_sn=? ORDER BY atch_file_seq",
                Integer.class, master)).containsExactly(1, 2, 3);
        for (int sequence = 2; sequence <= 3; sequence++) {
            FileDetail stored = details.findByFileMasterAtchFileSnAndAtchFileSeq(master, sequence).orElseThrow();
            assertThat(storageRoot.resolve(stored.getFileStrgPath()).resolve(stored.getStrgFileNm()))
                    .hasContent(sequence == 2 ? "first append" : "second append");
        }
    }

    private void appendText(String name, String content, boolean board) {
        try {
            var batch = List.of(new MockMultipartFile("files", name, "text/plain", content.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
            if (board) files.updateBoardFiles(master, new java.util.ArrayList<>(batch));
            else files.updateFiles(master, new java.util.ArrayList<>(batch));
        } catch (java.io.IOException failure) {
            throw new java.io.UncheckedIOException(failure);
        }
    }

    @Test
    void concurrentDeletesWaitOnMasterThenRereadDetailWithoutDuplicateDurableIntent() throws Exception {
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        var applied = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        var firstPid = new java.util.concurrent.atomic.AtomicInteger();
        String application = "file-delete-contender-" + master;
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> {
                SecurityContextHolder.getContext().setAuthentication(authentication);
                try {
                    new TransactionTemplate(manager).executeWithoutResult(status -> {
                        firstPid.set(VendorTestSql.sessionId(jdbc));
                        deleteFixture();
                        details.flush();
                        applied.countDown();
                        try {
                            assertThat(release.await(25, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
                        } catch (InterruptedException interrupted) {
                            Thread.currentThread().interrupt();
                            throw new IllegalStateException(interrupted);
                        }
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            java.util.concurrent.Future<BusinessException> second;
            try {
                boolean ready = applied.await(15, java.util.concurrent.TimeUnit.SECONDS);
                if (!ready && first.isDone()) first.get();
                assertThat(ready).isTrue();
                second = executor.submit(() -> {
                    SecurityContextHolder.getContext().setAuthentication(authentication);
                    try {
                        new TransactionTemplate(manager).executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, application);
                            deleteFixture();
                        });
                        return null;
                    } catch (BusinessException rejected) { return rejected; }
                    finally { SecurityContextHolder.clearContext(); }
                });
                long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(15);
                boolean waiting;
                do {
                    waiting = VendorTestSql.waitsOn(jdbc, application, firstPid.get(), "tb_file_master");
                    if (!waiting && second.isDone()) second.get();
                    if (!waiting) Thread.sleep(20);
                } while (!waiting && System.nanoTime() < deadline);
                assertThat(waiting).as("delete must wait before reading the detail that the first transaction removed").isTrue();
            } finally { release.countDown(); }
            first.get(20, java.util.concurrent.TimeUnit.SECONDS);
            assertThat(second.get(20, java.util.concurrent.TimeUnit.SECONDS))
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        assertThat(details.findById(detail.getId())).isEmpty();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no=?",
                Long.class, detail.getId().toString())).isEqualTo(1);
        assertThat(physical).hasContent("durable fixture");
        assertThat(intentAnchor(detail.getId())).exists();
    }

    @Test
    void standaloneConcurrentDeletesSerializeOnMasterAndReleaseLosingAnchor() throws Exception {
        var anchorsBefore = snapshotAnchors();
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        var masterLocked = new java.util.concurrent.CountDownLatch(1);
        var releaseMaster = new java.util.concurrent.CountDownLatch(1);
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(3)) {
            var lockHolder = executor.submit(() -> {
                new TransactionTemplate(manager).executeWithoutResult(status -> {
                    jdbc.queryForObject("SELECT atch_file_sn FROM tb_file_master WHERE atch_file_sn=? FOR UPDATE",
                            Long.class, master);
                    masterLocked.countDown();
                    try {
                        assertThat(releaseMaster.await(20, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        throw new IllegalStateException(interrupted);
                    }
                });
            });
            assertThat(masterLocked.await(10, java.util.concurrent.TimeUnit.SECONDS)).isTrue();

            java.util.concurrent.Callable<Exception> task = () -> {
                SecurityContextHolder.getContext().setAuthentication(authentication);
                try {
                    deleteFixture();
                    return null;
                } catch (Exception failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            };
            var first = executor.submit(task);
            var second = executor.submit(task);

            java.util.Set<Path> twoNewAnchors = java.util.Set.of();
            long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(15);
            try {
                while (System.nanoTime() < deadline) {
                    java.util.Set<Path> added = new java.util.HashSet<>(snapshotAnchors());
                    added.removeAll(anchorsBefore);
                    if (added.size() == 2) {
                        twoNewAnchors = java.util.Set.copyOf(added);
                        break;
                    }
                    if (first.isDone() || second.isDone()) {
                        break;
                    }
                    Thread.sleep(20);
                }
                assertThat(twoNewAnchors)
                        .as("both concurrent standalone deletes must finish Phase 2 capture before master lock releases")
                        .hasSize(2);
            } finally {
                releaseMaster.countDown();
            }

            lockHolder.get(20, java.util.concurrent.TimeUnit.SECONDS);
            var failures = java.util.stream.Stream.of(
                    first.get(20, java.util.concurrent.TimeUnit.SECONDS),
                    second.get(20, java.util.concurrent.TimeUnit.SECONDS))
                    .filter(java.util.Objects::nonNull)
                    .toList();
            assertThat(failures).hasSize(1);
            assertThat(failures.getFirst())
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

            Path winningAnchor = intentAnchor(detail.getId());
            assertThat(twoNewAnchors).contains(winningAnchor);
            Path losingAnchor = twoNewAnchors.stream()
                    .filter(anchor -> !anchor.equals(winningAnchor))
                    .findFirst()
                    .orElseThrow();
            assertThat(losingAnchor).doesNotExist();
            assertThat(winningAnchor).exists();
            assertThat(snapshotAnchors()).containsExactlyInAnyOrderElementsOf(
                    java.util.stream.Stream.concat(anchorsBefore.stream(), java.util.stream.Stream.of(winningAnchor))
                            .distinct()
                            .toList());
        }
        assertThat(details.findById(detail.getId())).isEmpty();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no=?",
                Long.class, detail.getId().toString())).isEqualTo(1);
        assertThat(physical).hasContent("durable fixture");
    }

    @Test
    void rollbackPreservesMetadataAndFileAndDiscardsIntentPreparation() {
        Path rolledBackAnchor = new TransactionTemplate(manager).execute(status -> {
            deleteFixture();
            assertThat(jobs.findByJobMngNo(detail.getId().toString())).isPresent();
            Path preparation = intentAnchor(detail.getId());
            assertThat(preparation).exists();
            status.setRollbackOnly();
            return preparation;
        });
        assertThat(details.findById(detail.getId())).isPresent();
        assertThat(jobs.findByJobMngNo(detail.getId().toString())).isEmpty();
        assertThat(physical).hasContent("durable fixture");
        assertThat(rolledBackAnchor).doesNotExist();
    }

    @Test
    void rollbackRemovesOnlyItsPreparationAndKeepsCommittedCaptureOfSameFile() throws Exception {
        // An existing storage object may be referenced by more than one metadata row.
        // Both deletion captures must own different anchors even for the same physical object.
        var alias = details.saveAndFlush(FileDetail.builder()
                .fileMaster(detail.getFileMaster()).atchFileSeq(2)
                .fileStrgPath(detail.getFileStrgPath()).strgFileNm(detail.getStrgFileNm())
                .orgnlFileNm(detail.getOrgnlFileNm()).fileEstn(detail.getFileEstn()).fileSz(detail.getFileSz())
                .build());
        committedAliasId = alias.getId();
        files.deleteFile(master, 2);
        assertThat(details.findById(committedAliasId)).isEmpty();
        var committedWork = jobs.findByJobMngNo(committedAliasId.toString()).orElseThrow().work();
        committedAliasAnchor = intentAnchor(committedAliasId);
        assertThat(committedAliasAnchor).exists();
        assertThat(Files.isSameFile(committedAliasAnchor, physical)).isTrue();

        Path rolledBackAnchor = new TransactionTemplate(manager).execute(status -> {
            deleteFixture();
            Path preparation = intentAnchor(detail.getId());
            assertThat(preparation).exists().isNotEqualTo(committedAliasAnchor);
            status.setRollbackOnly();
            return preparation;
        });

        assertThat(rolledBackAnchor).doesNotExist();
        assertThat(committedAliasAnchor).exists();
        assertThat(Files.isSameFile(committedAliasAnchor, physical)).isTrue();
        assertThat(physical).hasContent("durable fixture");
        assertThat(details.findById(detail.getId())).isPresent();
        assertThat(jobs.findByJobMngNo(detail.getId().toString())).isEmpty();
        assertThat(jobs.findByJobMngNo(committedAliasId.toString()).orElseThrow().work()).isEqualTo(committedWork);
        // Delivery also refuses to remove a captured object while the surviving row references it.
        assertThatThrownBy(() -> handler.execute(committedWork))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThat(committedAliasAnchor).exists();
        assertThat(physical).exists();
    }

    @Test
    void intentInsertFailureRollsBackTheActualMetadataDelete() throws Exception {
        // Failure is injected at the physical intent INSERT, not in a mock repository.
        java.util.Set<Path> anchorsBefore = snapshotAnchors();
        VendorTestSql.failingTrigger(jdbc, "tr_test_file_intent_failure", "BEFORE INSERT", "tb_sys_job",
                "NEW.job_se_nm = 'FILE_DELETE'", "fixture intent write failure");
        assertThatThrownBy(this::deleteFixture).isInstanceOf(RuntimeException.class);
        assertThat(details.findById(detail.getId())).isPresent();
        assertThat(jobs.findByJobMngNo(detail.getId().toString())).isEmpty();
        assertThat(physical).hasContent("durable fixture");
        assertThat(snapshotAnchors()).isEqualTo(anchorsBefore);
    }

    @Test
    void retentionSchedulerPurgesConfirmedReceiptsAndAdvancesPastRetainedRowsInPostgres() throws Exception {
        Path quarantine = storageRoot.resolve(".deletions");
        UUID cleanableId = detail.getId();
        UUID quarantinedOlderId = UUID.randomUUID();
        UUID mismatchedIdentityId = UUID.randomUUID();
        UUID recentSucceededId = UUID.randomUUID();
        UUID oldFailedId = UUID.randomUUID();
        UUID pendingId = UUID.randomUUID();
        UUID oldNotificationId = UUID.randomUUID();
        UUID orphanAnchorId = UUID.randomUUID();
        UUID orphanDoneId = UUID.randomUUID();
        UUID orphanDoneTmpId = UUID.randomUUID();
        UUID orphanLockId = UUID.randomUUID();
        UUID trackedDoneTmpId = UUID.randomUUID();
        List<UUID> backlogIds = new java.util.ArrayList<>();

        // Execute real durable delete for cleanableId -> creates .done and .lock with real identity.
        deleteFixture();
        var dispatcher = new DurableWorkDispatcher(jobs, List.of(handler), manager, false);
        assertThat(dispatcher.dispatchOne()).isTrue();
        Path cleanableDone = quarantine.resolve(cleanableId + ".done");
        Path cleanableLock = quarantine.resolve(cleanableId + ".lock");
        assertThat(cleanableDone).exists();
        assertThat(cleanableLock).exists();

        try {
            var oldestTime = java.sql.Timestamp.valueOf(ServiceTime.now().minusDays(45));
            var oldTime = java.sql.Timestamp.valueOf(ServiceTime.now().minusDays(40));
            var recentTime = java.sql.Timestamp.valueOf(ServiceTime.now().minusDays(5));
            var futureDue = java.sql.Timestamp.valueOf(ServiceTime.now().plusHours(1));
            jdbc.update("UPDATE tb_sys_job SET job_cmptn_dt=? WHERE job_mng_no=?", oldTime, cleanableId.toString());

            // Older SUCCEEDED FILE_DELETE with .object quarantine must be retained on both disk and DB without starving later rows.
            String qIdentity = UUID.randomUUID() + ":" + "a".repeat(64);
            insertSyntheticJob(quarantinedOlderId, "FILE_DELETE", "SUCCEEDED", oldestTime, oldestTime, qIdentity);
            Path quarantinedDone = Files.writeString(quarantine.resolve(quarantinedOlderId + ".done"), qIdentity);
            Path quarantinedObject = Files.writeString(quarantine.resolve(quarantinedOlderId + ".object"), "keep");

            // Mismatched .done identity must preserve both receipt and DB row.
            String badIdentity = UUID.randomUUID() + ":" + "b".repeat(64);
            insertSyntheticJob(mismatchedIdentityId, "FILE_DELETE", "SUCCEEDED", oldTime, oldTime, badIdentity);
            Path mismatchedDone = Files.writeString(quarantine.resolve(mismatchedIdentityId + ".done"), "other:hash");

            insertSyntheticJob(recentSucceededId, "FILE_DELETE", "SUCCEEDED", recentTime, recentTime, qIdentity);
            Path recentDone = Files.writeString(quarantine.resolve(recentSucceededId + ".done"), qIdentity);

            insertSyntheticJob(oldFailedId, "FILE_DELETE", "FAILED", oldTime, oldTime, qIdentity);
            Path failedDone = Files.writeString(quarantine.resolve(oldFailedId + ".done"), qIdentity);

            insertSyntheticJob(pendingId, "FILE_DELETE", "PENDING", futureDue, null, qIdentity);
            Path pendingLock = Files.writeString(quarantine.resolve(pendingId + ".lock"), "");

            // Old non-FILE_DELETE SUCCEEDED row should be deleted cleanly.
            insertSyntheticJob(oldNotificationId, "NOTIFICATION_DELIVERY", "SUCCEEDED", oldTime, oldTime, null);

            // Backlog > 100 rows spanning multiple keyset batches in one run.
            for (int i = 0; i < 105; i++) {
                UUID id = UUID.randomUUID();
                backlogIds.add(id);
                String idStr = UUID.randomUUID() + ":" + "f".repeat(64);
                insertSyntheticJob(id, "FILE_DELETE", "SUCCEEDED", oldTime, oldTime, idStr);
                Files.writeString(quarantine.resolve(id + ".done"), idStr);
                Files.writeString(quarantine.resolve(id + ".lock"), "");
            }

            java.nio.file.attribute.FileTime expiredMtime =
                    java.nio.file.attribute.FileTime.from(ServiceTime.toInstant(ServiceTime.now().minusDays(40)));
            Path expiredAnchor = Files.writeString(quarantine.resolve(orphanAnchorId + ".anchor"), "anchor");
            Files.setLastModifiedTime(expiredAnchor, expiredMtime);
            Path expiredOrphanDone = Files.writeString(quarantine.resolve(orphanDoneId + ".done"), "orphan-done");
            Files.setLastModifiedTime(expiredOrphanDone, expiredMtime);
            Path expiredOrphanDoneTmp = Files.writeString(quarantine.resolve(orphanDoneTmpId + ".done.tmp"), "tmp");
            Files.setLastModifiedTime(expiredOrphanDoneTmp, expiredMtime);
            Path expiredOrphanLock = Files.writeString(quarantine.resolve(orphanLockId + ".lock"), "");
            Files.setLastModifiedTime(expiredOrphanLock, expiredMtime);
            insertSyntheticJob(trackedDoneTmpId, "FILE_DELETE", "FAILED", oldTime, null,
                    UUID.randomUUID() + ":" + "c".repeat(64));
            Path trackedDoneTmp = Files.writeString(quarantine.resolve(trackedDoneTmpId + ".done.tmp"), "tracked");
            Files.setLastModifiedTime(trackedDoneTmp, expiredMtime);

            var scheduler = new DurableJobRetentionScheduler(
                    jobs, manager, 30, schedulerLock, List.of(receiptCleaner));
            int deleted = scheduler.purgeSucceededJobs();

            // 1 (cleanableId) + 1 (oldNotificationId) + 105 (backlog) = 107 deleted
            assertThat(deleted).isEqualTo(107);
            assertThat(cleanableDone).doesNotExist();
            assertThat(cleanableLock).doesNotExist();
            assertThat(jobs.findByJobMngNo(cleanableId.toString())).isEmpty();
            assertThat(jobs.findByJobMngNo(oldNotificationId.toString())).isEmpty();
            for (UUID id : backlogIds) {
                assertThat(quarantine.resolve(id + ".done")).doesNotExist();
                assertThat(quarantine.resolve(id + ".lock")).doesNotExist();
                assertThat(jobs.findByJobMngNo(id.toString())).isEmpty();
            }

            // Expired orphans without DB references (.done/.done.tmp/.lock) were purged; .anchor and DB-tracked files remain intact.
            assertThat(expiredOrphanDone).doesNotExist();
            assertThat(expiredOrphanDoneTmp).doesNotExist();
            assertThat(expiredOrphanLock).doesNotExist();
            assertThat(expiredAnchor).exists();
            assertThat(trackedDoneTmp).exists();

            // Retained rows and files remain intact on both disk and PostgreSQL.
            assertThat(quarantinedDone).exists();
            assertThat(quarantinedObject).exists();
            assertThat(jobs.findByJobMngNo(quarantinedOlderId.toString())).isPresent();
            assertThat(mismatchedDone).exists();
            assertThat(jobs.findByJobMngNo(mismatchedIdentityId.toString())).isPresent();
            assertThat(recentDone).exists();
            assertThat(jobs.findByJobMngNo(recentSucceededId.toString())).isPresent();
            assertThat(failedDone).exists();
            assertThat(jobs.findByJobMngNo(oldFailedId.toString())).isPresent();
            assertThat(pendingLock).exists();
            assertThat(jobs.findByJobMngNo(pendingId.toString())).isPresent();

            // S3 cleaner under local->S3 migration keeps historical local-originated FILE_DELETE rows in PG.
            var s3Cleaner = new S3FileDeletionReceiptCleaner(tools.jackson.databind.json.JsonMapper.builder().build());
            var s3Scheduler = new DurableJobRetentionScheduler(
                    jobs, manager, 30, schedulerLock, List.of(s3Cleaner));
            assertThat(s3Scheduler.purgeSucceededJobs()).isZero();
            assertThat(jobs.findByJobMngNo(quarantinedOlderId.toString())).isPresent();
            assertThat(jobs.findByJobMngNo(mismatchedIdentityId.toString())).isPresent();
            assertThat(quarantinedDone).exists();
            assertThat(mismatchedDone).exists();
        } finally {
            List<UUID> cleanupIds = new java.util.ArrayList<>(List.of(
                    quarantinedOlderId, mismatchedIdentityId, recentSucceededId,
                    oldFailedId, pendingId, oldNotificationId, trackedDoneTmpId));
            cleanupIds.addAll(backlogIds);
            for (UUID id : cleanupIds) {
                jdbc.update("DELETE FROM tb_sys_job WHERE job_mng_no=?", id.toString());
                Files.deleteIfExists(quarantine.resolve(id + ".done"));
                Files.deleteIfExists(quarantine.resolve(id + ".lock"));
                Files.deleteIfExists(quarantine.resolve(id + ".object"));
                Files.deleteIfExists(quarantine.resolve(id + ".done.tmp"));
            }
            Files.deleteIfExists(quarantine.resolve(orphanAnchorId + ".anchor"));
            Files.deleteIfExists(quarantine.resolve(orphanDoneId + ".done"));
            Files.deleteIfExists(quarantine.resolve(orphanDoneTmpId + ".done.tmp"));
            Files.deleteIfExists(quarantine.resolve(orphanLockId + ".lock"));
        }
    }

    private void insertSyntheticJob(
            UUID key, String type, String status, java.sql.Timestamp dueAt, java.sql.Timestamp completedAt, String identity) {
        String payload = identity == null
                ? "{}"
                : "{\"filename\":\"f.txt\",\"targetPath\":\"general/1\",\"identity\":\"" + identity + "\"}";
        VendorTestSql.insertKey(jdbc, "INSERT INTO tb_sys_job "
                        + "(job_sn, job_mng_no, job_se_nm, job_cn, prcs_stts_nm, rtry_nmtm, "
                        + "job_prnmnt_dt, job_cmptn_dt, frst_rgtr_id, crt_dt) "
                        + "VALUES (nextval('sq_sys_job'), ?, ?, ?, ?, 0, ?, ?, 'TEST', CURRENT_TIMESTAMP)",
                "job_sn", key.toString(), type, payload, status, dueAt, completedAt);
    }

    private java.util.Set<Path> snapshotAnchors() throws Exception {
        Path quarantine = storageRoot.resolve(".deletions");
        if (!Files.isDirectory(quarantine)) return java.util.Set.of();
        try (var stream = Files.list(quarantine)) {
            return stream.filter(path -> path.getFileName().toString().endsWith(".anchor"))
                    .collect(java.util.stream.Collectors.toSet());
        }
    }

    @Test
    void newWorkerAfterCommitDeletesOriginalAndAcknowledgesTheDurableIntent() {
        deleteFixture();
        assertThat(details.findById(detail.getId())).isEmpty();
        assertThat(jobs.findByJobMngNo(detail.getId().toString())).isPresent();
        assertThat(physical).exists();
        var restarted = new DurableWorkDispatcher(jobs, List.of(handler), manager, false);
        assertThat(restarted.dispatchOne()).isTrue();
        assertThat(physical).doesNotExist();
        assertThat(jobs.findByJobMngNo(detail.getId().toString()).orElseThrow().getPrcsSttsNm()).isEqualTo("SUCCEEDED");
        assertThat(restarted.dispatchOne()).isFalse();
    }

    @Test
    void backupHoldLeavesTheDeletionQueuedWithItsAttemptsUntilTheHoldEnds() throws Exception {
        deleteFixture();
        Path hold = storageRoot.resolve(LocalFileStorageService.DELETION_HOLD_FILE);
        try {
            Files.writeString(hold, java.time.Instant.now().plusSeconds(3600) + "\n");
            var dispatcher = new DurableWorkDispatcher(jobs, List.of(handler), manager, false);
            assertThat(dispatcher.dispatchOne()).isFalse();
            var queued = jobs.findByJobMngNo(detail.getId().toString()).orElseThrow();
            assertThat(queued.getPrcsSttsNm()).isEqualTo("PENDING");
            assertThat(queued.getRtryNmtm()).isZero();
            assertThatThrownBy(() -> handler.execute(queued.work()))
                    .as("a delivery claimed just before the hold does not remove the object")
                    .isInstanceOf(IllegalStateException.class);
            assertThat(physical).exists();

            Files.writeString(hold, java.time.Instant.now().minusSeconds(1) + "\n");
            assertThat(dispatcher.dispatchOne()).isTrue();
            assertThat(physical).doesNotExist();
            assertThat(jobs.findByJobMngNo(detail.getId().toString()).orElseThrow().getPrcsSttsNm()).isEqualTo("SUCCEEDED");
        } finally {
            Files.deleteIfExists(hold);
        }
    }

    @Test
    void replacementAtTheSamePathSurvivesDelayedDelivery() throws Exception {
        deleteFixture();
        Path replacement = physical.resolveSibling("replacement.txt");
        Files.writeString(replacement, "replacement contents");
        Files.move(replacement, physical, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        new DurableWorkDispatcher(jobs, List.of(handler), manager, false).dispatchOne();
        assertThat(physical).hasContent("replacement contents");
        assertThat(jobs.findByJobMngNo(detail.getId().toString()).orElseThrow().getPrcsSttsNm()).isEqualTo("SUCCEEDED");
    }

    @Test
    void standaloneDiscardRunsStorageCaptureOutsideTransactionAndPersistsIntent() {
        List<Boolean> captureTxStates = new java.util.ArrayList<>();
        nuri.foundation.core.storage.FileStorageService observingStorage =
                new nuri.foundation.core.storage.FileStorageService() {
                    @Override public void init() { localStorage.init(); }
                    @Override public String store(org.springframework.web.multipart.MultipartFile file) { return localStorage.store(file); }
                    @Override public String store(org.springframework.web.multipart.MultipartFile file, String targetPath) { return localStorage.store(file, targetPath); }
                    @Override public org.springframework.core.io.Resource loadAsResource(String filename, String targetPath) { return localStorage.loadAsResource(filename, targetPath); }
                    @Override public org.springframework.core.io.Resource loadAsResource(String filename) { return localStorage.loadAsResource(filename); }
                    @Override public boolean exists(String filename, String targetPath) { return localStorage.exists(filename, targetPath); }
                    @Override public void delete(String filename, String targetPath) { localStorage.delete(filename, targetPath); }
                    @Override public void delete(String filename) { localStorage.delete(filename); }
                    @Override public String captureDeletionIdentity(String filename, String targetPath) {
                        captureTxStates.add(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive());
                        return localStorage.captureDeletionIdentity(filename, targetPath);
                    }
                    @Override public void deleteCaptured(UUID intent, String filename, String targetPath, String identity) { localStorage.deleteCaptured(intent, filename, targetPath, identity); }
                    @Override public void releaseDeletionIdentity(String identity) { localStorage.releaseDeletionIdentity(identity); }
                    @Override public boolean deletionsHeld() { return localStorage.deletionsHeld(); }
                    @Override public java.util.stream.Stream<Path> loadAll(String targetPath) { return localStorage.loadAll(targetPath); }
                    @Override public java.util.stream.Stream<Path> loadAll() { return localStorage.loadAll(); }
                    @Override public Path load(String filename) { return localStorage.load(filename); }
                    @Override public void deleteAll() { localStorage.deleteAll(); }
                };
        assertThat(nuri.business.service.file.AttachmentAssignmentPolicy
                .supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)).isTrue();

        FileService observedFiles = new FileService(masters, details, observingStorage, accessPolicy, durableWork, objectMapper, manager);
        var observedPolicy = new nuri.business.service.file.AttachmentAssignmentPolicy(masters, accessPolicy, observedFiles);
        observedPolicy.setTransactionManager(manager);
        assertThat(nuri.business.service.file.AttachmentAssignmentPolicy
                .supportsOutsideTransactionDiscard(observedPolicy)).isTrue();

        boolean discarded = observedPolicy.callWithPreparedDiscard(() -> master, () -> {
            assertThat(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()).isTrue();
            return observedPolicy.releaseIfUnreferenced(master);
        });
        assertThat(discarded).isTrue();
        assertThat(captureTxStates).containsExactly(false);
        assertThat(details.findById(detail.getId())).isEmpty();
        assertThat(jobs.findByJobMngNo(detail.getId().toString())).isPresent();
        assertThat(physical).hasContent("durable fixture");
    }

    private void deleteFixture() {
        try { files.deleteFile(master, 1); }
        catch (java.io.IOException failure) { throw new java.io.UncheckedIOException(failure); }
    }

    private Path intentAnchor(UUID key) {
        String identity = jdbc.queryForObject(VendorTestSql.sql(jdbc, "SELECT job_cn::jsonb->>'identity' FROM tb_sys_job WHERE job_mng_no=?"),
                String.class, key.toString());
        assertThat(identity).matches("[0-9a-f-]{36}:[0-9a-f]{64}");
        return storageRoot.resolve(".deletions").resolve(identity.substring(0, 36) + ".anchor");
    }
}
