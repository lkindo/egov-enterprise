package nuri.business.domain.login;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("LoginPolicyListFilter 단위 테스트")
class LoginPolicyListFilterTest {

    @Test
    @DisplayName("빈 값과 공백은 조건 없음(null)으로 정규화하고 Y/N 은 그대로 보존한다")
    void normalizesBlankAndAcceptsYn() {
        assertThat(LoginPolicyListFilter.of(null, null)).isEqualTo(LoginPolicyListFilter.empty());
        assertThat(LoginPolicyListFilter.of("", "   ")).isEqualTo(new LoginPolicyListFilter(null, null));
        assertThat(LoginPolicyListFilter.of(" Y ", "N")).isEqualTo(new LoginPolicyListFilter("Y", "N"));
        assertThat(LoginPolicyListFilter.of("N", "Y")).isEqualTo(new LoginPolicyListFilter("N", "Y"));
    }

    @ParameterizedTest
    @ValueSource(strings = { "X", "y", "n", "true", "ALL" })
    @DisplayName("허용 어휘(Y·N) 밖의 regYn 값은 INVALID_INPUT_VALUE(400)로 거부한다")
    void rejectsInvalidRegYn(String invalid) {
        assertThatThrownBy(() -> LoginPolicyListFilter.of(invalid, null))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @ParameterizedTest
    @ValueSource(strings = { "X", "y", "n", "true", "ALL" })
    @DisplayName("허용 어휘(Y·N) 밖의 lmtYn 값은 INVALID_INPUT_VALUE(400)로 거부한다")
    void rejectsInvalidLmtYn(String invalid) {
        assertThatThrownBy(() -> LoginPolicyListFilter.of(null, invalid))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
    }
}
