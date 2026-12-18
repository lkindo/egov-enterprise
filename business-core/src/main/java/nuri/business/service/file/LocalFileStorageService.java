package nuri.business.service.file;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.storage.StorageObjectMissingException;
import nuri.foundation.core.storage.FileStorageService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.io.Resource;
import org.springframework.core.io.UrlResource;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import org.springframework.web.multipart.MultipartFile;
import java.io.IOException;
import java.io.InputStream;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.net.MalformedURLException;
import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.HexFormat;
import java.util.Iterator;
import java.util.Locale;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import java.util.stream.Stream;

/**
 * 로컬 파일 저장 서비스. 기본 저장소다 — {@code file.storage.type} 이 비었거나 {@code local} 이면 켜지고, {@code s3} 이면
 * S3 호환 어댑터({@code S3FileStorageConfiguration})가 대신한다.
 */
@Slf4j
@Service
@ConditionalOnProperty(prefix = "file.storage", name = "type",
        havingValue = "local", matchIfMissing = true)
public class LocalFileStorageService implements FileStorageService {

    static final int MAX_ORPHAN_SCAN_PER_RUN = 10_000;
    /** 온라인 백업이 저장소 루트에 두는 삭제 보류 표시. 내용은 보류 만료 시각(UTC ISO-8601) 한 줄이다. */
    public static final String DELETION_HOLD_FILE = ".backup-deletion-hold";
    private static final long REAL_PATH_WARNING_INTERVAL_NANOS = TimeUnit.MINUTES.toNanos(1);

    private final Path rootLocation;
    /** 실제 경로 확인 실패를 마지막으로 적은 시각(nanoTime). 저장 볼륨이 사라지면 점검하는 파일마다 같은 실패가 난다. */
    private final AtomicReference<Long> realPathWarnedAt = new AtomicReference<>();
    /** 보류 표시를 읽지 못했다고 마지막으로 적은 시각(nanoTime). 분배기가 몇 초마다 묻는다. */
    private final AtomicReference<Long> holdWarnedAt = new AtomicReference<>();

    public LocalFileStorageService(@Value("${file.upload.path:./storage/uploads}") String uploadPath) {
        try {
            this.rootLocation = Paths.get(Objects.requireNonNull(uploadPath)).toAbsolutePath().normalize();
        } catch (InvalidPathException | NullPointerException exception) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        createRootLocation();
    }

    @Override
    public void init() {
        createRootLocation();
    }

