package nuri.business.service.help.chat;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import nuri.business.service.help.chat.ManualDocument.Section;
import nuri.foundation.core.help.HelpKnowledgeEntry;

/**
 * 사용자·관리자 마크다운 매뉴얼을 검색 가능한 지식 조각으로 나눈다.
 */
public final class ManualMarkdownChunker {

    static final int MAX_CHUNK_CHARS = 1400;

    private static final Pattern MARKDOWN_LINK_PATTERN = Pattern.compile("\\[([^\\]]+)]\\([^)]+\\)");

    private ManualMarkdownChunker() {
    }

    public static List<HelpKnowledgeEntry> chunk(String relativePath, String rawMarkdown) {
        return chunk(ManualDocument.parse(relativePath, rawMarkdown));
    }

    static List<HelpKnowledgeEntry> chunk(ManualDocument document) {
        List<HelpKnowledgeEntry> entries = new ArrayList<>();
        int index = 0;
        for (Section section : document.sections()) {
            for (Section chunk : ensureMaxSize(withoutLinks(section))) {
                String content = normalizeWhitespace(chunk.content());
                if (content.isBlank()) {
                    continue;
                }
                entries.add(new HelpKnowledgeEntry(
                        "MANUAL",
                        "manual:" + document.relativePath() + "#" + (index++),
                        document.title(),
                        chunk.heading(),
                        content,
                        document.audience(),
                        document.routes(),
                        document.path() + "#" + chunk.anchor(),
                        document.keywords()));
            }
        }
        return entries;
    }

    /** 링크는 글자만, 사진은 설명만 남긴다. */
    private static Section withoutLinks(Section section) {
        String text = ManualDocument.IMAGE_PATTERN.matcher(section.content()).replaceAll("\n\n**$1**");
        return new Section(section.anchor(), MARKDOWN_LINK_PATTERN.matcher(section.heading()).replaceAll("$1"),
                MARKDOWN_LINK_PATTERN.matcher(text).replaceAll("$1"));
    }

    private static List<Section> ensureMaxSize(Section section) {
        if (section.content().length() <= MAX_CHUNK_CHARS) {
            return List.of(section);
        }
        List<Section> h3Sections = section.subsections().stream().filter(sub -> !sub.content().isEmpty()).toList();
        if (h3Sections.size() > 1) {
            List<Section> result = new ArrayList<>();
            for (Section sub : h3Sections) {
                String combinedHeading = sub.heading().equals(section.heading())
                        ? section.heading()
                        : section.heading() + " > " + sub.heading();
                result.addAll(splitByParagraphs(new Section(sub.anchor(), combinedHeading, sub.content())));
            }
            return result;
        }
        return splitByParagraphs(section);
    }

    private static List<Section> splitByParagraphs(Section section) {
        String trimmed = section.content().trim();
        if (trimmed.length() <= MAX_CHUNK_CHARS) {
            return List.of(part(section, trimmed));
        }
        List<Section> chunks = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        for (String paragraph : trimmed.split("\\n{2,}")) {
            String piece = paragraph.trim();
            if (piece.isEmpty()) {
                continue;
            }
            if (piece.length() > MAX_CHUNK_CHARS) {
                if (!current.isEmpty()) {
                    chunks.add(part(section, current.toString()));
                    current.setLength(0);
                }
                splitByLines(piece).forEach(lines -> chunks.add(part(section, lines)));
                continue;
            }
            int projected = current.isEmpty() ? piece.length() : current.length() + 2 + piece.length();
            if (projected > MAX_CHUNK_CHARS && !current.isEmpty()) {
                chunks.add(part(section, current.toString()));
                current.setLength(0);
            }
            if (!current.isEmpty()) {
                current.append("\n\n");
            }
            current.append(piece);
        }
        if (!current.isEmpty()) {
            chunks.add(part(section, current.toString()));
        }
        return chunks;
    }

    /** 긴 표와 목록을 줄이 끝나는 곳에서 나눈다. 표는 조각만 읽어도 칸의 뜻을 알 수 있게 머리글을 되풀이한다. */
    private static List<String> splitByLines(String piece) {
        List<String> lines = piece.lines().toList();
        boolean table = lines.size() > 2 && lines.get(0).startsWith("|") && lines.get(1).matches("[|\\s:-]+");
        String header = table ? lines.get(0) + "\n" + lines.get(1) : "";
        List<String> rows = table
                ? lines.subList(2, lines.size())
                : lines.stream().flatMap(ManualMarkdownChunker::cutLongLine).toList();
        List<String> parts = new ArrayList<>();
        String current = header;
        for (String row : rows) {
            if (current.length() > header.length() && current.length() + 1 + row.length() > MAX_CHUNK_CHARS) {
                parts.add(current);
                current = header;
            }
            current = current.isEmpty() ? row : current + "\n" + row;
        }
        parts.add(current);
        return parts;
    }

    private static Stream<String> cutLongLine(String line) {
        return IntStream.rangeClosed(0, Math.max(0, line.length() - 1) / MAX_CHUNK_CHARS)
                .mapToObj(index -> line.substring(index * MAX_CHUNK_CHARS, Math.min(line.length(), (index + 1) * MAX_CHUNK_CHARS)));
    }

    private static Section part(Section section, String content) {
        return new Section(section.anchor(), section.heading(), content);
    }

    private static String normalizeWhitespace(String text) {
        return text.replaceAll("\\n{3,}", "\n\n").trim();
    }
}
