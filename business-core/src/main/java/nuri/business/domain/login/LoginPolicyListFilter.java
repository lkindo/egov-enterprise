package nuri.business.domain.login;

import java.util.Set;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/**
 * 로그인 정책 목록 조회 조건 — 정책 설정 여부(regYn)·접속 제한 여부(lmtYn).
 *
 * <p>값이 비어 있으면 조건이 없다. 어휘(Y·N) 밖 값은 조용히 무시하지 않고 400 으로 거부한다 —
 * 무시하면 관리자가 조건이 걸린 결과로 오인한다.
 */
public record LoginPolicyListFilter(String regYn, String lmtYn) {

    public static final LoginPolicyListFilter NONE = new LoginPolicyListFilter(null, null);
    private static final Set<String> YN_VALUES = Set.of("Y", "N");

    public static LoginPolicyListFilter empty() {
        return NONE;
    }

    public static LoginPolicyListFilter of(String regYn, String lmtYn) {
        String registered = blankToNull(regYn);
        if (registered != null && !YN_VALUES.contains(registered)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "정책 설정 여부는 Y 또는 N 입니다.");
        }
        String limited = blankToNull(lmtYn);
        if (limited != null && !YN_VALUES.contains(limited)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "접속 제한 여부는 Y 또는 N 입니다.");
        }
        return new LoginPolicyListFilter(registered, limited);
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