    private void createRootLocation() {
        try {
            Files.createDirectories(rootLocation);
        } catch (IOException e) {
            log.error("Could not initialize storage location", e);
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    @Override
    public String store(MultipartFile file) {
        return store(file, "");
    }

    @Override
    public String store(MultipartFile file, String targetPath) {
        Objects.requireNonNull(file);
        String originalFilename = StringUtils.cleanPath(
                Objects.requireNonNull(file.getOriginalFilename()));
        String extension = StringUtils.getFilenameExtension(originalFilename);
        if (extension != null && !extension.matches("[A-Za-z0-9]{1,10}")) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        String normalizedExtension = extension == null ? "" : "." + extension.toLowerCase(Locale.ROOT);
        String savedFilename = UUID.randomUUID() + normalizedExtension;
        Path destinationFile = null;
        boolean createdByThisCall = false;

        try {
            if (file.isEmpty()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
            }

            Path destinationDir = resolveWithinRoot(targetPath);
            Files.createDirectories(destinationDir);
            assertRealPathWithinRoot(destinationDir);
            destinationFile = destinationDir.resolve(savedFilename).normalize();
            if (!destinationFile.startsWith(rootLocation)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
            }

            try (InputStream inputStream = file.getInputStream()) {
                // A stored UUID identifies an immutable object. A collision must never replace it.
                try (var output = Files.newOutputStream(destinationFile, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)) {
                    createdByThisCall = true;
                    inputStream.transferTo(output);
                }
            }
        } catch (IOException e) {
            if (createdByThisCall && destinationFile != null && destinationFile.normalize().startsWith(rootLocation)) {
                try {
                    Files.deleteIfExists(destinationFile);
                } catch (IOException cleanupFailure) {
                    e.addSuppressed(cleanupFailure);
                }
            }
            log.error("Could not store multipart file", e);
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }

        return savedFilename;
    }

    /**
     * {@inheritDoc}
     *
     * <p>실물 부재는 {@link StorageObjectMissingException} 으로 구분해 던진다 —
     * DB 레코드 부재(정상 404)와 <b>DB↔저장소 드리프트</b>(운영 사고)를 가르기 위해서다.
     * 응답은 다른 404 와 같으며, 구분은 서버 관측에만 쓴다(존재 여부 누출 방지).
     */
    @Override
    public Resource loadAsResource(String filename, String targetPath) {
        try {
            Path file = resolveWithinRoot(targetPath, filename);
            if (!Files.isRegularFile(file) || !Files.isReadable(file)) {
                throw new StorageObjectMissingException(targetPath, filename);
            }
            assertRealPathWithinRoot(file);
            return new UrlResource(file.toUri());
        } catch (MalformedURLException e) {
            // 경로가 URL 로 표현되지 않는 경우 — 실물 유무 이전의 문제라 드리프트로 보지 않는다.
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }

    /**
     * {@inheritDoc}
     *
     * <p>경로 정규화(루트 이탈 방지)까지 포함해 판정한다 — 루트 밖을 가리키는 값은 "없음"이다.
     * 어떤 이유로든 판정에 실패하면 <b>없음으로 본다</b>: 점검이 예외로 중단되면 전체 규모를 못 센다.
     */
    @Override
    public boolean exists(String filename, String targetPath) {
        try {
            Path file = resolveWithinRoot(targetPath, filename);
            if (!Files.isRegularFile(file) || !Files.isReadable(file)) {
                return false;
            }
            assertRealPathWithinRoot(file);
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    @Override
    public void delete(String filename, String targetPath) {
        try {
            Path file = resolveWithinRoot(targetPath, filename);
            if (Files.exists(file, LinkOption.NOFOLLOW_LINKS)) {
                assertRealPathWithinRoot(file);
            }
            Files.deleteIfExists(file);
        } catch (IOException e) {
            log.error("Failed to delete stored file", e);
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    @Override
    public void delete(String filename) {
        delete(filename, "");
    }

    @Override
    public String captureDeletionIdentity(String filename, String targetPath) {
        Path file = deletionSource(filename, targetPath);
        Path anchor = null;
        boolean created = false;
        try {
            BasicFileAttributes fileAttrs = readAttributesIfExists(file);
            if (fileAttrs == null) return "ABSENT";
            if (!fileAttrs.isRegularFile()) throw new StorageStateException("Not a regular storage object");
            Path quarantine = resolveWithinRoot(".deletions");
            Files.createDirectories(quarantine);
            assertRealPathWithinRoot(quarantine);
            UUID preparation = UUID.randomUUID();
            anchor = quarantine.resolve(preparation + ".anchor");
            // Java's Windows provider may return a null fileKey. A hard link preserves the actual
            // object identity and Files.isSameFile compares it on both NTFS and Linux filesystems.
            Files.createLink(anchor, file);
            created = true;
            return preparation + ":" + objectIdentity(anchor);
        } catch (IOException failure) {
            if (created) {
                try { Files.deleteIfExists(anchor); }
                catch (IOException cleanup) { failure.addSuppressed(cleanup); }
            }
            log.error("Failed to capture the deletion identity of a stored file ({})", cause(failure));
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    @Override
    public void releaseDeletionIdentity(String identity) {
        if ("ABSENT".equals(identity)) return;
        try {
            Files.deleteIfExists(identityAnchor(identity));
        } catch (IOException failure) {
            log.error("Failed to release a deletion identity anchor ({})", cause(failure));
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    @Override
    public void deleteCaptured(UUID intent, String filename, String targetPath, String identity) {
        Objects.requireNonNull(intent);
        if ("ABSENT".equals(identity)) return;
        Path anchor = identityAnchor(identity);
        String fingerprint = identity.substring(37);
        Path source = deletionSource(filename, targetPath);
        Path quarantine = resolveWithinRoot(".deletions");
        try {
            Files.createDirectories(quarantine);
            assertRealPathWithinRoot(quarantine);
            Path retained = quarantine.resolve(intent + ".object");
            Path lockPath = quarantine.resolve(intent + ".lock");
            Path completed = quarantine.resolve(intent + ".done");
            // OS locks coordinate retries by multiple processes. Keep the lock inode stable.
            try (FileChannel channel = FileChannel.open(lockPath, StandardOpenOption.CREATE,
                    StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS);
                    FileLock lease = channel.tryLock()) {
                if (lease == null) throw new StorageStateException("Deletion already in progress");
                if (readAttributesIfExists(completed) != null) {
                    if (!identity.equals(Files.readString(completed))) throw new StorageStateException("Invalid deletion receipt");
                    Files.deleteIfExists(anchor);
                    return;
                }
                if (!Files.isRegularFile(anchor, LinkOption.NOFOLLOW_LINKS)
                        || !fingerprint.equals(objectIdentity(anchor))) {
                    throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE);
                }
                if (readAttributesIfExists(retained) == null) {
                    if (readAttributesIfExists(source) == null || !Files.isSameFile(source, anchor)) {
                        // The old path was removed/replaced. Remove only our retained reference to
                        // the original object; a later object at the path is never touched.
                        finishDeletion(completed, anchor, identity);
                        return;
                    }
                    // Atomic quarantine closes the check/unlink race. After a crash, the same intent
                    // resumes with this captured object and never moves a replacement from source.
                    Files.move(source, retained, StandardCopyOption.ATOMIC_MOVE);
                }
                if (!Files.isSameFile(retained, anchor) || !fingerprint.equals(objectIdentity(retained))) {
                    // A replacement won the race before rename. Preserve it, even if its original
                    // path is already occupied. No overwrite or deletion is an acceptable recovery.
                    if (readAttributesIfExists(source) == null) Files.move(retained, source);
                    throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE);
                }
                Files.delete(retained);
                finishDeletion(completed, anchor, identity);
            }
        } catch (IOException failure) {
            log.error("Failed to delete a captured stored file (intent={}, {})", intent, cause(failure));
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    /**
     * 보류 표시가 있고 만료 전이면 보류다. 백업이 비정상 종료해 표시가 남아도 만료 시각이 지나면 삭제가 다시 돈다.
     * 표시를 읽거나 해석하지 못하면 보류로 본다 — 백업 중에 지우면 백업의 첨부가 DB 스냅숏과 어긋난다.
     */
    @Override
    public boolean deletionsHeld() {
        String expiry;
        try {
            expiry = Files.readString(rootLocation.resolve(DELETION_HOLD_FILE), StandardCharsets.US_ASCII).strip();
        } catch (NoSuchFileException absent) {
            return false;
        } catch (IOException | RuntimeException unreadable) {
            warnHeldMarker("unreadable");
            return true;
        }
        try {
            return Instant.parse(expiry).isAfter(Instant.now());
        } catch (DateTimeParseException malformed) {
            warnHeldMarker("not an ISO-8601 instant");
            return true;
        }
    }

    private void warnHeldMarker(String reason) {
        long now = System.nanoTime();
        Long last = holdWarnedAt.get();
        if ((last == null || now - last >= REAL_PATH_WARNING_INTERVAL_NANOS) && holdWarnedAt.compareAndSet(last, now)) {
            log.warn("Attachment deletions stay held: the backup hold marker is {}. Repeats are not logged for one minute.", reason);
        }
    }

    private Path identityAnchor(String identity) {
        if (identity == null || !identity.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{64}")) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        return resolveWithinRoot(".deletions", identity.substring(0, 36) + ".anchor");
    }

    private void finishDeletion(Path completed, Path anchor, String identity) throws IOException {
        Path temporary = completed.resolveSibling(completed.getFileName() + ".tmp");
        Files.writeString(temporary, identity, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING,
                StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS);
        Files.move(temporary, completed, StandardCopyOption.ATOMIC_MOVE);
        Files.deleteIfExists(anchor);
    }

    public boolean purgeCompletedDeletionReceipt(UUID intent, String expectedIdentity) {
        Objects.requireNonNull(intent, "intent");
        if (!FileDeletionIntent.isRecognizedIdentity(expectedIdentity)) return false;
        try {
            Path quarantine = resolveWithinRoot(".deletions");
            BasicFileAttributes quarantineAttrs = readAttributesIfExists(quarantine);
            if (quarantineAttrs == null) return true;
            if (!quarantineAttrs.isDirectory()) return false;
            assertRealPathWithinRoot(quarantine);
            Path retained = quarantine.resolve(intent + ".object");
            Path completedTemp = quarantine.resolve(intent + ".done.tmp");
            Path completed = quarantine.resolve(intent + ".done");
            Path lockPath = quarantine.resolve(intent + ".lock");
            if (!FileDeletionIntent.isLocalIdentity(expectedIdentity)) {
                return readAttributesIfExists(retained) == null && readAttributesIfExists(completedTemp) == null
                        && readAttributesIfExists(completed) == null && readAttributesIfExists(lockPath) == null;
            }
            return purgeDoneWithLock(retained, completedTemp, completed, lockPath, expectedIdentity, null);
        } catch (IOException | RuntimeException failure) {
            log.warn("Failed to purge deletion receipt (intent={}, type={})", intent, failure.getClass().getSimpleName());
            return false;
        }
    }

    public int purgeExpiredOrphanArtifacts(Instant cutoff, Predicate<UUID> isTrackedJob, BooleanSupplier shouldContinue) {
        Objects.requireNonNull(cutoff, "cutoff");
        Objects.requireNonNull(isTrackedJob, "isTrackedJob");
        Objects.requireNonNull(shouldContinue, "shouldContinue");
        try {
            Path quarantine = resolveWithinRoot(".deletions");
            BasicFileAttributes quarantineAttrs = readAttributesIfExists(quarantine);
            if (quarantineAttrs == null || !quarantineAttrs.isDirectory()) return 0;
            assertRealPathWithinRoot(quarantine);
            if (!shouldContinue.getAsBoolean()) return 0;
            int purged = 0, examined = 0;
            try (Stream<Path> stream = Files.list(quarantine)) {
                Iterator<Path> iterator = stream.iterator();
                while (iterator.hasNext() && examined < MAX_ORPHAN_SCAN_PER_RUN) {
                    Path entry = iterator.next();
                    String name = entry.getFileName().toString();
                    if (!name.endsWith(".done.tmp") && !name.endsWith(".lock") && !name.endsWith(".done")) continue;
                    BasicFileAttributes attrs = readAttributesIfExists(entry);
                    if (attrs == null || !attrs.isRegularFile() || !attrs.lastModifiedTime().toInstant().isBefore(cutoff)) continue;
                    if (!shouldContinue.getAsBoolean()) break;
                    examined++;
                    if (purgeOrphanEntryIfExpired(quarantine, entry, name, cutoff, isTrackedJob)) purged++;
                }
            }
            return purged;
        } catch (IOException | RuntimeException failure) {
            log.warn("Failed to scan .deletions for orphan cleanup (type={})", failure.getClass().getSimpleName());
            return 0;
        }
    }

    private boolean purgeOrphanEntryIfExpired(
            Path quarantine, Path entry, String name, Instant cutoff, Predicate<UUID> isTrackedJob) {
        try {
            assertRealPathWithinRoot(entry);
            UUID doneTmpId = FileDeletionIntent.parseUuidPrefix(name, ".done.tmp");
            if (doneTmpId != null) {
                return readAttributesIfExists(quarantine.resolve(doneTmpId + ".object")) == null
                        && !isTrackedJob.test(doneTmpId) && Files.deleteIfExists(entry);
            }
            UUID lockId = FileDeletionIntent.parseUuidPrefix(name, ".lock");
            if (lockId != null) {
                if (readAttributesIfExists(quarantine.resolve(lockId + ".object")) != null
                        || readAttributesIfExists(quarantine.resolve(lockId + ".done")) != null
                        || readAttributesIfExists(quarantine.resolve(lockId + ".done.tmp")) != null
                        || isTrackedJob.test(lockId)) {
                    return false;
                }
                return unlockAndDelete(entry);
            }
            UUID doneId = FileDeletionIntent.parseUuidPrefix(name, ".done");
            if (doneId != null && !isTrackedJob.test(doneId)) {
                return purgeDoneWithLock(quarantine.resolve(doneId + ".object"),
                        quarantine.resolve(doneId + ".done.tmp"), entry, quarantine.resolve(doneId + ".lock"), null, cutoff);
            }
            return false;
        } catch (IOException | RuntimeException failure) {
            log.warn("Failed to purge orphan deletion artifact (type={})", failure.getClass().getSimpleName());
            return false;
        }
    }

    private boolean purgeDoneWithLock(
            Path retained, Path completedTemp, Path completed, Path lockPath, String expectedIdentity, Instant lockCutoff)
            throws IOException {
        if (!receiptReadyForPurge(retained, completedTemp, completed, expectedIdentity)) return false;
        BasicFileAttributes lockAttrs = readAttributesIfExists(lockPath);
        if (lockAttrs != null) {
            if (!lockAttrs.isRegularFile() || (lockCutoff != null && !lockAttrs.lastModifiedTime().toInstant().isBefore(lockCutoff))) {
                return false;
            }
            assertRealPathWithinRoot(lockPath);
            try (FileChannel channel = FileChannel.open(lockPath, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS);
                    FileLock lease = channel.tryLock()) {
                if (lease == null || !receiptReadyForPurge(retained, completedTemp, completed, expectedIdentity)) {
                    return false;
                }
            }
            Files.deleteIfExists(lockPath);
        }
        return Files.deleteIfExists(completed) || expectedIdentity != null;
    }

    private static boolean unlockAndDelete(Path lockFile) throws IOException {
        try (FileChannel channel = FileChannel.open(lockFile, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS);
                FileLock lease = channel.tryLock()) {
            if (lease == null) return false;
        }
        return Files.deleteIfExists(lockFile);
    }

    private boolean receiptReadyForPurge(Path retained, Path completedTemp, Path completed, String expectedIdentity)
            throws IOException {
        if (readAttributesIfExists(retained) != null || readAttributesIfExists(completedTemp) != null) return false;
        if (expectedIdentity == null) return true;
        BasicFileAttributes completedAttrs = readAttributesIfExists(completed);
        if (completedAttrs == null) return true;
        if (!completedAttrs.isRegularFile()) return false;
        assertRealPathWithinRoot(completed);
        return expectedIdentity.equals(Files.readString(completed, StandardCharsets.UTF_8));
    }

    private static BasicFileAttributes readAttributesIfExists(Path path) throws IOException {
        try {
            return Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (NoSuchFileException absent) {
            return null;
        }
    }

    private Path deletionSource(String filename, String targetPath) {
        Path source = resolveWithinRoot(targetPath, filename);
        if (source.startsWith(rootLocation.resolve(".deletions"))) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        return source;
    }

    private String objectIdentity(Path file) throws IOException {
        assertRealPathWithinRoot(file);
        BasicFileAttributes before = Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        if (!before.isRegularFile() || before.isSymbolicLink()) {
            throw new StorageStateException("Storage identity is unavailable");
        }
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update((before.fileKey() + "\n" + before.creationTime() + "\n" + before.lastModifiedTime()
                    + "\n" + before.size() + "\n").getBytes(StandardCharsets.UTF_8));
            try (InputStream input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
                byte[] buffer = new byte[8192];
                for (int count; (count = input.read(buffer)) != -1;) digest.update(buffer, 0, count);
            }
            BasicFileAttributes after = Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            if (!Objects.equals(before.fileKey(), after.fileKey()) || before.size() != after.size()
                    || !before.lastModifiedTime().equals(after.lastModifiedTime())) {
                throw new StorageStateException("Storage object changed during identity capture");
            }
            return HexFormat.of().formatHex(digest.digest());
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    @Override
    public Stream<Path> loadAll(String targetPath) {
        try {
            Path path = resolveWithinRoot(targetPath);
            assertRealPathWithinRoot(path);
            return Files.walk(path, 1)
                    .filter(p -> !p.equals(path))
                    .map(path::relativize);
        } catch (IOException e) {
            log.error("Failed to list stored files ({})", cause(e));
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    @Override
    public Stream<Path> loadAll() {
        return loadAll("");
    }

    @Override
    public Path load(String filename) {
        return resolveWithinRoot(filename);
    }

    @Override
    public Resource loadAsResource(String filename) {
        return loadAsResource(filename, "");
    }

    @Override
    public void deleteAll() {
        // Files.walk 의 Stream 은 열린 디렉터리 핸들(FD)을 백킹으로 하므로 try-with-resources 로 반드시 close.
        try (Stream<Path> walk = Files.walk(rootLocation)) {
            walk.sorted((a, b) -> b.compareTo(a))
                    .forEach(path -> {
                        try {
                            Files.deleteIfExists(path);
                        } catch (IOException e) {
                            log.error("Failed to delete file: {}", path, e);
                        }
                    });
        } catch (IOException e) {
            log.error("Failed to delete all files", e);
        }
    }

    /**
     * 사용자 또는 DB 값에서 조립된 상대 경로가 저장소 루트 밖으로 빠져나가지 못하게 한다.
     * 정규화 문자열 검사뿐 아니라 가장 가까운 실제 상위 경로를 확인해 심볼릭 링크 이탈도 막는다.
     */
    private Path resolveWithinRoot(String... components) {
        try {
            Path candidate = rootLocation;
            for (String component : components) {
                candidate = candidate.resolve(Objects.requireNonNull(component));
            }
            candidate = candidate.toAbsolutePath().normalize();
            if (!candidate.startsWith(rootLocation)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
            }

            Path existing = candidate;
            while (existing != null && !Files.exists(existing, LinkOption.NOFOLLOW_LINKS)) {
                existing = existing.getParent();
            }
            if (existing == null) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
            }
            assertRealPathWithinRoot(existing);
            return candidate;
        } catch (InvalidPathException | NullPointerException exception) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }

    private void assertRealPathWithinRoot(Path candidate) {
        try {
            Path realRoot = rootLocation.toRealPath();
            Path realCandidate = candidate.toRealPath();
            if (!realCandidate.startsWith(realRoot)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
            }
        } catch (IOException exception) {
            // 호출한 쪽이 이 실패를 삼키기도 해서(exists) 여기서 남긴다. 파일마다 거치는 자리라 1분에 한 번만 적는다.
            long now = System.nanoTime();
            Long last = realPathWarnedAt.get();
            if ((last == null || now - last >= REAL_PATH_WARNING_INTERVAL_NANOS) && realPathWarnedAt.compareAndSet(last, now)) {
                log.warn("Could not resolve a real path inside the storage root ({}). Repeats are not logged for one minute.",
                        cause(exception));
            }
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    /**
     * 파일 작업 실패의 원인을 경로 없이 적는다. NIO 예외는 메시지에 저장 경로와 파일명을 담으므로 예외 객체를 로거에 넘기지
     * 않고, 예외 종류와 운영체제가 준 사유(읽기 전용·공간 부족 등)만 남긴다.
     */
    static String cause(IOException failure) {
        if (failure instanceof StorageStateException) return failure.getMessage();
        String type = failure.getClass().getSimpleName();
        String reason = failure instanceof FileSystemException fileSystem ? fileSystem.getReason() : null;
        return reason == null ? type : type + ": " + reason;
    }

    /** 이 클래스가 스스로 판정한 실패. 메시지가 경로 없는 고정 문구라 로그에 그대로 남긴다. */
    private static final class StorageStateException extends IOException {
        private static final long serialVersionUID = 1L;

        StorageStateException(String message) {
            super(message);
        }
    }
}
