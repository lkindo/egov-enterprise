package nuri.business.service.file;

import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.storage.FileStorageService;
import nuri.foundation.core.storage.StorageObjectMissingException;
import org.springframework.core.io.AbstractResource;
import org.springframework.core.io.Resource;
import org.springframework.util.StringUtils;
import org.springframework.web.multipart.MultipartFile;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Spliterator;
import java.util.Spliterators;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Stream;
import java.util.stream.StreamSupport;

/**
 * S3 호환 오브젝트 저장소 어댑터. {@code file.storage.type=s3} 일 때만 빈이 된다 — 기본은 로컬 파일 저장소다
 * ({@link LocalFileStorageService}). AWS S3·MinIO 같은 S3 API 호환 저장소에 SigV4 로 서명한 HTTP 요청만 보낸다(SDK 없음).
 *
 * <p>규약은 로컬 저장소와 같다: 저장 이름은 UUID 이고 같은 키를 덮어쓰지 않는다({@code If-None-Match: *}). 실물 부재는
 * {@link StorageObjectMissingException}, 존재 확인은 예외를 던지지 않는다. 지연 삭제는 비어 있지 않은 ASCII 강한 ETag 만을 담는
 * {@code etag:"..."} 식별자와 비버전 조건부 {@code DELETE}(서명된 {@code If-Match})를 사용해, 버전 관리 버킷의 삭제 마커 기반
 * 시점 복구(PITR)를 보존하면서 교체 객체를 지우지 않는다(구버전 소비자와의 롤링 업그레이드 호환 포함). 실제 배포 백엔드 판에서
 * {@code DeleteObject} 의 {@code If-Match} 불일치가 HTTP {@code 412} 로 집행되고 기존 객체가 보존되는지 검증해야 하며,
 * 무조건 {@code DELETE} 를 보내던 구버전 S3 삭제 작업자가 모두 종료된 뒤에만 교체 객체 보호를 기대할 수 있다.
 * 전체 삭제({@link #deleteAll()})는 운영 저장소에서 받지 않는다.
 *
 * <p>{@code @Service} 가 아니다 — 프로필 설정({@code S3FileStorageConfiguration})이 조건부 빈으로 만든다.
 */
@Slf4j
public class S3FileStorageService implements FileStorageService {

    /** 설정. endpoint 는 {@code https://host[:port]} 이고, pathStyle 이면 {@code endpoint/bucket/key} 로 부른다. */
    public record Settings(String endpoint, String region, String bucket, String accessKey, String secretKey,
                           String prefix, boolean pathStyle) {
        public Settings {
            if (!StringUtils.hasText(endpoint) || !StringUtils.hasText(region) || !StringUtils.hasText(bucket)
                    || !StringUtils.hasText(accessKey) || !StringUtils.hasText(secretKey)) {
                throw new IllegalStateException("S3 저장소 설정(endpoint·region·bucket·access-key·secret-key)이 비어 있습니다.");
            }
            URI parsed = URI.create(endpoint);
            if (!"https".equals(parsed.getScheme()) && !"http".equals(parsed.getScheme())) {
                throw new IllegalStateException("S3 endpoint 는 http(s) URL 이어야 합니다.");
            }
            if (!bucket.matches("[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]")) {
                throw new IllegalStateException("S3 bucket 이름이 규칙에 맞지 않습니다.");
            }
            prefix = prefix == null ? "" : prefix.replaceAll("^/+|/+$", "");
            if (!prefix.isEmpty()) safeKeyPath(prefix);
        }
    }

    static final Duration TRANSFER_TIMEOUT = Duration.ofSeconds(30);
    static final Duration METADATA_TIMEOUT = Duration.ofSeconds(5);
    private static final int MAX_CONSECUTIVE_EMPTY_LIST_PAGES = 10;
    private static final String UPLOAD_TOKEN_HEADER = "x-amz-meta-upload-token";
    private static final String UPLOAD_IDENTITY_PREFIX = "utok:";

    private final Settings settings;
    private final HttpClient http;
    private final Clock clock;
    private final Duration transferTimeout;
    private final Duration metadataTimeout;
    private final S3RequestSigner signer;

    public S3FileStorageService(Settings settings, HttpClient http, Clock clock) {
        this(settings, http, clock, TRANSFER_TIMEOUT, METADATA_TIMEOUT);
    }

