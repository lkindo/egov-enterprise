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
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.TransactionDefinition;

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
    @Autowired private nuri.business.service.file.AttachmentQuota quota;
    @Autowired private jakarta.persistence.EntityManagerFactory entityManagerFactory;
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
        jdbc.update("DELETE FROM tb_file_detail WHERE atch_file_sn IN "
                + "(SELECT atch_file_sn FROM tb_file_master WHERE frst_rgtr_id=?)", actor);
        jdbc.update("DELETE FROM tb_file_master WHERE frst_rgtr_id=?", actor);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", actor);
    }

    /**
     * 카탈로그 단언과 마이그레이션 재실행은 V2 체인을 적용한 PostgreSQL 에서만 본다 — 벤더 프로젝트와 재사용 생성물은 기준선에서 시작해
     * V2_159 본문이 없다. 각 상황은 트랜잭션 안에서 만들고 되돌린다(PostgreSQL DDL 은 트랜잭션에 묶인다). 카탈로그 조작(pg_index)은 시험
     * 컨테이너의 superuser 로만 한다.
     */
    @Test
    @DisplayName("V2_159 등록자 인덱스는 유효하고, 본문은 유효한 같은 인덱스는 건너뛰며 쓸 수 없거나 정의가 다른 같은 이름에서는 멈춘다")
    void registrantIndexIsValidAndMigrationGuardsUnusableIndexes() throws Exception {
        if (!VendorTestSql.isPostgresql(jdbc)) {
            return;
        }
        assertValidRegistrantIndex(jdbc.queryForMap("SELECT i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition "
                + "FROM pg_index i WHERE i.indexrelid = 'ix_tb_file_master_frst_rgtr_id'::regclass"));
        String script;
        try (var in = getClass().getClassLoader().getResourceAsStream("db/migration/V2_159__index_file_master_registrant.sql")) {
            if (in == null) {
                return; // 기준선에서 시작한 프로젝트에는 V2_159 본문이 없다 — 위 인덱스 단언이 기준선의 결과를 본다.
            }
            script = new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        }
        try (java.sql.Connection conn = jdbc.getDataSource().getConnection(); java.sql.Statement st = conn.createStatement()) {
            conn.setAutoCommit(false);
            try {
                // (가) 유효한 같은 인덱스가 이미 있다 — 생성문 없이 통과한다.
                st.execute(script);
                conn.rollback();

                // (나) 같은 이름인데 정의가 다르다 — 멈춘다.
                st.execute("DROP INDEX ix_tb_file_master_frst_rgtr_id");
                st.execute("CREATE INDEX ix_tb_file_master_frst_rgtr_id ON tb_file_master (use_yn)");
                assertThatThrownBy(() -> st.execute(script)).hasMessageContaining("정의가 다릅니다");
                conn.rollback();

                // (나-2) 같은 열이지만 UNIQUE — 멈춘다(받아들이면 같은 사람의 두 번째 묶음 생성이 유일성 위반으로 실패한다).
                //   기존 행이 겹칠 수 있어 실제로 만들지 않고 카탈로그 표지로 만든다(pg_get_indexdef 가 UNIQUE 로 읽는다).
                st.execute("UPDATE pg_index SET indisunique = true WHERE indexrelid = 'ix_tb_file_master_frst_rgtr_id'::regclass");
                assertThatThrownBy(() -> st.execute(script)).hasMessageContaining("정의가 다릅니다");
                conn.rollback();

                // (다) 같은 이름이 INVALID(CONCURRENTLY 실패 잔여) — 멈춘다(건너뛰어 인덱스 없는 성공 이력을 남기지 않는다).
                st.execute("UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'ix_tb_file_master_frst_rgtr_id'::regclass");
                assertThatThrownBy(() -> st.execute(script)).hasMessageContaining("INVALID");
                conn.rollback();

                // (라) 없다 — 만든다.
                st.execute("DROP INDEX ix_tb_file_master_frst_rgtr_id");
                st.execute(script);
                try (var rs = st.executeQuery("SELECT i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) "
                        + "FROM pg_index i WHERE i.indexrelid = 'ix_tb_file_master_frst_rgtr_id'::regclass")) {
                    assertThat(rs.next()).isTrue();
                    assertValidRegistrantIndex(java.util.Map.of("indisvalid", rs.getBoolean(1), "indisready", rs.getBoolean(2),
                            "definition", rs.getString(3)));
                }
            } finally {
                conn.rollback();
                conn.setAutoCommit(true);
            }
        }
    }

    private static void assertValidRegistrantIndex(java.util.Map<String, Object> index) {
        assertThat(index.get("indisvalid")).as("INVALID 인덱스는 조회가 쓰지 못한다").isEqualTo(true);
        assertThat(index.get("indisready")).isEqualTo(true);
        assertThat((String) index.get("definition")).endsWith("ON public.tb_file_master USING btree (frst_rgtr_id)");
    }

    @Test
    @DisplayName("이관한 첨부처럼 상세 등록자가 비어도 마스터 등록자(업로더)로 센다")
    void countsByMasterRegistrantEvenWhenDetailRegistrantIsEmpty() throws Exception {
        Long legacy = files.uploadFiles(List.of(text("legacy.txt")));
        jdbc.update("UPDATE tb_file_detail SET frst_rgtr_id = NULL WHERE atch_file_sn = ?", legacy);

        assertThatThrownBy(() -> files.uploadFiles(List.of(text("next.txt"))))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("(지금 0.5MB 사용)");
    }

    @Test
    @DisplayName("업로드 중 계정 행이 사라지면 줄을 세울 수 없어 거부하고 묶음·파일을 남기지 않는다")
    void rejectsWhenTheUploaderRowIsGone() {
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", actor);

        assertThatThrownBy(() -> files.uploadFiles(List.of(text("orphan.txt"))))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.ACCESS_DENIED);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_file_master WHERE frst_rgtr_id=?", Long.class, actor)).isZero();
    }

    @Test
    void standalonePrecheckReleasesThePersistenceContextBeforeUploadNeedsAWriteConnection() {
        var scope = new TransactionTemplate(manager);
        scope.setPropagationBehavior(TransactionDefinition.PROPAGATION_SUPPORTS);
        scope.executeWithoutResult(status -> {
            assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
            quota.precheck(1L);
            assertThat(TransactionSynchronizationManager.hasResource(entityManagerFactory)).isFalse();
        });
    }

    @Test
    void usageAndReclaimOnlyExposeTheCurrentUploadersUnusedFile() throws Exception {
        Long first = files.uploadFiles(List.of(text("retry.txt")));
        var page = org.springframework.data.domain.PageRequest.of(0, 10);
        var usage = files.getMyAttachmentUsage(page);
        assertThat(usage.getUsedBytes()).isEqualTo(SIX_HUNDRED_KB);
        assertThat(usage.getLimitBytes()).isEqualTo(1024L * 1024);
        assertThat(usage.getPage()).isEqualTo(1);
        assertThat(usage.getTotalPage()).isEqualTo(1);
        var id = details.findByFileMasterAtchFileSnAndAtchFileSeq(first, 1).orElseThrow().getId();
        assertThat(usage.getList()).singleElement().satisfies(item -> {
            assertThat(item.detailId()).isEqualTo(id);
            assertThat(item.originalName()).isEqualTo("retry.txt");
        });
        var other = CustomUserDetails.builder().userId(actor + "B").esntlId(actor + "B").enabled(true)
                .lockAt("N").groups(List.of()).permissions(List.of()).authorizationVersion("quota-fixture").build();
        var current = SecurityContextHolder.getContext().getAuthentication();
        try {
            SecurityContextHolder.getContext().setAuthentication(
                    new UsernamePasswordAuthenticationToken(other, null, other.getAuthorities()));
            assertThat(files.getMyAttachmentUsage(page).getList()).isEmpty();
            assertThatThrownBy(() -> files.reclaimUnusedFile(id)).isInstanceOf(BusinessException.class);
        } finally {
            SecurityContextHolder.getContext().setAuthentication(current);
        }
        // 모든 구성에 있는 부서 업무로 귀속을 확인하고 팝업 포함 구성에서는 URL 연결도 확인한다.
        jdbc.update("INSERT INTO tb_dept_task_info(dept_task_nm,atch_file_sn,frst_rgtr_id) VALUES (?,?,?)",
                "quota fixture", first, actor);
        try {
            assertLinkedFileIsProtected(id);
        } finally {
            jdbc.update("DELETE FROM tb_dept_task_info WHERE frst_rgtr_id=? AND atch_file_sn=?", actor, first);
        }
        if (VendorTestSql.tableExists(jdbc, "tb_popup_info")) {
            for (String prefix : List.of("/api/v1/files/", "/api/v1/files/download?fileId=")) {
                String url = prefix + first;
                jdbc.update("INSERT INTO tb_popup_info(popup_ttl_nm,file_url,ntce_yn,frst_rgtr_id) VALUES (?,?,?,?)",
                        "quota fixture", url, "N", actor);
                try {
                    assertLinkedFileIsProtected(id);
                } finally {
                    jdbc.update("DELETE FROM tb_popup_info WHERE frst_rgtr_id=? AND file_url=?", actor, url);
                }
            }
        }
        deletionJobs.add(id.toString());
        files.reclaimUnusedFile(id);
        assertThat(files.getMyAttachmentUsage(page).getUsedBytes()).isZero();
        assertThat(files.getMyAttachmentUsage(page).getTotal()).isZero();
    }

    private void assertLinkedFileIsProtected(UUID id) {
        var linked = files.getMyAttachmentUsage(org.springframework.data.domain.PageRequest.of(0, 10));
        assertThat(linked.getUsedBytes()).isEqualTo(SIX_HUNDRED_KB);
        assertThat(linked.getList()).singleElement().satisfies(item -> {
            assertThat(item.detailId()).isNull();
            assertThat(item.originalName()).isNull();
            assertThat(item.sizeBytes()).isEqualTo(SIX_HUNDRED_KB);
        });
        assertThatThrownBy(() -> files.reclaimUnusedFile(id)).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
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
        return details.sumFileSizeByUploader(actor);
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
