package nuri.foundation.core.util;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

@DisplayName("LIKE 검색어를 글자 그대로 찾게 바꾸기")
class LikePatternsTest {

    @ParameterizedTest
    @CsvSource({"예산, 예산", "10%, 10!%", "a_b, a!_b", "급!, 급!!", "!%_, !!!%!_", "'', ''"})
    @DisplayName("패턴 문자와 탈출 문자 앞에 탈출 문자를 붙이고 나머지는 그대로 둔다")
    void escapesPatternCharactersAndTheEscapeCharacterItself(String keyword, String expected) {
        assertThat(LikePatterns.literal(keyword)).isEqualTo(expected);
    }
}