    S3FileStorageService(Settings settings, HttpClient http, Clock clock,
                         Duration transferTimeout, Duration metadataTimeout) {
        this.settings = Objects.requireNonNull(settings);
        this.http = Objects.requireNonNull(http);
        this.clock = Objects.requireNonNull(clock);
        this.transferTimeout = requirePositiveTimeout(transferTimeout, "transferTimeout");
        this.metadataTimeout = requirePositiveTimeout(metadataTimeout, "metadataTimeout");
        this.signer = new S3RequestSigner(settings.accessKey(), settings.secretKey(), settings.region());
    }

    private static Duration requirePositiveTimeout(Duration timeout, String name) {
        if (timeout == null || timeout.isZero() || timeout.isNegative()) {
            throw new IllegalArgumentException(name + " must be positive");
        }
        return timeout;
    }

    @Override
    public void init() {
        // 버킷은 저장소 운영자가 만든다. 기동 시 네트워크를 부르지 않는다(저장소 장애가 앱 기동을 막지 않게).
    }

    @Override
    public String store(MultipartFile file) {
        return store(file, "");
    }

    @Override
    public String store(MultipartFile file, String targetPath) {
        return storeForCompensation(file, targetPath).filename();
    }

    @Override
    public StoredObject storeForCompensation(MultipartFile file, String targetPath) {
        Objects.requireNonNull(file);
        String originalFilename = StringUtils.cleanPath(Objects.requireNonNull(file.getOriginalFilename()));
        String extension = StringUtils.getFilenameExtension(originalFilename);
        if (extension != null && !extension.matches("[A-Za-z0-9]{1,10}")) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        if (file.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        String savedFilename = UUID.randomUUID() + (extension == null ? "" : "." + extension.toLowerCase(Locale.ROOT));
        String key = key(targetPath, savedFilename);
        String uploadToken = UUID.randomUUID().toString();
        long length = file.getSize();
        HttpResponse<Void> response;
        try (InputStream body = file.getInputStream()) {
            // 같은 키를 덮어쓰지 않는다 — UUID 충돌도 기존 객체를 바꾸지 않는다.
            response = send("PUT", key, Map.of(), Map.of("if-none-match", "*", UPLOAD_TOKEN_HEADER, uploadToken),
                    HttpRequest.BodyPublishers.fromPublisher(HttpRequest.BodyPublishers.ofInputStream(() -> body), length),
                    HttpResponse.BodyHandlers.discarding(), transferTimeout);
        } catch (IOException e) {
            log.error("Could not read multipart file for object storage: {}", e.getClass().getSimpleName());
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        } catch (RuntimeException failure) {
            cleanupUnreturnedUploadedKeyBestEffort(key, uploadToken, failure);
            throw failure;
        }
        if (response.statusCode() / 100 != 2) {
            log.error("Object storage rejected the upload: status={}", response.statusCode());
            BusinessException failure = new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
            if (response.statusCode() >= 500) {
                cleanupUnreturnedUploadedKeyBestEffort(key, uploadToken, failure);
            }
            throw failure;
        }
        String etag = response.headers().firstValue("etag")
                .filter(FileDeletionIntent::isStrongEtag)
                .orElse(null);
        if (etag == null) {
            log.error("Object storage upload succeeded without a strong ETag header");
            BusinessException failure = new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
            cleanupUnreturnedUploadedKeyBestEffort(key, uploadToken, failure);
            throw failure;
        }
        return new StoredObject(savedFilename, UPLOAD_IDENTITY_PREFIX + uploadToken + ":" + etag);
    }

    private void cleanupUnreturnedUploadedKeyBestEffort(String key, String uploadToken, RuntimeException failure) {
        try {
            HttpResponse<Void> head = send("HEAD", key, Map.of(), Map.of(), HttpRequest.BodyPublishers.noBody(),
                    HttpResponse.BodyHandlers.discarding(), metadataTimeout);
            if (head.statusCode() / 100 != 2) {
                return;
            }
            if (!uploadToken.equals(head.headers().firstValue(UPLOAD_TOKEN_HEADER).orElse(null))) {
                log.warn("Best-effort cleanup after missing/weak PUT ETag skipped due to upload token mismatch");
                return;
            }
            Optional<String> strongEtag = head.headers().firstValue("etag")
                    .filter(FileDeletionIntent::isStrongEtag);
            if (strongEtag.isEmpty()) {
                log.warn("Best-effort cleanup after missing/weak PUT ETag skipped because HEAD also lacked strong ETag");
                return;
            }
            HttpResponse<Void> deleted = send("DELETE", key, Map.of(), Map.of("if-match", strongEtag.get()),
                    HttpRequest.BodyPublishers.noBody(), HttpResponse.BodyHandlers.discarding(), metadataTimeout);
            if (deleted.statusCode() != 404 && deleted.statusCode() / 100 != 2) {
                log.warn("Best-effort cleanup after missing/weak PUT ETag returned status={}", deleted.statusCode());
            }
        } catch (RuntimeException cleanupFailure) {
            failure.addSuppressed(cleanupFailure);
            log.warn("Best-effort cleanup after missing/weak PUT ETag failed (type={})",
                    cleanupFailure.getClass().getSimpleName());
        }
    }

    @Override
    public Resource loadAsResource(String filename, String targetPath) {
        String key = key(targetPath, filename);
        HttpResponse<Void> head = send("HEAD", key, Map.of(), Map.of(), HttpRequest.BodyPublishers.noBody(),
                HttpResponse.BodyHandlers.discarding(), metadataTimeout);
        if (head.statusCode() == 404) {
            throw new StorageObjectMissingException(targetPath, filename);
        }
        requireOk(head);
        long length = head.headers().firstValueAsLong("content-length").orElse(-1L);
        return new ObjectResource(key, filename, length);
    }

    @Override
    public Resource loadAsResource(String filename) {
        return loadAsResource(filename, "");
    }

    /**
     * 객체가 있으면 true, 저장소가 없다고 답하면(404) false 다. 저장소에 닿지 못했거나(연결·시간 초과) 다른 상태(403·5xx)로
     * 답하면 판정할 수 없으므로 예외를 던진다.
     *
     * <p>판정하지 못한 경우를 false 로 두면 저장소 장애 한 번에 무결성 점검이 모든 첨부를 "실물 없음"으로 보고해 장애가 대량
     * 유실처럼 보인다. 예약 점검은 예외를 실패(FAILED)로 남기고 유실(DRIFT)과 구분한다(AttachmentIntegrityScheduler).
     */
    @Override
    public boolean exists(String filename, String targetPath) {
        String objectKey;
        try {
            objectKey = key(targetPath, filename);
        } catch (RuntimeException unsafeName) {
            return false; // 버킷 접두 밖을 가리키는 이름은 어떤 객체도 가리키지 않는다 — 그 파일 하나의 판정이다.
        }
        int status;
        try {
            status = send("HEAD", objectKey, Map.of(), Map.of(), HttpRequest.BodyPublishers.noBody(),
                    HttpResponse.BodyHandlers.discarding(), metadataTimeout).statusCode();
        } catch (RuntimeException unavailable) {
            log.error("Object storage could not be reached for an existence check: {}", unavailable.getClass().getSimpleName());
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
        if (status == 200) return true;
        if (status == 404) return false;
        log.error("Object storage answered an existence check with status={}", status);
        throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
    }

    @Override
    public void delete(String filename, String targetPath) {
        HttpResponse<Void> response = send("DELETE", key(targetPath, filename), Map.of(), Map.of(),
                HttpRequest.BodyPublishers.noBody(), HttpResponse.BodyHandlers.discarding(), metadataTimeout);
        if (response.statusCode() != 404) requireOk(response);
    }

    @Override
    public void delete(String filename) {
        delete(filename, "");
    }

    /**
     * 지연 삭제 식별 — 비어 있지 않은 ASCII 강한 ETag({@code etag:"<etag>"}). 없으면 {@code ABSENT} 다(삭제할 것이 없다).
     * 구버전 S3 작업자와의 롤링 업그레이드 호환 및 버전 관리 버킷의 삭제 마커 기반 PITR 보존을 위해
     * {@code versionId} 는 별도 부호화하지 않는다.
     */
    @Override
    public String captureDeletionIdentity(String filename, String targetPath) {
        HttpResponse<Void> head = send("HEAD", key(targetPath, filename), Map.of(), Map.of(),
                HttpRequest.BodyPublishers.noBody(), HttpResponse.BodyHandlers.discarding(), metadataTimeout);
        if (head.statusCode() == 404) return FileDeletionIntent.ABSENT_IDENTITY;
        requireOk(head);
        String etag = head.headers().firstValue("etag")
                .filter(FileDeletionIntent::isStrongEtag)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR));
        return FileDeletionIntent.S3_IDENTITY_PREFIX + etag;
    }

