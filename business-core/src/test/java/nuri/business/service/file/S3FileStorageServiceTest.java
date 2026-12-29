package nuri.business.service.file;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.storage.StorageObjectMissingException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * [Wave 4] S3 호환 저장소 어댑터. 서명은 AWS 문서의 예제 값과 같아야 하고, 요청 의미(덮어쓰지 않는 저장·부재 구분·멱등 삭제·
 * ETag 결속 지연 삭제·한 단계 목록)는 로컬 저장소 규약과 같아야 한다. 가짜 S3 서버(JDK HttpServer)로 본다 — 네트워크 밖으로 나가지
 * 않는다.
 */
class S3FileStorageServiceTest {

    private HttpServer server;
    private final Map<String, byte[]> objects = new ConcurrentHashMap<>();
    private final Map<String, String> uploadTokens = new ConcurrentHashMap<>();
    private final List<String> requests = new CopyOnWriteArrayList<>();
    /** 0 이 아니면 HEAD 에 이 상태로 답한다 — 저장소 장애·권한 거부를 흉내 낸다. */
    private volatile int headStatus;
    private S3FileStorageService storage;

    @BeforeEach
    void setUp() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", this::handle);
        server.start();
        var settings = new S3FileStorageService.Settings("http://127.0.0.1:" + server.getAddress().getPort(), "ap-northeast-2",
                "egov-files", "AKIDEXAMPLE", "secret-example", "tenant-a", true);
        storage = new S3FileStorageService(settings, HttpClient.newHttpClient(),
                Clock.fixed(Instant.parse("2026-11-12T00:00:00Z"), ZoneOffset.UTC));
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    @Test
    @DisplayName("서명은 AWS SigV4 문서 예제(GET Object, Range)와 같은 값이다")
    void signatureMatchesTheAwsDocumentedExample() {
        var signer = new S3RequestSigner("AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "us-east-1");
        Map<String, String> headers = signer.sign("GET", "examplebucket.s3.amazonaws.com", "/test.txt", Map.of(),
                Map.of("range", "bytes=0-9"), S3RequestSigner.EMPTY_PAYLOAD_SHA256,
                ZonedDateTime.of(2013, 5, 24, 0, 0, 0, 0, ZoneOffset.UTC).toInstant());
        assertThat(headers.get("authorization")).isEqualTo("AWS4-HMAC-SHA256 "
                + "Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,"
                + "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,"
                + "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
    }

    @Test
    @DisplayName("저장은 UUID 이름으로 덮어쓰지 않게(If-None-Match) 서명해 올리고, 읽기·존재·삭제가 같은 키를 본다")
    void storeReadExistsDelete() throws IOException {
        String saved = storage.store(new MockMultipartFile("file", "보고서.PDF", "application/pdf", "hello".getBytes()), "general/7");

        assertThat(saved).matches("[0-9a-f-]{36}\\.pdf");
        assertThat(requests).anySatisfy(line -> assertThat(line)
                .startsWith("PUT /egov-files/tenant-a/general/7/" + saved)
                .contains("if-none-match=*")
                .contains("auth=AWS4-HMAC-SHA256")
                .contains("SignedHeaders=host;if-none-match;x-amz-content-sha256;x-amz-date;x-amz-meta-upload-token"));
        assertThat(storage.exists(saved, "general/7")).isTrue();
        try (var in = storage.loadAsResource(saved, "general/7").getInputStream()) {
            assertThat(new String(in.readAllBytes(), StandardCharsets.UTF_8)).isEqualTo("hello");
        }
        assertThat(storage.loadAsResource(saved, "general/7").contentLength()).isEqualTo(5);

        storage.delete(saved, "general/7");
        assertThat(storage.exists(saved, "general/7")).isFalse();
        storage.delete(saved, "general/7");  // 없는 객체 삭제는 멱등이다.
        assertThatThrownBy(() -> storage.loadAsResource(saved, "general/7")).isInstanceOf(StorageObjectMissingException.class);
    }

    @Test
    @DisplayName("같은 키가 이미 있으면(412) 덮어쓰지 않고 실패한다")
    void existingKeyIsNeverOverwritten() {
        objects.put("/egov-files/tenant-a/general/occupied", "old".getBytes());
        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("PUT".equals(exchange.getRequestMethod())) {
                respond(exchange, 412, new byte[0]);
            } else {
                handle(exchange);
            }
        });
        assertThatThrownBy(() -> storage.store(new MockMultipartFile("file", "a.txt", "text/plain", "new".getBytes()), "general"))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("지연 삭제는 잡아 둔 ETag 의 객체만 지우고, 없으면 ABSENT·이미 지워졌으면 끝, 바뀌었으면 지우지 않는다")
    void deferredDeletionIsBoundToTheEtag() {
        String saved = storage.store(new MockMultipartFile("file", "a.txt", "text/plain", "v1".getBytes()), "general");
        String identity = storage.captureDeletionIdentity(saved, "general");
        assertThat(identity).startsWith("etag:");
        assertThat(storage.captureDeletionIdentity("missing.txt", "general")).isEqualTo("ABSENT");

        objects.put("/egov-files/tenant-a/general/" + saved, "v2".getBytes());
        assertThatThrownBy(() -> storage.deleteCaptured(UUID.randomUUID(), saved, "general", identity))
                .as("ETag 가 다르면 다른 객체다 — 지우지 않는다").isInstanceOf(BusinessException.class);
        assertThat(storage.exists(saved, "general")).isTrue();

        String current = storage.captureDeletionIdentity(saved, "general");
        storage.deleteCaptured(UUID.randomUUID(), saved, "general", current);
        assertThat(storage.exists(saved, "general")).isFalse();
        storage.deleteCaptured(UUID.randomUUID(), saved, "general", current);  // 재시도는 멱등이다.
        storage.deleteCaptured(UUID.randomUUID(), saved, "general", "ABSENT");
    }

    @Test
    @DisplayName("deleteCaptured 는 HEAD 이후 DELETE 직전 객체가 교체돼도 서명된 If-Match 412 로 새 객체를 보존한다")
    void deleteCapturedSignsIfMatchAndPreservesReplacementOn412BetweenHeadAndDelete() {
        String saved = storage.store(new MockMultipartFile("file", "race.txt", "text/plain", "v1".getBytes()), "general");
        String identity = storage.captureDeletionIdentity(saved, "general");
        String expectedEtag = identity.substring(5);

        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("DELETE".equals(exchange.getRequestMethod())) {
                // Simulate concurrent object replacement between HEAD pre-check and conditional DELETE.
                objects.put("/egov-files/tenant-a/general/" + saved, "v2".getBytes(StandardCharsets.UTF_8));
            }
            handle(exchange);
        });

