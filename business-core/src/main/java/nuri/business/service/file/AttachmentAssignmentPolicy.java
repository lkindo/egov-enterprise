package nuri.business.service.file;

import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Objects;
import java.util.function.Supplier;
import nuri.business.domain.file.FileMaster;
import nuri.business.domain.file.FileMasterRepository;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 새 업무 참조에 첨부를 할당하거나 마지막 업무 참조가 지워질 때 사용하는 공용 경계.
 *
 * <p>열람 가능 여부와 새 참조를 만들 수 있는 권한은 다르다. 이 정책은 첨부 마스터의 존재를
 * 확인한 뒤 {@link FileAccessPolicy#assertAttachable(FileMaster)}에 위임하여 원 업로더만 할당할 수
 * 있도록 한다. 첨부 해제({@code null})와 동일 첨부 유지 여부는 현재 업무 자원을 아는 호출부가
 * 먼저 판정해야 한다.
 */
@Component
public class AttachmentAssignmentPolicy {

    private final FileMasterRepository fileMasterRepository;
    private final FileAccessPolicy fileAccessPolicy;
    private final @Nullable FileService fileService;
    private @Nullable PlatformTransactionManager transactionManager;

    @Autowired
    public AttachmentAssignmentPolicy(
            FileMasterRepository fileMasterRepository,
            FileAccessPolicy fileAccessPolicy,
            @Nullable FileService fileService) {
        this.fileMasterRepository = fileMasterRepository;
        this.fileAccessPolicy = fileAccessPolicy;
        this.fileService = fileService;
    }

    public AttachmentAssignmentPolicy(
            FileMasterRepository fileMasterRepository,
            FileAccessPolicy fileAccessPolicy) {
        this(fileMasterRepository, fileAccessPolicy, null);
    }

    @Autowired(required = false)
    public void setTransactionManager(@Nullable PlatformTransactionManager transactionManager) {
        this.transactionManager = transactionManager;
    }

    /**
     * 현재 인증 주체가 존재하는 첨부를 새 업무 참조에 할당할 수 있는지 검증한다.
     *
     * @param atchFileSn 새로 할당할 첨부 식별자
     * @throws IllegalArgumentException 호출부가 첨부 해제({@code null})를 이 메서드에 넘긴 경우
     * @throws BusinessException 첨부가 없거나 원 업로더가 아닌 경우, 받는 사람이 있는 업무 보고가 쓰는 묶음인 경우
     */
    public void assertAssignable(Long atchFileSn) {
        if (atchFileSn == null) {
            throw new IllegalArgumentException("atchFileSn 은 null 일 수 없습니다");
        }

        FileMaster master = fileMasterRepository.findById(atchFileSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        fileAccessPolicy.assertAttachable(master);
        fileAccessPolicy.assertShareable(atchFileSn);
    }

    /**
     * 비관적 잠금 구간에 진입한 첨부가 여전히 존재하고 현재 주체가 연결 가능한지 잠금 행 기준으로 재검증한다.
     * 선검사에서 L1 캐시에 오른 엔티티가 동시 삭제로 사라진 경우를 놓치지 않도록 {@code findByIdForUpdate} 결과를 직접 사용한다.
     */
    public void assertLockedAssignable(Long atchFileSn) {
        if (atchFileSn == null) {
            throw new IllegalArgumentException("atchFileSn 은 null 일 수 없습니다");
        }

        FileMaster master = fileMasterRepository.findByIdForUpdate(atchFileSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        fileAccessPolicy.assertAttachable(master);
        fileAccessPolicy.assertShareable(atchFileSn);
    }

    /**
     * 저장하기 직전에 놓을 묶음과 붙일 묶음을 번호 순으로 잠그고, 붙일 수 있는지 잠근 행으로 다시 본다. 같은 묶음을 받는 사람이 있는
     * 업무 보고로 보내는 요청과 겹쳐도 하나만 되게 한다. 사용자 행도 잠그는 업무는 그보다 먼저 부른다.
     */
    public void lockAssignable(@Nullable Long released, Long attached) {
        lockMastersInOrder(released, attached);
        assertLockedAssignable(attached);
    }

    /**
     * 잠근 첨부를 아직 어느 업무도 쓰지 않는지 확인한다. 한 업무만 써야 하는 첨부(받는 사람이 있는 업무 보고)를 연결하기 직전에 부른다 —
     * 다른 업무와 함께 쓰면 그 업무에서 파일을 더하는 것만으로 받은 사람에게 새 파일이 열린다.
     */
    public void assertLockedUnused(Long atchFileSn) {
        fileAccessPolicy.assertUnreferenced(atchFileSn);
    }

    /**
     * 첨부 배정·교체·해제에 관여하는 {@code FileMaster} 행들을 식별자 오름차순으로 먼저 잠근다.
     * 두 업무의 역방향 첨부 교체(A→B, B→A) 교착과 파일 추가({@code FileService} → {@code AttachmentQuota}:
     * {@code FileMaster} → {@code User})와의 교착을 함께 막는다.
     */
    public void lockMastersInOrder(Long... atchFileSns) {
        if (atchFileSns == null || atchFileSns.length == 0) {
            return;
        }
        Arrays.stream(atchFileSns)
                .filter(Objects::nonNull)
                .distinct()
                .sorted()
                .forEach(fileMasterRepository::findByIdForUpdate);
    }

    /**
     * 기존 첨부 해제를 앞둔 트랜잭션에서 사용자·업무 행보다 먼저 {@code FileMaster} 행을 잠근다.
     */
    public void lockForRelease(@Nullable Long atchFileSn) {
        lockMastersInOrder(atchFileSn);
    }

    /**
     * 업무 행을 물리 삭제하고 flush 한 뒤, 다른 업무 참조가 남아 있지 않은 첨부를 수거한다.
     */
    public boolean releaseIfUnreferenced(@Nullable Long atchFileSn) {
        if (atchFileSn == null || fileService == null) {
            return false;
        }
        return fileService.discardUnreferencedAttachment(atchFileSn);
    }

    /** 단독 호출에서 삭제 식별자 확보를 트랜잭션·행 잠금 밖으로 분리할 수 있는지 판정한다. */
    public static boolean supportsOutsideTransactionDiscard(@Nullable AttachmentAssignmentPolicy policy) {
        if (policy == null || TransactionSynchronizationManager.isActualTransactionActive()) {
            return false;
        }
        AttachmentAssignmentPolicy target = unwrapTarget(policy);
        return (target.fileService != null && target.fileService.isStandaloneTransaction())
                || target.transactionManager != null;
    }

    private static AttachmentAssignmentPolicy unwrapTarget(AttachmentAssignmentPolicy policy) {
        if (policy instanceof org.springframework.aop.framework.Advised advised) {
            try {
                Object target = advised.getTargetSource().getTarget();
                if (target instanceof AttachmentAssignmentPolicy unwrapped) {
                    return unwrapped;
                }
            } catch (Exception ignored) {
                return policy;
            }
        }
        return policy;
    }

    public <T> T callWithPreparedDiscard(Supplier<@Nullable Long> candidateSupplier, Supplier<T> action) {
        Objects.requireNonNull(candidateSupplier, "candidateSupplier");
        Objects.requireNonNull(action, "action");
        if (fileService != null && fileService.isStandaloneTransaction()) {
            return fileService.callWithPreparedDiscard(() -> {
                Long candidate = candidateSupplier.get();
                return candidate == null ? List.of() : List.of(candidate);
            }, action);
        }
        if (transactionManager != null && !TransactionSynchronizationManager.isActualTransactionActive()) {
            return new TransactionTemplate(transactionManager).execute(status -> action.get());
        }
        return action.get();
    }

    /** 한 번의 저장이 첨부 여러 묶음을 놓을 수 있을 때 쓴다. */
    public void runWithPreparedDiscards(Supplier<? extends Collection<Long>> candidateSupplier, Runnable action) {
        Objects.requireNonNull(candidateSupplier, "candidateSupplier");
        Objects.requireNonNull(action, "action");
        if (fileService != null && fileService.isStandaloneTransaction()) {
            fileService.runWithPreparedDiscard(candidateSupplier::get, action);
            return;
        }
        callWithPreparedDiscard(() -> null, () -> {
            action.run();
            return null;
        });
    }

    public void runWithPreparedDiscard(Supplier<@Nullable Long> candidateSupplier, Runnable action) {
        Objects.requireNonNull(action, "action");
        callWithPreparedDiscard(candidateSupplier, () -> {
            action.run();
            return null;
        });
    }
}
