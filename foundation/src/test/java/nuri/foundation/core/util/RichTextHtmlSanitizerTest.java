package nuri.foundation.core.util;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("RichTextHtmlSanitizer 공용 리치 텍스트 소독 테스트")
class RichTextHtmlSanitizerTest {

    @Test
    @DisplayName("null 과 빈 문자열은 그대로 반환한다")
    void returnsNullAndEmptyAsIs() {
        assertThat(RichTextHtmlSanitizer.sanitize(null)).isNull();
        assertThat(RichTextHtmlSanitizer.sanitize("")).isEmpty();
    }

    @Test
    @DisplayName("제목·문단·목록·표·안전한 링크·허용 CSS 는 보존한다")
    void preservesSafeFormattingTablesLinksAndAllowedStyles() {
        String html = "<h2 style=\"text-align: center\">이용약관</h2>"
                + "<p>내용을 확인해 주세요. <a href=\"https://example.com/policy\" target=\"_BLANK\">상세</a></p>"
                + "<ul><li>항목</li></ul>"
                + "<table style=\"width: 50%\"><thead><tr><th scope=\"col\" colspan=\"2\">구분</th></tr></thead>"
                + "<tbody><tr><td>A</td><td>B</td></tr></tbody></table>";

        String cleaned = RichTextHtmlSanitizer.sanitize(html);

        assertThat(cleaned)
                .contains("<h2 style=\"text-align: center\">이용약관</h2>")
                .contains("href=\"https://example.com/policy\"")
                .contains("target=\"_blank\"")
                .contains("rel=\"noopener noreferrer\"")
                .contains("<table style=\"width: 50%\">")
                .contains("<th scope=\"col\" colspan=\"2\">구분</th>");
    }

    @Test
    @DisplayName("style 태그·position:fixed·z-index·form·input·svg·javascript 링크를 제거한다")
    void stripsStyleBlocksPositionFixedFormsSvgAndScriptUris() {
        String dirty = "<style>body{display:none}</style>"
                + "<p>정상 문구</p>"
                + "<a href=\"https://example.com\" style=\"position:fixed;inset:0;z-index:9999\">Click</a>"
                + "<form action=\"/x\"><input name=\"pw\"><button>Go</button></form>"
                + "<svg onload=\"alert(1)\"><circle /></svg>"
                + "<a href=\"javascript:alert(1)\">x</a>"
                + "<img src=\"https://example.com/a.png\">";

        String cleaned = RichTextHtmlSanitizer.sanitize(dirty);

        assertThat(cleaned)
                .contains("<p>정상 문구</p>")
                .contains("<a href=\"https://example.com\" rel=\"noopener noreferrer\">Click</a>")
                .doesNotContain("<style")
                .doesNotContain("display:none")
                .doesNotContain("position:fixed")
                .doesNotContain("z-index")
                .doesNotContain("<form")
                .doesNotContain("<input")
                .doesNotContain("<button")
                .doesNotContain("<svg")
                .doesNotContain("onload")
                .doesNotContain("javascript:")
                .doesNotContain("<img");
    }

    @Test
    @DisplayName("보이는 글자는 태그·공백·nbsp 를 뺀 평문으로 판정한다")
    void judgesVisibleTextFromPlainText() {
        assertThat(RichTextHtmlSanitizer.hasVisibleText("<p>안내</p>")).isTrue();
        assertThat(RichTextHtmlSanitizer.hasVisibleText("<ul><li>항목</li></ul>")).isTrue();
        assertThat(RichTextHtmlSanitizer.hasVisibleText("<p></p><br>")).isFalse();
        assertThat(RichTextHtmlSanitizer.hasVisibleText("<p>&nbsp; </p>")).isFalse();
        // <pre> 안의 공백은 jsoup 이 정규화하지 않는다.
        assertThat(RichTextHtmlSanitizer.hasVisibleText("<pre>&nbsp;</pre>")).isFalse();
        assertThat(RichTextHtmlSanitizer.hasVisibleText("")).isFalse();
        assertThat(RichTextHtmlSanitizer.hasVisibleText(null)).isFalse();
    }
}
