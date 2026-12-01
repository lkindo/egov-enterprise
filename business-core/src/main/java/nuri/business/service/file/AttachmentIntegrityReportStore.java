package nuri.business.service.file;

import tools.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/** Two durable aggregate snapshots; no filenames, business identifiers, or raw errors. */
@Component
public class AttachmentIntegrityReportStore {
    private static final int REPORT_LIMIT_BYTES = 65536;
    private static final int HEALTH_LIMIT_BYTES = 4096;
    private final ObjectMapper mapper;
    private final Path directory;

    public AttachmentIntegrityReportStore(ObjectMapper mapper,
            @Value("${nuri.attachment.integrity.report-directory:storage/diagnostics/attachment-integrity}") String directory) {
        this.mapper = mapper;
        this.directory = Path.of(directory).toAbsolutePath().normalize();
    }

    public void save(Map<String, Object> summary, boolean completed) throws IOException {
        ensureDirectory();
        byte[] content = mapper.writeValueAsBytes(summary);
        if (content.length > REPORT_LIMIT_BYTES) throw new IOException("Integrity report exceeds its bound");
        write("latest.json", content);
        if (completed) write("last-complete.json", content);
    }

    /** Only aggregate health anchors are persisted; a malformed or linked state must be visible. */
    public Optional<HealthState> loadHealth() throws IOException {
        BasicFileAttributes dirAttrs;
        try {
            dirAttrs = Files.readAttributes(directory, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (NoSuchFileException absent) {
            return Optional.empty();
        }
        if (!dirAttrs.isDirectory() || !directory.toRealPath().equals(directory)) {
            throw new IOException("Integrity report directory must not traverse symbolic links");
        }
        Path path = directory.resolve("health.json");
        BasicFileAttributes fileAttrs;
        try {
            fileAttrs = Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (NoSuchFileException absent) {
            return Optional.empty();
        }
        if (!fileAttrs.isRegularFile()) {
            throw new IOException("Integrity health state must be a regular file");
        }
        byte[] content;
        try (var channel = Files.newByteChannel(path, Set.of(StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS))) {
            if (channel.size() > HEALTH_LIMIT_BYTES) throw new IOException("Integrity health state exceeds its bound");
            var buffer = ByteBuffer.allocate(HEALTH_LIMIT_BYTES + 1);
            while (buffer.hasRemaining() && channel.read(buffer) != -1) { }
            if (buffer.position() > HEALTH_LIMIT_BYTES) throw new IOException("Integrity health state exceeds its bound");
            buffer.flip();
            content = new byte[buffer.remaining()];
            buffer.get(content);
        } catch (NoSuchFileException absent) {
            return Optional.empty();
        }
        try {
            var tree = mapper.readTree(content);
            if (!tree.isObject() || tree.size() != 4 || !tree.path("schemaVersion").isIntegralNumber()
                    || tree.path("schemaVersion").intValue() != 1
                    || !tree.path("observedSinceEpochSeconds").isIntegralNumber()
                    || !tree.path("observedSinceEpochSeconds").canConvertToLong()
                    || !tree.path("lastHealthyEpochSeconds").isIntegralNumber()
                    || !tree.path("lastHealthyEpochSeconds").canConvertToLong()
                    || !tree.path("lastRunUnhealthy").isBoolean()) {
                throw new IOException("Invalid integrity health state shape");
            }
            var health = new HealthState(1, tree.path("observedSinceEpochSeconds").longValue(),
                    tree.path("lastHealthyEpochSeconds").longValue(), tree.path("lastRunUnhealthy").booleanValue());
            validateHealthAnchors(health);
            return Optional.of(health);
        } catch (RuntimeException invalid) {
            throw new IOException("Invalid integrity health state", invalid);
        }
    }

    public void saveHealth(HealthState health) throws IOException {
        byte[] content = serializeHealth(health);
        ensureDirectory();
        write("health.json", content);
    }

    /**
     * 기동 노드가 아직 {@code health.json} 이 없을 때만 하드링크({@link Files#createLink})로 배타적 초기화를 수행한다.
     * 이미 다른 노드가 생성했으면 덮어쓰지 않고 공유 파일을 다시 읽어 반환한다.
     */
    public Optional<HealthState> initializeHealthIfAbsent(HealthState initial) throws IOException {
        byte[] content = serializeHealth(initial);
        ensureDirectory();
        Path temporary = Files.createTempFile(directory, ".init-", ".tmp");
        try {
            Files.write(temporary, content);
            try {
                Files.createLink(directory.resolve("health.json"), temporary);
                return Optional.empty();
            } catch (FileAlreadyExistsException concurrent) {
                return loadHealth();
            }
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    /** 기동 시 기존 {@code health.json} 을 덮어쓰지 않고 진단 디렉터리 쓰기 가능 여부만 검증한다. */
    public void probeWritable() throws IOException {
        ensureDirectory();
        Path probe = Files.createTempFile(directory, ".probe-", ".tmp");
        Files.deleteIfExists(probe);
    }

    private byte[] serializeHealth(HealthState health) throws IOException {
        validateHealthAnchors(health);
        if (health.schemaVersion() != 1) {
            throw new IOException("Unsupported integrity health state version");
        }
        byte[] content = mapper.writeValueAsBytes(health);
        if (content.length > HEALTH_LIMIT_BYTES) throw new IOException("Integrity health state exceeds its bound");
        return content;
    }

    private static void validateHealthAnchors(HealthState health) throws IOException {
        if (health.observedSinceEpochSeconds() < 1 || health.lastHealthyEpochSeconds() < 0
                || (health.lastHealthyEpochSeconds() != 0
                        && health.lastHealthyEpochSeconds() < health.observedSinceEpochSeconds())) {
            throw new IOException("Invalid integrity health state anchors");
        }
    }

    private void ensureDirectory() throws IOException {
        Files.createDirectories(directory);
        if (!Files.isDirectory(directory, LinkOption.NOFOLLOW_LINKS) || !directory.toRealPath().equals(directory)) {
            throw new IOException("Integrity report directory must not traverse symbolic links");
        }
    }

    private void write(String name, byte[] content) throws IOException {
        Path temporary = Files.createTempFile(directory, ".scan-", ".tmp");
        try {
            Files.write(temporary, content);
            Files.move(temporary, directory.resolve(name), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    public record HealthState(int schemaVersion, long observedSinceEpochSeconds, long lastHealthyEpochSeconds,
                              boolean lastRunUnhealthy) { }
}
