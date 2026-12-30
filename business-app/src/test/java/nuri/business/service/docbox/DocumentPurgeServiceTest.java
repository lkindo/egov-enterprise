package nuri.business.service.docbox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.function.Supplier;
import nuri.business.domain.docbox.DocumentBox;
import nuri.business.domain.docbox.DocumentBoxRepository;
import nuri.business.domain.docbox.DocumentBoxTarget;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentVersionRepository;
import nuri.business.domain.docbox.StoredDocument;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;
import org.springframework.test.util.ReflectionTestUtils;

class DocumentPurgeServiceTest {

    private static final long DOC_SN = 10L;
    private static final long BOX_SN = 20L;

    private final DocumentBoxRepository boxes = mock(DocumentBoxRepository.class);
    private final DocumentBoxTargetRepository targets = mock(DocumentBoxTargetRepository.class);
    private final StoredDocumentRepository documents = mock(StoredDocumentRepository.class);
    private final DocumentVersionRepository versions = mock(DocumentVersionRepository.class);
    private final AttachmentAssignmentPolicy assignments = mock(AttachmentAssignmentPolicy.class);

    private DocumentPurgeService service;
    private MockedStatic<SecurityUtil> securityUtil;

    @BeforeEach
    void setUp() {
        securityUtil = mockStatic(SecurityUtil.class);
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("U_ACTOR"));
        service = new DocumentPurgeService(boxes, targets, documents, versions, assignments);
        doAnswer(call -> {
            // Standalone 경로와 동일하게 준비 공급자를 먼저 실행한 뒤 쓰기 액션을 실행한다.
            Supplier<List<Long>> candidates = call.getArgument(0);
            Runnable action = call.getArgument(1);
            candidates.get();
            action.run();
            return null;
        }).when(assignments).runWithPreparedDiscards(any(), any());
    }

    @AfterEach
    void tearDown() {
        securityUtil.close();
    }

    @Test
    @DisplayName("비인가·읽기전용·미사용·미휴지통·구버전 영구 삭제는 파일 조회나 행 잠금 전에 거부한다")
    void purgeDocumentRejectsBeforeFileLookupOrLock() {
        StoredDocument trashed = document(1, LocalDateTime.of(2026, 11, 1, 9, 0));
        DocumentBox activeBox = box("Y");
        given(documents.findById(DOC_SN)).willReturn(Optional.of(trashed));
        given(boxes.findById(BOX_SN)).willReturn(Optional.of(activeBox));

        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of());
        assertCode(() -> service.purgeDocument(DOC_SN, 1), CommonErrorCode.RESOURCE_NOT_FOUND);

        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of(DocumentBoxTarget.READ));
        assertCode(() -> service.purgeDocument(DOC_SN, 1), CommonErrorCode.ACCESS_DENIED);

        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of(DocumentBoxTarget.WRITE));
        given(boxes.findById(BOX_SN)).willReturn(Optional.of(box("N")));
        assertCode(() -> service.purgeDocument(DOC_SN, 1), CommonErrorCode.RESOURCE_IN_USE);

        given(boxes.findById(BOX_SN)).willReturn(Optional.of(activeBox));
        assertCode(() -> service.purgeDocument(DOC_SN, 0), CommonErrorCode.CONCURRENT_MODIFICATION);

        StoredDocument activeDoc = document(1, null);
        given(documents.findById(DOC_SN)).willReturn(Optional.of(activeDoc));
        assertCode(() -> service.purgeDocument(DOC_SN, 1), CommonErrorCode.RESOURCE_IN_USE);

        verifyNoInteractions(versions);
        verify(assignments, never()).lockMastersInOrder(any());
        verify(boxes, never()).findByIdForUpdate(any());
    }

    @Test
    @DisplayName("준비 단계를 건너뛰는 활성 트랜잭션 경로에서도 행 잠금 전에 프로젝션으로 권한을 확인한다")
    void purgeDocumentPreChecksStandingBeforeLockWhenPreparedIsSkipped() {
        doAnswer(call -> {
            Runnable action = call.getArgument(1);
            action.run();
            return null;
        }).when(assignments).runWithPreparedDiscards(any(), any());
        given(documents.findDocBoxSn(DOC_SN)).willReturn(Optional.of(BOX_SN));

        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of());
        assertCode(() -> service.purgeDocument(DOC_SN, 1), CommonErrorCode.RESOURCE_NOT_FOUND);

        given(targets.findAccess(BOX_SN, "U_ACTOR")).willReturn(List.of(DocumentBoxTarget.READ));
        assertCode(() -> service.purgeDocument(DOC_SN, 1), CommonErrorCode.ACCESS_DENIED);

        verifyNoInteractions(versions);
        verify(assignments, never()).lockMastersInOrder(any());
        verify(boxes, never()).findByIdForUpdate(any());
        verify(documents, never()).findById(any());
        verify(boxes, never()).findById(any());
    }

    @Test
    @DisplayName("자동 비우기는 복원됐거나 기한이 지나지 않은 문서의 파일 목록을 준비하지 않는다")
    void purgeExpiredSkipsCandidateFilesWhenRestoredOrNotExpired() {
        LocalDateTime cutoff = LocalDateTime.of(2026, 11, 15, 0, 0);
        given(documents.findDocBoxSn(DOC_SN)).willReturn(Optional.of(BOX_SN));
        given(boxes.findByIdForUpdate(BOX_SN)).willReturn(Optional.of(box("Y")));

        List<List<Long>> preparedBatches = new ArrayList<>();
        doAnswer(call -> {
            Supplier<List<Long>> candidates = call.getArgument(0);
            Runnable action = call.getArgument(1);
            int before = mockingDetails(versions).getInvocations().size();
            List<Long> prepared = candidates.get();
            assertThat(prepared).isEmpty();
            assertThat(mockingDetails(versions).getInvocations()).hasSize(before);
            preparedBatches.add(prepared);
            action.run();
            return null;
        }).when(assignments).runWithPreparedDiscards(any(), any());

        StoredDocument active = document(0, null);
        given(documents.findById(DOC_SN)).willReturn(Optional.of(active));
        assertThat(service.purgeExpired(DOC_SN, cutoff)).isFalse();

        StoredDocument recent = document(1, cutoff);
        given(documents.findById(DOC_SN)).willReturn(Optional.of(recent));
        assertThat(service.purgeExpired(DOC_SN, cutoff)).isFalse();

        assertThat(preparedBatches).containsExactly(List.of(), List.of());
        verify(versions, never()).removeAll(any());
        verify(documents, never()).delete(any());
        verify(assignments, never()).releaseIfUnreferenced(any());
    }

    private static StoredDocument document(int version, LocalDateTime deletedAt) {
        StoredDocument document = mock(StoredDocument.class);
        given(document.getDocBoxSn()).willReturn(BOX_SN);
        given(document.getVersion()).willReturn(version);
        given(document.trashed()).willReturn(deletedAt != null);
        given(document.getDelDt()).willReturn(deletedAt);
        return document;
    }

    private static DocumentBox box(String useYn) {
        DocumentBox box = DocumentBox.open("영업", null, 1024L * 1024, "Y".equals(useYn));
        ReflectionTestUtils.setField(box, "docBoxSn", BOX_SN);
        return box;
    }

    private static void assertCode(Runnable action, CommonErrorCode expected) {
        assertThatThrownBy(action::run)
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", expected);
    }
}
