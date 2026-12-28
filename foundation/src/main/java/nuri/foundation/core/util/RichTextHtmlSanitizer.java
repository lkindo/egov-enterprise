package nuri.foundation.core.util;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.safety.Cleaner;
import org.jsoup.safety.Safelist;

/**
 * 리치 텍스트 본문 HTML 화이트리스트 소독기.
 *
 * <p>일반 서식·표·안전한 링크만 허용하고 {@code <style>}, {@code <script>}, {@code <form>}, {@code <svg>},
 * 이벤트 핸들러, 위험 URI 스킴, 허용 목록 밖 CSS 선언을 저장·조회 경계에서 제거한다.
 */
public final class RichTextHtmlSanitizer {

    private static final Map<String, Pattern> ALLOWED_CSS_PROPERTIES = Map.of(
            "text-align", Pattern.compile("^(?:left|right|center|justify)$", Pattern.CASE_INSENSITIVE),
            "width", Pattern.compile("^\\d{1,5}(?:\\.\\d{1,2})?(?:px|%|em|rem)$", Pattern.CASE_INSENSITIVE),
            "min-width", Pattern.compile("^\\d{1,5}(?:\\.\\d{1,2})?(?:px|%|em|rem)$", Pattern.CASE_INSENSITIVE),
            "max-width", Pattern.compile("^\\d{1,5}(?:\\.\\d{1,2})?(?:px|%|em|rem)$", Pattern.CASE_INSENSITIVE));

    private static final Cleaner CLEANER = new Cleaner(baseRichTextSafelist());

    private RichTextHtmlSanitizer() {
    }

    /**
     * 기본 리치 텍스트(서식·표·안전한 링크)용 {@link Safelist} 새 인스턴스를 반환한다.
     * 호출자가 도메인별 태그·속성(예: 게시판 미디어)을 덧붙여도 공용 기준선이 변하지 않도록 매번 새 {@link Safelist} 를 만든다.
     */
    public static Safelist baseRichTextSafelist() {
        Safelist safelist = new Safelist()
                .addTags(
                        "p", "br", "div", "span", "blockquote", "pre", "code", "hr",
                        "h1", "h2", "h3", "h4", "h5", "h6",
                        "strong", "b", "em", "i", "u", "s", "strike", "del", "sub", "sup", "mark",
                        "ul", "ol", "li",
                        "a",
                        "table", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "th", "td")
                .addAttributes("a", "href", "target")
                .addProtocols("a", "href", "http", "https", "mailto")
                .addEnforcedAttribute("a", "rel", "noopener noreferrer")
                .addAttributes("col", "span", "width")
                .addAttributes("th", "colspan", "rowspan", "scope")
                .addAttributes("td", "colspan", "rowspan")
                .preserveRelativeLinks(false);

        for (String styleTag : List.of("p", "h1", "h2", "h3", "h4", "h5", "h6", "th", "td", "table", "col", "span", "div")) {
            safelist.addAttributes(styleTag, "style");
        }
        return safelist;
    }

    /** 입력 HTML 을 기본 리치 텍스트 화이트리스트 기준으로 정제한다. */
    public static String sanitize(String rawHtml) {
        if (rawHtml == null || rawHtml.isEmpty()) {
            return rawHtml;
        }
        Document cleanDoc = CLEANER.clean(Jsoup.parseBodyFragment(rawHtml));
        cleanDoc.outputSettings().prettyPrint(false);
        normalizeLinks(cleanDoc);
        normalizeStyles(cleanDoc);
        return cleanDoc.body().html();
    }

    /**
     * 정제한 HTML 에 화면에 보이는 글자가 있는가. 태그·공백·줄바꿈 없는 공백({@code &nbsp;})만 남은 본문은 빈 문서로 보인다.
     * jsoup {@code text()} 는 {@code <pre>} 안의 공백을 정규화하지 않고, Java {@code isBlank()} 는 줄바꿈 없는 공백을 공백으로
     * 보지 않으므로 직접 바꾼다. 이 정화기는 이미지를 받지 않으므로 글자가 없으면 보일 것이 없다.
     */
    public static boolean hasVisibleText(String html) {
        if (html == null || html.isEmpty()) {
            return false;
        }
        return !toPlainText(html).isBlank();
    }

    /**
     * HTML 본문을 검색·안내에 쓸 평문으로 바꾼다. 줄바꿈 없는 공백({@code &nbsp;})은 일반 공백으로 치환해
     * 빈 본문 판정과 문자열 검색이 같은 결과를 내게 한다.
     */
    public static String toPlainText(String html) {
        if (html == null || html.isEmpty()) {
            return "";
        }
        return Jsoup.parseBodyFragment(html).text().replace('\u00A0', ' ').trim();
    }

    /** {@code a[target]} 은 {@code _blank} 만 보존하고 나머지는 제거한다. */
    public static void normalizeLinks(Document doc) {
        for (Element anchor : doc.select("a[target]")) {
            if ("_blank".equalsIgnoreCase(anchor.attr("target").trim())) {
                anchor.attr("target", "_blank");
            } else {
                anchor.removeAttr("target");
            }
        }
    }

    /** 허용된 CSS 속성({@code text-align}, {@code width}, {@code min-width}, {@code max-width})만 남긴다. */
    public static void normalizeStyles(Document doc) {
        for (Element el : doc.select("[style]")) {
            String sanitizedStyle = sanitizeStyle(el.attr("style"));
            if (sanitizedStyle.isEmpty()) {
                el.removeAttr("style");
            } else {
                el.attr("style", sanitizedStyle);
            }
        }
    }

    private static String sanitizeStyle(String style) {
        List<String> kept = new ArrayList<>();
        for (String declaration : style.split(";")) {
            int colonIndex = declaration.indexOf(':');
            if (colonIndex <= 0) {
                continue;
            }
            String property = declaration.substring(0, colonIndex).trim().toLowerCase(Locale.ROOT);
            String value = declaration.substring(colonIndex + 1).trim();
            Pattern allowed = ALLOWED_CSS_PROPERTIES.get(property);
            if (allowed != null && allowed.matcher(value).matches()) {
                kept.add(property + ": " + value.toLowerCase(Locale.ROOT));
            }
        }
        return String.join("; ", kept);
    }
}
