package nuri.foundation.core.help;

import java.util.ArrayList;
import java.util.List;
import nuri.foundation.core.util.RichTextHtmlSanitizer;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("Help core types and RichTextHtmlSanitizer.toPlainText")
class HelpCoreTypesTest {

    @Test
    @DisplayName("HelpKnowledgeEntry는 null/공백/중복 경로/audience를 정규화하고 불변 복사본을 보관한다")
    void normalizesFieldsAndProtectsRoutes() {
        List<String> mutable = new ArrayList<>();
        mutable.add(" /help ");
        mutable.add("");
        mutable.add(null);
        mutable.add("/help");
        mutable.add("/help/policies/PRIVACY");

        HelpKnowledgeEntry entry = new HelpKnowledgeEntry(
                " MANUAL ", " m:1 ", " 제목 ", " 절 ", " 본문 ", " ADMIN ", mutable);
        mutable.add("/tampered");

        assertThat(entry.sourceType()).isEqualTo("MANUAL");
        assertThat(entry.sourceId()).isEqualTo("m:1");
        assertThat(entry.title()).isEqualTo("제목");
        assertThat(entry.section()).isEqualTo("절");
        assertThat(entry.content()).isEqualTo("본문");
        assertThat(entry.audience()).isEqualTo("admin");
        assertThat(entry.routes()).containsExactly("/help", "/help/policies/PRIVACY");
        assertThatThrownBy(() -> entry.routes().add("/x")).isInstanceOf(UnsupportedOperationException.class);

        HelpKnowledgeEntry defaults = new HelpKnowledgeEntry(null, null, null, null, null, "   ", null);
        assertThat(defaults.sourceType()).isEmpty();
        assertThat(defaults.sourceId()).isEmpty();
        assertThat(defaults.title()).isEmpty();
        assertThat(defaults.section()).isEmpty();
        assertThat(defaults.content()).isEmpty();
        assertThat(defaults.audience()).isEqualTo("user");
        assertThat(defaults.routes()).isEmpty();
        assertThat(defaults.documentPath()).isEmpty();
        assertThat(new HelpKnowledgeEntry("MANUAL", "m:1", "제목", "절", "본문", "user", List.of(), " /help/manuals/a#section-1 ").documentPath())
                .isEqualTo("/help/manuals/a#section-1");
        assertThat(defaults.names()).isEmpty();
        assertThat(new HelpKnowledgeEntry("MANUAL", "m:1", "커뮤니티", "절", "본문", "user", List.of(), null, List.of("동호회", "소모임")).names())
                .isEqualTo("커뮤니티 동호회 소모임");
    }

    @Test
    @DisplayName("HelpKnowledgeSource 기본 isDynamic()은 false이고 ChatTurn·GeneratedAnswer 값을 보존한다")
    void sourceDefaultsAndChatTurn() {
        HelpKnowledgeSource source = List::of;
        assertThat(source.isDynamic()).isFalse();
        assertThat(source.loadEntries()).isEmpty();

        HelpChatLlmPort.ChatTurn turn = new HelpChatLlmPort.ChatTurn("user", "안녕");
        assertThat(turn.role()).isEqualTo("user");
        assertThat(turn.content()).isEqualTo("안녕");

        HelpChatLlmPort.GeneratedAnswer answer = new HelpChatLlmPort.GeneratedAnswer("답", true);
        assertThat(answer.text()).isEqualTo("답");
        assertThat(answer.truncated()).isTrue();
    }

    @Test
    @DisplayName("toPlainText는 HTML 태그와 줄바꿈 없는 공백을 정리하고 빈 입력을 빈 문자열로 돌려준다")
    void toPlainTextStripsTagsAndNbsp() {
        assertThat(RichTextHtmlSanitizer.toPlainText(null)).isEmpty();
        assertThat(RichTextHtmlSanitizer.toPlainText("")).isEmpty();
        assertThat(RichTextHtmlSanitizer.toPlainText("<p>&nbsp;  </p>")).isEmpty();
        assertThat(RichTextHtmlSanitizer.toPlainText("<p>비밀번호&nbsp;<strong>변경</strong> 안내</p>"))
                .isEqualTo("비밀번호 변경 안내");
        assertThat(RichTextHtmlSanitizer.hasVisibleText("<p>&nbsp;</p>")).isFalse();
        assertThat(RichTextHtmlSanitizer.hasVisibleText("<p>내용</p>")).isTrue();
    }
}
