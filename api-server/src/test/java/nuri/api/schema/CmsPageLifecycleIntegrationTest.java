package nuri.api.schema;

import nuri.business.core.harness.QueryCountInspector;
import nuri.business.domain.file.FileMasterRepository;
import nuri.business.service.cms.CmsHomeService;
import nuri.business.service.cms.CmsPageAdminService;
import nuri.business.service.cms.CmsPageReadService;
import nuri.business.service.cms.dto.CmsHomeUpdateRequest;
import nuri.business.service.cms.dto.CmsPageCreateRequest;
import nuri.business.service.cms.dto.CmsPageDetailDto;
import nuri.business.service.cms.dto.CmsPageDraftRequest;
import nuri.business.service.cms.dto.CmsPagePublishRequest;
import nuri.business.service.cms.dto.CmsPagePurgeRequest;
import nuri.business.service.cms.dto.CmsPageStateRequest;
import nuri.business.service.cms.dto.CmsPageSummaryDto;
import nuri.business.service.cms.dto.CmsRevisionPurgeRequest;
import nuri.business.service.cms.dto.CmsRevisionSummaryDto;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.deptjob.dto.DeptJobDto;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 콘텐츠 페이지 수명주기를 실제 PostgreSQL 에서 서비스로 돌린다(ADR-0042). 단위 시험이 목으로 대신한 세 가지를 여기서 본다:
 * 목록 상태 조건의 jsonb 비교·LIKE 이스케이프, 미완성 칸을 받은 초안의 게시 차단, 그리고 게시본 불변 트리거의 파기 예외(V2_143)가
 * 같은 트랜잭션의 표시로만 열리고 수정은 계속 막는지.
 */
@Tag("schema-validation")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@org.springframework.context.annotation.Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
@DisplayName("콘텐츠 페이지 수명주기 — 초안 판정·상태 목록·삭제·파기(PostgreSQL)")
class CmsPageLifecycleIntegrationTest {

    private static final List<String> EDITOR_PERMISSIONS = List.of("CMS_ADMIN_READ", "CMS_UPDATE", "CMS_PUBLISH",
            "CMS_HOME_UPDATE", "CMS_PURGE", "FILE_UPLOAD");

    @Autowired private CmsPageAdminService adminService;
    @Autowired private CmsPageReadService readService;
    @Autowired private CmsHomeService homeService;
    @Autowired private DeptJobService deptJobService;
    @Autowired private FileMasterRepository fileMasters;
    @Autowired private SensitiveAuditPort sensitiveAudit;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private javax.sql.DataSource dataSource;
    @Autowired private jakarta.persistence.EntityManager entityManager;

    private String suffix;
    private String login;
    private final List<Long> deptTasks = new ArrayList<>();
    private final List<String> deptJobUsers = new ArrayList<>();
    private final List<Long> pages = new ArrayList<>();
    private final List<Long> attachments = new ArrayList<>();
    /** 시험이 만든 파일 상세 id. 파기·초안 정리가 파일을 지우면 이 id 로 실물 삭제 작업(FILE_DELETE)이 쌓인다. */
    private final List<String> fileDetails = new ArrayList<>();
    private final List<String> auditRequestIds = new ArrayList<>();

