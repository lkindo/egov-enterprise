package nuri.business.service.user;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 조합 규칙은 지켰지만 대입 목록에 먼저 오르는 비밀번호를 거부한다. 형식 판정은 {@link PasswordPolicyTest} 가 본다.
 */
@DisplayName("PasswordPolicy 추측하기 쉬운 비밀번호")
class PasswordGuessabilityTest {

    @ParameterizedTest
    @ValueSource(strings = {
            "Password1!", "password123!", "P@ssw0rd", "Pa$$w0rd1!", "Passw0rd!",  // 흔한 낱말과 대입 문자
            "MyPassword1!", "Admin1234!", "!Admin123", "Welcome1!", "Changeme1!",
            "Qwer1234!", "1q2w3e4r!", "!qaz2wsx", "zaq1@wsx", "Abcd1234!",          // 키보드 배열
            "Spring2026!", "Korea#2026", "Seoul123!", "Egov1234!",                  // 계절·지역·서비스 이름
            "dkssud123!",                                                          // '안녕'을 영문 자판으로
            "a1234567!", "x9876543!", "b0000000!",                                 // 글자 하나 + 연속·반복 숫자
            "aaa111!!!", "Aa1!Aa1!Aa1!",                                           // 서로 다른 문자가 너무 적다
            "Password#2026!", "Password#82719305!", "Password12345678", "Observer1!",  // 낱말을 품으면 덧붙인 숫자·기호와 상관없이
            "Mypassword12345678", "Mypassword1234567890!", "Mypassword!@#$%^&*", "MyP@ssw0rd2026!", "Observer2026!2026"})
    @DisplayName("흔한 낱말·키보드 배열·연속 숫자·반복 문자는 거부한다")
    void rejectsGuessable(String password) {
        assertThat(PasswordPolicy.isGuessable(password, "kimgs")).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "Kx7#mPq2vL!", "Reuse-test-4821!", "Springfield-2026!", "ValidPass123!", "N3w!Passw0rd", "Tr8$ck-blue-91"})
    @DisplayName("흔한 낱말이 일부 들어 있어도 나머지가 충분하면 받는다")
    void acceptsOthers(String password) {
        assertThat(PasswordPolicy.isGuessable(password, "kimgs")).isFalse();
    }

    @Test
    @DisplayName("아이디가 들어간 비밀번호는 거부하고, 짧은 아이디는 우연한 겹침으로 보지 않는다")
    void rejectsLoginId() {
        assertThat(PasswordPolicy.isGuessable("x7KimGs#92q", "kimgs")).isTrue();
        assertThat(PasswordPolicy.isGuessable("x7Kim#92qT", "kim")).isFalse();
        assertThat(PasswordPolicy.isGuessable("x7Kim#92qT", null)).isFalse();
    }

    @Test
    @DisplayName("거부는 입력 오류(C001)와 바꿀 방향을 알리는 문구다")
    void assertThrowsInputError() {
        assertThatThrownBy(() -> PasswordPolicy.assertNotGuessable("Password1!", "kimgs"))
                .isInstanceOfSatisfying(BusinessException.class, e -> {
                    assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
                    assertThat(e.getMessage()).isEqualTo(PasswordPolicy.GUESSABLE_MESSAGE);
                });
        assertThatCode(() -> PasswordPolicy.assertNotGuessable("Kx7#mPq2vL!", "kimgs")).doesNotThrowAnyException();
    }
}
