package nuri.foundation.core.util;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class SafeUrlsTest {

    @ParameterizedTest
    @ValueSource(strings = {"/pages/notice", "/", "https://example.gov.kr/a?b=1", "HTTP://example.gov.kr", "  /pages/notice  "})
    @DisplayName("사이트 안 경로와 http(s) 주소는 받는다")
    void acceptsSitePathsAndHttpUrls(String url) {
        assertThat(SafeUrls.isLinkable(url)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "//attacker.test", "/\\attacker.test",
        "\\\\attacker.test", "java\tscript:alert(1)", "java\nscript:alert(1)", "https://", "ftp://example.gov.kr", "pages/notice",
        "https://example.gov.kr/a b", "https://example.gov.kr\\@attacker.test",
    })
    @DisplayName("다른 스킴·프로토콜 상대 주소·제어 문자는 받지 않는다")
    void rejectsEverythingElse(String url) {
        assertThat(SafeUrls.isLinkable(url)).isFalse();
    }

    @Test
    @DisplayName("주소가 없으면 받는다 — 선택 입력이다")
    void acceptsMissingValues() {
        assertThat(SafeUrls.isLinkable(null)).isTrue();
        assertThat(SafeUrls.isLinkable("  ")).isTrue();
        assertThat(SafeUrls.isSameOriginPath(null)).isTrue();
        assertThat(SafeUrls.isSameOriginPath("  ")).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"/images/notice.png", "/images/notice.png?v=1", "/images/%EA%B3%B5%EC%A7%80.png", "/images/a+b.png", "/"})
    @DisplayName("같은 출처 절대 경로는 받는다")
    void acceptsSameOriginPaths(String url) {
        assertThat(SafeUrls.isSameOriginPath(url)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "https://example.invalid/notice.png", "http://example.invalid/notice.png", "//evil.example/notice.png",
        "/\\evil.example/notice.png", "data:image/svg+xml,<svg/>", "javascript:alert(1)", "blob:https://example.test/id",
        "notice.png", "/\t/evil.example", "/images\\a.png", "/images/../secret.png", "/images/%2e%2e/secret.png",
        "/images/a%2f..%2fb.png", "/images/a%5cb.png", "/images/%ZZ.png", "/images/\u0000.png", "/images/%00.png",
        "/images/a\u00a0b.png", " /api/v1/files/101 ", "/images/notice.png ",
        "/api/v1/./files/202", "/api/v1/%2e/files/202", "/images/%E0.png", "/images/%C0%AE.png", "/images/%2.png",
        "/images/%\uFF14\uFF11.png",
    })
    @DisplayName("외부 URL·스크립트·상대·우회 경로는 거부한다")
    void rejectsNonSameOriginPaths(String url) {
        assertThat(SafeUrls.isSameOriginPath(url)).isFalse();
    }
}
