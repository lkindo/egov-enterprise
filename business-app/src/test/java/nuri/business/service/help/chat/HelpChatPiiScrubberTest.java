package nuri.business.service.help.chat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("HelpChatPiiScrubber 테스트")
class HelpChatPiiScrubberTest {

    @Test
    @DisplayName("주민번호·전화번호·이메일·카드번호·API 키·Bearer 토큰을 모두 마스킹한다")
    void masksAllSensitivePatterns() {
        String raw = "주민 900101-1234567 외국인 900101-5234567 전화 010-1234-5678 "
                + "점구분 010.1234.5678 국제 +82-10-1234-5678 메일 user@example.com "
                + "카드 1234-5678-9012-3456 키 nvapi-abcdefghijklmnop "
                + "구글 AIzaSyFakeKeyValueForUnitTest0000 "
                + "토큰 sk-fakekey1234567890 인증 Bearer eyJhbGciOiJIUzI1NiJ9.payload";

        String scrubbed = HelpChatPiiScrubber.scrub(raw);

        assertThat(scrubbed)
                .doesNotContain("900101-1234567")
                .doesNotContain("900101-5234567")
                .doesNotContain("010-1234-5678")
                .doesNotContain("010.1234.5678")
                .doesNotContain("+82-10-1234-5678")
                .doesNotContain("user@example.com")
                .doesNotContain("1234-5678-9012-3456")
                .doesNotContain("nvapi-abcdefghijklmnop")
                .doesNotContain("AIzaSyFakeKeyValueForUnitTest0000")
                .doesNotContain("sk-fakekey1234567890")
                .doesNotContain("eyJhbGciOiJIUzI1NiJ9.payload")
                .contains(HelpChatPiiScrubber.MASK);
    }

    @Test
    @DisplayName("Bearer 접두사 없는 단독 3단 JWT 토큰도 마스킹하고 일반 점 구분 문자열은 보존한다")
    void masksStandaloneJwtWithoutBearerPrefix() {
        String rawJwt = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.abcdefghijklmnopqrstuvwxyz0123456789";
        String input = "오류 토큰: " + rawJwt + " 참고: docs.example.v1 "
                + "인코딩:?token%3DeyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyLTQ1NiJ9.sig12345678 "
                + "개행:\\neyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyLTc4OSJ9";

        String scrubbed = HelpChatPiiScrubber.scrub(input);

        assertThat(scrubbed)
                .doesNotContain("eyJhbGciOiJFUzI1NiJ9")
                .doesNotContain("eyJzdWIiOiJ1c2VyLTEyMyJ9")
                .doesNotContain("eyJzdWIiOiJ1c2VyLTQ1NiJ9")
                .doesNotContain("eyJzdWIiOiJ1c2VyLTc4OSJ9")
                .doesNotContain("abcdefghijklmnopqrstuvwxyz0123456789")
                .contains(HelpChatPiiScrubber.MASK)
                .contains("docs.example.v1");
    }

    @Test
    @DisplayName("일반 매뉴얼 질문 문장은 손상하지 않는다")
    void preservesOrdinaryQuestion() {
        String question = "비밀번호 변경은 어디서 하나요?";
        assertThat(HelpChatPiiScrubber.scrub(question)).isEqualTo(question);
    }
}