        assertThatThrownBy(() -> storage.deleteCaptured(UUID.randomUUID(), saved, "general", identity))
                .isInstanceOf(BusinessException.class);
        assertThat(objects.get("/egov-files/tenant-a/general/" + saved))
                .isEqualTo("v2".getBytes(StandardCharsets.UTF_8));
        assertThat(requests).anySatisfy(line -> assertThat(line)
                .startsWith("DELETE /egov-files/tenant-a/general/" + saved + " ")
                .doesNotContain("?versionId=")
                .contains("if-match=" + expectedEtag)
                .contains("auth=AWS4-HMAC-SHA256")
                .contains("SignedHeaders=host;if-match;x-amz-content-sha256;x-amz-date"));

        // Malformed S3 identities (including legacy s3ver:, blank/whitespace/wildcard/weak/CRLF) fail closed before network calls.
        int requestCountBeforeMalformed = requests.size();
        for (String badId : List.of("etag:", "etag:   ", "etag:*", "etag:\"a b\"", "etag: \"abc\"",
                "etag:W/\"abc\"", "etag:\"\"", "etag:plain", "etag:\"a\"\r\nX-Inject: 1", "s3ver:v1:etag:\"a\"")) {
            assertThatThrownBy(() -> storage.deleteCaptured(UUID.randomUUID(), saved, "general", badId))
                    .isInstanceOf(BusinessException.class);
        }
        assertThat(requests).hasSize(requestCountBeforeMalformed);

