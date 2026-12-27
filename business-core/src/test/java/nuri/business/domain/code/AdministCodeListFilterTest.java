package nuri.business.domain.code;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("AdministCodeListFilter 단위 테스트")
class AdministCodeListFilterTest {

    @Test
    @DisplayName("비어 있거나 공백인 필터 값은 null 로 정규화된다")
    void normalizesBlankValuesToNull() {
        AdministCodeListFilter filter = AdministCodeListFilter.of("  ", "");
        assertThat(filter.admdstSeCd()).isNull();
        assertThat(filter.useYn()).isNull();
        assertThat(filter.isEmpty()).isTrue();
    }

    @Test
    @DisplayName("허용된 구분 코드(1·2)와 사용 여부(Y·N)는 대문자 정규화 후 유지된다")
    void acceptsAllowedValues() {
        AdministCodeListFilter filter = AdministCodeListFilter.of(" 2 ", " n ");
        assertThat(filter.admdstSeCd()).isEqualTo("2");
        assertThat(filter.useYn()).isEqualTo("N");
        assertThat(filter.isEmpty()).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"0", "3", "A"})
    @DisplayName("허용되지 않은 구분 코드는 400(INVALID_INPUT_VALUE)으로 거부한다")
    void rejectsInvalidSectionCode(String sectionCode) {
        assertThatThrownBy(() -> AdministCodeListFilter.of(sectionCode, null))
                .isInstanceOfSatisfying(BusinessException.class,
                        error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));
    }

    @ParameterizedTest
    @ValueSource(strings = {"YES", "1", "X"})
    @DisplayName("허용되지 않은 사용 여부는 400(INVALID_INPUT_VALUE)으로 거부한다")
    void rejectsInvalidUseYn(String useYn) {
        assertThatThrownBy(() -> AdministCodeListFilter.of(null, useYn))
                .isInstanceOfSatisfying(BusinessException.class,
                        error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));
    }
}
