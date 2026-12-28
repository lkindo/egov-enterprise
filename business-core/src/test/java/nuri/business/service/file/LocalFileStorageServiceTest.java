package nuri.business.service.file;
import nuri.foundation.core.exception.CommonErrorCode;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.storage.StorageObjectMissingException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.Resource;
import org.springframework.mock.web.MockMultipartFile;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("LocalFileStorageService 테스트")
class LocalFileStorageServiceTest {

    private LocalFileStorageService storageService;

    @TempDir
    Path tempDir;

    @BeforeEach
    void setUp() {
        storageService = new LocalFileStorageService(tempDir.toString());
    }

    @Test
    void backupHoldMarkerHoldsDeletionsUntilItsExpiryAndFailsClosedWhenUnreadable() throws IOException {
        Path hold = tempDir.resolve(LocalFileStorageService.DELETION_HOLD_FILE);
        assertThat(storageService.deletionsHeld()).isFalse();
        Files.writeString(hold, java.time.Instant.now().plusSeconds(600) + "\n");
        assertThat(storageService.deletionsHeld()).isTrue();
        Files.writeString(hold, java.time.Instant.now().minusSeconds(1).toString());
        assertThat(storageService.deletionsHeld()).as("a marker left by a killed backup stops holding at its expiry").isFalse();
        ListAppender<ILoggingEvent> logs = captureStorageLogs();
        try {
            Files.writeString(hold, "tomorrow");
            assertThat(storageService.deletionsHeld()).isTrue();
            Files.delete(hold);
            Files.createDirectory(hold);
            assertThat(storageService.deletionsHeld()).as("an unreadable marker still holds").isTrue();
            // 분배기가 몇 초마다 묻는다 — 1분 안의 반복은 한 번만 적는다.
            assertThat(logs.list).extracting(ILoggingEvent::getFormattedMessage).containsExactly(
                    "Attachment deletions stay held: the backup hold marker is not an ISO-8601 instant."
                            + " Repeats are not logged for one minute.");
        } finally {
            releaseStorageLogs(logs);
        }
    }

    @Test
    void deferredDeletionIsIdempotentAndPreservesLaterReplacement() throws IOException {
        Path file = tempDir.resolve("same.txt");
        Files.writeString(file, "old contents");
        String identity = storageService.captureDeletionIdentity("same.txt", "");
        var intent = java.util.UUID.randomUUID();
        storageService.deleteCaptured(intent, "same.txt", "", identity);
        storageService.deleteCaptured(intent, "same.txt", "", identity);
        assertThat(file).doesNotExist();
        Files.writeString(file, "new contents");
        storageService.deleteCaptured(intent, "same.txt", "", identity);
        assertThat(file).hasContent("new contents");
    }

