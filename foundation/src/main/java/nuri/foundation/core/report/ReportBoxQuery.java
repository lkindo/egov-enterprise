package nuri.foundation.core.report;

/**
 * 보고함 목록의 조건. 누구의 보고함인지는 싣지 않는다 — 원천이 로그인한 사람으로 고정한다.
 *
 * @param received   받은 보고면 참, 보낸 보고면 거짓
 * @param unread     아직 열지 않은 받은 보고만
 * @param answered   의견·지시 여부({@code true} 있음, {@code false} 없음, {@code null} 전체)
 * @param titlePattern 소문자로 바꾸고 {@code !} 로 와일드카드를 피한 제목의 LIKE 식. 검색어가 없으면 {@code null} 이다
 */
public record ReportBoxQuery(boolean received, boolean unread, Boolean answered, String titlePattern) {

    public ReportBoxQuery(boolean received, boolean unread, String titlePattern) {
        this(received, unread, null, titlePattern);
    }
}
