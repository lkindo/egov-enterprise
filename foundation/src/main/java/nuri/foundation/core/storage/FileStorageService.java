package nuri.foundation.core.storage;

import org.springframework.core.io.Resource;
import org.springframework.web.multipart.MultipartFile;
import java.nio.file.Path;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Stream;

public interface FileStorageService {
    record StoredObject(String filename, String identity) {
        public StoredObject {
            Objects.requireNonNull(filename, "filename");
        }
    }

    void init();
    String store(MultipartFile file);
    String store(MultipartFile file, String targetPath);

    /** Store an immutable object and return its filename plus an optional ownership identity for rollback compensation. */
    default StoredObject storeForCompensation(MultipartFile file, String targetPath) {
        return new StoredObject(store(file, targetPath), null);
    }

    /** Remove an uploaded object during rollback compensation, honoring any captured ownership identity when supported. */
    default void deleteUploaded(String filename, String targetPath, String identity) {
        delete(filename, targetPath);
    }
    Resource loadAsResource(String filename, String targetPath);
    Resource loadAsResource(String filename);

    /**
     * 실물이 저장소에 있는지만 확인한다 — <b>바이트를 읽지 않는다</b>.
     *
     * <p>정합성 점검(DB 레코드 ↔ 저장소 실물)에서 수백~수천 건을 확인해야 하므로, 존재 확인에
     * {@code loadAsResource} 를 쓰면 예외 생성·리소스 열기 비용이 건마다 붙는다. 점검은 "있다/없다"만
     * 필요하다.
     *
     * <p>없으면 {@code false} 다. 한 건을 판정하지 못했다고 점검 전체를 멈추지 않도록, 그 파일에 한정된 실패(경로가 루트를
     * 벗어남·읽을 수 없음)도 {@code false} 로 본다. 다만 저장소 자체에 닿지 못해 어느 파일도 판정할 수 없을 때(원격 저장소의
     * 연결 실패·권한 거부·5xx)는 예외를 던진다 — 그때 {@code false} 를 주면 장애가 전량 유실처럼 보고된다.
     * 이 구분은 원격 저장소(S3) 구현의 것이다. 로컬 구현은 파일 하나의 실패와 볼륨 전체의 실패를 가르지 않고 둘 다
     * {@code false} 로 본다 — 로컬 볼륨이 빠지면 점검 결과가 전량 유실로 나오므로 그때는 볼륨부터 확인한다.
     */
    boolean exists(String filename, String targetPath);
    void delete(String filename, String targetPath);
    void delete(String filename);

    /** Capture an opaque identity for deferred deletion; an absent object must stay a no-op. */
    default String captureDeletionIdentity(String filename, String targetPath) {
        throw new UnsupportedOperationException("This storage adapter does not support safe deferred deletion");
    }

    /** Idempotently remove only the captured object, never a replacement at the same path. */
    default void deleteCaptured(UUID intent, String filename, String targetPath, String identity) {
        throw new UnsupportedOperationException("This storage adapter does not support safe deferred deletion");
    }

    /** Release only the identity preparation created by an operation whose DB transaction rolled back. */
    default void releaseDeletionIdentity(String identity) {
        throw new UnsupportedOperationException("This storage adapter does not support safe deferred deletion");
    }

    /**
     * 백업이 첨부를 담는 동안 실물 삭제를 미루라는 표시가 있는지. 온라인 백업(scripts/backup-consistent.sh)은 DB 스냅숏이
     * 가리키는 실물이 첨부 묶음에 들어갈 때까지 지워지지 않아야 한다. 표시를 둘 수 없는 원격 저장소는 보류하지 않는다.
     */
    default boolean deletionsHeld() {
        return false;
    }

    Stream<Path> loadAll(String targetPath);
    Stream<Path> loadAll();
    Path load(String filename);
    void deleteAll();
}
