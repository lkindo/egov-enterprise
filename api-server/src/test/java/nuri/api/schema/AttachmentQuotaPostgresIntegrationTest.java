package nuri.api.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.service.file.FileService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 사람당 첨부 저장 한도(ADR-0064)를 실제 PostgreSQL·저장소로 본다 — 커밋된 첨부의 합으로 세고, 지우면 다시 쓸 수 있으며, 같은 사람의 동시
 * 업로드는 사용자 행 잠금에서 한 줄로 서서 함께 한도를 넘지 못한다. 한도는 1MB 로 줄이고 600KB 파일로 경계를 만든다.
 */
@Tag("schema-validation")
@SpringBootTest(properties = {"nuri.durable-work.enabled=false", "file.upload.user-quota-mb=1"})
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class AttachmentQuotaPostgresIntegrationTest {

    private static final int SIX_HUNDRED_KB = 600 * 1024;

    @TempDir static Path storageRoot;

    @DynamicPropertySource
    static void storage(DynamicPropertyRegistry properties) {
        properties.add("file.upload.path", () -> storageRoot.toString());
    }

    @Autowired private FileService files;
    @Autowired private FileDetailRepository details;
    @Autowired private PlatformTransactionManager manager;
    @Autowired private JdbcTemplate jdbc;

    private String actor;
    private final List<String> deletionJobs = new java.util.ArrayList<>();

    @BeforeEach
    void uploaderWithAUserRow() {
        actor = "AQ" + UUID.randomUUID().toString().substring(0, 8);
        jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd) "
                + "VALUES(?,?,'quota fixture','!authentication-disabled!','P','N',to_char(CURRENT_DATE,'YYYYMMDD'))"), actor, actor);
        var principal = CustomUserDetails.builder().userId(actor).esntlId(actor).enabled(true).lockAt("N")
                .groups(List.of()).permissions(List.of()).authorizationVersion("quota-fixture").build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @AfterEach
    void cleanupOwnFixtures() {
        SecurityContextHolder.clearContext();
        for (String job : deletionJobs) {
            jdbc.update("DELETE FROM tb_sys_job WHERE job_mng_no=?", job);
        }
        jdbc.update("DELETE FROM tb_file_detail WHERE frst_rgtr_id=?", actor);
        jdbc.update("DELETE FROM tb_file_master WHERE frst_rgtr_id=?", actor);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", actor);
    }

    @Test
    @DisplayName("등록자 인덱스가 있다(V2_159)")
    void registrantIndexExists() {
        // 카탈로그 단언은 V2 체인을 적용한 PostgreSQL 에서만 본다 — 벤더 프로젝트는 번역한 기준선에서 시작한다.
        org.junit.jupiter.api.Assumptions.assumeTrue(VendorTestSql.isPostgresql(jdbc));
        assertThat(jdbc.queryForObject(
                "SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_tb_file_detail_frst_rgtr_id'", String.class))
                .contains("ON public.tb_file_detail").contains("(frst_rgtr_id)");
    }

    @Test
    @DisplayName("커밋된 첨부의 합으로 세어 넘는 업로드는 남기지 않고, 첨부를 지우면 다시 올릴 수 있다")
    void countsCommittedUploadsAndFreesSpaceOnDelete() throws Exception {
        Long first = files.uploadFiles(List.of(text("first.txt")));

        assertThatThrownBy(() -> files.uploadFiles(List.of(text("second.txt"))))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("1MB 까지")
                .extracting("errorCode").isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(usedBytes()).isEqualTo(SIX_HUNDRED_KB);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_file_master WHERE frst_rgtr_id=?", Long.class, actor))
                .as("사전 검사가 거부해 새 묶음을 만들지 않는다").isEqualTo(1L);

        deletionJobs.add(details.findByFileMasterAtchFileSnAndAtchFileSeq(first, 1).orElseThrow().getId().toString());
        files.deleteFile(first, 1);
        assertThat(usedBytes()).isZero();

        files.uploadFiles(List.of(text("again.txt")));
        assertThat(usedBytes()).isEqualTo(SIX_HUNDRED_KB);
    }

    @Test
    @DisplayName("같은 사람의 동시 업로드는 사용자 행 잠금을 기다린 뒤 앞 업로드가 커밋한 합으로 거부된다")
    void concurrentUploadsOfOnePersonQueueOnTheUserRow() throws Exception {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        var applied = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var firstPid = new AtomicInteger();
        try (var executor = Executors.newFixedThreadPool(2)) {
            // 앞 업로드: 게시글 저장처럼 바깥 트랜잭션 안에서 올리고, 커밋하기 전에 멈춘다(사용자 행 잠금을 쥔 채).
            Future<?> first = executor.submit(() -> as(authentication, () -> new TransactionTemplate(manager).executeWithoutResult(status -> {
                firstPid.set(VendorTestSql.sessionId(jdbc));
                upload("first.txt");
                details.flush();
                applied.countDown();
                await(release);
            })));
            Future<?> second;
            try {
                boolean ready = applied.await(15, TimeUnit.SECONDS);
                if (!ready && first.isDone()) first.get();
                assertThat(ready).as("앞 업로드가 커밋 전에 멈췄다").isTrue();
                // 뒤 업로드: 파일 API 처럼 트랜잭션 밖에서 올린다. 사전 검사는 앞 업로드의 미커밋 행을 보지 못해 지나간다.
                second = executor.submit(() -> as(authentication, () -> upload("second.txt")));
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                boolean waiting;
                do {
                    waiting = VendorTestSql.waitersBehind(jdbc, firstPid.get()) > 0;
                    if (!waiting && second.isDone()) second.get();
                    if (!waiting) Thread.sleep(20);
                } while (!waiting && System.nanoTime() < deadline);
                assertThat(waiting).as("뒤 업로드가 앞 업로드의 사용자 행 잠금 뒤에서 기다린다").isTrue();
            } finally {
                release.countDown();
            }
            first.get(15, TimeUnit.SECONDS);
            assertThatThrownBy(() -> second.get(15, TimeUnit.SECONDS))
                    .isInstanceOf(ExecutionException.class)
                    .cause().isInstanceOf(BusinessException.class)
                    .hasMessageContaining("(지금 0.5MB 사용)");
        }
        assertThat(usedBytes()).isEqualTo(SIX_HUNDRED_KB);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_file_master WHERE frst_rgtr_id=?", Long.class, actor))
                .as("거부된 뒤 업로드는 빈 묶음을 남기지 않는다").isEqualTo(1L);
    }

    private long usedBytes() {
        return details.sumFileSizeByRegistrant(actor);
    }

    private void upload(String name) {
        try {
            files.uploadFiles(List.of(text(name)));
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    private static MockMultipartFile text(String name) {
        byte[] content = new byte[SIX_HUNDRED_KB];
        Arrays.fill(content, (byte) 'a');
        return new MockMultipartFile("files", name, "text/plain", content);
    }

    private static void as(Authentication authentication, Runnable action) {
        SecurityContextHolder.getContext().setAuthentication(authentication);
        try {
            action.run();
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(25, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }
}
