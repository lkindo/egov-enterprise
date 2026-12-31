package nuri.business.service.help.chat;

import java.util.List;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("HelpAnswerText 테스트")
class HelpAnswerTextTest {

    @Test
    @DisplayName("표는 번호와 빈 칸을 빼고 이름과 설명의 목록으로 풀고, 제목과 사진 설명은 뺀다")
    void turnsTablesIntoLists() {
        String content = """
                ### 4.1 목록

                **그림 A-1. 목록 화면**

                | 번호 | 화면 요소 | 설명 | 노출 조건 |
                |---|:---:|---|---|
                | ① | `저장` | 값을 **보냅니다**. | 항상 |
                | ② | 구분 | `가 \\| 나` 중에서 고릅니다. | 관리자 |

                > 저장하면 되돌릴 수 없습니다.""";

        assertThat(answer("MANUAL", content, "없는 말")).isEqualTo("""
                - **저장**: 값을 **보냅니다**.
                - **구분**
                  - 설명: `가 | 나` 중에서 고릅니다.
                  - 노출 조건: 관리자

                저장하면 되돌릴 수 없습니다.""");
        assertThat(HelpAnswerText.plain(content))
                .isEqualTo("저장: 값을 보냅니다. 구분 / 설명: 가 | 나 중에서 고릅니다. / 노출 조건: 관리자 저장하면 되돌릴 수 없습니다.");
    }

    @Test
    @DisplayName("절차 전체를 보일 때만 번호를 쓰고, 일부만 고르면 점 목록으로, 하나면 문장으로 보인다")
    void numbersOnlyTheWholeProcedure() {
        String steps = "1. 예약 화면을 엽니다.\n2. 시간을 고릅니다.\n3. 예약을 저장합니다.";

        assertThat(answer("MANUAL", steps, "없는 말")).isEqualTo(steps);
        assertThat(answer("MANUAL", steps, "예약")).isEqualTo("- 예약 화면을 엽니다.\n- 예약을 저장합니다.");
        assertThat(answer("MANUAL", steps, "예약 저장")).isEqualTo("예약을 저장합니다.");
        assertThat(answer("MANUAL", steps, "제목")).as("제목의 업무를 통째로 묻는 질문").isEqualTo(steps);
        assertThat(answer("MANUAL", steps + "\n4. 제목 " + "가".repeat(700), "제목")).as("다 보이지 못하면 맞는 항목").startsWith("제목 가");
    }

    @Test
    @DisplayName("짧은 FAQ 는 고르지 않고 다 보이고, 긴 글은 문장이 끝나는 곳에서 자른다")
    void keepsShortFaqWholeAndCutsLongTextAtASentence() {
        assertThat(answer("FAQ", "첫 줄입니다.\n예약은 둘째 줄입니다.", "예약")).isEqualTo("첫 줄입니다.\n\n예약은 둘째 줄입니다.");

        String sentence = "정책은 2026. 12. 31.까지 이렇게 정합니다. ";
        String cut = answer("POLICY", sentence.repeat(100), "정책");
        assertThat(cut).hasSizeLessThanOrEqualTo(HelpAnswerText.MAX_ANSWER_CHARS + 2).startsWith("정책은").endsWith("정합니다. …");
        assertThat(answer("POLICY", "가".repeat(1500), "정책")).isEqualTo("가".repeat(HelpAnswerText.MAX_ANSWER_CHARS) + " …");
    }

    @Test
    @DisplayName("한 줄로 이어진 긴 글은 질문과 가장 잘 맞는 문장이 들어가게 보인다")
    void startsLongTextAtTheMatchingSentence() {
        String filler = "개인정보를 안전하게 다룹니다. ".repeat(80);

        assertThat(answer("POLICY", filler + "개인정보 보유 기간은 3년입니다. 그 뒤에는 파기합니다.", "개인정보 보유 기간"))
                .isEqualTo("… 개인정보를 안전하게 다룹니다. 개인정보 보유 기간은 3년입니다. 그 뒤에는 파기합니다.");
        assertThat(answer("POLICY", "가".repeat(900) + "보유 기간" + "나".repeat(900), "보유 기간"))
                .startsWith("… " + "가".repeat(40) + "보유 기간").endsWith("나 …");
        assertThat(answer("POLICY", "가".repeat(900) + "📌" + "나".repeat(39) + "보유 기간" + "다".repeat(900), "보유 기간"))
                .as("이모지 가운데를 자르지 않는다").startsWith("… 📌나");
    }

