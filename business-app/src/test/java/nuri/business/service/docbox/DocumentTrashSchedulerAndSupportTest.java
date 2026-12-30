package nuri.business.service.docbox;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.stream.LongStream;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentVersion;
import nuri.business.domain.docbox.DocumentVersionRepository;
import nuri.business.domain.docbox.StoredDocumentRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.department.event.DepartmentDeletionEvent;
import nuri.business.service.docbox.attachment.DocumentAttachmentSourceContributor;
import nuri.business.service.docbox.attachment.DocumentQuotaExemption;
import nuri.business.service.docbox.listener.DocumentBoxDeletionListener;
import nuri.business.service.file.AttachmentSource;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;
import org.springframework.data.domain.Limit;

class DocumentTrashSchedulerAndSupportTest {

    @Test
    @DisplayName("휴지통 자동 비우기는 배치 순회 중 개별 실패를 건너뛰고 잠금을 잃으면 즉시 중단한다")
    void schedulerContinuesPastFailureAndStopsWhenLeaseLost() {
        StoredDocumentRepository documents = mock(StoredDocumentRepository.class);
        DocumentPurgeService purges = mock(DocumentPurgeService.class);
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
        LocalDateTime cutoff = LocalDateTime.of(2026, 11, 1, 3, 30);

        List<Long> fullPage = LongStream.rangeClosed(1, DocumentTrashScheduler.BATCH_SIZE).boxed().toList();
        given(documents.findExpired(eq(cutoff), eq(0L), eq(Limit.of(DocumentTrashScheduler.BATCH_SIZE)))).willReturn(fullPage);
        given(documents.findExpired(eq(cutoff), eq((long) DocumentTrashScheduler.BATCH_SIZE), eq(Limit.of(DocumentTrashScheduler.BATCH_SIZE))))
                .willReturn(List.of(101L));
        given(lease.isHeld()).willReturn(true);
        given(purges.purgeExpired(1L, cutoff)).willThrow(new IllegalStateException("io"));
        given(purges.purgeExpired(2L, cutoff)).willReturn(true);

        DocumentTrashScheduler scheduler = new DocumentTrashScheduler(documents, purges, lock);
        scheduler.empty(lease, cutoff);

        verify(purges).purgeExpired(2L, cutoff);
        verify(purges).purgeExpired(101L, cutoff);

        clearInvocations(documents, purges);
        given(lease.isHeld()).willReturn(true, false);
        scheduler.empty(lease, cutoff);
        verify(purges, times(1)).purgeExpired(any(), eq(cutoff));
        verify(documents, times(1)).findExpired(eq(cutoff), eq(0L), eq(Limit.of(DocumentTrashScheduler.BATCH_SIZE)));
        doAnswer(call -> {
            Consumer<DistributedSchedulerLock.LockLease> work = call.getArgument(1);
            work.accept(lease);
            return null;
        }).when(lock).runExclusive(eq(DocumentTrashScheduler.LOCK_NAME), org.mockito.ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());
        given(documents.findExpired(any(), eq(0L), any())).willReturn(List.of());
        scheduler.emptyTrash();
        verify(lock).runExclusive(eq(DocumentTrashScheduler.LOCK_NAME), org.mockito.ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());
    }

    @Test
    @DisplayName("계정·부서 삭제 리스너와 첨부 기여자·한도 면제 메타가 올바르게 동작한다")
    void listenerAndSupportBeansWork() {
        DocumentBoxTargetRepository targets = mock(DocumentBoxTargetRepository.class);
        DocumentVersionRepository versions = mock(DocumentVersionRepository.class);
        DocumentBoxDeletionListener listener = new DocumentBoxDeletionListener(targets, versions);

        listener.onUserDeletion(new UserDeletionEvent(List.of()));
        verifyNoInteractions(targets, versions);

        try (MockedStatic<SecurityUtil> securityUtil = mockStatic(SecurityUtil.class)) {
            securityUtil.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("admin"));
            listener.onUserDeletion(new UserDeletionEvent(List.of("U_1", "U_2")));
        }
        verify(targets).removeUsers(List.of("U_1", "U_2"));
        verify(versions).releaseUploaders(eq(List.of("U_1", "U_2")), eq("admin"), any());
        verify(targets, never()).removeDepartment(any());

        listener.onDepartmentDeletion(new DepartmentDeletionEvent("D_1"));
        verify(targets).removeDepartment("D_1");

        assertThat(new DocumentAttachmentSourceContributor().sources()).containsExactly(AttachmentSource.DOCUMENT);
        assertThat(new DocumentQuotaExemption().reference()).isEqualTo(DocumentVersion.class);
    }
}
