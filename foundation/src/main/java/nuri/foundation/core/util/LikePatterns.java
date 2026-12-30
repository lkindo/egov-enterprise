package nuri.foundation.core.util;

/** LIKE 로 찾을 검색어. 사용자가 적은 {@code %} 와 {@code _} 를 아무 글자가 아니라 그 글자로 찾게 한다. */
public final class LikePatterns {

    /** 질의의 {@code ESCAPE} 에 함께 쓰는 탈출 문자. 역슬래시는 DB 마다 문자열에서 달리 읽혀 쓰지 않는다. */
    public static final char ESCAPE = '!';

    private LikePatterns() {
    }

    /** 패턴 문자를 글자로 바꾼 검색어. 앞뒤의 {@code %} 는 질의가 붙인다. */
    public static String literal(String keyword) {
        return keyword.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }
}
