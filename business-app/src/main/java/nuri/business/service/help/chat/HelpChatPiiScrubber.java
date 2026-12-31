package nuri.business.service.help.chat;

import java.util.List;
import java.util.regex.Pattern;

/**
 * 외부 LLM API로 나가기 전 질문·대화 이력에서 주민등록번호·연락처·이메일·카드번호·키 패턴을 가린다.
 */
public final class HelpChatPiiScrubber {

    static final String MASK = "[민감정보 가림]";

    private static final List<Pattern> SENSITIVE_PATTERNS = List.of(
            Pattern.compile("(?i)bearer\\s+[A-Za-z0-9._~+/=-]{12,}"),
            // 단독 JWT(URL 인코딩·이스케이프 개행 뒤와 서명 없는 2단 이상 토큰 포함)
            Pattern.compile("(?:(?<![A-Za-z0-9_-])|(?<=%[0-9A-Fa-f]{2})|(?<=\\\\[nrt]))eyJ[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]*){1,4}"),
            Pattern.compile("\\bnvapi-[A-Za-z0-9_-]{8,}"),
            Pattern.compile("\\bAIza[A-Za-z0-9_-]{16,}"),
            Pattern.compile("\\bsk-[A-Za-z0-9_-]{16,}"),
            // 내국인·외국인등록번호(1~8, PiiMaskUtil과 동일 범위)
            Pattern.compile("(?<!\\d)\\d{6}[-\\s]?[1-8]\\d{6}(?!\\d)"),
            Pattern.compile("(?<!\\d)(?:\\d{4}[-\\s]?){3}\\d{4}(?!\\d)"),
            Pattern.compile("(?<!\\d)(?:\\+82[-\\s.]?|0)(?:1[016789]|2|[3-6]\\d|70|80)[-\\s.]?\\d{3,4}[-\\s.]?\\d{4}(?!\\d)"),
            Pattern.compile("\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b"));

    private HelpChatPiiScrubber() {
    }

    public static String scrub(String text) {
        if (text == null || text.isEmpty()) {
            return "";
        }
        String result = text;
        for (Pattern pattern : SENSITIVE_PATTERNS) {
            result = pattern.matcher(result).replaceAll(MASK);
        }
        return result;
    }
}