    @Test
    void replacementBeforeFirstDeliveryCannotBeDeletedEvenWithSameContents() throws IOException {
        Path file = tempDir.resolve("replaced.txt");
        Files.writeString(file, "same bytes");
        String identity = storageService.captureDeletionIdentity("replaced.txt", "");
        Path replacement = tempDir.resolve("new.txt");
        Files.writeString(replacement, "same bytes");
        Files.move(replacement, file, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        storageService.deleteCaptured(java.util.UUID.randomUUID(), "replaced.txt", "", identity);
        assertThat(file).hasContent("same bytes");
    }

    @Test
    void mutationOfCapturedObjectFailsClosedAndKeepsItsContents() throws IOException {
        Path file = tempDir.resolve("modified.txt");
        Files.writeString(file, "initial contents");
        String identity = storageService.captureDeletionIdentity("modified.txt", "");
        Files.writeString(file, "changed contents");
        assertThatThrownBy(() -> storageService.deleteCaptured(java.util.UUID.randomUUID(), "modified.txt", "", identity))
                .isInstanceOf(BusinessException.class);
        assertThat(file).hasContent("changed contents");
        storageService.releaseDeletionIdentity(identity);
        assertThat(file).hasContent("changed contents");
    }

    @Test
    void capturedAbsenceNeverDeletesAnObjectCreatedLater() throws IOException {
        String identity = storageService.captureDeletionIdentity("later.txt", "");
        Files.writeString(tempDir.resolve("later.txt"), "later object");
        storageService.deleteCaptured(java.util.UUID.randomUUID(), "later.txt", "", identity);
        assertThat(tempDir.resolve("later.txt")).hasContent("later object");
    }

    @Test
    void retryAfterQuarantineCrashFinishesCapturedObjectAndPreservesSourceReplacement() throws IOException {
        Path file = tempDir.resolve("crash.txt");
        Files.writeString(file, "captured");
        String identity = storageService.captureDeletionIdentity("crash.txt", "");
        var intent = java.util.UUID.randomUUID();
        Path quarantine = tempDir.resolve(".deletions");
        Files.createDirectories(quarantine);
        Path retained = quarantine.resolve(intent + ".object");
        Files.move(file, retained, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
        Files.writeString(file, "replacement after crash");
        storageService.deleteCaptured(intent, "crash.txt", "", identity);
        assertThat(retained).doesNotExist();
        assertThat(file).hasContent("replacement after crash");
    }

    @Test
    @DisplayName("파일 저장 테스트")
    void store_Success() throws IOException {
        // Given
        MockMultipartFile file = new MockMultipartFile("file", "test.txt", "text/plain", "content".getBytes());

        // When
        String savedName = storageService.store(file, "subdir");

        // Then
        assertThat(savedName).endsWith(".txt");
        assertThat(tempDir.resolve("subdir").resolve(savedName)).exists();
    }

    @Test
    @DisplayName("빈 파일 저장 시 예외 발생")
    void store_EmptyFile_ThrowsException() {
        // Given
        MockMultipartFile file = new MockMultipartFile("file", "test.txt", "text/plain", new byte[0]);

        // When & Then
        assertThatThrownBy(() -> storageService.store(file, "subdir"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("리소스 로드 테스트")
    void loadAsResource_Success() throws IOException {
        // Given
        Path subdir = tempDir.resolve("subdir");
        Files.createDirectories(subdir);
        Path file = subdir.resolve("test.txt");
        Files.write(file, "content".getBytes());

        // When
        Resource resource = storageService.loadAsResource("test.txt", "subdir");

        // Then
        assertThat(resource.exists()).isTrue();
        assertThat(resource.getFilename()).isEqualTo("test.txt");
    }

    @Test
    @DisplayName("존재하지 않는 리소스 로드 시 예외 발생")
    void loadAsResource_NotFound_ThrowsException() {
        // When & Then
        assertThatThrownBy(() -> storageService.loadAsResource("nonexistent.txt", "subdir"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("파일 삭제 테스트")
    void delete_Success() throws IOException {
        // Given
        Path subdir = tempDir.resolve("subdir");
        Files.createDirectories(subdir);
        Path file = subdir.resolve("test.txt");
        Files.write(file, "content".getBytes());

        // When
        storageService.delete("test.txt", "subdir");

        // Then
        assertThat(file).doesNotExist();
    }

    @Test
    @DisplayName("모든 파일 삭제 테스트")
    void deleteAll_Success() throws IOException {
        // Given
        Files.createDirectories(tempDir.resolve("dir1"));
        Files.write(tempDir.resolve("dir1/file1.txt"), "content".getBytes());

        // When
        storageService.deleteAll();

        // Then
        assertThat(tempDir).doesNotExist(); // LocalFileStorageService.deleteAll() deletes rootLocation
    }

    @Test
    @DisplayName("파일 저장 테스트 (경로 없음 오버로딩)")
    void store_Overload_Success() throws IOException {
        MockMultipartFile file = new MockMultipartFile("file", "test2.txt", "text/plain", "content".getBytes());
        String savedName = storageService.store(file);
        assertThat(savedName).endsWith(".txt");
        assertThat(tempDir.resolve(savedName)).exists();
    }

    @Test
    @DisplayName("파일 읽기 오버로딩")
    void loadAsResource_Overload_Success() throws IOException {
        Path file = tempDir.resolve("test2.txt");
        Files.write(file, "content".getBytes());
        Resource resource = storageService.loadAsResource("test2.txt");
        assertThat(resource.exists()).isTrue();
    }

    @Test
    @DisplayName("파일 삭제 오버로딩")
    void delete_Overload_Success() throws IOException {
        Path file = tempDir.resolve("test3.txt");
        Files.write(file, "content".getBytes());
        storageService.delete("test3.txt");
        assertThat(file).doesNotExist();
    }

    @Test
    @DisplayName("초기화 (init) 테스트")
    void init_Success() {
        storageService.init();
        assertThat(tempDir).exists();
    }

    @Test
    @DisplayName("전체 로드 (loadAll) 테스트")
    void loadAll_Success() throws IOException {
        Files.write(tempDir.resolve("load1.txt"), "content".getBytes());
        Files.write(tempDir.resolve("load2.txt"), "content".getBytes());

        java.util.stream.Stream<Path> stream = storageService.loadAll();
        assertThat(stream).hasSize(2);
    }

    @Test
    @DisplayName("경로 기반 전체 로드 (loadAll with path) 테스트")
    void loadAll_WithPath_Success() throws IOException {
        Path subdir = tempDir.resolve("subload");
        Files.createDirectories(subdir);
        Files.write(subdir.resolve("load1.txt"), "content".getBytes());
        
        java.util.stream.Stream<Path> stream = storageService.loadAll("subload");
        assertThat(stream).hasSize(1);
    }

    @Test
    @DisplayName("단일 경로 로드 (load) 테스트")
    void load_Success() {
        Path path = storageService.load("test.txt");
        assertThat(path).isNotNull();
        assertThat(path.toString()).endsWith("test.txt");
    }

    @Test
    @DisplayName("존재하지 않는 폴더 loadAll 예외")
    void loadAll_Exception() {
        // 존재하지 않는 디렉토리 스캔을 시도하면 IOException 발생, BusinessException으로 변환됨
        ListAppender<ILoggingEvent> logs = captureStorageLogs();
        try {
            // 저장 볼륨이 사라지면 점검하는 파일마다 같은 실패가 난다 — 두 번 실패해도 한 번만 적는다.
            for (int attempt = 0; attempt < 2; attempt++) {
                assertThatThrownBy(() -> storageService.loadAll("not_exists"))
                        .isInstanceOf(BusinessException.class)
                        .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INTERNAL_SERVER_ERROR);
            }
            // 응답은 원인을 가린 500 이라, 실패한 종류는 로그에서만 알 수 있다.
            assertThat(logs.list).extracting(ILoggingEvent::getFormattedMessage)
                    .containsExactly("Could not resolve a real path inside the storage root ("
                            + NoSuchFileException.class.getSimpleName() + "). Repeats are not logged for one minute.");
        } finally {
            releaseStorageLogs(logs);
        }
    }

    @Test
    @DisplayName("삭제 식별자 확보 실패는 원인을 로그에 남긴다")
    void captureDeletionIdentity_Failure_LogsCause() throws IOException {
        Files.createDirectory(tempDir.resolve("folder"));
        ListAppender<ILoggingEvent> logs = captureStorageLogs();
        try {
            assertThatThrownBy(() -> storageService.captureDeletionIdentity("folder", ""))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INTERNAL_SERVER_ERROR);
            assertThat(logs.list).extracting(ILoggingEvent::getFormattedMessage)
                    .containsExactly("Failed to capture the deletion identity of a stored file (Not a regular storage object)");
        } finally {
            releaseStorageLogs(logs);
        }
    }

    @Test
    @DisplayName("파일 작업 실패 로그는 예외 종류만 남기고 저장 경로와 파일명을 남기지 않는다")
    void fileSystemFailure_LogsCauseWithoutPath() throws IOException {
        // 비어 있지 않은 폴더는 지워지지 않는다 — 운영체제와 무관하게 경로를 메시지에 담은 NIO 예외가 난다.
        String preparation = UUID.randomUUID().toString();
        Path anchor = Files.createDirectories(tempDir.resolve(".deletions").resolve(preparation + ".anchor"));
        Files.writeString(anchor.resolve("child"), "x");
        ListAppender<ILoggingEvent> logs = captureStorageLogs();
        try {
            assertThatThrownBy(() -> storageService.releaseDeletionIdentity(preparation + ":" + "0".repeat(64)))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INTERNAL_SERVER_ERROR);
            assertThat(logs.list).extracting(ILoggingEvent::getFormattedMessage)
                    .containsExactly("Failed to release a deletion identity anchor (DirectoryNotEmptyException)");
            // 예외 객체를 넘기면 메시지와 스택 추적 머리에 경로가 실린다.
            assertThat(logs.list).allSatisfy(event -> assertThat(event.getThrowableProxy()).isNull());
        } finally {
            releaseStorageLogs(logs);
        }
    }

    @Test
    @DisplayName("운영체제가 준 실패 사유는 남기고 그 예외가 담은 경로는 남기지 않는다")
    void cause_KeepsOperatingSystemReasonWithoutPath() {
        assertThat(LocalFileStorageService.cause(
                new FileSystemException("/data/uploads/a.txt", "/data/uploads/b.txt", "Read-only file system")))
                .isEqualTo("FileSystemException: Read-only file system");
    }

    private static ListAppender<ILoggingEvent> captureStorageLogs() {
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        ((Logger) LoggerFactory.getLogger(LocalFileStorageService.class)).addAppender(appender);
        return appender;
    }

    private static void releaseStorageLogs(ListAppender<ILoggingEvent> appender) {
        ((Logger) LoggerFactory.getLogger(LocalFileStorageService.class)).detachAppender(appender);
    }

    @Test
    @DisplayName("잘못된 경로로 파일 저장 시 IO 예외 발생")
    void store_IOException() {
        MockMultipartFile file = new MockMultipartFile("file", "test.txt", "text/plain", "content".getBytes());
        // null targetPath는 requireNonNull에서 NullPointerException이 나겠지만,
        // 잘못된 경로 (예: null 바이트 포함 등)
        assertThatThrownBy(() -> storageService.store(file, "invalid\0path"))
                .isInstanceOf(Exception.class);
    }

    @Test
    @DisplayName("저장 경로가 루트 밖으로 이탈하면 파일을 쓰기 전에 거부한다")
    void store_PathTraversal_ThrowsException() {
        Path storageRoot = tempDir.resolve("storage-root");
        LocalFileStorageService scopedStorage = new LocalFileStorageService(storageRoot.toString());
        MockMultipartFile file = new MockMultipartFile(
                "file", "report.txt", "text/plain", "content".getBytes());

        assertThatThrownBy(() -> scopedStorage.store(file, "../escaped"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        assertThat(tempDir.resolve("escaped")).doesNotExist();
    }

    @Test
    @DisplayName("복사 도중 I/O 오류가 나면 생성된 부분 파일을 제거한다")
    void store_CopyFailure_RemovesPartialFile() throws IOException {
        Path storageRoot = tempDir.resolve("storage-root");
        LocalFileStorageService scopedStorage = new LocalFileStorageService(storageRoot.toString());
        MockMultipartFile failingFile = new MockMultipartFile(
                "file", "report.txt", "text/plain", "non-empty".getBytes()) {
            @Override
            public InputStream getInputStream() {
                return new InputStream() {
                    private final byte[] bytes = "partial-content".getBytes();
                    private int index;

                    @Override
                    public int read() throws IOException {
                        if (index >= 4) {
                            throw new IOException("simulated copy failure");
                        }
                        return bytes[index++];
                    }
                };
            }
        };

        assertThatThrownBy(() -> scopedStorage.store(failingFile, "documents"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INTERNAL_SERVER_ERROR);

        try (java.util.stream.Stream<Path> files = Files.walk(storageRoot)) {
            assertThat(files.filter(Files::isRegularFile)).isEmpty();
        }
    }

    @Test
    @DisplayName("조회 경로가 루트 밖으로 이탈하면 외부 파일을 노출하지 않는다")
    void loadAsResource_PathTraversal_ThrowsException() throws IOException {
        Path storageRoot = tempDir.resolve("storage-root");
        Files.createDirectories(storageRoot);
        Files.writeString(tempDir.resolve("secret.txt"), "secret");
        LocalFileStorageService scopedStorage = new LocalFileStorageService(storageRoot.toString());

        assertThatThrownBy(() -> scopedStorage.loadAsResource("secret.txt", ".."))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("삭제 경로가 루트 밖으로 이탈하면 외부 파일을 지우지 않는다")
    void delete_PathTraversal_DoesNotDeleteExternalFile() throws IOException {
        Path storageRoot = tempDir.resolve("storage-root");
        Files.createDirectories(storageRoot);
        Path externalFile = Files.writeString(tempDir.resolve("keep.txt"), "keep");
        LocalFileStorageService scopedStorage = new LocalFileStorageService(storageRoot.toString());

        assertThatThrownBy(() -> scopedStorage.delete("keep.txt", ".."))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        assertThat(externalFile).exists();
    }

    @Test
    @DisplayName("디렉터리는 다운로드 가능한 파일 리소스로 반환하지 않는다")
    void loadAsResource_Directory_ThrowsNotFound() throws IOException {
        Files.createDirectories(tempDir.resolve("folder"));

        assertThatThrownBy(() -> storageService.loadAsResource("folder"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("load와 loadAll도 저장소 루트 경계를 벗어나지 못한다")
    void pathReturningApis_RejectTraversal() {
        assertThatThrownBy(() -> storageService.load("../outside.txt"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> storageService.loadAll(".."))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("실물이 없으면 일반 404 와 구분되는 드리프트 예외로 던지고 복구 대상을 담는다")
    void loadAsResource_Missing_CarriesRecoveryTarget() {
        /*
         * 사용자에게 보이는 응답은 다른 404 와 똑같아야 한다(존재 여부 누출 방지).
         * 달라야 하는 것은 서버가 남기는 기록이다 — 어느 파일을 복구해야 하는지 특정할 수 없으면
         * "어딘가 깨졌다" 만 알고 조치는 못 한다.
         */
        assertThatThrownBy(() -> storageService.loadAsResource("gone.png", "general/2026"))
                .isInstanceOf(StorageObjectMissingException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND)
                .hasFieldOrPropertyWithValue("storagePath", "general/2026")
                .hasFieldOrPropertyWithValue("storedFileName", "gone.png");
    }

    @Test
    @DisplayName("exists 는 실물 유무를 그대로 답한다")
    void exists_ReportsPresence() throws IOException {
        Files.createDirectories(tempDir.resolve("general"));
        Files.writeString(tempDir.resolve("general").resolve("here.txt"), "x");

        assertThat(storageService.exists("here.txt", "general")).isTrue();
        assertThat(storageService.exists("gone.txt", "general")).isFalse();
    }

    @Test
    @DisplayName("exists 는 어떤 입력에도 예외를 던지지 않는다")
    void exists_NeverThrows() {
        /*
         * 정합성 점검은 전체 레코드를 훑는다. 병든 레코드 하나에서 예외가 나면 점검이 거기서 죽고
         * 전체 규모를 영영 알 수 없다 — 알아야 할 때 못 알게 되는 것이 이 계약의 실패다.
         */
        assertThat(storageService.exists("../../etc/passwd", "general")).isFalse();
        assertThat(storageService.exists("x.txt", "../..")).isFalse();
        assertThat(storageService.exists("", "")).isFalse();
    }

    @Test
    @DisplayName("완료된 삭제 영수증 정리는 검증된 .done/.lock 만 회수하고 경합·불일치·격리물·비정상 경로에서는 fail-closed 로 보존한다")
    void purgeCompletedDeletionReceipt_EnforcesFailClosedSafety() throws IOException {
        // 1) Missing .deletions directory -> true
        UUID missingIntent = UUID.randomUUID();
        String missingIdentity = UUID.randomUUID() + ":" + "a".repeat(64);
        assertThat(storageService.purgeCompletedDeletionReceipt(missingIntent, missingIdentity)).isTrue();
        assertThat(storageService.purgeCompletedDeletionReceipt(missingIntent, "ABSENT")).isTrue();
        assertThat(storageService.purgeCompletedDeletionReceipt(missingIntent, "invalid-id")).isFalse();

        // 2) Valid .done + .lock -> removes both
        Path quarantine = Files.createDirectories(tempDir.resolve(".deletions"));
        UUID doneWithLock = UUID.randomUUID();
        String doneWithLockId = UUID.randomUUID() + ":" + "b".repeat(64);
        Files.writeString(quarantine.resolve(doneWithLock + ".done"), doneWithLockId);
        Files.writeString(quarantine.resolve(doneWithLock + ".lock"), "");
        assertThat(storageService.purgeCompletedDeletionReceipt(doneWithLock, doneWithLockId)).isTrue();
        assertThat(quarantine.resolve(doneWithLock + ".done")).doesNotExist();
        assertThat(quarantine.resolve(doneWithLock + ".lock")).doesNotExist();

        // 3) Valid .done without .lock -> removes .done
        UUID doneOnly = UUID.randomUUID();
        String doneOnlyId = UUID.randomUUID() + ":" + "c".repeat(64);
        Files.writeString(quarantine.resolve(doneOnly + ".done"), doneOnlyId);
        assertThat(storageService.purgeCompletedDeletionReceipt(doneOnly, doneOnlyId)).isTrue();
        assertThat(quarantine.resolve(doneOnly + ".done")).doesNotExist();

        // 4) Missing .done and .lock (already removed earlier) -> idempotent true
        assertThat(storageService.purgeCompletedDeletionReceipt(doneOnly, doneOnlyId)).isTrue();

        // 5) ABSENT / S3 etag fail closed if unexpected local files exist, pass if absent
        UUID s3Intent = UUID.randomUUID();
        assertThat(storageService.purgeCompletedDeletionReceipt(s3Intent, "etag:\"abc\"")).isTrue();
        Files.writeString(quarantine.resolve(s3Intent + ".done"), "stale");
        assertThat(storageService.purgeCompletedDeletionReceipt(s3Intent, "ABSENT")).isFalse();

        // 6) Blockers: .object present, .done.tmp present, mismatched .done, held .lock
        UUID withObject = UUID.randomUUID();
        String withObjectId = UUID.randomUUID() + ":" + "d".repeat(64);
        Files.writeString(quarantine.resolve(withObject + ".object"), "keep");
        Files.writeString(quarantine.resolve(withObject + ".done"), withObjectId);
        assertThat(storageService.purgeCompletedDeletionReceipt(withObject, withObjectId)).isFalse();
        assertThat(quarantine.resolve(withObject + ".done")).exists();

        UUID withTemp = UUID.randomUUID();
        String withTempId = UUID.randomUUID() + ":" + "e".repeat(64);
        Files.writeString(quarantine.resolve(withTemp + ".done.tmp"), withTempId);
        assertThat(storageService.purgeCompletedDeletionReceipt(withTemp, withTempId)).isFalse();

        UUID mismatch = UUID.randomUUID();
        Files.writeString(quarantine.resolve(mismatch + ".done"), UUID.randomUUID() + ":" + "1".repeat(64));
        assertThat(storageService.purgeCompletedDeletionReceipt(mismatch, UUID.randomUUID() + ":" + "2".repeat(64))).isFalse();
        assertThat(quarantine.resolve(mismatch + ".done")).exists();

        UUID locked = UUID.randomUUID();
        String lockedId = UUID.randomUUID() + ":" + "f".repeat(64);
        Files.writeString(quarantine.resolve(locked + ".done"), lockedId);
        Path lockFile = Files.writeString(quarantine.resolve(locked + ".lock"), "");
        try (var ch = java.nio.channels.FileChannel.open(lockFile, java.nio.file.StandardOpenOption.WRITE);
                var lease = ch.tryLock()) {
            assertThat(lease).isNotNull();
            assertThat(storageService.purgeCompletedDeletionReceipt(locked, lockedId)).isFalse();
        }
        assertThat(quarantine.resolve(locked + ".done")).exists();
        assertThat(quarantine.resolve(locked + ".lock")).exists();

        // 7) .deletions as regular file -> fail-closed false
        Path fileRoot = tempDir.resolve("file-quarantine");
        Files.createDirectories(fileRoot);
        Files.writeString(fileRoot.resolve(".deletions"), "not-a-dir");
        LocalFileStorageService broken = new LocalFileStorageService(fileRoot.toString());
        assertThat(broken.purgeCompletedDeletionReceipt(UUID.randomUUID(), doneOnlyId)).isFalse();
    }

    @Test
    @DisplayName("정리 후보를 찾은 뒤 중단 신호를 받으면 조회·삭제를 멈추고 다음 실행에서 다시 처리한다")
    void orphanScanStopsBeforeFirstCandidate() throws IOException {
        Path directory = Files.createDirectories(tempDir.resolve(".deletions"));
        Path candidate = Files.createFile(directory.resolve(UUID.randomUUID() + ".done.tmp"));
        var cutoff = java.time.Instant.parse("2026-11-30T05:00:00Z");
        Files.setLastModifiedTime(candidate, java.nio.file.attribute.FileTime.from(cutoff.minusSeconds(1)));
        var running = new java.util.concurrent.atomic.AtomicBoolean(true);

        assertThat(storageService.purgeExpiredOrphanArtifacts(cutoff, id -> {
            throw new AssertionError("중단한 뒤 작업을 조회함");
        }, () -> running.getAndSet(false))).isZero();
        assertThat(candidate).exists();
        assertThat(storageService.purgeExpiredOrphanArtifacts(cutoff, id -> false, () -> true)).isOne();
        assertThat(candidate).doesNotExist();
    }

    @Test
    @DisplayName("격리 객체나 보존 기한 경계의 영수증이 있는 작업은 오래된 잠금도 보존한다")
    void orphanLockRemainsWithSibling() throws IOException {
        Path directory = Files.createDirectories(tempDir.resolve(".deletions"));
        var cutoff = java.time.Instant.parse("2026-11-30T05:00:00Z");
        for (String suffix : java.util.List.of(".object", ".done.tmp", ".done")) {
            UUID id = UUID.randomUUID();
            Path lock = Files.createFile(directory.resolve(id + ".lock"));
            Path sibling = Files.createFile(directory.resolve(id + suffix));
            Files.setLastModifiedTime(lock, java.nio.file.attribute.FileTime.from(cutoff.minusSeconds(1)));
            Files.setLastModifiedTime(sibling, java.nio.file.attribute.FileTime.from(cutoff));
            assertThat(storageService.purgeExpiredOrphanArtifacts(cutoff, unused -> false, () -> true)).isZero();
            assertThat(lock).exists();
            assertThat(sibling).exists();
        }
    }

    @Test
    @DisplayName("고아 아티팩트 정리는 보존기간 경과 미참조 .done/.done.tmp/.lock 만 지우고 .anchor·DB추적·격리·잠금중 파일은 보존하며 중단 신호를 따른다")
    void purgeExpiredOrphanArtifacts_PurgesOnlyUnreferencedExpiredArtifacts() throws IOException {
        java.time.Instant now = java.time.Instant.parse("2026-11-30T05:00:00Z");
        java.time.Instant cutoff = now.minus(java.time.Duration.ofDays(30));
        java.nio.file.attribute.FileTime expiredTime = java.nio.file.attribute.FileTime.from(cutoff.minusSeconds(60));

        // Missing or non-directory .deletions returns 0
        assertThat(storageService.purgeExpiredOrphanArtifacts(cutoff, id -> false, () -> true)).isZero();
        Path fileRoot = tempDir.resolve("file-quarantine-orphans");
        Files.createDirectories(fileRoot);
        Files.writeString(fileRoot.resolve(".deletions"), "not-a-dir");
        assertThat(new LocalFileStorageService(fileRoot.toString())
                .purgeExpiredOrphanArtifacts(cutoff, id -> false, () -> true)).isZero();

        Path quarantine = Files.createDirectories(tempDir.resolve(".deletions"));

        // Expired unreferenced artifacts that MUST be purged: .done.tmp, orphan .lock, orphan .done, and orphan (.done + .lock) pair
        UUID orphanDoneTmpId = UUID.randomUUID();
        UUID orphanLockId = UUID.randomUUID();
        UUID orphanDoneId = UUID.randomUUID();
        UUID orphanPairId = UUID.randomUUID();
        Path orphanDoneTmp = Files.writeString(quarantine.resolve(orphanDoneTmpId + ".done.tmp"), "t");
        Path orphanLock = Files.writeString(quarantine.resolve(orphanLockId + ".lock"), "");
        Path orphanDone = Files.writeString(quarantine.resolve(orphanDoneId + ".done"), "d");
        Path orphanPairDone = Files.writeString(quarantine.resolve(orphanPairId + ".done"), "d");
        Path orphanPairLock = Files.writeString(quarantine.resolve(orphanPairId + ".lock"), "");

        // Preserved cases: .anchor (excluded from mtime GC), .object, fresh artifacts, DB-tracked, active locks, non-UUID
        Path expiredAnchor = Files.writeString(quarantine.resolve(UUID.randomUUID() + ".anchor"), "anchor-keep");
        Path freshDoneTmp = Files.writeString(quarantine.resolve(UUID.randomUUID() + ".done.tmp"), "f");
        UUID tmpWithObjId = UUID.randomUUID();
        Path tmpWithObj = Files.writeString(quarantine.resolve(tmpWithObjId + ".done.tmp"), "t");
        Path objSibling = Files.writeString(quarantine.resolve(tmpWithObjId + ".object"), "o");
        UUID trackedTmpId = UUID.randomUUID();
        Path trackedTmp = Files.writeString(quarantine.resolve(trackedTmpId + ".done.tmp"), "t");
        UUID trackedDoneId = UUID.randomUUID();
        Path trackedDone = Files.writeString(quarantine.resolve(trackedDoneId + ".done"), "d");
        UUID trackedLockId = UUID.randomUUID();
        Path trackedLock = Files.writeString(quarantine.resolve(trackedLockId + ".lock"), "");
        UUID activeLockId = UUID.randomUUID();
        Path activeLock = Files.writeString(quarantine.resolve(activeLockId + ".lock"), "");
        UUID activePairLockId = UUID.randomUUID();
        Path activePairDone = Files.writeString(quarantine.resolve(activePairLockId + ".done"), "d");
        Path activePairLock = Files.writeString(quarantine.resolve(activePairLockId + ".lock"), "");
        UUID freshLockPairId = UUID.randomUUID();
        Path freshLockPairDone = Files.writeString(quarantine.resolve(freshLockPairId + ".done"), "d");
        Path freshLockPairLock = Files.writeString(quarantine.resolve(freshLockPairId + ".lock"), "");
        Path miscFile = Files.writeString(quarantine.resolve("readme.done"), "non-uuid");

        for (Path p : java.util.List.of(orphanDoneTmp, orphanLock, orphanDone, orphanPairDone, orphanPairLock,
                expiredAnchor, tmpWithObj, objSibling, trackedTmp, trackedDone, trackedLock,
                activeLock, activePairDone, activePairLock, freshLockPairDone, miscFile)) {
            Files.setLastModifiedTime(p, expiredTime);
        }

        // Stopped immediately when shouldContinue is false
        assertThat(storageService.purgeExpiredOrphanArtifacts(cutoff, id -> false, () -> false)).isZero();
        assertThat(orphanDone).exists();

        int purged;
        try (var ch1 = java.nio.channels.FileChannel.open(activeLock, java.nio.file.StandardOpenOption.WRITE);
                var lease1 = ch1.tryLock();
                var ch2 = java.nio.channels.FileChannel.open(activePairLock, java.nio.file.StandardOpenOption.WRITE);
                var lease2 = ch2.tryLock()) {
            assertThat(lease1).isNotNull();
            assertThat(lease2).isNotNull();
            purged = storageService.purgeExpiredOrphanArtifacts(
                    cutoff,
                    id -> id.equals(trackedTmpId) || id.equals(trackedDoneId) || id.equals(trackedLockId),
                    () -> true);
        }

        assertThat(purged).isEqualTo(4);
        assertThat(orphanDoneTmp).doesNotExist();
        assertThat(orphanLock).doesNotExist();
        assertThat(orphanDone).doesNotExist();
        assertThat(orphanPairDone).doesNotExist();
        assertThat(orphanPairLock).doesNotExist();

        assertThat(expiredAnchor).exists();
        assertThat(freshDoneTmp).exists();
        assertThat(tmpWithObj).exists();
        assertThat(objSibling).exists();
        assertThat(trackedTmp).exists();
        assertThat(trackedDone).exists();
        assertThat(trackedLock).exists();
        assertThat(activeLock).exists();
        assertThat(activePairDone).exists();
        assertThat(activePairLock).exists();
        assertThat(freshLockPairDone).exists();
        assertThat(freshLockPairLock).exists();
        assertThat(miscFile).exists();
    }
}
