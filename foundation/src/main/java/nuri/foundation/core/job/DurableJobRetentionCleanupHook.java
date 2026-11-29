package nuri.foundation.core.job;

import java.time.LocalDateTime;
import java.util.function.BooleanSupplier;

/**
 * 완료된 내구성 작업({@code SUCCEEDED}) 행을 보존 정리로 삭제하기 직전에
 * 외부 저장소의 완료 영수증과 보존 기간 경과 고아 아티팩트를 함께 회수하기 위한 확장 지점.
 */
public interface DurableJobRetentionCleanupHook {

    /** 외부 저장소 영수증 회수 훅의 긍정 판정 없이 삭제할 수 없는 작업 유형. */
    String FILE_DELETE_TYPE = "FILE_DELETE";

    /** 이 훅이 처리하는 작업 유형({@code job_se_nm})인지 판정한다. */
    boolean supports(String jobType);

    /**
     * 보존 기간이 지난 {@code SUCCEEDED} 작업의 외부 영수증을 정리한다.
     *
     * @return 영수증이 안전하게 제거되었거나 이미 없어 DB 행을 삭제해도 되면 {@code true},
     *         잠금 경합·격리 아티팩트·식별자 불일치·I/O 오류로 DB 행을 보존해야 하면 {@code false}
     */
    boolean cleanupBeforeRetentionDelete(DurableWork work);

    /**
     * 보존 기준 시각({@code cutoff}) 이전의 고아 아티팩트를 정리한다.
     *
     * @return 정리된 고아 아티팩트 건수
     */
    default int purgeExpiredOrphans(LocalDateTime cutoff) {
        return 0;
    }

    /**
     * 분산 잠금 유지 여부({@code shouldContinue})를 매 항목 확인하며 보존 기준 시각({@code cutoff}) 이전의 고아 아티팩트를 정리한다.
     *
     * @return 정리된 고아 아티팩트 건수
     */
    default int purgeExpiredOrphans(LocalDateTime cutoff, BooleanSupplier shouldContinue) {
        return shouldContinue.getAsBoolean() ? purgeExpiredOrphans(cutoff) : 0;
    }
}
