package nuri.foundation.core.help;

import java.util.List;
import java.util.Optional;

/**
 * 매뉴얼 AI 채팅 답변 생성을 담당하는 LLM 호출 포트.
 *
 * <p>어댑터는 설정 부재·네트워크 오류·비정상 응답·빈 본문에서 예외를 전파하지 않고
 * {@link Optional#empty()}를 돌려줘 검색 결과 기반 폴백 응답이 유지되게 한다.
 */
public interface HelpChatLlmPort {

    record ChatTurn(String role, String content) {
    }

    /** @param truncated 길이 제한에 걸려 뒷부분을 잃은 답인지. 이때 {@code text}는 끝난 줄이나 문장까지만 담는다 */
    record GeneratedAnswer(String text, boolean truncated) {
    }

    boolean isConfigured();

    String providerLabel();

    Optional<GeneratedAnswer> generateAnswer(String systemPrompt, List<ChatTurn> history, String userPrompt);
}
