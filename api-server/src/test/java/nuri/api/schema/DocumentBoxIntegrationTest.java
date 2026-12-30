package nuri.api.schema;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import nuri.business.domain.docbox.DocumentBoxTarget.Kind;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.department.DeptManageService;
import nuri.business.service.docbox.DocumentBoxAdminService;
import nuri.business.service.docbox.DocumentFolderService;
import nuri.business.service.docbox.DocumentPurgeService;
import nuri.business.service.docbox.DocumentService;
import nuri.business.service.docbox.DocumentTrashScheduler;
import nuri.business.service.docbox.DocumentUploadService;
import nuri.business.service.docbox.dto.DocumentBoxDto;
import nuri.business.service.docbox.dto.DocumentBoxSaveRequest;
import nuri.business.service.docbox.dto.DocumentBoxSaveRequest.DocumentBoxTargetInput;
import nuri.business.service.docbox.dto.DocumentBoxViewDto;
import nuri.business.service.docbox.dto.DocumentDto;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentCreateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentFolderCreateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentFolderRenameRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentUpdateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentVersionRequest;
import nuri.business.service.docbox.dto.DocumentSummaryDto;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.AttachmentReferenceResolver;
import nuri.business.service.file.FileService;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.context.SecurityContextImpl;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

/**
 * 문서함을 실제 PostgreSQL 과 저장소에서 돌린다.
 *
 * <p>대상과 소속이 바뀌면 목록·상세·내려받기가 함께 바뀌는지, 동시에 올린 파일이 버전과 한도에서 갈리는지, 되돌리기와 영구 삭제가 겹쳐도 살아 있는
 * 문서의 파일을 지우지 않는지는 저장소를 대신하는 단위 시험이 보지 못한다. 한도는 문서함과 사람 모두 1MB 로 두고 600KB 파일로 경계를 만든다.</p>
 */
