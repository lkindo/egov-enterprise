package nuri.business.service.board;

/** 본문에서 검색어가 나온 자리의 앞뒤를 잘라 보인다(ADR-0076). 받는 글은 태그를 걷은 본문이고 결과도 글자뿐이다. */
final class BoardSearchExcerpt {

    private static final int BEFORE = 40;
    private static final int AFTER = 60;
    private static final String CUT = "…";

    private BoardSearchExcerpt() {
    }

    static String of(String text, String keyword) {
        int found = Math.max(0, indexIgnoringCase(text, keyword));
        int start = wholeCharacter(text, Math.max(0, found - BEFORE));
        int end = wholeCharacter(text, Math.min(text.length(), found + keyword.length() + AFTER));
        return (start > 0 ? CUT : "") + text.substring(start, end).strip() + (end < text.length() ? CUT : "");
    }

    private static int indexIgnoringCase(String text, String keyword) {
        for (int at = 0; at + keyword.length() <= text.length(); at++) {
            if (text.regionMatches(true, at, keyword, 0, keyword.length())) {
                return at;
            }
        }
        return -1;
    }

    /** 두 자리로 적는 글자(이모지 등)의 가운데를 자르지 않는다. */
    private static int wholeCharacter(String text, int at) {
        return at > 0 && at < text.length() && Character.isLowSurrogate(text.charAt(at)) ? at - 1 : at;
    }
}
