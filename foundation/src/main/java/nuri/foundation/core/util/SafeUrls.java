package nuri.foundation.core.util;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/**
 * 관리자가 입력해 사용자 화면에 나가는 주소의 저장 경계.
 *
 * <p>화면도 위험한 스킴을 그리지 않지만, 저장된 값은 다른 화면·내보내기로 다시 나갈 수 있어 입력에서 함께 막는다. 사이트 안 경로와
 * http(s) 주소만 받는다. {@code javascript:}·{@code data:} 같은 스킴과 프로토콜 상대 주소({@code //host}, 브라우저가 같은 뜻으로
 * 읽는 역슬래시 포함)는 받지 않는다.
 */
public final class SafeUrls {

    private static final Pattern HTTP_URL = Pattern.compile("(?i)https?://[^\\s\\\\]+");

    private SafeUrls() {
    }

    /** 비어 있으면 주소가 없는 것이므로 받는다. */
    public static boolean isLinkable(String url) {
        if (url == null || url.isBlank()) {
            return true;
        }
        String value = url.strip();
        if (value.chars().anyMatch(ch -> ch <= 0x20 || ch == 0x7f || ch == '\\')) {
            return false;
        }
        return value.startsWith("/") ? !value.startsWith("//") : HTTP_URL.matcher(value).matches();
    }

    /**
     * 같은 출처의 절대 경로만 받는다(CSP {@code img-src 'self'}·프런트 {@code safePopupImageSrc} 와 정합).
     * 비어 있으면 주소가 없는 것이므로 받는다. 외부 {@code http(s)://}·프로토콜 상대 {@code //}·역슬래시·
     * 공백·제어문자·점 경로({@code .}·{@code ..}, 인코딩 포함)·잘못된 UTF-8 퍼센트 인코딩은 모두 거부한다.
     */
    public static boolean isSameOriginPath(String url) {
        if (url == null || url.isBlank()) {
            return true;
        }
        // strip() 하지 않는다 — 앞뒤 공백이 붙은 비정식 경로(예: " /api/v1/files/101 ")가 서버 startsWith 검사를 우회하고 프런트 trim() 뒤 해석되지 않도록 거부한다.
        // JS \s·\p{Cc} 와 동일하게 NBSP(U+00A0)·BOM(U+FEFF)·C1 제어문자(U+0080~U+009F)도 거부한다.
        if (url.chars().anyMatch(ch -> ch <= 0x20 || (ch >= 0x7f && ch <= 0x9f) || ch == '\\'
                || ch == 0xfeff || Character.isWhitespace(ch) || Character.isSpaceChar(ch))) {
            return false;
        }
        if (!url.startsWith("/") || url.startsWith("//")) {
            return false;
        }
        int queryOrFragment = indexOfQueryOrFragment(url);
        String pathOnly = queryOrFragment >= 0 ? url.substring(0, queryOrFragment) : url;
        for (String segment : pathOnly.split("/", -1)) {
            if (".".equals(segment) || "..".equals(segment)) {
                return false;
            }
            String decoded = decodePercentStrict(segment);
            if (decoded == null
                    || ".".equals(decoded)
                    || "..".equals(decoded)
                    || decoded.indexOf('/') >= 0
                    || decoded.indexOf('\\') >= 0
                    || decoded.chars().anyMatch(ch -> ch <= 0x1f || (ch >= 0x7f && ch <= 0x9f))) {
                return false;
            }
        }
        return true;
    }

    /**
     * JS {@code decodeURIComponent} 와 동일하게 '+' 를 공백으로 바꾸지 않고, 잘못된 % 시퀀스·UTF-8 바이트열을 null 로 거부한다.
     */
    private static String decodePercentStrict(String segment) {
        if (segment.indexOf('%') < 0) {
            return segment;
        }
        StringBuilder out = new StringBuilder(segment.length());
        int i = 0;
        while (i < segment.length()) {
            char ch = segment.charAt(i);
            if (ch != '%') {
                out.append(ch);
                i += 1;
                continue;
            }
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            while (i < segment.length() && segment.charAt(i) == '%') {
                if (i + 2 >= segment.length()) {
                    return null;
                }
                int hi = asciiHexDigit(segment.charAt(i + 1));
                int lo = asciiHexDigit(segment.charAt(i + 2));
                if (hi < 0 || lo < 0) {
                    return null;
                }
                bytes.write((hi << 4) | lo);
                i += 3;
            }
            try {
                out.append(StandardCharsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT)
                        .decode(ByteBuffer.wrap(bytes.toByteArray())));
            } catch (CharacterCodingException invalidUtf8) {
                return null;
            }
        }
        return out.toString();
    }

    /** 전각 숫자 등을 허용하는 {@link Character#digit} 대신 JS {@code decodeURIComponent} 와 같은 ASCII 16진수만 받는다. */
    private static int asciiHexDigit(char ch) {
        if (ch >= '0' && ch <= '9') return ch - '0';
        if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
        if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
        return -1;
    }

    private static int indexOfQueryOrFragment(String value) {
        int query = value.indexOf('?');
        int fragment = value.indexOf('#');
        if (query < 0) return fragment;
        if (fragment < 0) return query;
        return Math.min(query, fragment);
    }
}