@Tag("schema-validation")
@DisplayName("문서함의 열람과 동시성")
@SpringBootTest(properties = {"nuri.durable-work.enabled=false", "file.upload.user-quota-mb=1"})
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class DocumentBoxIntegrationTest {

    private static final String[] MEMBER = {"DOC_READ", "DOC_CREATE", "DOC_UPDATE", "DOC_DELETE", "FILE_READ", "FILE_UPLOAD", "FILE_DELETE"};
    private static final String[] MANAGER = {"DOC_READ", "DOC_BOX_READ", "DOC_BOX_CREATE", "DOC_BOX_UPDATE", "DOC_BOX_DELETE", "FILE_READ", "FILE_READ_ALL", "FILE_DELETE_ALL"};
    private static final PageRequest PAGE = PageRequest.of(0, 20);
    private static final int MB = 1024 * 1024;
    private static final int SIX_HUNDRED_KB = 600 * 1024;

    @TempDir static Path storageRoot;

    @DynamicPropertySource
    static void storage(DynamicPropertyRegistry properties) {
        properties.add("file.upload.path", () -> storageRoot.toString());
    }

    @Autowired private DocumentService documents;
    @Autowired private DocumentFolderService folders;
    @Autowired private DocumentUploadService uploads;
    @Autowired private DocumentPurgeService purges;
    @Autowired private DocumentBoxAdminService boxes;
    @Autowired private StoredDocumentRepository stored;
    @Autowired private DistributedSchedulerLock schedulerLock;
    @Autowired private DeptManageService departments;
    @Autowired private UserRepository users;
    @Autowired private FileService files;
    @Autowired private AttachmentReferenceResolver attachments;
    @Autowired private AttachmentAssignmentPolicy assignments;
    @Autowired private ApplicationEventPublisher publisher;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private String fixture;
    private String sales;
    private String legal;
    private String writer;
    private String reader;
    private String loner;
    private String manager;
    private Long box;
    private Long root;
    /** 시험이 올린 파일의 번호. 지워진 뒤에도 저장소 삭제 작업을 찾는다. */
    private final Set<String> fileIds = ConcurrentHashMap.newKeySet();

    /** 영업부가 쓰고 법무부가 읽는 1MB 문서함. manager 는 영업부도 법무부도 아니다. */
    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "DX" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        sales = department("S", null);
        legal = department("L", null);
        writer = person("W", sales);
        reader = person("R", legal);
        loner = person("N", null);
        manager = person("M", department("M", null));
        signIn(manager, MANAGER);
        box = boxes.createDocumentBox(input(null, "영업", MB, "Y", dept(sales, true), dept(legal, false)));
        signIn(writer, MEMBER);
        root = view().folders().getFirst().docFldrSn();
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        rememberFiles();
        String mine = "(SELECT doc_box_sn FROM tb_doc_box_info WHERE doc_box_nm LIKE '" + fixture + "%')";
        jdbc.update("DELETE FROM tb_kpng_doc_ver WHERE kpng_doc_sn IN (SELECT kpng_doc_sn FROM tb_kpng_doc_info WHERE doc_box_sn IN " + mine + ")");
        jdbc.update("DELETE FROM tb_kpng_doc_info WHERE doc_box_sn IN " + mine);
        for (int depth = 3; depth >= 0; depth--) {
            jdbc.update("DELETE FROM tb_doc_fldr WHERE fldr_dpth = ? AND doc_box_sn IN " + mine, depth);
        }
        jdbc.update("DELETE FROM tb_doc_box_trgt WHERE doc_box_sn IN " + mine);
        jdbc.update("DELETE FROM tb_doc_box_info WHERE doc_box_nm LIKE ?", fixture + "%");
        fileIds.forEach(id -> jdbc.update("DELETE FROM tb_sys_job WHERE job_se_nm = 'FILE_DELETE' AND job_mng_no = ?", id));
        jdbc.update("DELETE FROM tb_file_detail WHERE atch_file_sn IN (SELECT atch_file_sn FROM tb_file_master WHERE frst_rgtr_id LIKE ?)", fixture.toLowerCase() + "%");
        jdbc.update("DELETE FROM tb_file_master WHERE frst_rgtr_id LIKE ?", fixture.toLowerCase() + "%");
        AuditLedgerFixtures.delete(jdbc, "DELETE FROM tb_sys_adt_log WHERE frst_rgtr_id LIKE ?", fixture.toLowerCase() + "%");
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_ognz_info WHERE ognz_id LIKE ? AND up_ognz_id IS NOT NULL", fixture + "%");
        jdbc.update("DELETE FROM tb_ognz_info WHERE ognz_id LIKE ?", fixture + "%");
    }

    @Test
    @DisplayName("대상인 부서와 사람만 보고, 부서를 옮기면 올린 사람이어도 바로 보이지 않는다")
    void onlyTargetsSeeTheBox() {
        Long sn = upload("계약서", 10);
        String child = person("C", department("SC", sales));
        for (String who : List.of(writer, reader)) {
            signIn(who, MEMBER);
            assertThat(documents.getDocument(sn).docTtl()).isEqualTo(fixture + "계약서");
            assertThat(found(false)).containsExactly(sn);
            assertThat(documents.getDocumentBoxes()).extracting(DocumentBoxDto::docBoxSn, DocumentBoxDto::writable).contains(tuple(box, who.equals(writer)));
        }
        for (String who : List.of(loner, child, manager)) {
            assertHidden(who, sn, MEMBER);
        }
        assertHidden(manager, sn, MANAGER);

        jdbc.update("UPDATE tb_user_info SET ognz_id = ? WHERE esntl_id = ?", legal, loner);
        jdbc.update("UPDATE tb_user_info SET ognz_id = NULL WHERE esntl_id = ?", writer);
        signIn(loner, MEMBER);
        assertThat(documents.getDocument(sn).writable()).isFalse();
        assertHidden(writer, sn, MEMBER);

        signIn(manager, MANAGER);
        boxes.updateDocumentBox(box, input(boxVersion(), "영업", MB, "Y", dept(sales, true), dept(legal, false), person(writer, false)));
        signIn(writer, MEMBER);
        assertThat(found(false)).as("사람을 직접 넣으면 소속이 없어도 본다").containsExactly(sn);
        assertThatThrownBy(() -> uploads.createDocument(new DocumentCreateRequest(root, "x", null), text(10))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    @DisplayName("읽기 대상은 아무것도 바꾸지 못하고 휴지통도 보지 못한다")
    void readersOnlyRead() {
        Long sn = upload("안내", 10);
        signIn(reader, MEMBER);
        assertDenied(() -> uploads.createDocument(new DocumentCreateRequest(root, "x", null), text(10)));
        assertDenied(() -> uploads.createDocumentVersion(sn, new DocumentVersionRequest(0, null), text(10)));
        assertDenied(() -> documents.updateDocument(sn, new DocumentUpdateRequest(0, root, "x", null)));
        assertDenied(() -> documents.discardDocument(sn, 0));
        assertDenied(() -> folders.createDocumentFolder(box, new DocumentFolderCreateRequest(root, "x")));
        discard(sn);
        assertHidden(reader, sn, MEMBER);
        assertThat(found(true)).isEmpty();
        assertDenied(() -> documents.restoreDocument(sn, 1));
        assertDenied(() -> purges.purgeDocument(sn, 1));
        signIn(writer, MEMBER);
        assertThat(found(true)).containsExactly(sn);
        assertThat(documents.getDocument(sn).versions()).extracting(DocumentDto.DocumentVersionDto::atchFileSn).as("휴지통에 있으면 내려받지 못한다").containsOnlyNulls();
    }

    @Test
    @DisplayName("권한·버전이 맞지 않는 영구 삭제는 저장소 삭제 준비에 닿지 않고, 권한이 맞을 때만 닿는다")
    void unauthorizedPurgeDoesNotTouchStorage() throws IOException {
        Long sn = upload("기밀", 10);
        discard(sn);
        // 부재 파일은 ABSENT 로 정상 통과하므로 디렉터리로 바꿔 captureDeletionIdentity 도달 시 500 이 터지게 한다.
        Long fileSn = fileOf(sn, 1);
        var storedFile = jdbc.queryForMap("SELECT file_strg_path, strg_file_nm FROM tb_file_detail WHERE atch_file_sn = ?", fileSn);
        Path target = storageRoot.resolve(String.valueOf(storedFile.get("file_strg_path")))
                .resolve(String.valueOf(storedFile.get("strg_file_nm")));
        Files.delete(target);
        Files.createDirectory(target);
        try {
            signIn(loner, MEMBER);
            assertCode(outcomeOf(() -> purges.purgeDocument(sn, 1)), CommonErrorCode.RESOURCE_NOT_FOUND);
            signIn(reader, MEMBER);
            assertCode(outcomeOf(() -> purges.purgeDocument(sn, 1)), CommonErrorCode.ACCESS_DENIED);
            signIn(writer, MEMBER);
            assertCode(outcomeOf(() -> purges.purgeDocument(sn, 0)), CommonErrorCode.CONCURRENT_MODIFICATION);
            // 양성 대조: outcomeOf 가 보안 문맥을 비우므로 다시 로그인한 뒤 권한·버전을 통과시켜 저장소 준비(500)에 닿음을 확인한다.
            signIn(writer, MEMBER);
            assertCode(outcomeOf(() -> purges.purgeDocument(sn, 1)), CommonErrorCode.INTERNAL_SERVER_ERROR);
        } finally {
            Files.deleteIfExists(target);
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_kpng_doc_info WHERE kpng_doc_sn = ?", Integer.class, sn)).isOne();
    }

    @Test
    @DisplayName("상세·목록·문서함과 관리 상세는 한 시점의 자료로 읽는다")
    void readsAtOnePointInTime() {
        Long sn = upload("안내", 10);
        List<Integer> levels = new ArrayList<>();
        SecurityContextHolder.setContext(new SecurityContextImpl(authentication(reader, MEMBER)) {
            @Override
            public Authentication getAuthentication() {
                levels.add(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel());
                return super.getAuthentication();
            }
        });
        documents.getDocument(sn);
        documents.getDocuments(box, null, false, null, PAGE);
        documents.getDocumentBox(box);
        documents.getDocumentBoxes();
        SecurityContextHolder.setContext(new SecurityContextImpl(authentication(manager, MANAGER)) {
            @Override
            public Authentication getAuthentication() {
                levels.add(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel());
                return super.getAuthentication();
            }
        });
        boxes.getDocumentBox(box);
        boxes.getDocumentBoxes(PAGE);
        // 판정과 자료를 따로 읽으면 방금 대상에서 빠진 사람이 그 뒤에 올린 문서를 받는다.
        assertThat(levels).isNotEmpty().containsOnly(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    @Test
    @DisplayName("올릴 수 있는지 먼저 보는 조회도 한 시점으로 읽어, 그사이 저장된 새 버전을 한도 초과로 답하지 않는다")
    void looksOnceBeforeStoring() {
        Long sn = upload("계약서", 10);
        List<Integer> levels = new ArrayList<>();
        SecurityContextHolder.setContext(new SecurityContextImpl(authentication(writer, MEMBER)) {
            @Override
            public Authentication getAuthentication() {
                if (TransactionSynchronizationManager.isCurrentTransactionReadOnly()) {
                    levels.add(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel());
                }
                return super.getAuthentication();
            }
        });
        run(() -> uploads.createDocument(new DocumentCreateRequest(root, fixture + "안내", null), text(11)));
        run(() -> uploads.createDocumentVersion(sn, new DocumentVersionRequest(0, "고침"), text(12)));
        rememberFiles();
        assertThat(levels).as("문서와 새 버전이 한 번씩").hasSizeGreaterThanOrEqualTo(2).containsOnly(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    @Test
    @DisplayName("파일은 문서함의 대상만 열고, 모든 파일을 보거나 지우는 권한으로도 열지 못하며, 휴지통에 가면 아무도 열지 못한다")
    void filesFollowTheTargets() {
        Long sn = upload("계약서", 10);
        Long file = fileOf(sn, 1);
        assertThat(grants(file, writer)).as("올린 사람도 소유자가 아니라 읽는 사람이다").containsExactly(false, true);
        assertThat(grants(file, reader)).containsExactly(false, true);
        assertThat(grants(file, loner)).containsExactly(false, false);
        assertThat(grants(file, manager)).containsExactly(false, false);
        signIn(manager, MANAGER);
        assertDenied(() -> files.getFileList(file));
        assertDenied(() -> files.deleteFile(file, 1));
        signIn(writer, MEMBER);
        assertThat(files.getFileList(file)).hasSize(1);
        assertDenied(() -> files.deleteFile(file, 1));
        assertThat(attachments.frozen(file)).as("문서함의 파일에 다른 파일을 더하지 못한다").isTrue();
        assertThatThrownBy(() -> assignments.assertAssignable(file)).as("다른 업무에 다시 붙이지 못한다").isInstanceOf(BusinessException.class);
        jdbc.update("UPDATE tb_user_info SET ognz_id = NULL WHERE esntl_id = ?", writer);
        assertThat(grants(file, writer)).as("부서를 옮긴 사람").containsExactly(false, false);
        jdbc.update("UPDATE tb_user_info SET ognz_id = ? WHERE esntl_id = ?", sales, writer);
        discard(sn);
        assertThat(grants(file, writer)).containsExactly(false, false);
        assertThat(grants(file, reader)).containsExactly(false, false);
    }

    @Test
    @DisplayName("관리자는 자기나 자기 부서나 전 직원을 넣어 스스로에게 열지 못하고, 바꾼 대상마다 감사 기록이 남는다")
    void managersCannotOpenBoxesToThemselves() {
        signIn(manager, MANAGER);
        String own = jdbc.queryForObject("SELECT ognz_id FROM tb_user_info WHERE esntl_id = ?", String.class, manager);
        for (DocumentBoxTargetInput opening : List.of(person(manager, false), dept(own, false), new DocumentBoxTargetInput(Kind.ALL, null, false))) {
            assertThatThrownBy(() -> boxes.updateDocumentBox(box, input(boxVersion(), "영업", MB, "Y", dept(sales, true), opening)))
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE).hasMessageContaining("자기에게");
        }
        boxes.updateDocumentBox(box, input(boxVersion(), "영업", MB, "Y", dept(sales, true), person(reader, true)));
        assertThat(jdbc.queryForList("SELECT * FROM tb_sys_adt_log WHERE frst_rgtr_id = ?", manager.toLowerCase()).toString())
                .contains("DOC_BOX_TARGET_REMOVE", "DEPT:" + legal, "DOC_BOX_TARGET_ADD", "USER:" + reader + "/WRITE").doesNotContain("USER:" + manager);
        assertThat(boxes.getDocumentBox(box).targets()).extracting(target -> target.ognzId() + "/" + target.esntlId() + target.writes()).containsExactlyInAnyOrder(sales + "/nulltrue", "null/" + reader + "true");
        assertThat(boxVersion()).as("대상만 바뀌어도 앞서 연 화면의 저장을 막는다").isEqualTo(1);

        Long mine = boxes.createDocumentBox(input(null, "공용", MB, "Y", person(manager, true), new DocumentBoxTargetInput(Kind.ALL, null, false)));
        assertThatThrownBy(() -> boxes.updateDocumentBox(mine, input(0, "공용", MB, "Y", person(manager, true), new DocumentBoxTargetInput(Kind.ALL, null, true))))
                .hasMessageContaining("읽기만");
        boxes.updateDocumentBox(mine, input(0, "공용", MB, "Y", dept(sales, true), new DocumentBoxTargetInput(Kind.ALL, null, false)));
        assertThatThrownBy(() -> boxes.updateDocumentBox(mine, input(1, "공용", MB, "Y", dept(sales, true), person(manager, true)))).as("읽던 것을 쓰기로 올리기")
                .hasMessageContaining("자기에게");
    }

    @Test
    @DisplayName("쓰기 대상이 없거나 볼 수 없는 사람이 든 저장, 같은 이름, 앞서 읽은 버전은 거절한다")
    void boxesNeedSomeoneWhoWrites() {
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", loner);
        signIn(manager, MANAGER);
        assertThatThrownBy(() -> boxes.createDocumentBox(input(null, "읽기뿐", MB, "Y", dept(sales, false)))).hasMessageContaining("쓰기 대상을 하나 이상");
        assertThatThrownBy(() -> boxes.createDocumentBox(input(null, "겹침", MB, "Y", dept(sales, true), dept(sales, false)))).hasMessageContaining("두 번");
        assertThatThrownBy(() -> boxes.createDocumentBox(input(null, "없는 부서", MB, "Y", dept(fixture + "?", true)))).hasMessageContaining("없어진 부서");
        assertThatThrownBy(() -> boxes.createDocumentBox(input(null, "권한 없음", MB, "Y", person(loner, true)))).hasMessageContaining("볼 권한이 없는");
        assertThatThrownBy(() -> boxes.createDocumentBox(input(null, "영업", MB, "Y", dept(sales, true)))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.DUPLICATE_RESOURCE);
        assertThatThrownBy(() -> boxes.updateDocumentBox(box, input(7, "영업", MB, "Y", dept(sales, true)))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        signIn(writer, MEMBER);
        assertDenied(() -> boxes.getDocumentBoxes(PAGE));
        assertDenied(() -> boxes.createDocumentBox(input(null, "권한 밖", MB, "Y", dept(sales, true))));
    }

    @Test
    @DisplayName("두 사람이 같은 문서에 새 버전을 함께 올리면 뒤의 것은 거절되고 그 파일은 남지 않는다")
    void laterVersionIsRefused() throws Exception {
        Long sn = upload("계약서", 10);
        assertOneRefused(queuedOnTheBox(() -> version(sn, 0, 21), () -> version(sn, 0, 22)), CommonErrorCode.CONCURRENT_MODIFICATION);
        signIn(reader, MEMBER);
        var versions = documents.getDocument(sn).versions();
        assertThat(versions).extracting(DocumentDto.DocumentVersionDto::verSeq).containsExactly(2, 1);
        long accepted = versions.getFirst().fileSz();
        assertThat(ownFiles()).as("거절된 올리기는 첨부 행을 남기지 않는다").isEqualTo(2);
        assertThat(storedOnDisk()).as("거절된 올리기는 저장소에 파일을 남기지 않는다").contains(accepted).doesNotContain(43 - accepted);
        assertThatThrownBy(() -> version(sn, 0, MB)).as("충돌과 한도 초과가 겹치면 언제 보아도 충돌이다").hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
    }

    @Test
    @DisplayName("올리는 사이 대상에서 빠지거나 폴더가 지워지면 저장하지 않고 파일도 남기지 않는다")
    void uploadsLookAgainAfterWaiting() throws Exception {
        Long folder = folder(root, "계약");
        assertCode(whileFirstIsSaving("tb_doc_box_info", () -> {
            signIn(writer, MEMBER);
            folders.deleteDocumentFolder(box, folder, 0);
        }, () -> uploadTo(folder, "늦은 것", 23)), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(whileFirstIsSaving("tb_doc_box_info", () -> {
            signIn(manager, MANAGER);
            boxes.updateDocumentBox(box, input(0, "영업", MB, "Y", dept(legal, true)));
        }, () -> upload("늦은 것", 24)), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(ownFiles()).isZero();
        assertThat(storedOnDisk()).doesNotContain(23L, 24L);
    }

    @Test
    @DisplayName("함께 올린 파일도 문서함의 한도를 넘지 못하고, 휴지통도 한도에 세며, 영구 삭제하면 다시 올릴 수 있다")
    void concurrentUploadsShareTheLimit() throws Exception {
        assertOneRefused(queuedOnTheBox(() -> upload("첫째", SIX_HUNDRED_KB), () -> upload("둘째", SIX_HUNDRED_KB)), CommonErrorCode.INVALID_INPUT_VALUE);
        signIn(writer, MEMBER);
        assertThat(view().box()).extracting(DocumentBoxDto::usedSz, DocumentBoxDto::documents).containsExactly((long) SIX_HUNDRED_KB, 1L);
        Long sn = found(false).getFirst();
        discard(sn);
        assertThatThrownBy(() -> upload("셋째", SIX_HUNDRED_KB)).hasMessageContaining("저장 한도(1MB)").hasMessageContaining("휴지통");
        Long file = fileOf(sn, 1);
        purges.purgeDocument(sn, 1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_file_master WHERE atch_file_sn = ?", Integer.class, file)).isZero();
        assertThat(deletionsQueued()).as("저장소의 파일을 지우는 일을 맡긴다").isEqualTo(1);
        upload("셋째", SIX_HUNDRED_KB);
    }

    @Test
    @DisplayName("개인 한도를 채운 사람도 문서함에 올리고, 문서함의 파일은 내 첨부의 사용량과 목록과 한도에 들어가지 않는다")
    void boxFilesAreNotPersonal() throws Exception {
        files.uploadFiles(List.of(text(SIX_HUNDRED_KB)));
        upload("부서 자료", SIX_HUNDRED_KB);
        var usage = files.getMyAttachmentUsage(PageRequest.of(0, 10));
        assertThat(usage.getUsedBytes()).isEqualTo(SIX_HUNDRED_KB);
        assertThat(usage.getList()).hasSize(1);
        assertThatThrownBy(() -> files.uploadFiles(List.of(text(SIX_HUNDRED_KB)))).as("개인 파일의 한도는 그대로").hasMessageContaining("(지금 0.5MB 사용)");
        files.uploadFiles(List.of(text(SIX_HUNDRED_KB / 2)));
    }

    @Test
    @DisplayName("되돌리기를 기다린 자동 비우기는 되돌린 문서를 지우지 않고, 영구 삭제를 기다린 되돌리기는 없는 문서로 답한다")
    void restoringAndPurgingDoNotOverlap() throws Exception {
        Long sn = upload("계약서", 10);
        discard(sn);
        LocalDateTime later = ServiceTime.now().plusDays(40);
        AtomicBoolean purged = new AtomicBoolean(true);
        assertThat(whileFirstIsSaving("tb_doc_box_info", () -> restore(sn, 1), () -> purged.set(purges.purgeExpired(sn, later)))).isNull();
        assertThat(purged).isFalse();
        signIn(writer, MEMBER);
        assertThat(documents.getDocument(sn).delDt()).isNull();
        assertThat(files.getFileList(fileOf(sn, 1))).hasSize(1);
        assertThat(deletionsQueued()).isZero();

        documents.discardDocument(sn, 2);
        assertCode(whileFirstIsSaving("tb_doc_box_info", () -> purges.purgeExpired(sn, later), () -> restore(sn, 3)), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_kpng_doc_info WHERE kpng_doc_sn = ?", Integer.class, sn)).isZero();
    }

    @Test
    @DisplayName("자동 비우기는 30일이 지난 휴지통의 문서만 모든 버전의 파일까지 지운다")
    void onlyExpiredTrashIsEmptied() {
        Long expired = upload("오래된", 10);
        version(expired, 0, 20);
        Long recent = upload("최근", 10);
        Long live = upload("쓰는 중", 10);
        documents.discardDocument(expired, 1);
        documents.discardDocument(recent, 0);
        jdbc.update("UPDATE tb_kpng_doc_info SET del_dt = ? WHERE kpng_doc_sn = ?", ServiceTime.now().minusDays(31), expired);
        jdbc.update("UPDATE tb_kpng_doc_info SET del_dt = ? WHERE kpng_doc_sn = ?", ServiceTime.now().minusDays(29), recent);
        SecurityContextHolder.clearContext();
        new DocumentTrashScheduler(stored, purges, schedulerLock).emptyTrash();
        assertThat(jdbc.queryForList("SELECT kpng_doc_sn FROM tb_kpng_doc_info WHERE doc_box_sn = ?", Long.class, box)).containsExactlyInAnyOrder(recent, live);
        assertThat(ownFiles()).isEqualTo(2);
        assertThat(deletionsQueued()).as("두 버전의 파일").isEqualTo(2);
    }

    @Test
    @DisplayName("자동 비우기는 한 문서를 지우지 못해도 나머지를 지우고, 다음 실행이 그 문서를 다시 지운다")
    void oneFailureDoesNotStopTheRest() {
        Long stuck = upload("막힌 것", 10);
        Long next = upload("다음 것", 10);
        documents.discardDocument(stuck, 0);
        documents.discardDocument(next, 0);
        jdbc.update("UPDATE tb_kpng_doc_info SET del_dt = ? WHERE kpng_doc_sn IN (?, ?)", ServiceTime.now().minusDays(31), stuck, next);
        SecurityContextHolder.clearContext();
        DocumentTrashScheduler scheduler = new DocumentTrashScheduler(stored, purges, schedulerLock);
        String stuckFile = jdbc.queryForObject("SELECT CAST(file_detail_id AS varchar(36)) FROM tb_file_detail WHERE atch_file_sn = ?", String.class, fileOf(stuck, 1));
        VendorTestSql.failingTrigger(jdbc, "docbox_purge_failure", "BEFORE INSERT", "tb_sys_job", "NEW.job_mng_no = '" + stuckFile + "'", "시험이 막은 삭제");
        try {
            scheduler.emptyTrash();
        } finally {
            VendorTestSql.dropFailingTrigger(jdbc, "docbox_purge_failure", "tb_sys_job");
        }
        assertThat(jdbc.queryForList("SELECT kpng_doc_sn FROM tb_kpng_doc_info WHERE doc_box_sn = ?", Long.class, box)).containsExactly(stuck);
        assertThat(fileOf(stuck, 1)).as("지우지 못한 문서의 파일은 남는다").isNotNull();
        assertThat(deletionsQueued()).isEqualTo(1);
        scheduler.emptyTrash();
        assertThat(ownFiles()).isZero();
    }

    @Test
    @DisplayName("폴더는 3단계까지 이름이 겹치지 않게 만들고, 비어야 지우며, 거기서 버린 문서는 맨 위 폴더로 되돌아온다")
    void foldersKeepAPlaceForDiscardedDocuments() {
        Long year = folder(root, "2026");
        Long quarter = folder(year, "4분기");
        Long month = folder(quarter, "12월");
        assertThatThrownBy(() -> folder(month, "넷째")).hasMessageContaining("3단계");
        assertThatThrownBy(() -> folder(root, "2026")).hasMessageContaining("같은 이름");
        folder(year, "2026");
        assertThatThrownBy(() -> folders.renameDocumentFolder(box, root, new DocumentFolderRenameRequest(0, "x"))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        folders.renameDocumentFolder(box, month, new DocumentFolderRenameRequest(0, "십이월"));
        assertThatThrownBy(() -> folders.renameDocumentFolder(box, month, new DocumentFolderRenameRequest(0, "섣달"))).as("다른 창이 바꾼 이름을 덮지 않는다")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThatThrownBy(() -> folders.deleteDocumentFolder(box, month, 0)).as("이름이 바뀐 줄 모르고 지우지 않는다").hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        Long sn = uploadTo(month, "보고", 10);
        assertThatThrownBy(() -> folders.deleteDocumentFolder(box, month, 1)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThatThrownBy(() -> folders.deleteDocumentFolder(box, year, 0)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        documents.discardDocument(sn, 0);
        folders.deleteDocumentFolder(box, month, 1);
        restore(sn, 2);
        assertThat(documents.getDocument(sn).docFldrSn()).isEqualTo(root);
        documents.updateDocument(sn, new DocumentUpdateRequest(3, quarter, "4분기 보고", " "));
        assertThat(documents.getDocument(sn)).extracting(DocumentDto::docFldrSn, DocumentDto::docTtl, DocumentDto::docCn, DocumentDto::verSeq).containsExactly(quarter, "4분기 보고", null, 1);

        signIn(manager, MANAGER);
        Long other = boxes.createDocumentBox(input(null, "다른", MB, "Y", person(writer, true)));
        signIn(writer, MEMBER);
        Long foreign = documents.getDocumentBox(other).folders().getFirst().docFldrSn();
        assertThatThrownBy(() -> documents.updateDocument(sn, new DocumentUpdateRequest(4, foreign, "x", null))).as("문서함 사이로는 옮기지 못한다")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("사용 안 함인 문서함은 읽기만 되고, 문서와 휴지통이 비어야 지운다")
    void retiredBoxesStayReadable() {
        Long sn = upload("계약서", 10);
        Long trashed = upload("버린 것", 10);
        documents.discardDocument(trashed, 0);
        signIn(manager, MANAGER);
        boxes.updateDocumentBox(box, input(0, "영업", MB, "N", dept(sales, true), dept(legal, false)));
        signIn(writer, MEMBER);
        assertThat(documents.getDocument(sn).writable()).isFalse();
        assertThat(view().box().writable()).isFalse();
        assertThatThrownBy(() -> version(sn, 0, 10)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThatThrownBy(() -> documents.discardDocument(sn, 0)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        signIn(manager, MANAGER);
        assertThatThrownBy(() -> boxes.deleteDocumentBox(box, 1)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThat(boxes.getDocumentBoxes(PageRequest.of(0, 200)).getContent()).filteredOn(row -> row.docBoxSn().equals(box)).singleElement()
                .satisfies(row -> assertThat(List.of(row.documents(), row.targets(), row.usedSz())).containsExactly(2L, 2L, 20L));

        boxes.updateDocumentBox(box, input(1, "영업", MB, "Y", dept(sales, true)));
        signIn(writer, MEMBER);
        documents.discardDocument(sn, 0);
        purges.purgeDocument(sn, 1);
        purges.purgeDocument(trashed, 1);
        folder(root, "빈 폴더");
        signIn(manager, MANAGER);
        boxes.deleteDocumentBox(box, boxVersion());
        assertThatThrownBy(() -> boxes.getDocumentBox(box)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("계정이나 부서를 지우면 대상에서만 빠지고 문서는 남으며, 올리기와 겹쳐도 서로 기다리다 멈추지 않는다")
    void documentsOutliveAccountsAndDepartments() throws Exception {
        signIn(manager, MANAGER);
        boxes.updateDocumentBox(box, input(0, "영업", MB, "Y", dept(sales, true), person(loner, true), dept(legal, false)));
        signIn(loner, MEMBER);
        Long sn = upload("인수인계", 10);
        RuntimeException outcome = whileFirstIsSaving("tb_user_info|tb_doc_box_trgt|tb_kpng_doc_ver|tb_doc_box_info", () -> delete(loner), () -> {
            signIn(loner, MEMBER);
            version(sn, 0, 20);
        });
        assertThat(outcome).as("서로 기다리다 멈추지 않고, 지워진 사람을 가리키는 버전만 거절된다").isInstanceOfAny(DataIntegrityViolationException.class, BusinessException.class);
        assertThat(ownFiles()).as("거절된 올리기는 첨부 행을 남기지 않는다").isEqualTo(1);
        signIn(reader, MEMBER);
        assertThat(documents.getDocument(sn).versions()).extracting(DocumentDto.DocumentVersionDto::verSeq, DocumentDto.DocumentVersionDto::uploaderNm).containsExactly(tuple(1, null));

        jdbc.update("UPDATE tb_user_info SET ognz_id = NULL WHERE ognz_id = ?", legal);
        signIn(manager, "DEPT_READ", "DEPT_DELETE");
        departments.deleteDeptManage(legal, jdbc.queryForObject("SELECT version FROM tb_ognz_info WHERE ognz_id = ?", Integer.class, legal));
        signIn(manager, MANAGER);
        assertThat(boxes.getDocumentBox(box).targets()).extracting(target -> target.ognzId()).containsExactly(sales);
        signIn(writer, MEMBER);
        assertThat(found(false)).containsExactly(sn);
    }

    // ---- 도우미

    private interface Upload {
        void run() throws IOException;
    }

    private static void run(Upload work) {
        try {
            work.run();
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    private Long upload(String title, int size) {
        return uploadTo(root, title, size);
    }

    private Long uploadTo(Long folder, String title, int size) {
        signIn(writer(), MEMBER);
        Long[] created = new Long[1];
        run(() -> created[0] = uploads.createDocument(new DocumentCreateRequest(folder, fixture + title, null), text(size)));
        rememberFiles();
        return created[0];
    }

    private void version(Long sn, int version, int size) {
        signIn(writer(), MEMBER);
        run(() -> uploads.createDocumentVersion(sn, new DocumentVersionRequest(version, "고침"), text(size)));
        rememberFiles();
    }

    /** 이미 로그인한 쓰기 대상이 있으면 그 사람, 새 스레드나 다른 역할이면 영업부 사람. */
    private String writer() {
        Authentication current = SecurityContextHolder.getContext().getAuthentication();
        return current != null && current.getPrincipal() instanceof CustomUserDetails user && user.getEsntlId().equals(loner) ? loner : writer;
    }

    private void discard(Long sn) {
        signIn(writer, MEMBER);
        documents.discardDocument(sn, 0);
    }

    private void restore(Long sn, int version) {
        signIn(writer, MEMBER);
        documents.restoreDocument(sn, version);
    }

    private Long folder(Long parent, String name) {
        signIn(writer, MEMBER);
        return folders.createDocumentFolder(box, new DocumentFolderCreateRequest(parent, name));
    }

    private DocumentBoxViewDto view() {
        return documents.getDocumentBox(box);
    }

    private List<Long> found(boolean trash) {
        return documents.getDocuments(null, null, trash, fixture, PAGE).getContent().stream().map(DocumentSummaryDto::kpngDocSn).toList();
    }

    private void assertHidden(String who, Long sn, String... permissions) {
        signIn(who, permissions);
        assertThat(found(false)).as(who + " 의 검색").isEmpty();
        assertThatThrownBy(() -> documents.getDocument(sn)).as(who + " 의 상세").hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        if (!who.equals(reader)) {
            assertThatThrownBy(() -> documents.getDocuments(box, null, false, null, PAGE)).as(who + " 의 목록").hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
            assertThatThrownBy(this::view).as(who + " 의 문서함").hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }

    private static void assertDenied(Upload work) {
        assertThatThrownBy(work::run).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    private DocumentBoxSaveRequest input(Integer version, String name, long limit, String useYn, DocumentBoxTargetInput... targets) {
        return new DocumentBoxSaveRequest(version, fixture + name, null, limit, useYn, List.of(targets));
    }

    private static DocumentBoxTargetInput dept(String ognzId, boolean writes) {
        return new DocumentBoxTargetInput(Kind.DEPT, ognzId, writes);
    }

    private static DocumentBoxTargetInput person(String esntlId, boolean writes) {
        return new DocumentBoxTargetInput(Kind.USER, esntlId, writes);
    }

    private Integer boxVersion() {
        return jdbc.queryForObject("SELECT version FROM tb_doc_box_info WHERE doc_box_sn = ?", Integer.class, box);
    }

    private Long fileOf(Long sn, int seq) {
        return jdbc.queryForObject("SELECT atch_file_sn FROM tb_kpng_doc_ver WHERE kpng_doc_sn = ? AND ver_seq = ?", Long.class, sn, seq);
    }

    private Integer ownFiles() {
        return jdbc.queryForObject("SELECT count(*) FROM tb_file_master WHERE frst_rgtr_id LIKE ?", Integer.class, fixture.toLowerCase() + "%");
    }

    private void rememberFiles() {
        fileIds.addAll(jdbc.queryForList("SELECT CAST(d.file_detail_id AS varchar(36)) FROM tb_file_detail d JOIN tb_file_master m ON m.atch_file_sn = d.atch_file_sn"
                + " WHERE m.frst_rgtr_id LIKE ?", String.class, fixture.toLowerCase() + "%"));
    }

    private int deletionsQueued() {
        return fileIds.stream().mapToInt(id -> jdbc.queryForObject("SELECT count(*) FROM tb_sys_job WHERE job_se_nm = 'FILE_DELETE' AND job_mng_no = ?", Integer.class, id)).sum();
    }

    private static List<Long> storedOnDisk() throws IOException {
        try (var tree = Files.walk(storageRoot)) {
            return tree.filter(Files::isRegularFile).map(path -> path.toFile().length()).toList();
        }
    }

    /** 소유자인가, 열람 전용 당사자인가. */
    private List<Boolean> grants(Long file, String who) {
        signIn(who, MEMBER);
        var grants = attachments.resolve(file, who.toLowerCase(), who);
        assertThat(grants.personalReference()).isTrue();
        assertThat(grants.sharedGrant()).isFalse();
        return List.of(grants.personalOwnerGrant(), grants.personalReaderGrant());
    }

    private static MockMultipartFile text(int size) {
        byte[] content = new byte[size];
        Arrays.fill(content, (byte) 'a');
        return new MockMultipartFile("file", "문서.txt", "text/plain", content);
    }

    private String department(String role, String parent) {
        String id = fixture + role;
        jdbc.update("INSERT INTO tb_ognz_info (ognz_id, ognz_nm, up_ognz_id) VALUES (?, ?, ?)", id, "시험 부서 " + role, parent);
        return id;
    }

    private String person(String role, String department) {
        String id = fixture + "P" + role;
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd, ognz_id)
                VALUES (?, ?, 'test-only-unusable', ?, 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'), ?)
                """), id, id.toLowerCase(), "시험 " + role, department);
        jdbc.update("INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt)"
                + " VALUES (?, 'ROLE_USER', 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)", id);
        return id;
    }

    /** 계정 삭제가 하는 순서대로 사람을 먼저 잠그고, 기능들이 정리한 뒤 행을 지운다. */
    private void delete(String esntlId) {
        inTransaction(() -> {
            users.lockForDeletion(esntlId);
            jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", esntlId);
            publisher.publishEvent(new UserDeletionEvent(List.of(esntlId)));
            assertThat(jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", esntlId)).isOne();
        });
    }

    private void inTransaction(Runnable work) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
    }

    private static void assertCode(RuntimeException outcome, CommonErrorCode code) {
        assertThat(outcome).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", code);
    }

    private static void assertOneRefused(List<RuntimeException> outcomes, CommonErrorCode code) {
        assertThat(outcomes).as("하나만 저장된다").filteredOn(Objects::isNull).hasSize(1);
        assertCode(outcomes.stream().filter(Objects::nonNull).findFirst().orElseThrow(), code);
    }

    /** 문서함 행을 쥔 채 두 올리기를 시작해, 둘 다 파일을 저장하고 그 행을 기다리는 것을 확인한 뒤 놓는다. 올리기는 바깥 트랜잭션에 들지 못해 이렇게 겹친다. */
    private List<RuntimeException> queuedOnTheBox(Runnable first, Runnable second) throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch held = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(3);
        try {
            Future<RuntimeException> holder = executor.submit(() -> outcomeOf(() -> inTransaction(() -> {
                jdbc.queryForObject("SELECT doc_box_sn FROM tb_doc_box_info WHERE doc_box_sn = ? FOR UPDATE", Long.class, box);
                held.countDown();
                await(release);
            })));
            assertThat(held.await(15, TimeUnit.SECONDS)).isTrue();
            List<Future<RuntimeException>> queued = List.of(executor.submit(() -> outcomeOf(first)), executor.submit(() -> outcomeOf(second)));
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (storedInFlight() < 2) {
                assertThat(queued).as("문서함 행을 기다리지 않고 끝났다").noneMatch(Future::isDone);
                assertThat(System.nanoTime()).as("두 올리기가 문서함 행을 기다리지 않는다").isLessThan(deadline);
                Thread.sleep(20);
            }
            release.countDown();
            assertThat(holder.get(20, TimeUnit.SECONDS)).isNull();
            return Arrays.asList(queued.get(0).get(20, TimeUnit.SECONDS), queued.get(1).get(20, TimeUnit.SECONDS));
        } finally {
            release.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS)).isTrue();
        }
    }

    /** 문서함 행을 기다리는 세션의 수. */
    private long storedInFlight() {
        return VendorTestSql.lockWaits(jdbc, "%").stream().filter(wait -> wait.touches("tb_doc_box_info")).count();
    }

    /** 앞 작업이 행을 쥔 채 멈춘 동안 뒤 작업을 시작해, 그 표의 행을 기다리는 것을 확인한 뒤 앞 작업을 커밋한다. 뒤 작업의 예외를 돌려준다. */
    private RuntimeException whileFirstIsSaving(String tables, Runnable first, Runnable second) throws Exception {
        CountDownLatch saved = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holder = new AtomicInteger();
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<RuntimeException> holding = executor.submit(() -> outcomeOf(() -> inTransaction(() -> {
                holder.set(VendorTestSql.sessionId(jdbc));
                first.run();
                saved.countDown();
                await(release);
            })));
            if (!saved.await(15, TimeUnit.SECONDS)) {
                release.countDown();
                throw new AssertionError("먼저 시작한 저장이 끝나지 않았다", holding.get(20, TimeUnit.SECONDS));
            }
            Future<RuntimeException> waiting = executor.submit(() -> outcomeOf(second));
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (Stream.of(tables.split("\\|")).noneMatch(table -> VendorTestSql.waitsOn(jdbc, "%", holder.get(), table))) {
                if (waiting.isDone()) {
                    throw new AssertionError(tables + " 행을 기다리지 않고 끝났다", waiting.get());
                }
                assertThat(System.nanoTime()).as(tables + " 행을 기다리는 세션이 보이지 않는다").isLessThan(deadline);
                Thread.sleep(20);
            }
            release.countDown();
            assertThat(holding.get(20, TimeUnit.SECONDS)).as("먼저 시작한 저장은 커밋한다").isNull();
            return waiting.get(20, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS)).as("행을 지우기 전에 두 작업이 끝난다").isTrue();
        }
    }

    private static RuntimeException outcomeOf(Runnable work) {
        try {
            work.run();
            return null;
        } catch (RuntimeException outcome) {
            return outcome;
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(20, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }

    private static Authentication authentication(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId).enabled(true)
                .permissions(List.of(permissions)).build();
        return new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities());
    }

    private static void signIn(String esntlId, String... permissions) {
        SecurityContextHolder.getContext().setAuthentication(authentication(esntlId, permissions));
    }
}
