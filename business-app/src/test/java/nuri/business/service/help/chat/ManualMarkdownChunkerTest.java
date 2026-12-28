package nuri.business.service.help.chat;

import java.util.List;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("ManualMarkdownChunker 테스트")
class ManualMarkdownChunkerTest {

    @Test
    @DisplayName("frontmatter 메타를 파싱하고 스크린샷 주석을 제거하며 절 단위로 분리한다")
    void parsesFrontmatterAndStripsComments() {
        String markdown = """
                ---
                audience: admin
                title: 도움말 관리
                routes:
                  - /admin/system/hpcm
                  - /admin/uss/olh/online-manual
                ---

                ## 1. 개요
                <!-- shot: help-admin-list -->
                도움말을 관리합니다. [상세 보기](/help)

                ## 2. 등록 절차
                콘텐츠 등록 버튼을 눌러 작성합니다.
                """;

        List<HelpKnowledgeEntry> entries = ManualMarkdownChunker.chunk("help/admin.md", markdown);

        assertThat(entries).hasSize(2);
        assertThat(entries.get(0).audience()).isEqualTo("admin");
        assertThat(entries.get(0).title()).isEqualTo("도움말 관리");
        assertThat(entries.get(0).routes()).containsExactly("/admin/system/hpcm", "/admin/uss/olh/online-manual");
        assertThat(entries.get(0).content()).doesNotContain("<!-- shot:");
        assertThat(entries.get(0).content()).contains("상세 보기");
        assertThat(entries.get(1).section()).isEqualTo("2. 등록 절차");
    }

    @Test
    @DisplayName("긴 섹션은 h3·문단 기준으로 1400자 이하로 분할한다")
    void splitsOversizedSectionsBelowLimit() {
        String paragraph = "안내 문장입니다. ".repeat(35);
        String markdown = "## 1. 긴 절\n### 1.1 첫째\n"
                + paragraph + "\n\n" + paragraph + "\n\n" + paragraph
                + "\n### 1.2 둘째\n"
                + paragraph + "\n\n" + paragraph + "\n\n" + paragraph;

        List<HelpKnowledgeEntry> entries = ManualMarkdownChunker.chunk("core/long.md", markdown);

        assertThat(entries.size()).isGreaterThanOrEqualTo(2);
        assertThat(entries).allSatisfy(entry ->
                assertThat(entry.content().length()).isLessThanOrEqualTo(ManualMarkdownChunker.MAX_CHUNK_CHARS));
        assertThat(entries).anyMatch(entry -> entry.section().contains("1.1 첫째"));
        assertThat(entries).anyMatch(entry -> entry.section().contains("1.2 둘째"));
    }

    @Test
    @DisplayName("audience가 없거나 user 이외 값이면 fail-closed로 admin 취급한다")
    void defaultsAudienceToAdminFailClosed() {
        String withoutFrontmatter = "## 개요\n내부 절차 설명입니다.";
        List<HelpKnowledgeEntry> noFm = ManualMarkdownChunker.chunk("core/no-fm.md", withoutFrontmatter);
        assertThat(noFm).singleElement().satisfies(entry -> assertThat(entry.audience()).isEqualTo("admin"));

        String unknownAudience = "---\naudience: staff\ntitle: 미상 대상\n---\n## 개요\n내용";
        List<HelpKnowledgeEntry> unknown = ManualMarkdownChunker.chunk("core/unknown.md", unknownAudience);
        assertThat(unknown).singleElement().satisfies(entry -> assertThat(entry.audience()).isEqualTo("admin"));
    }
}
