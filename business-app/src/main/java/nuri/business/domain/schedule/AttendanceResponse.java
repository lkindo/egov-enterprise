package nuri.business.domain.schedule;

/** 참석 응답 코드({@code atnd_rspns_cd}). */
public final class AttendanceResponse {

    /** 미응답. 초대한 직후이거나 날짜·시각이 바뀌어 다시 물어야 하는 상태다. */
    public static final String WAIT = "WAIT";
    /** 참석. */
    public static final String ACCEPT = "ACCEPT";
    /** 불참. */
    public static final String DECLINE = "DECLINE";

    /** 참석자가 고를 수 있는 답. 미응답으로 되돌리는 일은 서버만 한다. */
    public static final String PATTERN = "^(?:ACCEPT|DECLINE)$";

    private AttendanceResponse() {
    }

    /** 다른 회차의 답이 지금 회차의 답을 따라가는가. 아직 답하지 않았거나 같은 답일 때다 — 회차마다 다르게 한 답은 지킨다. */
    public static boolean follows(String response, String current) {
        return WAIT.equals(response) || response.equals(current);
    }
}
