package nuri.business.domain.code;

import java.util.Locale;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/** 행정구역 코드 목록 조회 필터. 허용되지 않은 값은 조용히 0건으로 두지 않고 400으로 거부한다. */
public record AdministCodeListFilter(String admdstSeCd, String useYn) {

    public static AdministCodeListFilter empty() {
        return new AdministCodeListFilter(null, null);
    }

    public static AdministCodeListFilter of(String admdstSeCd, String useYn) {
        return new AdministCodeListFilter(
                normalizeSectionCode(admdstSeCd),
                normalizeUseYn(useYn));
    }

    public boolean isEmpty() {
        return admdstSeCd == null && useYn == null;
    }

    private static String normalizeSectionCode(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String trimmed = value.trim();
        if (!"1".equals(trimmed) && !"2".equals(trimmed)) {
            throw new BusinessException(
                    CommonErrorCode.INVALID_INPUT_VALUE,
                    "행정구역 구분 코드는 법정동(1) 또는 행정동(2)이어야 합니다.");
        }
        return trimmed;
    }

    private static String normalizeUseYn(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String normalized = value.trim().toUpperCase(Locale.ROOT);
        if (!"Y".equals(normalized) && !"N".equals(normalized)) {
            throw new BusinessException(
                    CommonErrorCode.INVALID_INPUT_VALUE,
                    "사용 여부는 Y 또는 N이어야 합니다.");
        }
        return normalized;
    }
}
