package nuri.business.service.help.chat;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.util.StringUtils;

/**
 * 정적 매뉴얼 한 편.
 *
 * <p>챗봇의 근거 링크와 매뉴얼 화면이 같은 절 위치({@link Section#anchor()})를 쓰도록 문서를 나누는 일은 여기서만 한다.
 */
public record ManualDocument(
        String id, String relativePath, String title, String audience, int order, List<String> routes, List<String> keywords,
        List<Section> sections) {

    private static final String VIEW_PATH = "/help/manuals/";
    /** {@code order} 가 없는 원고의 순서. {@code scripts/manual-build.mjs} 와 같다. */
    private static final int DEFAULT_ORDER = 100;
    private static final Pattern FRONTMATTER_PATTERN = Pattern.compile("\\A---\\r?\\n([\\s\\S]*?)\\r?\\n---\\r?\\n?");
    private static final Pattern HTML_COMMENT_PATTERN = Pattern.compile("<!--[\\s\\S]*?-->");
    /** 사진 지시자와 바로 아래의 굵은 사진 설명. */
    private static final Pattern SHOT_PATTERN = Pattern.compile(
            "(?m)^<!--\\s*shot:\\s*([a-z0-9][a-z0-9-]*)\\s*-->\\n\\n\\*\\*(그림 [^*\\]\\n]+)\\*\\*[ \\t]*$");
    /** 본문 안의 사진. {@code ![사진 설명](shot:이름)} */
    static final Pattern IMAGE_PATTERN = Pattern.compile("!\\[([^\\]]+)]\\(shot:([a-z0-9-]+)\\)");

    /** 제목 하나와 그 아래 본문. {@code anchor} 는 문서 안에서 몇 번째 제목인지로 정한다. */
    public record Section(String anchor, String heading, String content) {

        /** 이 절을 소제목({@code ###})마다 나눈다. 첫 소제목 앞의 글은 이 절의 위치를 그대로 쓴다. */
        List<Section> subsections() {
            return split(content, "### ", new Section(anchor, heading, ""), anchor + "-");
        }
    }

    static ManualDocument parse(String relativePath, String rawMarkdown) {
        String body = rawMarkdown == null ? "" : rawMarkdown.replace("\r\n", "\n").replace('\r', '\n');
        // audience가 없거나 해석되지 않으면 일반 사용자에게 잘못 공개되지 않도록 fail-closed(admin)로 둔다.
        String audience = "admin";
        String title = fileName(relativePath);
        String workflow = title;
        int order = DEFAULT_ORDER;
        List<String> routes = new ArrayList<>();
        List<String> keywords = new ArrayList<>();

        Matcher frontmatter = FRONTMATTER_PATTERN.matcher(body);
        if (frontmatter.find()) {
            body = body.substring(frontmatter.end());
            List<String> list = null;
            for (String line : frontmatter.group(1).split("\n")) {
                String trimmed = line.trim();
                if (list != null) {
                    if (trimmed.startsWith("- ")) {
                        String item = stripQuotes(trimmed.substring(2).trim());
                        if (!item.isBlank()) {
                            list.add(item);
                        }
                        continue;
                    }
                    if (!trimmed.isEmpty()) {
                        list = null;
                    }
                }
                if (trimmed.startsWith("audience:")) {
                    audience = "user".equals(value(trimmed).toLowerCase(Locale.ROOT)) ? "user" : "admin";
                } else if (trimmed.startsWith("title:") && !value(trimmed).isBlank()) {
                    title = value(trimmed);
                } else if (trimmed.startsWith("workflow:") && !value(trimmed).isBlank()) {
                    workflow = value(trimmed);
                } else if (trimmed.matches("order: *\\d{1,6}")) {
                    order = Integer.parseInt(value(trimmed));
                } else if (trimmed.equals("routes:")) {
                    list = routes;
                } else if (trimmed.equals("keywords:")) {
                    list = keywords;
                }
            }
        }

        body = SHOT_PATTERN.matcher(body).replaceAll("![$2](shot:$1)");
        body = HTML_COMMENT_PATTERN.matcher(body).replaceAll("");
        return new ManualDocument(documentId(relativePath, workflow), relativePath, title, audience, order, List.copyOf(routes), List.copyOf(keywords),
                split(body, "## ", new Section("section-0", "개요", ""), "section-"));
    }

    /** 본문이 부르는 사진의 이름. */
    List<String> shotIds() {
        return sections.stream().flatMap(section -> IMAGE_PATTERN.matcher(section.content()).results())
                .map(shot -> shot.group(2)).toList();
    }

    /** 사진 파일의 자리. 매뉴얼과 같은 폴더의 {@code shots} 아래다. */
    String shotPath(String shotId) {
        return StringUtils.applyRelativePath(relativePath, "shots/" + shotId + ".png");
    }

    boolean adminOnly() {
        return !"user".equals(audience);
    }

    /** 이 매뉴얼을 읽는 화면 경로. */
    String path() {
        return VIEW_PATH + id;
    }

    /** 제목 줄마다 나눈다. 첫 제목 앞의 글은 {@code lead} 의 제목과 위치를 쓰고, 글이 없으면 넣지 않는다. */
    private static List<Section> split(String text, String prefix, Section lead, String anchorPrefix) {
        List<Section> sections = new ArrayList<>();
        String anchor = lead.anchor();
        String heading = lead.heading();
        StringBuilder buffer = new StringBuilder();
        int ordinal = 0;
        for (String line : text.split("\n", -1)) {
            if (!line.startsWith(prefix)) {
                buffer.append(line).append('\n');
                continue;
            }
            if (ordinal > 0 || !buffer.toString().isBlank()) {
                sections.add(new Section(anchor, heading, buffer.toString().trim()));
            }
            String name = line.substring(prefix.length()).trim();
            anchor = anchorPrefix + ++ordinal;
            heading = name.isEmpty() ? lead.heading() : name;
            buffer.setLength(0);
        }
        if (ordinal > 0 || !buffer.toString().isBlank()) {
            sections.add(new Section(anchor, heading, buffer.toString().trim()));
        }
        return List.copyOf(sections);
    }

    /** {@code scripts/manual-build.mjs} 가 만드는 HTML 매뉴얼의 파일 이름과 같은 규칙({@code 모듈-작업})이다. */
    private static String documentId(String relativePath, String workflow) {
        int slash = relativePath == null ? -1 : relativePath.replace('\\', '/').indexOf('/');
        return slash > 0 ? relativePath.substring(0, slash) + "-" + workflow : workflow;
    }

    private static String fileName(String relativePath) {
        if (relativePath == null || relativePath.isBlank()) {
            return "매뉴얼";
        }
        String file = relativePath.substring(Math.max(relativePath.lastIndexOf('/'), relativePath.lastIndexOf('\\')) + 1);
        return file.endsWith(".md") ? file.substring(0, file.length() - 3) : file;
    }

    private static String value(String line) {
        return stripQuotes(line.substring(line.indexOf(':') + 1).trim());
    }

    private static String stripQuotes(String value) {
        if (value.length() >= 2 && ((value.startsWith("\"") && value.endsWith("\""))
                || (value.startsWith("'") && value.endsWith("'")))) {
            return value.substring(1, value.length() - 1).trim();
        }
        return value;
    }
}