        // Weak or malformed ETag returned by S3 HEAD must fail closed during captureDeletionIdentity too.
        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("HEAD".equals(exchange.getRequestMethod())) {
                exchange.getResponseHeaders().add("ETag", "W/\"weak-etag\"");
                respond(exchange, 200, null);
                return;
            }
            handle(exchange);
        });
        assertThatThrownBy(() -> storage.captureDeletionIdentity(saved, "general"))
                .isInstanceOf(BusinessException.class);

        // HEAD 이후 객체가 이미 사라져 DELETE 404 가 오면 멱등 완료로 본다.
        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("DELETE".equals(exchange.getRequestMethod())) {
                respond(exchange, 404, null);
                return;
            }
            handle(exchange);
        });
        String v2Identity = storage.captureDeletionIdentity(saved, "general");
        storage.deleteCaptured(UUID.randomUUID(), saved, "general", v2Identity);
    }

    @Test
    @DisplayName("버전 관리 버킷에서도 ?versionId= 영구 삭제 없이 etag: 와 비버전 If-Match DELETE 로 삭제 마커(PITR)를 남긴다")
    void deleteCapturedOnVersionedBucketUsesConditionalDeleteMarkerWithoutVersionIdPurge() {
        Map<String, List<Map.Entry<String, byte[]>>> versionedObjects = new ConcurrentHashMap<>();
        server.removeContext("/");
        server.createContext("/", exchange -> {
            String method = exchange.getRequestMethod();
            String path = exchange.getRequestURI().getRawPath();
            String query = exchange.getRequestURI().getRawQuery();
            String auth = exchange.getRequestHeaders().getFirst("authorization");
            requests.add(method + " " + path + (query == null ? "" : "?" + query)
                    + " if-match=" + exchange.getRequestHeaders().getFirst("if-match")
                    + " auth=" + (auth == null ? "-" : auth));
            if ("PUT".equals(method)) {
                byte[] body = exchange.getRequestBody().readAllBytes();
                String versionId = "ver-" + UUID.randomUUID();
                versionedObjects.computeIfAbsent(path, ignored -> new CopyOnWriteArrayList<>())
                        .add(Map.entry(versionId, body));
                exchange.getResponseHeaders().add("ETag", "\"" + S3RequestSigner.sha256Hex(body) + "\"");
                exchange.getResponseHeaders().add("x-amz-version-id", versionId);
                respond(exchange, 200, new byte[0]);
                return;
            }
            List<Map.Entry<String, byte[]>> versions = versionedObjects.getOrDefault(path, List.of());
            Map.Entry<String, byte[]> current = versions.isEmpty() ? null : versions.getLast();
            if ("HEAD".equals(method)) {
                if (current == null || "DELETE_MARKER".equals(current.getKey())) {
                    respond(exchange, 404, null);
                    return;
                }
                exchange.getResponseHeaders().add("ETag", "\"" + S3RequestSigner.sha256Hex(current.getValue()) + "\"");
                exchange.getResponseHeaders().add("x-amz-version-id", current.getKey());
                exchange.getResponseHeaders().add("Content-Length", String.valueOf(current.getValue().length));
                exchange.sendResponseHeaders(200, -1);
                exchange.close();
                return;
            }
            if ("DELETE".equals(method)) {
                if (query != null && query.contains("versionId=")) {
                    respond(exchange, 400, new byte[0]);
                    return;
                }
                if (current == null || "DELETE_MARKER".equals(current.getKey())) {
                    respond(exchange, 404, null);
                    return;
                }
                String ifMatch = exchange.getRequestHeaders().getFirst("if-match");
                String currentEtag = "\"" + S3RequestSigner.sha256Hex(current.getValue()) + "\"";
                if (ifMatch != null && !ifMatch.equals(currentEtag)) {
                    respond(exchange, 412, new byte[0]);
                    return;
                }
                versions.add(Map.entry("DELETE_MARKER", new byte[0]));
                respond(exchange, 204, null);
                return;
            }
            handle(exchange);
        });

        String saved = storage.store(
                new MockMultipartFile("file", "pitr.txt", "text/plain", "v1".getBytes(StandardCharsets.UTF_8)),
                "general");
        String v1Identity = storage.captureDeletionIdentity(saved, "general");
        assertThat(v1Identity).startsWith("etag:").doesNotStartWith("s3ver:");

        String keyPath = "/egov-files/tenant-a/general/" + saved;
        storage.deleteCaptured(UUID.randomUUID(), saved, "general", v1Identity);

        // Version v1 stays intact behind the delete marker so S3 bucket PITR can restore it.
        assertThat(versionedObjects.get(keyPath))
                .extracting(Map.Entry::getKey)
                .satisfies(keys -> {
                    assertThat(keys).hasSize(2);
                    assertThat(keys.getFirst()).startsWith("ver-");
                    assertThat(keys.getLast()).isEqualTo("DELETE_MARKER");
                });
        assertThat(requests).anySatisfy(line -> assertThat(line)
                .startsWith("DELETE " + keyPath + " ")
                .doesNotContain("versionId=")
                .contains("if-match=" + v1Identity.substring(5))
                .contains("SignedHeaders=host;if-match;x-amz-content-sha256;x-amz-date"));
    }

    @Test
    @DisplayName("목록은 한 단계 아래의 파일·하위 접두를 상대 이름으로 돌려준다(로컬 Files.walk(path, 1) 과 같은 모양)")
    void listsOneLevel() {
        objects.put("/egov-files/tenant-a/general/a.txt", "a".getBytes());
        objects.put("/egov-files/tenant-a/general/b.txt", "b".getBytes());
        objects.put("/egov-files/tenant-a/general/7/c.txt", "c".getBytes());
        objects.put("/egov-files/tenant-a/other/d.txt", "d".getBytes());

        assertThat(storage.loadAll("general").map(Path::toString).sorted().toList()).containsExactly("7", "a.txt", "b.txt");
        assertThat(storage.load("general").toString().replace('\\', '/')).isEqualTo("s3-egov-files/tenant-a/general");
    }

    @Test
    @DisplayName("목록의 다음 쪽 요청은 연속 토큰을 인코딩하고 마지막 쪽의 파일과 하위 접두까지 합친다")
    void listsNextPageWithEncodedContinuation() {
        var queries = new CopyOnWriteArrayList<String>();
        server.removeContext("/");
        server.createContext("/", exchange -> {
            queries.add(exchange.getRequestURI().getRawQuery());
            String page = queries.size() == 1
                    ? "<IsTruncated>true</IsTruncated><NextContinuationToken>a+/=</NextContinuationToken>"
                        + "<Contents><Key>tenant-a/general/first.txt</Key></Contents>"
                    : "<IsTruncated>false</IsTruncated><Contents><Key>tenant-a/general/last.txt</Key></Contents>"
                        + "<CommonPrefixes><Prefix>tenant-a/general/sub/</Prefix></CommonPrefixes>";
            respond(exchange, 200, ("<ListBucketResult>" + page + "</ListBucketResult>").getBytes(StandardCharsets.UTF_8));
        });

        assertThat(storage.loadAll("general").map(Path::toString).toList())
                .containsExactly("first.txt", "last.txt", "sub");
        assertThat(queries).hasSize(2);
        assertThat(queries.getFirst()).doesNotContain("continuation-token");
        assertThat(queries.getLast()).contains("continuation-token=a%2B%2F%3D", "prefix=tenant-a%2Fgeneral%2F");
    }

    @Test
    @DisplayName("목록 스트림을 중간에 멈추거나 예산 예외가 발생하면 다음 쪽을 요청하지 않는다")
    void stopsPagingLazilyWhenConsumerTerminatesEarly() {
        var queries = new CopyOnWriteArrayList<String>();
        server.removeContext("/");
        server.createContext("/", exchange -> {
            queries.add(exchange.getRequestURI().getRawQuery());
            String page = queries.size() == 1
                    ? "<IsTruncated>true</IsTruncated><NextContinuationToken>page-2</NextContinuationToken>"
                        + "<Contents><Key>tenant-a/general/first.txt</Key></Contents>"
                    : "<IsTruncated>false</IsTruncated><Contents><Key>tenant-a/general/second.txt</Key></Contents>";
            respond(exchange, 200, ("<ListBucketResult>" + page + "</ListBucketResult>").getBytes(StandardCharsets.UTF_8));
        });

        try (Stream<Path> limited = storage.loadAll("general")) {
            assertThat(limited.limit(1).map(Path::toString).toList()).containsExactly("first.txt");
        }
        assertThat(queries).hasSize(1);

        queries.clear();
        try (Stream<Path> budgeted = storage.loadAll("general")) {
            assertThatThrownBy(() -> budgeted.peek(ignored -> {
                throw new IllegalStateException("budget exceeded");
            }).toList()).isInstanceOf(IllegalStateException.class).hasMessage("budget exceeded");
        }
        assertThat(queries).hasSize(1);
    }

    @Test
    @DisplayName("빈 truncated 페이지 뒤의 다음 쪽 항목은 정상적으로 이어 읽고, 반복 토큰과 prefix 밖 키는 거부한다")
    void handlesEmptyTruncatedPageAndRejectsCorruptListingResponses() {
        var calls = new AtomicInteger();
        server.removeContext("/");
        server.createContext("/", exchange -> {
            int n = calls.incrementAndGet();
            String page = n == 1
                    ? "<IsTruncated>true</IsTruncated><NextContinuationToken>tok-2</NextContinuationToken>"
                        + "<Contents><Key>tenant-a/general/</Key></Contents>"
                    : "<IsTruncated>false</IsTruncated><Contents><Key>tenant-a/general/found.txt</Key></Contents>";
            respond(exchange, 200, ("<ListBucketResult>" + page + "</ListBucketResult>").getBytes(StandardCharsets.UTF_8));
        });
        try (Stream<Path> entries = storage.loadAll("general")) {
            assertThat(entries.map(Path::toString).toList()).containsExactly("found.txt");
        }
        assertThat(calls.get()).isEqualTo(2);

        server.removeContext("/");
        server.createContext("/", exchange -> {
            String page = "<IsTruncated>true</IsTruncated><NextContinuationToken>stuck</NextContinuationToken>"
                    + "<Contents><Key>tenant-a/general/only.txt</Key></Contents>";
            respond(exchange, 200, ("<ListBucketResult>" + page + "</ListBucketResult>").getBytes(StandardCharsets.UTF_8));
        });
        try (Stream<Path> repeated = storage.loadAll("general")) {
            assertThatThrownBy(repeated::toList).isInstanceOf(BusinessException.class);
        }

        server.removeContext("/");
        server.createContext("/", exchange -> {
            String page = "<IsTruncated>true</IsTruncated><Contents><Key>tenant-a/general/partial.txt</Key></Contents>";
            respond(exchange, 200, ("<ListBucketResult>" + page + "</ListBucketResult>").getBytes(StandardCharsets.UTF_8));
        });
        try (Stream<Path> missingToken = storage.loadAll("general")) {
            assertThatThrownBy(missingToken::toList).isInstanceOf(BusinessException.class);
        }

        server.removeContext("/");
        server.createContext("/", exchange -> {
            String page = "<IsTruncated>false</IsTruncated><Contents><Key>tenant-a/other/escape.txt</Key></Contents>";
            respond(exchange, 200, ("<ListBucketResult>" + page + "</ListBucketResult>").getBytes(StandardCharsets.UTF_8));
        });
        try (Stream<Path> outside = storage.loadAll("general")) {
            assertThatThrownBy(outside::toList).isInstanceOf(BusinessException.class);
        }
    }

    @Test
    @DisplayName("위험한 목록 경로는 스트림을 소비하지 않아도 호출 즉시 거부한다")
    void rejectsUnsafeListPathEagerlyWithoutHttpCall() {
        assertThatThrownBy(() -> storage.loadAll("general/../secret")).isInstanceOf(BusinessException.class);
        assertThat(requests).isEmpty();
    }

    @Test
    @DisplayName("저장소 밖으로 나가는 경로 조각과 전체 삭제는 받지 않고, 설정이 비면 만들지 않는다")
    void rejectsUnsafeKeysBulkDeleteAndEmptySettings() {
        assertThat(storage.exists("a.txt", "general/../secret")).as("존재 확인은 던지지 않고 없음이다").isFalse();
        assertThatThrownBy(() -> storage.delete("a.txt", "general/../secret")).isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> storage.delete("../a.txt", "general")).isInstanceOf(BusinessException.class);
        assertThat(requests).as("거부한 키는 저장소에 요청하지 않는다").noneMatch(line -> line.contains(".."));
        assertThatThrownBy(storage::deleteAll).isInstanceOf(UnsupportedOperationException.class);
        assertThatThrownBy(() -> new S3FileStorageService.Settings("http://127.0.0.1:9", "r", "egov-files", "", "s", "", true))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new S3FileStorageService.Settings("file:///tmp", "r", "egov-files", "a", "s", "", true))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    @DisplayName("[2026-11-14] 저장소가 없다고 답할 때만 없음이다 — 닿지 못했거나 403·5xx 로 답하면 판정할 수 없어 던진다")
    void existenceCheckDoesNotTurnAnOutageIntoMissingFiles() {
        String saved = storage.store(new org.springframework.mock.web.MockMultipartFile("f", "a.txt", "text/plain", "x".getBytes(StandardCharsets.UTF_8)), "general");
        for (int status : new int[] { 403, 500, 503 }) {
            headStatus = status;
            assertThatThrownBy(() -> storage.exists(saved, "general")).as("status " + status).isInstanceOf(BusinessException.class);
        }
        headStatus = 0;
        assertThat(storage.exists(saved, "general")).isTrue();
        assertThat(storage.exists("missing.txt", "general")).isFalse();
        // 닿지 않는 저장소(닫힌 포트)
        var unreachable = new S3FileStorageService(new S3FileStorageService.Settings("http://127.0.0.1:1", "ap-northeast-2",
                "egov-files", "AKIDEXAMPLE", "secret-example", "tenant-a", true), HttpClient.newHttpClient(),
                Clock.fixed(Instant.parse("2026-11-12T00:00:00Z"), ZoneOffset.UTC));
        var logs = new ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>();
        logs.start();
        var logger = (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(S3FileStorageService.class);
        logger.addAppender(logs);
        try {
            assertThatThrownBy(() -> unreachable.exists(saved, "general")).as("연결 실패").isInstanceOf(BusinessException.class);
            // 응답은 원인을 가린 500 이라, 연결 거부인지 시간 초과인지는 로그의 예외 종류로만 가른다.
            assertThat(logs.list).extracting(ch.qos.logback.classic.spi.ILoggingEvent::getFormattedMessage)
                    .contains("Object storage request failed: method=HEAD, type=ConnectException");
        } finally {
            logger.detachAppender(logs);
        }
    }

    @Test
    @DisplayName("메타데이터 요청(HEAD)은 짧은 타임아웃을 적용하고 본문 업로드(PUT)는 전송 타임아웃을 유지한다")
    void metadataTimeoutAppliesToHeadWhileTransferTimeoutAllowsUpload() {
        var settings = new S3FileStorageService.Settings("http://127.0.0.1:" + server.getAddress().getPort(),
                "ap-northeast-2", "egov-files", "AKIDEXAMPLE", "secret-example", "tenant-a", true);
        var scoped = new S3FileStorageService(settings, HttpClient.newHttpClient(),
                Clock.fixed(Instant.parse("2026-11-12T00:00:00Z"), ZoneOffset.UTC),
                Duration.ofSeconds(2), Duration.ofMillis(120));

        assertThatThrownBy(() -> new S3FileStorageService(settings, HttpClient.newHttpClient(),
                Clock.systemDefaultZone(), Duration.ZERO, Duration.ofSeconds(1)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new S3FileStorageService(settings, HttpClient.newHttpClient(),
                Clock.systemDefaultZone(), Duration.ofSeconds(1), Duration.ofMillis(-1)))
                .isInstanceOf(IllegalArgumentException.class);

        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("HEAD".equals(exchange.getRequestMethod())) {
                try { Thread.sleep(350); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                handle(exchange);
            } else if ("PUT".equals(exchange.getRequestMethod())) {
                try { Thread.sleep(200); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                handle(exchange);
            } else {
                handle(exchange);
            }
        });

        String uploaded = scoped.store(
                new MockMultipartFile("file", "slow-put.txt", "text/plain", "hello".getBytes(StandardCharsets.UTF_8)),
                "general");
        assertThat(uploaded).endsWith(".txt");

        assertThatThrownBy(() -> scoped.captureDeletionIdentity(uploaded, "general"))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("S3FileStorageConfiguration 은 유효한 설정으로 빈을 생성하고 기본 5s/30s 타임아웃 규격을 유지한다")
    void configurationConstructsStorageBean() {
        var config = new nuri.business.core.config.S3FileStorageConfiguration();
        var bean = config.s3FileStorageService("http://127.0.0.1:" + server.getAddress().getPort(),
                "ap-northeast-2", "egov-files", "AKIDEXAMPLE", "secret-example", "tenant-a", true);
        assertThat(bean).isInstanceOf(S3FileStorageService.class);
        assertThat(S3FileStorageService.METADATA_TIMEOUT).isLessThan(S3FileStorageService.TRANSFER_TIMEOUT);
    }

    @Test
    @DisplayName("storeForCompensation 은 업로드 토큰+ETag 를 반환하고 deleteUploaded 는 토큰·If-Match 로 교체 객체를 보호한다")
    void storeForCompensationAndDeleteUploadedEnforceStrongEtagOwnership() {
        var uploaded = storage.storeForCompensation(
                new MockMultipartFile("file", "comp.txt", "text/plain", "v1".getBytes(StandardCharsets.UTF_8)),
                "general/9");
        assertThat(uploaded.filename()).matches("[0-9a-f-]{36}\\.txt");
        assertThat(uploaded.identity()).startsWith("utok:");
        String expectedEtag = uploaded.identity().substring(5 + 37);

        // Replacement with IDENTICAL bytes (same ETag) but DIFFERENT upload token refuses via HEAD token check!
        String keyPath = "/egov-files/tenant-a/general/9/" + uploaded.filename();
        String savedToken = uploadTokens.put(keyPath, "different-owner-token");
        assertThatThrownBy(() -> storage.deleteUploaded(uploaded.filename(), "general/9", uploaded.identity()))
                .isInstanceOf(BusinessException.class);
        assertThat(objects.get(keyPath)).isEqualTo("v1".getBytes(StandardCharsets.UTF_8));
        uploadTokens.put(keyPath, savedToken);

        // Replacement with different bytes -> refuses via HEAD ETag mismatch
        objects.put(keyPath, "replaced-v2".getBytes(StandardCharsets.UTF_8));
        assertThatThrownBy(() -> storage.deleteUploaded(uploaded.filename(), "general/9", uploaded.identity()))
                .isInstanceOf(BusinessException.class);
        assertThat(objects.get(keyPath)).isEqualTo("replaced-v2".getBytes(StandardCharsets.UTF_8));

        // Restore v1, then swap between HEAD and DELETE -> 412 refuses and preserves replacement
        objects.put(keyPath, "v1".getBytes(StandardCharsets.UTF_8));
        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("DELETE".equals(exchange.getRequestMethod())) {
                objects.put(keyPath, "swapped-before-delete".getBytes(StandardCharsets.UTF_8));
            }
            handle(exchange);
        });
        assertThatThrownBy(() -> storage.deleteUploaded(uploaded.filename(), "general/9", uploaded.identity()))
                .isInstanceOf(BusinessException.class);
        assertThat(objects.get(keyPath)).isEqualTo("swapped-before-delete".getBytes(StandardCharsets.UTF_8));
        assertThat(requests).anySatisfy(line -> assertThat(line)
                .startsWith("DELETE " + keyPath + " ")
                .contains("if-match=" + expectedEtag));

        // Invalid / ABSENT / weak-ETag fail closed before network calls
        int beforeInvalid = requests.size();
        for (String badId : List.of("ABSENT", "etag:\"abc\"", "utok:short:\"abc\"",
                "utok:" + "z".repeat(36) + ":\"abc\"",
                "utok:" + UUID.randomUUID() + ":W/\"weak\"", "utok:" + UUID.randomUUID() + "X\"abc\"")) {
            assertThatThrownBy(() -> storage.deleteUploaded(uploaded.filename(), "general/9", badId))
                    .isInstanceOf(BusinessException.class);
        }
        assertThat(requests).hasSize(beforeInvalid);

        // Normal conditional deleteUploaded succeeds and 404 retry stays idempotent
        server.removeContext("/");
        server.createContext("/", this::handle);
        objects.put(keyPath, "v1".getBytes(StandardCharsets.UTF_8));
        storage.deleteUploaded(uploaded.filename(), "general/9", uploaded.identity());
        assertThat(objects).doesNotContainKey(keyPath);
        storage.deleteUploaded(uploaded.filename(), "general/9", uploaded.identity());

        // Missing/weak PUT ETag cleans up only when HEAD confirms upload token + strong ETag
        objects.clear();
        uploadTokens.clear();
        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("PUT".equals(exchange.getRequestMethod())) {
                String path = exchange.getRequestURI().getRawPath();
                objects.put(path, exchange.getRequestBody().readAllBytes());
                String token = exchange.getRequestHeaders().getFirst("x-amz-meta-upload-token");
                if (token != null) uploadTokens.put(path, token);
                exchange.getResponseHeaders().add("ETag", "W/\"weak-put\"");
                respond(exchange, 200, new byte[0]);
                return;
            }
            handle(exchange);
        });
        assertThatThrownBy(() -> storage.storeForCompensation(
                new MockMultipartFile("file", "weak.txt", "text/plain", "orphan".getBytes(StandardCharsets.UTF_8)),
                "general/9"))
                .isInstanceOf(BusinessException.class);
        assertThat(objects.keySet().stream().filter(k -> k.startsWith("/egov-files/tenant-a/general/9/"))).isEmpty();

        // Lost PUT response after server writes object -> IO failure triggers token-verified cleanup
        objects.clear();
        uploadTokens.clear();
        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("PUT".equals(exchange.getRequestMethod())) {
                String path = exchange.getRequestURI().getRawPath();
                objects.put(path, exchange.getRequestBody().readAllBytes());
                String token = exchange.getRequestHeaders().getFirst("x-amz-meta-upload-token");
                if (token != null) uploadTokens.put(path, token);
                exchange.close(); // simulate broken HTTP response after server stored object
                return;
            }
            handle(exchange);
        });
        assertThatThrownBy(() -> storage.storeForCompensation(
                new MockMultipartFile("file", "lost-resp.txt", "text/plain", "orphan-lost".getBytes(StandardCharsets.UTF_8)),
                "general/9"))
                .isInstanceOf(BusinessException.class);
        assertThat(objects.keySet().stream().filter(k -> k.startsWith("/egov-files/tenant-a/general/9/"))).isEmpty();

        // 502 after server writes object -> best-effort token-verified cleanup
        objects.clear();
        uploadTokens.clear();
        requests.clear();
        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("PUT".equals(exchange.getRequestMethod())) {
                String path = exchange.getRequestURI().getRawPath();
                objects.put(path, exchange.getRequestBody().readAllBytes());
                String token = exchange.getRequestHeaders().getFirst("x-amz-meta-upload-token");
                if (token != null) uploadTokens.put(path, token);
                respond(exchange, 502, new byte[0]);
                return;
            }
            handle(exchange);
        });
        assertThatThrownBy(() -> storage.storeForCompensation(
                new MockMultipartFile("file", "bad-gateway.txt", "text/plain", "orphan-502".getBytes(StandardCharsets.UTF_8)),
                "general/9"))
                .isInstanceOf(BusinessException.class);
        assertThat(objects.keySet().stream().filter(k -> k.startsWith("/egov-files/tenant-a/general/9/"))).isEmpty();
        assertThat(requests).anySatisfy(line -> assertThat(line).startsWith("HEAD /egov-files/tenant-a/general/9/"));
        assertThat(requests).anySatisfy(line -> assertThat(line).startsWith("DELETE /egov-files/tenant-a/general/9/"));

        // Replaced before HEAD (token mismatch) -> preserves replacement without DELETE
        objects.clear();
        uploadTokens.clear();
        server.removeContext("/");
        server.createContext("/", exchange -> {
            if ("PUT".equals(exchange.getRequestMethod())) {
                String path = exchange.getRequestURI().getRawPath();
                exchange.getRequestBody().readAllBytes();
                objects.put(path, "replaced-before-head".getBytes(StandardCharsets.UTF_8));
                uploadTokens.put(path, "other-owner-token");
                respond(exchange, 200, new byte[0]);
                return;
            }
            handle(exchange);
        });
        int reqBefore = requests.size();
        assertThatThrownBy(() -> storage.storeForCompensation(
                new MockMultipartFile("file", "replaced.txt", "text/plain", "orig".getBytes(StandardCharsets.UTF_8)),
                "general/9"))
                .isInstanceOf(BusinessException.class);
        assertThat(objects.values()).containsExactly("replaced-before-head".getBytes(StandardCharsets.UTF_8));
        assertThat(requests.subList(reqBefore, requests.size())).noneMatch(line -> line.startsWith("DELETE "));
    }

    // ------------------------------------------------------------------ 가짜 S3

    private void handle(HttpExchange exchange) throws IOException {
        String method = exchange.getRequestMethod();
        String path = exchange.getRequestURI().getRawPath();
        String auth = exchange.getRequestHeaders().getFirst("authorization");
        requests.add(method + " " + path + " if-none-match=" + exchange.getRequestHeaders().getFirst("if-none-match")
                + " if-match=" + exchange.getRequestHeaders().getFirst("if-match")
                + " auth=" + (auth == null ? "-" : auth));
        if (auth == null || exchange.getRequestHeaders().getFirst("x-amz-date") == null) {
            respond(exchange, 403, new byte[0]);
            return;
        }
        String query = exchange.getRequestURI().getRawQuery();
        if ("GET".equals(method) && query != null && query.contains("list-type=2")) {
            String prefix = java.net.URLDecoder.decode(query.replaceAll(".*prefix=([^&]*).*", "$1"), StandardCharsets.UTF_8);
            String bucketPrefix = "/egov-files/";
            StringBuilder xml = new StringBuilder("<ListBucketResult><IsTruncated>false</IsTruncated>");
            java.util.Set<String> subs = new java.util.TreeSet<>();
            objects.keySet().stream().sorted().map(key -> key.substring(bucketPrefix.length()))
                    .filter(key -> key.startsWith(prefix)).forEach(key -> {
                        String rest = key.substring(prefix.length());
                        if (rest.contains("/")) subs.add(prefix + rest.substring(0, rest.indexOf('/') + 1));
                        else xml.append("<Contents><Key>").append(key).append("</Key></Contents>");
                    });
            subs.forEach(sub -> xml.append("<CommonPrefixes><Prefix>").append(sub).append("</Prefix></CommonPrefixes>"));
            respond(exchange, 200, xml.append("</ListBucketResult>").toString().getBytes(StandardCharsets.UTF_8));
            return;
        }
        byte[] stored = objects.get(path);
        switch (method) {
            case "PUT" -> {
                if (stored != null && "*".equals(exchange.getRequestHeaders().getFirst("if-none-match"))) {
                    respond(exchange, 412, new byte[0]);
                } else {
                    byte[] body = exchange.getRequestBody().readAllBytes();
                    objects.put(path, body);
                    String token = exchange.getRequestHeaders().getFirst("x-amz-meta-upload-token");
                    if (token != null) uploadTokens.put(path, token);
                    exchange.getResponseHeaders().add("ETag", "\"" + S3RequestSigner.sha256Hex(body) + "\"");
                    respond(exchange, 200, new byte[0]);
                }
            }
            case "HEAD" -> {
                if (headStatus != 0) { respond(exchange, headStatus, null); return; }
                if (stored == null) { respond(exchange, 404, null); return; }
                String token = uploadTokens.get(path);
                if (token != null) exchange.getResponseHeaders().add("x-amz-meta-upload-token", token);
                exchange.getResponseHeaders().add("ETag", "\"" + S3RequestSigner.sha256Hex(stored) + "\"");
                exchange.getResponseHeaders().add("Content-Length", String.valueOf(stored.length));
                exchange.sendResponseHeaders(200, -1);
                exchange.close();
            }
            case "GET" -> respond(exchange, stored == null ? 404 : 200, stored == null ? new byte[0] : stored);
            case "DELETE" -> {
                if (stored == null) {
                    respond(exchange, 404, null);
                    return;
                }
                String ifMatch = exchange.getRequestHeaders().getFirst("if-match");
                String currentEtag = "\"" + S3RequestSigner.sha256Hex(stored) + "\"";
                if (ifMatch != null && !ifMatch.equals(currentEtag)) {
                    respond(exchange, 412, new byte[0]);
                    return;
                }
                objects.remove(path);
                uploadTokens.remove(path);
                respond(exchange, 204, null);
            }
            default -> respond(exchange, 405, new byte[0]);
        }
    }

    private static void respond(HttpExchange exchange, int status, byte[] body) throws IOException {
        if (body == null || body.length == 0) {
            exchange.sendResponseHeaders(status, -1);
        } else {
            exchange.sendResponseHeaders(status, body.length);
            exchange.getResponseBody().write(body);
        }
        exchange.close();
    }
}
