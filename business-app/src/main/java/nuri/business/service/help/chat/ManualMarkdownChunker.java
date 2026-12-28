package nuri.business.service.help.chat;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import nuri.foundation.core.help.HelpKnowledgeEntry;

/**
 * 사용자·관리자 마크다운 매뉴얼을 검색 가능한 지식 조각으로 나눈다.
 */
public final class ManualMarkdownChunker {

    static final int MAX_CHUNK_CHARS = 1400;

    private static final Pattern FRONTMATTER_PATTERN = Pattern.compile("\\A---\\r?\\n([\\s\\S]*?)\\r?\\n---\\r?\\n?");
    private static final Pattern HTML_COMMENT_PATTERN = Pattern.compile("<!--[\\s\\S]*?-->");
    private static final Pattern MARKDOWN_LINK_PATTERN = Pattern.compile("\\[([^\\]]+)]\\([^)]+\\)");

    private ManualMarkdownChunker() {
    }

    public static List<HelpKnowledgeEntry> chunk(String relativePath, String rawMarkdown) {
        if (rawMarkdown == null || rawMarkdown.isBlank()) {
            return List.of();
        }
        String normalized = rawMarkdown.replace("\r\n", "\n").replace('\r', '\n');
        String body = normalized;
        // audience가 없거나 해석되지 않으면 일반 사용자에게 잘못 공개되지 않도록 fail-closed(admin)로 둔다.
        String audience = "admin";
        String title = fallbackTitle(relativePath);
        List<String> routes = new ArrayList<>();

        Matcher fm = FRONTMATTER_PATTERN.matcher(normalized);
        if (fm.find()) {
            body = normalized.substring(fm.end());
            boolean inRoutes = false;
            for (String line : fm.group(1).split("\n")) {
                String trimmed = line.trim();
                if (inRoutes) {
                    if (trimmed.startsWith("- ")) {
                        String route = stripQuotes(trimmed.substring(2).trim());
                        if (!route.isBlank()) {
                            routes.add(route);
                        }
                        continue;
                    }
                    if (!trimmed.isEmpty()) {
                        inRoutes = false;
                    }
                }
                if (trimmed.startsWith("audience:")) {
                    String val = stripQuotes(trimmed.substring("audience:".length()).trim()).toLowerCase(Locale.ROOT);
                    audience = "user".equals(val) ? "user" : "admin";
                } else if (trimmed.startsWith("title:")) {
                    String val = stripQuotes(trimmed.substring("title:".length()).trim());
                    if (!val.isBlank()) {
                        title = val;
                    }
                } else if (trimmed.equals("routes:")) {
                    inRoutes = true;
                }
            }
        }

        // 스크린샷 지시자(<!-- shot: ... -->) 같은 비가시 주석은 검색 품질과 프롬프트에 불필요하다.
        body = HTML_COMMENT_PATTERN.matcher(body).replaceAll("");
        body = MARKDOWN_LINK_PATTERN.matcher(body).replaceAll("$1");

        List<Section> h2Sections = splitByHeading(body, "## ", "개요");
        List<HelpKnowledgeEntry> entries = new ArrayList<>();
        int index = 0;
        for (Section section : h2Sections) {
            List<Section> sized = ensureMaxSize(section);
            for (Section chunk : sized) {
                String content = normalizeWhitespace(chunk.content());
                if (content.isBlank()) {
                    continue;
                }
                entries.add(new HelpKnowledgeEntry(
                        "MANUAL",
                        "manual:" + relativePath + "#" + (index++),
                        title,
                        chunk.heading(),
                        content,
                        audience,
                        routes));
            }
        }
        return entries;
    }

    private static List<Section> ensureMaxSize(Section section) {
        if (section.content().length() <= MAX_CHUNK_CHARS) {
            return List.of(section);
        }
        List<Section> h3Sections = splitByHeading(section.content(), "### ", section.heading());
        if (h3Sections.size() > 1) {
            List<Section> result = new ArrayList<>();
            for (Section sub : h3Sections) {
                String combinedHeading = sub.heading().equals(section.heading())
                        ? section.heading()
                        : section.heading() + " > " + sub.heading();
                result.addAll(splitByParagraphs(combinedHeading, sub.content()));
            }
            return result;
        }
        return splitByParagraphs(section.heading(), section.content());
    }

    private static List<Section> splitByParagraphs(String heading, String text) {
        String trimmed = text.trim();
        if (trimmed.length() <= MAX_CHUNK_CHARS) {
            return List.of(new Section(heading, trimmed));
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
                    chunks.add(new Section(heading, current.toString()));
                    current.setLength(0);
                }
                for (int offset = 0; offset < piece.length(); offset += MAX_CHUNK_CHARS) {
                    int end = Math.min(piece.length(), offset + MAX_CHUNK_CHARS);
                    chunks.add(new Section(heading, piece.substring(offset, end).trim()));
                }
                continue;
            }
            int projected = current.isEmpty() ? piece.length() : current.length() + 2 + piece.length();
            if (projected > MAX_CHUNK_CHARS && !current.isEmpty()) {
                chunks.add(new Section(heading, current.toString()));
                current.setLength(0);
            }
            if (!current.isEmpty()) {
                current.append("\n\n");
            }
            current.append(piece);
        }
        if (!current.isEmpty()) {
            chunks.add(new Section(heading, current.toString()));
        }
        return chunks;
    }

    private static List<Section> splitByHeading(String text, String prefix, String defaultHeading) {
        List<Section> sections = new ArrayList<>();
        String currentHeading = defaultHeading;
        StringBuilder buffer = new StringBuilder();
        for (String line : text.split("\n", -1)) {
            if (line.startsWith(prefix)) {
                String content = buffer.toString().trim();
                if (!content.isEmpty()) {
                    sections.add(new Section(currentHeading, content));
                }
                currentHeading = line.substring(prefix.length()).trim();
                if (currentHeading.isEmpty()) {
                    currentHeading = defaultHeading;
                }
                buffer.setLength(0);
            } else {
                buffer.append(line).append('\n');
            }
        }
        String tail = buffer.toString().trim();
        if (!tail.isEmpty()) {
            sections.add(new Section(currentHeading, tail));
        }
        return sections;
    }

    private static String normalizeWhitespace(String text) {
        return text.replaceAll("\\n{3,}", "\n\n").trim();
    }

    private static String stripQuotes(String value) {
        if (value.length() >= 2 && ((value.startsWith("\"") && value.endsWith("\""))
                || (value.startsWith("'") && value.endsWith("'")))) {
            return value.substring(1, value.length() - 1).trim();
        }
        return value;
    }

    private static String fallbackTitle(String relativePath) {
        if (relativePath == null || relativePath.isBlank()) {
            return "매뉴얼";
        }
        int slash = Math.max(relativePath.lastIndexOf('/'), relativePath.lastIndexOf('\\'));
        String file = slash >= 0 ? relativePath.substring(slash + 1) : relativePath;
        return file.endsWith(".md") ? file.substring(0, file.length() - 3) : file;
    }

    private record Section(String heading, String content) {
    }
}
