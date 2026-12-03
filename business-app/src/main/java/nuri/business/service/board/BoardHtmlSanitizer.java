package nuri.business.service.board;

import java.util.regex.Matcher;
import java.util.regex.Pattern;
import nuri.foundation.core.util.RichTextHtmlSanitizer;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.safety.Cleaner;
import org.jsoup.safety.Safelist;

/**
 * 게시글 리치 텍스트 본문({@code pstCn}) HTML 화이트리스트 기반 서버 측 소독기.
 *
 * <p>공용 {@link RichTextHtmlSanitizer} 화이트리스트에 이미지·게시판 미디어 참조({@code figure[data-board-file]})를
 * 추가해 저장·조회 경계에서 위험 HTML/CSS/URI 를 제거한다.
 */
final class BoardHtmlSanitizer {

    private static final Pattern BOARD_MEDIA_FILE_PATTERN = Pattern.compile(
            "^media-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[\\p{L}\\p{N}._-]{1,180}\\.(jpg|jpeg|png|gif|bmp|mp4|webm)$",
            Pattern.UNICODE_CHARACTER_CLASS);

    private static final Cleaner CLEANER = new Cleaner(buildSafelist());

    private BoardHtmlSanitizer() {
    }

    private static Safelist buildSafelist() {
        return RichTextHtmlSanitizer.baseRichTextSafelist()
                .addTags("img", "figure", "figcaption")
                .addAttributes("img", "src", "alt", "title", "width", "height")
                .addProtocols("img", "src", "http", "https")
                .addAttributes("figure", "data-board-file", "data-media-kind", "data-media-label");
    }

    static String sanitize(String rawHtml) {
        if (rawHtml == null || rawHtml.isEmpty()) {
            return rawHtml;
        }
        Document cleanDoc = CLEANER.clean(Jsoup.parseBodyFragment(rawHtml));
        cleanDoc.outputSettings().prettyPrint(false);
        RichTextHtmlSanitizer.normalizeLinks(cleanDoc);
        RichTextHtmlSanitizer.normalizeStyles(cleanDoc);
        normalizeBoardMediaFigures(cleanDoc);
        return cleanDoc.body().html();
    }

    private static void normalizeBoardMediaFigures(Document doc) {
        for (Element figure : doc.select("figure[data-board-file]")) {
            String fileName = figure.attr("data-board-file").trim();
            String kind = figure.attr("data-media-kind").trim();
            String label = figure.attr("data-media-label");
            Matcher matcher = BOARD_MEDIA_FILE_PATTERN.matcher(fileName);
            boolean validReference = false;
            if (matcher.matches() && label.length() <= 300) {
                String ext = matcher.group(1);
                String expectedKind = ("mp4".equals(ext) || "webm".equals(ext)) ? "video" : "image";
                validReference = expectedKind.equals(kind);
            }
            if (!validReference) {
                figure.removeAttr("data-board-file");
                figure.removeAttr("data-media-kind");
                figure.removeAttr("data-media-label");
            }
        }
    }
}