    /** 준비한 것이 없다(ETag 는 읽기만 했다). */
    @Override
    public void releaseDeletionIdentity(String identity) {
    }

    /**
     * 잡아 둔 비어 있지 않은 ASCII 강한 ETag 의 객체만 비버전 조건부 {@code DELETE}(서명된 {@code If-Match})로 지운다.
     * 이미 없으면(404) 끝난 것이고, 달라지면(ETag 불일치 또는 412) 지우지 않고 실패한다.
     * {@code ?versionId=} 영구 삭제 대신 일반 조건부 {@code DELETE} 를 써 버전 관리 버킷의 삭제 마커(PITR)를 유지하며,
     * 대상 백엔드 판의 412 집행 검증과 구버전 무조건 삭제 작업자 종료를 전제한다.
     */
    @Override
    public void deleteCaptured(UUID intent, String filename, String targetPath, String identity) {
        Objects.requireNonNull(intent);
        if (FileDeletionIntent.isAbsentIdentity(identity)) return;
        String expectedEtag = FileDeletionIntent.parseS3Etag(identity).orElseThrow(() -> {
            log.error("Captured deletion identity is not a strong ETag; refusing to delete");
            return new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        });
        deleteByStrongEtag(filename, targetPath, expectedEtag, null);
    }

    @Override
    public void deleteUploaded(String filename, String targetPath, String identity) {
        // identity format: utok:<36-char-uuid>:<strong-etag>
        if (identity == null || !identity.startsWith(UPLOAD_IDENTITY_PREFIX) || identity.length() < UPLOAD_IDENTITY_PREFIX.length() + 38
                || identity.charAt(UPLOAD_IDENTITY_PREFIX.length() + 36) != ':') {
            log.error("Upload identity is malformed; refusing to delete");
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
        String uploadToken = identity.substring(UPLOAD_IDENTITY_PREFIX.length(), UPLOAD_IDENTITY_PREFIX.length() + 36);
        String expectedEtag = identity.substring(UPLOAD_IDENTITY_PREFIX.length() + 37);
        if (!FileDeletionIntent.isCanonicalUuid(uploadToken) || !FileDeletionIntent.isStrongEtag(expectedEtag)) {
            log.error("Upload identity carries an invalid token or ETag; refusing to delete");
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
        deleteByStrongEtag(filename, targetPath, expectedEtag, uploadToken);
    }

    private void deleteByStrongEtag(String filename, String targetPath, String expectedEtag, String expectedUploadToken) {
        String key = key(targetPath, filename);
        HttpResponse<Void> head = send("HEAD", key, Map.of(), Map.of(), HttpRequest.BodyPublishers.noBody(),
                HttpResponse.BodyHandlers.discarding(), metadataTimeout);
        if (head.statusCode() == 404) return;
        requireOk(head);
        if (expectedUploadToken != null
                && !expectedUploadToken.equals(head.headers().firstValue(UPLOAD_TOKEN_HEADER).orElse(null))) {
            log.error("Object storage upload token mismatch; refusing to delete replacement object");
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
        if (!expectedEtag.equals(head.headers().firstValue("etag").orElse(null))) {
            log.error("Object storage object changed after identity capture; refusing to delete it");
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
        HttpResponse<Void> response = send("DELETE", key, Map.of(), Map.of("if-match", expectedEtag),
                HttpRequest.BodyPublishers.noBody(), HttpResponse.BodyHandlers.discarding(), metadataTimeout);
        if (response.statusCode() == 404) return;
        if (response.statusCode() == 412) {
            log.error("Object storage object changed before conditional delete (412); refusing to delete it");
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
        requireOk(response);
    }

    /** 한 단계 아래의 이름(파일·하위 접두)을 지연 페이징으로 돌려준다 — 소비자가 중단하면 다음 쪽을 요청하지 않는다. */
    @Override
    public Stream<Path> loadAll(String targetPath) {
        String base = key(targetPath, null);
        String prefix = base.isEmpty() ? "" : base + "/";
        return StreamSupport.stream(new LazyListSpliterator(prefix), false);
    }

    private final class LazyListSpliterator extends Spliterators.AbstractSpliterator<Path> {
        private final String prefix;
        private final Deque<Path> buffer = new ArrayDeque<>();
        private String continuationToken;
        private boolean finished;

        private LazyListSpliterator(String prefix) {
            super(Long.MAX_VALUE, Spliterator.ORDERED | Spliterator.NONNULL);
            this.prefix = prefix;
        }

        @Override
        public boolean tryAdvance(Consumer<? super Path> action) {
            Objects.requireNonNull(action);
            int emptyPages = 0;
            while (buffer.isEmpty()) {
                if (finished) return false;
                fetchNextPage();
                if (buffer.isEmpty() && !finished && ++emptyPages >= MAX_CONSECUTIVE_EMPTY_LIST_PAGES) {
                    log.error("Object storage listing returned too many consecutive empty pages for prefix={}", prefix);
                    throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
                }
            }
            action.accept(buffer.removeFirst());
            return true;
        }

        private void fetchNextPage() {
            Map<String, String> query = new LinkedHashMap<>();
            query.put("list-type", "2");
            query.put("delimiter", "/");
            query.put("prefix", prefix);
            if (continuationToken != null) query.put("continuation-token", continuationToken);
            HttpResponse<byte[]> response = send("GET", "", query, Map.of(), HttpRequest.BodyPublishers.noBody(),
                    HttpResponse.BodyHandlers.ofByteArray(), metadataTimeout);
            requireOk(response);
            Document document = parse(response.body());
            for (String key : texts(document, "Contents", "Key")) {
                if (!key.startsWith(prefix)) {
                    log.error("Object storage listing returned key outside requested prefix={}", prefix);
                    throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
                }
                String relative = key.substring(prefix.length());
                if (!relative.isEmpty()) buffer.addLast(Path.of(relative));
            }
            for (String sub : texts(document, "CommonPrefixes", "Prefix")) {
                if (!sub.startsWith(prefix)) {
                    log.error("Object storage listing returned sub-prefix outside requested prefix={}", prefix);
                    throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
                }
                String relative = sub.substring(prefix.length()).replaceAll("/+$", "");
                if (!relative.isEmpty()) buffer.addLast(Path.of(relative));
            }
            boolean truncated = texts(document, "ListBucketResult", "IsTruncated").contains("true");
            List<String> next = texts(document, "ListBucketResult", "NextContinuationToken");
            String nextToken = null;
            if (truncated) {
                if (next.isEmpty() || !StringUtils.hasText(next.getFirst())) {
                    log.error("Object storage listing returned IsTruncated=true without NextContinuationToken for prefix={}", prefix);
                    throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
                }
                nextToken = next.getFirst();
            }
            if (nextToken != null && nextToken.equals(continuationToken)) {
                log.error("Object storage listing repeated continuation token for prefix={}", prefix);
                throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
            }
            continuationToken = nextToken;
            if (continuationToken == null) finished = true;
        }
    }

    @Override
    public Stream<Path> loadAll() {
        return loadAll("");
    }

    /** 보고서에 적을 위치 — 버킷과 접두다(파일 시스템 경로가 아니다). */
    @Override
    public Path load(String filename) {
        String key = key(filename, null);
        return Path.of("s3-" + settings.bucket(), key.isEmpty() ? new String[0] : key.split("/"));
    }

    /** 운영 오브젝트 저장소의 전체 삭제는 받지 않는다 — 버킷 수명 주기 정책으로 관리한다. */
    @Override
    public void deleteAll() {
        throw new UnsupportedOperationException("Object storage does not support deleting every object");
    }

    // ------------------------------------------------------------------ 내부

    private String key(String targetPath, String filename) {
        List<String> parts = new ArrayList<>();
        if (!settings.prefix().isEmpty()) parts.add(settings.prefix());
        if (StringUtils.hasText(targetPath)) parts.add(safeKeyPath(targetPath.replaceAll("^/+|/+$", "")));
        if (filename != null) {
            if (!StringUtils.hasText(filename) || filename.contains("/") || filename.contains("\\")
                    || filename.equals(".") || filename.equals("..")) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
            }
            parts.add(filename);
        }
        return String.join("/", parts);
    }

    /** 키 경로는 영숫자·.-_ 조각만 받고 . / .. 조각과 역슬래시를 거부한다(저장소 밖으로 나가는 키를 만들지 않는다). */
    private static String safeKeyPath(String path) {
        for (String segment : path.split("/", -1)) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..") || !segment.matches("[A-Za-z0-9._-]+")) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
            }
        }
        return path;
    }

    private <T> HttpResponse<T> send(String method, String key, Map<String, String> query, Map<String, String> extra,
            HttpRequest.BodyPublisher body, HttpResponse.BodyHandler<T> handler, Duration timeout) {
        URI endpoint = URI.create(settings.endpoint().replaceAll("/+$", ""));
        String host = settings.pathStyle() ? endpoint.getRawAuthority() : settings.bucket() + "." + endpoint.getRawAuthority();
        String rawPath = (settings.pathStyle() ? "/" + settings.bucket() : "") + "/" + key;
        String encodedPath = S3RequestSigner.encodePath(rawPath);
        String canonicalQuery = S3RequestSigner.canonicalQuery(query);
        URI uri = URI.create(endpoint.getScheme() + "://" + host + encodedPath + (canonicalQuery.isEmpty() ? "" : "?" + canonicalQuery));
        String payloadHash = "PUT".equals(method) ? S3RequestSigner.UNSIGNED_PAYLOAD : S3RequestSigner.EMPTY_PAYLOAD_SHA256;
        Map<String, String> headers = signer.sign(method, host, encodedPath, query, extra, payloadHash, clock.instant());
        HttpRequest.Builder request = HttpRequest.newBuilder(uri).timeout(timeout).method(method, body);
        headers.forEach(request::header);
        try {
            return http.send(request.build(), handler);
        } catch (IOException e) {
            log.error("Object storage request failed: method={}, type={}", method, e.getClass().getSimpleName());
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            log.warn("Object storage request interrupted: method={}", method);
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    private static void requireOk(HttpResponse<?> response) {
        if (response.statusCode() / 100 != 2) {
            log.error("Object storage returned status={}", response.statusCode());
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    private static Document parse(byte[] xml) {
        try {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setExpandEntityReferences(false);
            factory.setNamespaceAware(false);
            return factory.newDocumentBuilder().parse(new ByteArrayInputStream(xml));
        } catch (Exception e) {
            log.error("Object storage answered with a body that could not be parsed: {}", e.getClass().getSimpleName());
            throw new BusinessException(CommonErrorCode.INTERNAL_SERVER_ERROR);
        }
    }

    private static List<String> texts(Document document, String parent, String child) {
        List<String> values = new ArrayList<>();
        NodeList parents = document.getElementsByTagName(parent);
        if (parent.equals(document.getDocumentElement().getTagName())) {
            NodeList direct = document.getDocumentElement().getElementsByTagName(child);
            for (int i = 0; i < direct.getLength(); i++) {
                if (direct.item(i).getParentNode() == document.getDocumentElement()) values.add(direct.item(i).getTextContent());
            }
            return values;
        }
        for (int i = 0; i < parents.getLength(); i++) {
            NodeList children = ((Element) parents.item(i)).getElementsByTagName(child);
            for (int j = 0; j < children.getLength(); j++) values.add(children.item(j).getTextContent());
        }
        return values;
    }

    /** 내려받기를 미루는 객체 자원 — 길이는 HEAD 로 알고, 바이트는 읽을 때 GET 한다. */
    private final class ObjectResource extends AbstractResource {
        private final String key;
        private final String filename;
        private final long length;

        private ObjectResource(String key, String filename, long length) {
            this.key = key;
            this.filename = filename;
            this.length = length;
        }

        @Override
        public InputStream getInputStream() throws IOException {
            HttpResponse<InputStream> response = send("GET", key, Map.of(), Map.of(), HttpRequest.BodyPublishers.noBody(),
                    HttpResponse.BodyHandlers.ofInputStream(), transferTimeout);
            if (response.statusCode() / 100 != 2) {
                response.body().close();
                throw new FileNotFoundException("Object storage object is not readable");
            }
            return response.body();
        }

        @Override
        public boolean exists() {
            return true;
        }

        @Override
        public long contentLength() throws IOException {
            return length >= 0 ? length : super.contentLength();
        }

        @Override
        public String getFilename() {
            return filename;
        }

        @Override
        public String getDescription() {
            return "object storage resource [" + filename + "]";
        }
    }
}
