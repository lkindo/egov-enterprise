package nuri.business.service.board;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("통합 검색의 본문 발췌")
class BoardSearchExcerptTest {

    @Test
    @DisplayName("짧은 본문은 그대로 보인다")
    void keepsShortTextWhole() {
        assertThat(BoardSearchExcerpt.of("남은 연차는 다음 해로 넘어가지 않습니다.", "연차")).isEqualTo("남은 연차는 다음 해로 넘어가지 않습니다.");
    }

    @Test
    @DisplayName("긴 본문은 맞은 자리 앞 40자와 뒤 60자만 보이고 자른 쪽에 줄임표를 둔다")
    void cutsAroundTheMatch() {
        String text = "가".repeat(100) + "예산" + "나".repeat(100);

        assertThat(BoardSearchExcerpt.of(text, "예산")).isEqualTo("…" + "가".repeat(40) + "예산" + "나".repeat(60) + "…");
    }

    @Test
    @DisplayName("대소문자가 달라도 맞은 자리를 찾는다")
    void findsTheMatchIgnoringCase() {
        assertThat(BoardSearchExcerpt.of("가".repeat(60) + "VPN 신청", "vpn")).startsWith("…").endsWith("VPN 신청");
    }

    @Test
    @DisplayName("두 자리로 적는 글자의 가운데를 자르지 않는다")
    void neverSplitsASurrogatePair() {
        String text = "😀".repeat(30) + "가예산" + "😀".repeat(40);

        String excerpt = BoardSearchExcerpt.of(text, "예산");

        assertThat(excerpt.codePoints().filter(point -> point >= 0xD800 && point <= 0xDFFF)).isEmpty();
        assertThat(excerpt).contains("예산");
    }
}
