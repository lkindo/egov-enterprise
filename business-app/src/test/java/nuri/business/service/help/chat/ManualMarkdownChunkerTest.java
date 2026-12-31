package nuri.business.service.help.chat;

import java.util.List;
import nuri.foundation.core.help.HelpKnowledgeEntry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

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
    @DisplayName("조각마다 매뉴얼 화면에서 그 절을 여는 경로를 갖는다")
    void pointsEachChunkToItsSection() {
        String paragraph = "안내 문장입니다. ".repeat(60);
        String markdown = "---\naudience: user\nworkflow: user-guide\n---\n앞글입니다.\n## 1. 짧은 절\n내용\n## 2. 긴 절\n절 앞글입니다.\n### 2.1 첫째\n"
                + paragraph + "\n\n" + paragraph + "\n### 2.2 둘째\n" + paragraph + "\n\n" + paragraph;

        List<HelpKnowledgeEntry> entries = ManualMarkdownChunker.chunk("core/long-name.md", markdown);

        assertThat(entries).extracting(HelpKnowledgeEntry::section, HelpKnowledgeEntry::documentPath).containsExactly(
                tuple("개요", "/help/manuals/core-user-guide#section-0"),
                tuple("1. 짧은 절", "/help/manuals/core-user-guide#section-1"),
                tuple("2. 긴 절", "/help/manuals/core-user-guide#section-2"),
                tuple("2. 긴 절 > 2.1 첫째", "/help/manuals/core-user-guide#section-2-1"),
                tuple("2. 긴 절 > 2.2 둘째", "/help/manuals/core-user-guide#section-2-2"));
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

    @Test
    @DisplayName("빈 입력은 빈 목록을 반환하고 인용부호·빈 routes·빈 제목·폴백 제목·줄바꿈을 정규화한다")
    void handlesEdgeCasesAndFallbackTitles() {
        assertThat(ManualMarkdownChunker.chunk("a.md", null)).isEmpty();
        assertThat(ManualMarkdownChunker.chunk("a.md", "   \n  ")).isEmpty();

        String quotedFm = "---\r\n"
                + "audience: 'user'\r\n"
                + "title: \"따옴표 제목\"\r\n"
                + "routes:\r\n"
                + "  - '/help'\r\n"
                + "  - ''\r\n"
                + "  \r\n"
                + "category: general\r\n"
                + "  - /ignored-after-category\r\n"
                + "---\r\n"
                + "## \r\n"
                + "첫째 줄\r\n\r\n\r\n\r\n둘째 줄\r\n"
                + "## 빈 절\r\n"
                + "<!-- only comment -->\r\n";

        List<HelpKnowledgeEntry> entries = ManualMarkdownChunker.chunk("dir/file.md", quotedFm);
        assertThat(entries).singleElement().satisfies(entry -> {
            assertThat(entry.audience()).isEqualTo("user");
            assertThat(entry.title()).isEqualTo("따옴표 제목");
            assertThat(entry.section()).isEqualTo("개요");
            assertThat(entry.routes()).containsExactly("/help");
            assertThat(entry.content()).isEqualTo("첫째 줄\n\n둘째 줄");
        });

        assertThat(ManualMarkdownChunker.chunk(null, "## 개요\n내용").get(0).title()).isEqualTo("매뉴얼");
        assertThat(ManualMarkdownChunker.chunk("   ", "## 개요\n내용").get(0).title()).isEqualTo("매뉴얼");
        assertThat(ManualMarkdownChunker.chunk("a\\b\\win-guide.md", "## 개요\n내용").get(0).title()).isEqualTo("win-guide");
        assertThat(ManualMarkdownChunker.chunk("plain-title", "## 개요\n내용").get(0).title()).isEqualTo("plain-title");

        String singleQuoteTitle = "---\naudience: user\ntitle: \"\n---\n## 개요\n내용";
        assertThat(ManualMarkdownChunker.chunk("q.md", singleQuoteTitle).get(0).title()).isEqualTo("\"");
    }

    @Test
    @DisplayName("머리말의 찾는 말을 모든 조각에 싣고, 본문에는 넣지 않는다")
    void carriesKeywordsFromFrontmatter() {
        String markdown = "---\naudience: user\nroutes:\n  - /cop\nkeywords:\n  - 동호회\n  - '소모임'\ntitle: 커뮤니티\n---\n## 1. 개요\n가입합니다.\n\n## 2. 절차\n누릅니다.";

        assertThat(ManualMarkdownChunker.chunk("community/user.md", markdown)).hasSize(2).allSatisfy(entry -> {
            assertThat(entry.keywords()).containsExactly("동호회", "소모임");
            assertThat(entry.routes()).containsExactly("/cop");
            assertThat(entry.title()).isEqualTo("커뮤니티");
            assertThat(entry.content()).doesNotContain("동호회");
        });
    }

    @Test
    @DisplayName("긴 표는 줄 중간에서 끊지 않고, 나눈 조각마다 머리글을 되풀이한다")
    void splitsLongTablesByRowWithTheHeader() {
        String header = "| 증상 | 해결 방법 |\n|---|---|\n";
        String rows = java.util.stream.IntStream.range(0, 40)
                .mapToObj(index -> "| 증상 " + index + " | " + "다시 시도해 주세요. ".repeat(8) + "|")
                .collect(java.util.stream.Collectors.joining("\n"));

        List<HelpKnowledgeEntry> entries = ManualMarkdownChunker.chunk("core/table.md", "## 8. 문제 해결\n\n" + header + rows);

        assertThat(entries).hasSizeGreaterThan(1).allSatisfy(entry -> {
            assertThat(entry.content()).startsWith(header).endsWith("|").hasSizeLessThanOrEqualTo(ManualMarkdownChunker.MAX_CHUNK_CHARS);
        });
        assertThat(entries.stream().map(entry -> entry.content().substring(header.length()))
                .collect(java.util.stream.Collectors.joining("\n"))).isEqualTo(rows);
    }

    @Test
    @DisplayName("h3 없는 초대형 문단과 정확히 1400자 경계 섹션을 손실 없이 분할한다")
    void splitsSingleHugeParagraphAndBoundaryLength() {
        String exact = "a".repeat(ManualMarkdownChunker.MAX_CHUNK_CHARS);
        List<HelpKnowledgeEntry> exactEntries = ManualMarkdownChunker.chunk("b.md", "## 경계\n" + exact);
        assertThat(exactEntries).singleElement().satisfies(e -> assertThat(e.content()).hasSize(ManualMarkdownChunker.MAX_CHUNK_CHARS));

        String huge = "가".repeat(ManualMarkdownChunker.MAX_CHUNK_CHARS * 2 + 50);
        String small = "나".repeat(500);
        String markdown = "## 본문\n" + small + "\n\n" + huge + "\n\n" + small + "\n\n" + "다".repeat(1000) + "\n\n" + small;

        List<HelpKnowledgeEntry> split = ManualMarkdownChunker.chunk("huge.md", markdown);
        assertThat(split.size()).isGreaterThanOrEqualTo(5);
        assertThat(split).allSatisfy(e -> assertThat(e.content().length()).isLessThanOrEqualTo(ManualMarkdownChunker.MAX_CHUNK_CHARS));
        assertThat(split.get(0).content()).isEqualTo(small);
        assertThat(split.stream().anyMatch(e -> e.content().contains("가"))).isTrue();
    }
}
