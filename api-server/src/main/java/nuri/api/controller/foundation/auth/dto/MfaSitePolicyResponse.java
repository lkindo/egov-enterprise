package nuri.api.controller.foundation.auth.dto;

import java.time.Instant;
import nuri.business.service.auth.mfa.MfaResults;

/**
 * 사이트 전체 2단계 인증의 상태와 등록 현황. {@code protectedRequired} 는 켜져 있을 때 보호 계정이 필수인지(배포 설정)이고,
 * 필수 대상 수는 그때만 센다. {@code changedAt}·{@code changedBy}(로그인 ID)는 한 번도 바꾸지 않았으면 싣지 않는다.
 */
public record MfaSitePolicyResponse(boolean enabled, boolean protectedRequired, boolean available, long enrolledAccounts,
        long requiredAccounts, long requiredNotEnrolled, Instant changedAt, String changedBy) {

    public static MfaSitePolicyResponse of(MfaResults.SitePolicy policy) {
        return new MfaSitePolicyResponse(policy.enabled(), policy.protectedRequired(), policy.available(),
                policy.enrolledAccounts(), policy.requiredAccounts(), policy.requiredNotEnrolled(),
                policy.changedAt(), policy.changedBy());
    }
}