    @Test
    @DisplayName("답이 맞는 문장의 바로 앞이나 뒤에 있어도 함께 보인다")
    void keepsTheSentencesAroundTheMatch() {
        String filler = "그 밖의 절차를 안내합니다. ".repeat(80);
        String target = "퇴직일로부터 3년입니다. 보유 기간이 끝나면 파기합니다. ";

        assertThat(answer("FAQ", target + filler, "보유 기간")).startsWith("퇴직일로부터 3년입니다. 보유 기간이");
        assertThat(answer("FAQ", filler + target + filler, "보유 기간")).startsWith("… 퇴직일로부터 3년입니다. 보유 기간이");

        String lead = "안내합니다. ".repeat(97);
        assertThat(answer("FAQ", lead + "보유 기간은 얼마인가요? 퇴직일로부터 3년입니다. " + filler, "보유 기간"))
                .as("답이 바로 뒤 문장에 있고 앞부분에서 잘리는 경우").contains("보유 기간은 얼마인가요? 퇴직일로부터 3년입니다.");
    }

    @Test
    @DisplayName("표나 제목으로 읽힐 뿐 항목이 없는 글도 빈 답이 되지 않는다")
    void neverAnswersWithoutContent() {
        assertThat(answer("HPCM", "# 점검 안내입니다.", "점검")).isEqualTo("점검 안내입니다.");
        assertThat(answer("HPCM", "| 점검 안내입니다.", "점검")).isEqualTo("| 점검 안내입니다.");
        assertThat(HelpAnswerText.answer(new HelpKnowledgeEntry("ONLINE_MANUAL", "o:1", "점검 안내", "절", "", "user", List.of()),
                "온라인 매뉴얼", List.of(List.of("점검")))).startsWith("제목이 맞는 **점검 안내** 온라인 매뉴얼을 찾았지만 적힌 내용이 없습니다.");
    }

    @Test
    @DisplayName("제목 대신 부르는 말은 절을 고를 때 제목으로 치지 않아, 그 말이 적힌 절을 고른다")
    void choosesTheSectionThatMentionsTheKeyword() {
        HelpKnowledgeEntry steps = manual("5. 단계별 업무 수행", "1. **휴가 신청**: 휴가 종류를 고릅니다.");
        HelpKnowledgeEntry forms = manual("4. 화면 구성 및 기능", "**출장 신청**을 고르면 출장지를 적습니다.");

        assertThat(HelpAnswerText.bestEntry(List.of(steps, forms), HelpKnowledgeRetriever.searchTerms("출장 신청 방법"))).isEqualTo(forms);
        assertThat(HelpAnswerText.bestEntry(List.of(forms, steps), HelpKnowledgeRetriever.searchTerms("신청 방법"))).isEqualTo(steps);
    }

    private static HelpKnowledgeEntry manual(String section, String content) {
        return new HelpKnowledgeEntry("MANUAL", section, "결재 신청", section, content, "user", List.of(), "", List.of("출장"));
    }

    /** 앞머리와 끝맺음을 뺀 본문. */
    private static String answer(String sourceType, String content, String question) {
        HelpKnowledgeEntry entry = new HelpKnowledgeEntry(sourceType, "id", "제목", "절", content, "user", List.of());
        String prefix = "**제목** 안내에서 찾은 내용입니다.\n\n";
        String answer = HelpAnswerText.answer(entry, "안내", HelpKnowledgeRetriever.searchTerms(question));
        assertThat(answer).startsWith(prefix);
        return answer.substring(prefix.length());
    }
}