    @BeforeEach
    void signIn() {
        suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        login = "cms" + suffix;
        var principal = CustomUserDetails.builder().userId(login).esntlId("CMSE" + suffix).enabled(true)
                .permissions(EDITOR_PERMISSIONS).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @AfterEach
    void cleanUp() {
        RequestContextHolder.resetRequestAttributes();
        SecurityContextHolder.clearContext();
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            VendorTestSql.permitLedgerDeletion(jdbc, "nuri.cms_purge");
            for (Long deptTask : deptTasks) {
                jdbc.update("UPDATE tb_dept_task_info SET atch_file_sn = NULL WHERE dept_task_sn = ?", deptTask);
                jdbc.update("DELETE FROM tb_dept_task_info WHERE dept_task_sn = ?", deptTask);
            }
            for (String userId : deptJobUsers) {
                jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", userId);
            }
            for (Long page : pages) {
                jdbc.update("UPDATE tb_cms_site_stng SET conts_sn = NULL WHERE conts_sn = ?", page);
                jdbc.update("UPDATE tb_cms_conts SET conts_rvsn_sn = NULL WHERE conts_sn = ?", page);
                jdbc.update("DELETE FROM tb_cms_conts_rvsn_file WHERE conts_sn = ?", page);
                jdbc.update("DELETE FROM tb_cms_conts_rvsn WHERE conts_sn = ?", page);
                jdbc.update("DELETE FROM tb_cms_conts_file WHERE conts_sn = ?", page);
                jdbc.update("DELETE FROM tb_cms_conts WHERE conts_sn = ?", page);
            }
            for (Long attachment : attachments) {
                jdbc.update("DELETE FROM tb_file_detail WHERE atch_file_sn = ?", attachment);
                jdbc.update("DELETE FROM tb_file_master WHERE atch_file_sn = ?", attachment);
            }
            // 남은 실물 삭제 작업을 지운다 — 같은 DB 를 쓰는 다른 시험의 dispatchOne() 이 가장 오래된 대기 작업으로 이것을 집어
            // 자기 작업을 처리하지 못한다(FileDeletionDurabilityIntegrationTest 가 이 시험 뒤에 돌면 실패했다).
            for (String fileDetail : fileDetails) {
                jdbc.update("DELETE FROM tb_sys_job WHERE job_se_nm = 'FILE_DELETE' AND job_mng_no = ?", fileDetail);
            }
            VendorTestSql.revokeLedgerPermit(jdbc, "nuri.cms_purge");
        });
        AuditLedgerFixtures.delete(jdbc,
                "DELETE FROM tb_sys_adt_log WHERE job_nm IN ('CMS_PAGE_DELETE', 'CMS_PAGE_PURGE') AND adt_cn LIKE ?",
                "%" + suffix + "%");
        for (String requestId : auditRequestIds) {
            AuditLedgerFixtures.delete(jdbc, "DELETE FROM tb_sys_adt_log WHERE dmnd_idntfr = ?", requestId);
        }
    }

    private static Map<String, Object> document(Map<String, Object> cell) {
        return Map.of("schemaVersion", 1, "sections", List.of(Map.of("id", "a", "label", "", "layout", "one",
                "tone", "default", "spacing", "normal", "cells", List.of(cell))));
    }

    private static Map<String, Object> text(String value) {
        return Map.of("kind", "rich", "doc", Map.of("type", "doc", "content", List.of(
                Map.of("type", "paragraph", "content", List.of(Map.of("type", "text", "text", value))))));
    }

    private static Map<String, Object> image(long atchFileSn, String alt) {
        return Map.of("kind", "image", "atchFileSn", atchFileSn, "alt", alt, "decorative", false, "caption", "");
    }

    private long createPage(String path, Map<String, Object> document) {
        long page = adminService.createPage(CmsPageCreateRequest.builder().contsPathNm(path + "-" + suffix)
                .contsTtl("안내 " + path).document(document).build());
        pages.add(page);
        return page;
    }

    private CmsPageDetailDto save(long page, Map<String, Object> document) {
        CmsPageDetailDto current = adminService.getPage(page);
        return adminService.saveDraft(page, CmsPageDraftRequest.builder().contsPathNm(current.contsPathNm())
                .contsTtl(current.contsTtl()).document(document).version(current.version()).build());
    }

    private CmsPageDetailDto publish(long page) {
        return adminService.publish(page, CmsPagePublishRequest.builder().version(adminService.getPage(page).version()).build());
    }

    private long uploadedImage() {
        long atchFileSn = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_file_master (use_yn, frst_rgtr_id) VALUES ('Y', ?)", "atch_file_sn", login);
        attachments.add(atchFileSn);
        fileDetails.add(VendorTestSql.insertTextKey(jdbc, "INSERT INTO tb_file_detail (atch_file_sn, atch_file_seq, file_sz, strg_file_nm,"
                + " orgnl_file_nm, file_strg_path, file_estn) VALUES (?, 1, 10, ?, 'a.png', 'general/cms-it', 'png')", "file_detail_id", atchFileSn, "cms-it-" + atchFileSn + ".png"));
        return atchFileSn;
    }

    private List<String> listed(String status) {
        return adminService.getPages(suffix, status, PageRequest.of(0, 50)).getContent().stream()
                .map(CmsPageSummaryDto::contsPathNm).toList();
    }

    private long count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Long.class, args);
    }

    /** 요약을 게시본과 현재 행에 직접 넣는다 — 저장 경로는 빈 요약을 정규화해 NULL 경계를 만들 수 없다. */
    private void pageWithSummary(String path, String published, String draft) {
        long page = createPage(path, document(text("본문")));
        jdbc.update("UPDATE tb_cms_conts SET conts_expln = ? WHERE conts_sn = ?", published, page);
        publish(page);
        jdbc.update("UPDATE tb_cms_conts SET conts_expln = ? WHERE conts_sn = ?", draft, page);
    }

    @Test
    @DisplayName("게시 대기의 요약 비교 — NULL 과 빈 문자열은 같고, 한쪽만 값이 있으면 다르다")
    void pendingSummaryComparisonIsNullSafe() {
        pageWithSummary("null-to-value", null, "새 요약");
        pageWithSummary("value-to-null", "옛 요약", null);
        pageWithSummary("value-to-other", "옛 요약", "새 요약");
        pageWithSummary("both-null", null, null);
        pageWithSummary("empty-to-null", "", null);
        pageWithSummary("null-to-empty", null, "");
        pageWithSummary("same-value", "요약", "요약");

        assertThat(listed("PENDING")).containsExactlyInAnyOrder("null-to-value-" + suffix, "value-to-null-" + suffix,
                "value-to-other-" + suffix);
    }

    @Test
    @DisplayName("목록 상태 — 초안·게시 중·게시 대기(jsonb 비교)·게시 중지를 가르고, 검색어의 % 를 글자 그대로 찾는다")
    void statusFiltersSeparateDraftsPendingAndUnpublishedPages() {
        long draft = createPage("draft", document(text("초안")));
        long changed = createPage("changed", document(text("게시본")));
        long unchanged = createPage("unchanged", document(text("그대로")));
        long stopped = createPage("stopped", document(text("내림")));
        publish(changed);
        publish(unchanged);
        publish(stopped);
        save(changed, document(text("고친 내용")));
        // 같은 문서를 키 순서만 바꿔 다시 저장해도 jsonb 는 같은 값이다 — 게시 대기로 보이면 안 된다.
        save(unchanged, Map.of("sections", List.of(Map.of("cells", List.of(text("그대로")), "spacing", "normal",
                "tone", "default", "layout", "one", "label", "", "id", "a")), "schemaVersion", 1));
        adminService.unpublish(stopped, CmsPageStateRequest.builder().version(adminService.getPage(stopped).version()).build());

        assertThat(listed("DRAFT")).containsExactly("draft-" + suffix);
        assertThat(listed("PENDING")).containsExactlyInAnyOrder("draft-" + suffix, "changed-" + suffix);
        assertThat(listed("UNPUBLISHED")).containsExactly("stopped-" + suffix);
        assertThat(listed("PUBLISHED")).containsExactlyInAnyOrder("changed-" + suffix, "unchanged-" + suffix);
        assertThat(adminService.getPage(stopped).status()).isEqualTo("UNPUBLISHED");
        assertThat(adminService.getPages("%", "ACTIVE", PageRequest.of(0, 50)).getContent())
                .as("% 는 와일드카드가 아니다").noneMatch(row -> row.contsPathNm().endsWith(suffix));
        assertThat(readService.getPublishedPages("안내 changed", PageRequest.of(0, 10)).getContent())
                .extracting(row -> row.contsPathNm()).contains("changed-" + suffix);
        assertThat(readService.getPublishedPages("안내 stopped", PageRequest.of(0, 10)).getContent())
                .as("게시를 멈춘 페이지는 안내 목록에 없다").noneMatch(row -> row.contsPathNm().endsWith(suffix));
        assertThat(draft).isPositive();
    }

    @Test
    @DisplayName("미완성 칸은 초안으로 저장되고 게시는 막히며, 초안에서 뺀 이미지는 귀속과 파일이 함께 정리된다")
    void draftsKeepUnfinishedCellsAndReleaseRemovedImages() {
        long kept = uploadedImage();
        long removed = uploadedImage();
        long page = createPage("gaps", Map.of("schemaVersion", 1, "sections", List.of(Map.of("id", "a", "label", "",
                "layout", "two", "tone", "default", "spacing", "normal",
                "cells", List.of(image(kept, "안내도"), image(removed, "약도"))))));
        assertThat(count("SELECT count(*) FROM tb_cms_conts_file WHERE conts_sn = ?", page)).isEqualTo(2);

        save(page, Map.of("schemaVersion", 1, "sections", List.of(Map.of("id", "a", "label", "", "layout", "two",
                "tone", "default", "spacing", "normal", "cells", List.of(image(kept, ""), image(0, ""))))));

        assertThat(count("SELECT count(*) FROM tb_cms_conts_file WHERE conts_sn = ? AND atch_file_sn = ?", page, removed))
                .as("초안에서 뺀 이미지의 귀속").isZero();
        assertThat(count("SELECT count(*) FROM tb_file_master WHERE atch_file_sn = ?", removed))
                .as("다른 참조가 없는 첨부는 파일까지 지운다").isZero();
        assertThat(count("SELECT count(*) FROM tb_file_master WHERE atch_file_sn = ?", kept)).isEqualTo(1);
        assertThatThrownBy(() -> publish(page))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("이미지 설명");
        assertThat(count("SELECT count(*) FROM tb_cms_conts_rvsn WHERE conts_sn = ?", page)).isZero();
    }

    @Test
    @DisplayName("한 번도 게시하지 않은 페이지는 지울 수 있고, 게시한 적이 있으면 지울 수 없다")
    void onlyNeverPublishedPagesCanBeDeleted() {
        long image = uploadedImage();
        long draft = createPage("delete-me", document(image(image, "그림")));
        long published = createPage("keep-me", document(text("본문")));
        publish(published);

        adminService.deleteDraftPage(draft, adminService.getPage(draft).version());

        assertThat(count("SELECT count(*) FROM tb_cms_conts WHERE conts_sn = ?", draft)).isZero();
        assertThat(count("SELECT count(*) FROM tb_file_master WHERE atch_file_sn = ?", image)).isZero();
        assertThatThrownBy(() -> adminService.deleteDraftPage(published, adminService.getPage(published).version()))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("게시한 적이 있는 페이지");
    }

    @Test
    @DisplayName("게시 이력 요약은 초안·게시본의 본문을 읽지 않고 게시 순번과 현재 게시본을 알려 준다")
    void revisionHistoryReadsMetadataWithoutDocumentBodies() {
        long page = createPage("history", document(text("초판 본문")));
        assertThat(adminService.getRevisions(page)).isEmpty();
        assertThatThrownBy(() -> adminService.getRevisions(-1L))
                .isInstanceOfSatisfying(BusinessException.class,
                        e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND));
        publish(page);
        save(page, document(text("개정 본문")));
        publish(page);

        List<CmsRevisionSummaryDto> history;
        List<String> sql;
        QueryCountInspector.start();
        try {
            history = adminService.getRevisions(page);
            sql = QueryCountInspector.getQueries();
        } finally {
            QueryCountInspector.clear();
        }

        assertThat(history).extracting(CmsRevisionSummaryDto::revisionNumber).containsExactly(2L, 1L);
        assertThat(history).extracting(CmsRevisionSummaryDto::current).containsExactly(true, false);
        assertThat(sql).as("게시 이력 조회 중 실행한 SQL").isNotEmpty()
                .allSatisfy(statement -> assertThat(statement).doesNotContainIgnoringCase("conts_doc_cn"));
    }

    @Test
    @DisplayName("지난 게시본 파기는 그 게시본만 지우고 뒤 번호를 당기며, 처리 근거 번호를 감사에 남긴다")
    void purgingAnOldRevisionRemovesOnlyThatRevision() {
        long page = createPage("purge-revision", document(text("v1 개인정보")));
        publish(page);
        save(page, document(text("v2 고친 본")));
        publish(page);
        List<CmsRevisionSummaryDto> before = adminService.getRevisions(page);
        Long oldRevision = before.get(1).contsRvsnSn();
        Integer versionBefore = adminService.getPage(page).version();

        CmsPageDetailDto after = adminService.purgeRevision(page, oldRevision, CmsRevisionPurgeRequest.builder()
                .version(adminService.getPage(page).version()).caseReference("INC-" + suffix).build());

        assertThat(count("SELECT count(*) FROM tb_cms_conts_rvsn WHERE conts_rvsn_sn = ?", oldRevision)).isZero();
        assertThat(after.revisionCount()).isEqualTo(1);
        assertThat(after.publishedRevision().revisionNumber()).as("뒤 번호가 당겨진다").isEqualTo(1);
        assertThat(after.version()).as("열린 편집기가 409 로 다시 읽도록 버전이 오른다").isGreaterThan(versionBefore);
        assertThat(count("SELECT count(*) FROM tb_sys_adt_log WHERE job_nm = 'CMS_REVISION_PURGE'"
                + " AND adt_cn LIKE ?", "%reference=INC-" + suffix + "%")).isEqualTo(1);
        assertThatThrownBy(() -> adminService.purgeRevision(page, after.publishedRevision().contsRvsnSn(),
                CmsRevisionPurgeRequest.builder().version(adminService.getPage(page).version())
                        .caseReference("INC-" + suffix).build()))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("지금 사용자에게 보이는 게시본");
        adminService.unpublish(page, CmsPageStateRequest.builder().version(adminService.getPage(page).version()).build());
        assertThatThrownBy(() -> adminService.purgeRevision(page, after.publishedRevision().contsRvsnSn(),
                CmsRevisionPurgeRequest.builder().version(adminService.getPage(page).version())
                        .caseReference("INC-" + suffix).build()))
                .as("남은 마지막 게시본은 페이지 파기로만 지운다")
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("남은 게시본이 하나뿐");
        assertThat(adminService.getPage(page).status()).isEqualTo("UNPUBLISHED");
    }

    @Test
    @DisplayName("페이지 파기는 게시 중지 뒤에만 되고, 초안·게시본·첨부를 모두 지운다")
    void purgingAPageRemovesEverything() {
        long image = uploadedImage();
        long page = createPage("purge-page", document(image(image, "개인정보가 담긴 그림")));
        publish(page);
        CmsPagePurgeRequest purge = CmsPagePurgeRequest.builder().contsPathNm("purge-page-" + suffix)
                .caseReference("INC-" + suffix).build();

        purge.setVersion(adminService.getPage(page).version());
        assertThatThrownBy(() -> adminService.purgePage(page, purge))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("게시를 먼저 중지");

        adminService.unpublish(page, CmsPageStateRequest.builder().version(adminService.getPage(page).version()).build());
        purge.setVersion(adminService.getPage(page).version());
        adminService.purgePage(page, purge);

        assertThat(count("SELECT count(*) FROM tb_cms_conts WHERE conts_sn = ?", page)).isZero();
        assertThat(count("SELECT count(*) FROM tb_cms_conts_rvsn WHERE conts_sn = ?", page)).isZero();
        assertThat(count("SELECT count(*) FROM tb_cms_conts_file WHERE conts_sn = ?", page)).isZero();
        assertThat(count("SELECT count(*) FROM tb_file_master WHERE atch_file_sn = ?", image)).isZero();
        assertThat(count("SELECT count(*) FROM tb_sys_adt_log WHERE job_nm = 'CMS_PAGE_PURGE'"
                + " AND adt_cn LIKE ? AND adt_cn LIKE ?", "%reference=INC-" + suffix + "%", "%purge-page-" + suffix + "%"))
                .as("감사에 근거 번호와 지운 페이지의 주소가 남는다").isEqualTo(1);
    }

    @ParameterizedTest
    @CsvSource({"save,false", "save,true", "delete,false", "delete,true", "purge,false", "purge,true"})
    void actualReleasePathsWaitOnFileMasterAndKeepPageFileAndDurableIntentInOneTransaction(String operation, boolean rollback) throws Exception {
        long image = uploadedImage();
        long page = createPage("locked-release", document(image(image, "그림")));
        CmsPageDetailDto current = adminService.getPage(page);
        var beforePage = jdbc.queryForMap("SELECT * FROM tb_cms_conts WHERE conts_sn=?", page);
        var beforeReferences = jdbc.queryForList("SELECT * FROM tb_cms_conts_file WHERE conts_sn=?", page);
        String fileId = fileDetails.getFirst();
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        String application = "cms-release-" + suffix;
        try (var blocker = dataSource.getConnection(); var executor = java.util.concurrent.Executors.newSingleThreadExecutor()) {
            blocker.setAutoCommit(false);
            int blockerPid;
            blockerPid = VendorTestSql.sessionId(VendorTestSql.on(blocker));
            try (var lock = blocker.prepareStatement(VendorTestSql.rowLock("SELECT atch_file_sn FROM tb_file_master WHERE atch_file_sn=? FOR UPDATE"))) {
                lock.setLong(1, image); lock.executeQuery().close();
            }
            var releasing = executor.submit(() -> {
                SecurityContextHolder.getContext().setAuthentication(authentication);
                try {
                    new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        switch (operation) {
                            case "save" -> adminService.saveDraft(page, CmsPageDraftRequest.builder()
                                    .contsPathNm(current.contsPathNm()).contsTtl(current.contsTtl())
                                    .document(document(text("첨부를 뺀 본문"))).version(current.version()).build());
                            case "delete" -> adminService.deleteDraftPage(page, current.version());
                            case "purge" -> adminService.purgePage(page, CmsPagePurgeRequest.builder()
                                    .contsPathNm(current.contsPathNm()).version(current.version()).caseReference("INC-" + suffix).build());
                            default -> throw new IllegalArgumentException(operation);
                        }
                        // saveDraft leaves the final FileMaster removal queued until flush/commit.
                        // JDBC observes database rows, so flush every operation before inspecting its uncommitted state.
                        entityManager.flush();
                        assertThat(count("SELECT count(*) FROM tb_file_master WHERE atch_file_sn=?", image)).isZero();
                        assertThat(count("SELECT count(*) FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no=?", fileId)).isEqualTo(1);
                        if (rollback) status.setRollbackOnly();
                    });
                } finally { SecurityContextHolder.clearContext(); }
            });
            try {
                long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(15);
                boolean waiting;
                do {
                    waiting = VendorTestSql.waitsOn(jdbc, application, blockerPid, "tb_file_master");
                    if (!waiting && releasing.isDone()) releasing.get();
                    if (!waiting) Thread.sleep(20);
                } while (!waiting && System.nanoTime() < deadline);
                assertThat(waiting).as("actual CMS %s release waits on the shared FileMaster lock", operation).isTrue();
                assertThat(count("SELECT count(*) FROM tb_file_detail WHERE atch_file_sn=?", image)).isEqualTo(1);
                assertThat(count("SELECT count(*) FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no=?", fileId)).isZero();
            } finally { blocker.rollback(); }
            releasing.get(20, java.util.concurrent.TimeUnit.SECONDS);
        }
        assertThat(count("SELECT count(*) FROM tb_file_master WHERE atch_file_sn=?", image)).isEqualTo(rollback ? 1 : 0);
        assertThat(count("SELECT count(*) FROM tb_file_detail WHERE atch_file_sn=?", image)).isEqualTo(rollback ? 1 : 0);
        assertThat(count("SELECT count(*) FROM tb_sys_job WHERE job_se_nm='FILE_DELETE' AND job_mng_no=?", fileId)).isEqualTo(rollback ? 0 : 1);
        if (rollback) {
            assertThat(jdbc.queryForMap("SELECT * FROM tb_cms_conts WHERE conts_sn=?", page)).isEqualTo(beforePage);
            assertThat(jdbc.queryForList("SELECT * FROM tb_cms_conts_file WHERE conts_sn=?", page)).isEqualTo(beforeReferences);
            assertThat(count("SELECT count(*) FROM tb_sys_adt_log WHERE job_nm IN ('CMS_PAGE_DELETE','CMS_PAGE_PURGE') AND adt_cn LIKE ?",
                    "%locked-release-" + suffix + "%")).isZero();
        } else {
            assertThat(count("SELECT count(*) FROM tb_cms_conts_file WHERE conts_sn=?", page)).isZero();
            assertThat(count("SELECT count(*) FROM tb_cms_conts WHERE conts_sn=?", page)).isEqualTo(operation.equals("save") ? 1 : 0);
        }
    }

    @Test
    @DisplayName("V2_143 — 게시본 삭제는 그 트랜잭션의 파기 표시가 있을 때만 받고, 수정은 표시가 있어도 거부한다")
    void revisionGuardOpensOnlyForDeletionInsideAPurgeTransaction() {
        long page = createPage("guard", document(text("본문")));
        publish(page);
        adminService.unpublish(page, CmsPageStateRequest.builder().version(adminService.getPage(page).version()).build());
        TransactionTemplate transaction = new TransactionTemplate(transactionManager);

        assertThatThrownBy(() -> transaction.executeWithoutResult(status ->
                jdbc.update("DELETE FROM tb_cms_conts_rvsn WHERE conts_sn = ?", page)))
                .hasMessageContaining(VendorTestSql.appendOnlyRejection());
        assertThatThrownBy(() -> transaction.executeWithoutResult(status -> {
            VendorTestSql.permitLedgerDeletion(jdbc, "nuri.cms_purge");
            jdbc.update("UPDATE tb_cms_conts_rvsn SET conts_ttl = '바꿈' WHERE conts_sn = ?", page);
        })).hasMessageContaining(VendorTestSql.appendOnlyRejection());
        // 표시는 트랜잭션이 끝나면 풀린다 — 앞 트랜잭션의 표시가 다음 트랜잭션으로 새지 않는다.
        assertThatThrownBy(() -> transaction.executeWithoutResult(status ->
                jdbc.update("DELETE FROM tb_cms_conts_rvsn WHERE conts_sn = ?", page)))
                .hasMessageContaining(VendorTestSql.appendOnlyRejection());
        transaction.executeWithoutResult(status -> {
            VendorTestSql.permitLedgerDeletion(jdbc, "nuri.cms_purge");
            assertThat(jdbc.update("DELETE FROM tb_cms_conts_rvsn WHERE conts_sn = ?", page)).isEqualTo(1);
            VendorTestSql.revokeLedgerPermit(jdbc, "nuri.cms_purge");
        });
    }

    @Test
    @DisplayName("@SensitiveOperation 요청 안에서 홈 해제와 함께 게시 중지·파기해도 단일 COMMITTED 감사로 503 없이 완료된다")
    void unpublishAndPurgeWithHomeReleaseStaySingleCommittedAuditUnderSensitiveRequest() {
        long page = createPage("home-audit", document(text("홈 소개 본문")));
        publish(page);
        var homeBefore = homeService.getHome();
        homeService.updateHome(CmsHomeUpdateRequest.builder().contsSn(page).version(homeBefore.version()).build());

        String unpublishRequestId = bindSensitiveRequest("CMS_PAGE_UNPUBLISH", "콘텐츠 페이지 게시 중지");
        try {
            CmsPageDetailDto afterUnpublish = adminService.unpublish(page,
                    CmsPageStateRequest.builder().version(adminService.getPage(page).version()).build());
            assertThat(afterUnpublish.home()).isFalse();
        } finally {
            RequestContextHolder.resetRequestAttributes();
        }
        assertThat(count("SELECT count(*) FROM tb_sys_adt_log WHERE dmnd_idntfr = ? AND prcs_stts_nm = 'ATTEMPTED'",
                unpublishRequestId)).isEqualTo(1);
        assertThat(count("SELECT count(*) FROM tb_sys_adt_log WHERE dmnd_idntfr = ? AND prcs_stts_nm = 'COMMITTED'"
                        + " AND job_nm = 'CMS_PAGE_UNPUBLISH' AND adt_cn LIKE ?",
                unpublishRequestId, "%\"targetId\":\"" + page + ":home-released\"%")).isEqualTo(1);

        // 비정상 상태로 남은 홈 포인터를 강제로 재현한 뒤 파기에서도 단일 COMMITTED 감사만 남는지 본다.
        jdbc.update("UPDATE tb_cms_site_stng SET conts_sn = ? WHERE stng_cd = 'HOME_INTRO'", page);
        String purgeRequestId = bindSensitiveRequest("CMS_PAGE_PURGE", "콘텐츠 페이지 파기");
        try {
            adminService.purgePage(page, CmsPagePurgeRequest.builder()
                    .version(adminService.getPage(page).version())
                    .contsPathNm("home-audit-" + suffix)
                    .caseReference("INC-" + suffix)
                    .build());
        } finally {
            RequestContextHolder.resetRequestAttributes();
        }
        assertThat(count("SELECT count(*) FROM tb_sys_adt_log WHERE dmnd_idntfr = ? AND prcs_stts_nm = 'ATTEMPTED'",
                purgeRequestId)).isEqualTo(1);
        assertThat(count("SELECT count(*) FROM tb_sys_adt_log WHERE dmnd_idntfr = ? AND prcs_stts_nm = 'COMMITTED'"
                        + " AND job_nm = 'CMS_PAGE_PURGE' AND adt_cn LIKE ? AND adt_cn LIKE ?",
                purgeRequestId,
                "%\"targetId\":\"" + page + ":home-audit-" + suffix + ":home-released\"%",
                "%reference=INC-" + suffix + "%")).isEqualTo(1);
    }

    @Test
    @DisplayName("부서업무 첨부 교체와 CMS 신규 페이지 다중 첨부 귀속이 겹쳐도 FileMaster 오름차순 잠금으로 교착되지 않는다")
    void concurrentDeptJobAttachmentSwapAndCmsMultiAttachmentClaimDoNotDeadlock() throws Exception {
        long seededFirst = uploadedImage();
        long seededSecond = uploadedImage();
        long fileA = Math.min(seededFirst, seededSecond);
        long fileB = Math.max(seededFirst, seededSecond);
        String actorId = createDeptJobUser("A");
        long task = createDeptJobTask("claim", actorId, fileB);
        createDeptJobTask("claim-aux", actorId, fileB);

        String application = "deptjob-cms-claim-" + suffix;
        String cmsPath = "deptjob-cms-" + suffix.toLowerCase(Locale.ROOT);
        AtomicInteger blockerPid = new AtomicInteger();
        var fileALocked = new CountDownLatch(1);
        var releaseDeptJob = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        Future<RuntimeException> deptJobFuture = null;
        Future<RuntimeException> cmsFuture = null;
        try {
            deptJobFuture = executor.submit(() -> {
                authenticateActor(login, actorId);
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        fileMasters.findByIdForUpdate(fileA);
                        entityManager.clear();
                        fileALocked.countDown();
                        await(releaseDeptJob);
                        deptJobService.updateDeptJob(task, DeptJobDto.builder()
                                .deptTaskNm("cms-claim-" + suffix)
                                .deptTaskCn("original content")
                                .picId(actorId)
                                .atchFileSn(fileA)
                                .version(0)
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    fileALocked.countDown();
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertThat(fileALocked.await(15, TimeUnit.SECONDS))
                    .as("DeptJob transaction locks lower FileMaster ID first").isTrue();

            cmsFuture = executor.submit(() -> {
                var editor = CustomUserDetails.builder().userId(login).esntlId("CMSE" + suffix)
                        .enabled(true).permissions(EDITOR_PERMISSIONS).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(editor, null, editor.getAuthorities()));
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        adminService.createPage(CmsPageCreateRequest.builder()
                                .contsPathNm(cmsPath)
                                .contsTtl("동시 첨부 귀속")
                                .document(Map.of(
                                        "schemaVersion", 1,
                                        "sections", List.of(Map.of(
                                                "id", "s1",
                                                "label", "",
                                                "layout", "two",
                                                "tone", "default",
                                                "spacing", "normal",
                                                "cells", List.of(
                                                        image(fileB, "b"),
                                                        image(fileA, "a"))))))
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(application, blockerPid.get(), "tb_file_master", cmsFuture);

            releaseDeptJob.countDown();
            assertThat(deptJobFuture.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(cmsFuture.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(VendorTestSql.row(jdbc, "SELECT * FROM tb_dept_task_info WHERE dept_task_sn=?", task))
                    .containsEntry("atch_file_sn", fileA);
            Long createdPageSn = jdbc.queryForObject(
                    "SELECT conts_sn FROM tb_cms_conts WHERE conts_path_nm=?", Long.class, cmsPath);
            pages.add(createdPageSn);
            assertThat(jdbc.queryForList(
                    "SELECT atch_file_sn FROM tb_cms_conts_file WHERE conts_sn=? ORDER BY atch_file_sn",
                    Long.class, createdPageSn))
                    .containsExactly(fileA, fileB);
        } finally {
            releaseDeptJob.countDown();
            if (deptJobFuture != null && !deptJobFuture.isDone()) deptJobFuture.cancel(true);
            if (cmsFuture != null && !cmsFuture.isDone()) cmsFuture.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
            pages.addAll(jdbc.queryForList(
                    "SELECT conts_sn FROM tb_cms_conts WHERE conts_path_nm=?", Long.class, cmsPath));
        }
    }

    @Test
    @DisplayName("부서업무 첨부 교체와 CMS 초안 첨부 교체가 교차 ID로 겹쳐도 오름차순 잠금으로 교착되지 않는다")
    void concurrentDeptJobAttachmentSwapAndCmsDraftAttachmentSwapDoNotDeadlock() throws Exception {
        long seededFirst = uploadedImage();
        long seededSecond = uploadedImage();
        long fileA = Math.min(seededFirst, seededSecond);
        long fileB = Math.max(seededFirst, seededSecond);
        long pageSn = createPage("cms-swap", document(image(fileA, "a")));
        CmsPageDetailDto initialPage = adminService.getPage(pageSn);
        String actorId = createDeptJobUser("B");
        long task = createDeptJobTask("swap", actorId, fileB);
        createDeptJobTask("swap-aux", actorId, fileB);

        String application = "deptjob-cms-swap-" + suffix;
        AtomicInteger blockerPid = new AtomicInteger();
        var fileALocked = new CountDownLatch(1);
        var releaseDeptJob = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        Future<RuntimeException> deptJobFuture = null;
        Future<RuntimeException> cmsFuture = null;
        try {
            deptJobFuture = executor.submit(() -> {
                authenticateActor(login, actorId);
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        fileMasters.findByIdForUpdate(fileA);
                        entityManager.clear();
                        fileALocked.countDown();
                        await(releaseDeptJob);
                        deptJobService.updateDeptJob(task, DeptJobDto.builder()
                                .deptTaskNm("cms-swap-" + suffix)
                                .deptTaskCn("original content")
                                .picId(actorId)
                                .atchFileSn(fileA)
                                .version(0)
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    fileALocked.countDown();
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertThat(fileALocked.await(15, TimeUnit.SECONDS))
                    .as("DeptJob transaction locks lower FileMaster ID first").isTrue();

            cmsFuture = executor.submit(() -> {
                var editor = CustomUserDetails.builder().userId(login).esntlId("CMSE" + suffix)
                        .enabled(true).permissions(EDITOR_PERMISSIONS).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(editor, null, editor.getAuthorities()));
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        adminService.saveDraft(pageSn, CmsPageDraftRequest.builder()
                                .contsPathNm(initialPage.contsPathNm())
                                .contsTtl(initialPage.contsTtl())
                                .version(initialPage.version())
                                .document(document(image(fileB, "b")))
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(application, blockerPid.get(), "tb_file_master", cmsFuture);

            releaseDeptJob.countDown();
            assertThat(deptJobFuture.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(cmsFuture.get(20, TimeUnit.SECONDS)).isNull();
            assertThat(VendorTestSql.row(jdbc, "SELECT * FROM tb_dept_task_info WHERE dept_task_sn=?", task))
                    .containsEntry("atch_file_sn", fileA);
            assertThat(jdbc.queryForList(
                    "SELECT atch_file_sn FROM tb_cms_conts_file WHERE conts_sn=? ORDER BY atch_file_sn",
                    Long.class, pageSn))
                    .containsExactly(fileB);
            assertThat(jdbc.queryForObject(
                    "SELECT count(*) FROM tb_file_master WHERE atch_file_sn=?", Long.class, fileA))
                    .isOne();
        } finally {
            releaseDeptJob.countDown();
            if (deptJobFuture != null && !deptJobFuture.isDone()) deptJobFuture.cancel(true);
            if (cmsFuture != null && !cmsFuture.isDone()) cmsFuture.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
        }
    }

    @Test
    @DisplayName("같은 CMS 초안에 대한 첨부 제거와 첨부 교체가 동시에 일어나도 CmsContent 행 잠금 직렬화로 교착되지 않는다")
    void concurrentCmsDraftAttachmentSwapAndAttachmentRemovalDoNotDeadlock() throws Exception {
        long fileA = uploadedImage();
        long fileB = uploadedImage();
        long pageSn = createPage("cms-draft-lock", document(image(fileA, "a")));
        CmsPageDetailDto initialPage = adminService.getPage(pageSn);

        String application = "cms-draft-swap-remove-" + suffix;
        AtomicInteger blockerPid = new AtomicInteger();
        var draft1Locked = new CountDownLatch(1);
        var releaseDraft1 = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        Future<RuntimeException> removalFuture = null;
        Future<RuntimeException> swapFuture = null;
        try {
            removalFuture = executor.submit(() -> {
                var editor = CustomUserDetails.builder().userId(login).esntlId("CMSE" + suffix)
                        .enabled(true).permissions(EDITOR_PERMISSIONS).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(editor, null, editor.getAuthorities()));
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        blockerPid.set(VendorTestSql.sessionId(jdbc));
                        adminService.saveDraft(pageSn, CmsPageDraftRequest.builder()
                                .contsPathNm(initialPage.contsPathNm())
                                .contsTtl(initialPage.contsTtl())
                                .version(initialPage.version())
                                .document(document(text("첨부 제거")))
                                .build());
                        entityManager.flush();
                        draft1Locked.countDown();
                        await(releaseDraft1);
                    });
                    return null;
                } catch (RuntimeException failure) {
                    draft1Locked.countDown();
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertThat(draft1Locked.await(15, TimeUnit.SECONDS))
                    .as("attachment-removing saveDraft acquires CmsContent lock first").isTrue();

            swapFuture = executor.submit(() -> {
                var editor = CustomUserDetails.builder().userId(login).esntlId("CMSE" + suffix)
                        .enabled(true).permissions(EDITOR_PERMISSIONS).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(editor, null, editor.getAuthorities()));
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, application);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        adminService.saveDraft(pageSn, CmsPageDraftRequest.builder()
                                .contsPathNm(initialPage.contsPathNm())
                                .contsTtl(initialPage.contsTtl())
                                .version(initialPage.version())
                                .document(document(image(fileB, "b")))
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(application, blockerPid.get(), "tb_cms_conts", swapFuture);

            releaseDraft1.countDown();
            assertThat(removalFuture.get(20, TimeUnit.SECONDS)).isNull();
            RuntimeException swapOutcome = swapFuture.get(20, TimeUnit.SECONDS);
            assertThat(swapOutcome)
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
            assertThat(jdbc.queryForList(
                    "SELECT atch_file_sn FROM tb_cms_conts_file WHERE conts_sn=?", Long.class, pageSn))
                    .isEmpty();
        } finally {
            releaseDraft1.countDown();
            if (removalFuture != null && !removalFuture.isDone()) removalFuture.cancel(true);
            if (swapFuture != null && !swapFuture.isDone()) swapFuture.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
        }
    }

    @Test
    @DisplayName("신규 createPage 와 기존 초안의 동일 slug 변경이 같은 미귀속 첨부를 잡아도 경로 flush 선행으로 교착되지 않는다")
    void concurrentCreatePathAndSaveDraftPathRenameSharingAttachmentDoNotDeadlock() throws Exception {
        long fileA = uploadedImage();
        long existingPageSn = createPage("slug-old", document(text("기존 초안")));
        CmsPageDetailDto initialPage = adminService.getPage(existingPageSn);
        String sharedSlug = "slug-race-" + suffix.toLowerCase(Locale.ROOT);

        String creatorApp = "cms-slug-creator-" + suffix;
        String draftApp = "cms-slug-draft-" + suffix;
        AtomicInteger fileBlockerPid = new AtomicInteger();
        AtomicInteger creatorPid = new AtomicInteger();
        var fileLocked = new CountDownLatch(1);
        var releaseFileBlocker = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(3);
        Future<RuntimeException> fileBlockerFuture = null;
        Future<Long> creatorFuture = null;
        Future<RuntimeException> draftFuture = null;
        try {
            fileBlockerFuture = executor.submit(() -> {
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        fileBlockerPid.set(VendorTestSql.sessionId(jdbc));
                        fileMasters.findByIdForUpdate(fileA);
                        fileLocked.countDown();
                        await(releaseFileBlocker);
                    });
                    return null;
                } catch (RuntimeException failure) {
                    fileLocked.countDown();
                    return failure;
                }
            });

            assertThat(fileLocked.await(15, TimeUnit.SECONDS))
                    .as("blocker must hold FileMaster lock before creator inserts").isTrue();

            creatorFuture = executor.submit(() -> {
                var editor = CustomUserDetails.builder().userId(login).esntlId("CMSE" + suffix)
                        .enabled(true).permissions(EDITOR_PERMISSIONS).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(editor, null, editor.getAuthorities()));
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    return tx.execute(status -> {
                        VendorTestSql.nameSession(jdbc, creatorApp);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        creatorPid.set(VendorTestSql.sessionId(jdbc));
                        return adminService.createPage(CmsPageCreateRequest.builder()
                                .contsPathNm(sharedSlug)
                                .contsTtl("선점 생성")
                                .document(document(image(fileA, "a")))
                                .build());
                    });
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(creatorApp, fileBlockerPid.get(), "tb_file_master", creatorFuture);

            draftFuture = executor.submit(() -> {
                var editor = CustomUserDetails.builder().userId(login).esntlId("CMSE" + suffix)
                        .enabled(true).permissions(EDITOR_PERMISSIONS).build();
                SecurityContextHolder.getContext().setAuthentication(
                        new UsernamePasswordAuthenticationToken(editor, null, editor.getAuthorities()));
                try {
                    var tx = new TransactionTemplate(transactionManager);
                    tx.setTimeout(25);
                    tx.executeWithoutResult(status -> {
                        VendorTestSql.nameSession(jdbc, draftApp);
                        VendorTestSql.boundLockWait(jdbc, "20s");
                        adminService.saveDraft(existingPageSn, CmsPageDraftRequest.builder()
                                .contsPathNm(sharedSlug)
                                .contsTtl(initialPage.contsTtl())
                                .version(initialPage.version())
                                .document(document(image(fileA, "a")))
                                .build());
                    });
                    return null;
                } catch (RuntimeException failure) {
                    return failure;
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });

            assertWaitsOnLock(draftApp, creatorPid.get(), null, draftFuture);

            releaseFileBlocker.countDown();
            assertThat(fileBlockerFuture.get(20, TimeUnit.SECONDS)).isNull();
            Long createdPageSn = creatorFuture.get(20, TimeUnit.SECONDS);
            assertThat(createdPageSn).isNotNull();
            pages.add(createdPageSn);
            RuntimeException draftOutcome = draftFuture.get(20, TimeUnit.SECONDS);
            assertThat(draftOutcome)
                    .isNotNull()
                    .isNotInstanceOf(CannotAcquireLockException.class);
            assertThat(draftOutcome).satisfiesAnyOf(
                    error -> assertThat(error).isInstanceOf(DataIntegrityViolationException.class),
                    error -> assertThat(error)
                            .isInstanceOf(BusinessException.class)
                            .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.DUPLICATE_RESOURCE));
        } finally {
            releaseFileBlocker.countDown();
            if (fileBlockerFuture != null && !fileBlockerFuture.isDone()) fileBlockerFuture.cancel(true);
            if (creatorFuture != null && !creatorFuture.isDone()) creatorFuture.cancel(true);
            if (draftFuture != null && !draftFuture.isDone()) draftFuture.cancel(true);
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS))
                    .as("workers must finish before fixture cleanup").isTrue();
            SecurityContextHolder.clearContext();
            pages.addAll(jdbc.queryForList(
                    "SELECT conts_sn FROM tb_cms_conts WHERE conts_path_nm=?", Long.class, sharedSlug));
        }
    }

    private String createDeptJobUser(String tag) {
        String userId = "CMSU" + tag + suffix;
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', '시험 계정', 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), userId, userId);
        deptJobUsers.add(userId);
        return userId;
    }

    private long createDeptJobTask(String label, String picId, Long atchFileSn) {
        long taskSn = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_dept_task_info
                    (dept_task_nm, dept_task_cn, pic_id, atch_file_sn, frst_rgtr_id, last_mdfr_id, crt_dt, mdfcn_dt)
                VALUES (?, 'original content', ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, "dept_task_sn", "cms-" + label + "-" + suffix, picId, atchFileSn, login, login);
        deptTasks.add(taskSn);
        return taskSn;
    }

    private void authenticateActor(String actorLogin, String actorId) {
        var principal = CustomUserDetails.builder().userId(actorLogin).esntlId(actorId)
                .enabled(true).permissions(List.of()).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private void assertWaitsOnLock(String application, int blockerPid, String table,
            Future<?> waiter) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (System.nanoTime() < deadline) {
            if (waiter.isDone()) {
                Object earlyOutcome = waiter.get(1, TimeUnit.SECONDS);
                throw new AssertionError("worker did not wait on lock; finished early with " + earlyOutcome);
            }
            if (VendorTestSql.waitsOn(jdbc, application, blockerPid, table)) {
                return;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("Timed out waiting for " + application + " to block on " + blockerPid);
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(20, TimeUnit.SECONDS)).as("resume paused transaction").isTrue();
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw new AssertionError(failure);
        }
    }

    private String bindSensitiveRequest(String operation, String description) {
        String requestId = "cms-" + UUID.randomUUID();
        auditRequestIds.add(requestId);
        var context = new SensitiveAuditPort.Context(requestId, operation, login, "CMSE" + suffix, "127.0.0.1",
                description, null);
        sensitiveAudit.attempted(context);
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setAttribute(SensitiveAuditPort.REQUEST_ATTRIBUTE, context);
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
        return requestId;
    }
}
