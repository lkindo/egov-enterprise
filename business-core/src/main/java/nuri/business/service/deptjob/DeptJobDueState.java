package nuri.business.service.deptjob;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;

/** 미완료 업무의 기한 판정. 마감일이 없거나 모레 뒤면 판정이 없다(null). */
public final class DeptJobDueState {

    public static final String OVERDUE = "OVERDUE";
    public static final String TODAY = "TODAY";
    public static final String TOMORROW = "TOMORROW";

    private DeptJobDueState() {
    }

    /** @param today 한국 날짜 */
    static String of(boolean done, String ddlnYmd, LocalDate today) {
        if (done || ddlnYmd == null || ddlnYmd.isBlank()) {
            return null;
        }
        String todayYmd = today.format(DateTimeFormatter.BASIC_ISO_DATE);
        if (ddlnYmd.compareTo(todayYmd) < 0) {
            return OVERDUE;
        }
        if (ddlnYmd.equals(todayYmd)) {
            return TODAY;
        }
        return ddlnYmd.equals(today.plusDays(1).format(DateTimeFormatter.BASIC_ISO_DATE)) ? TOMORROW : null;
    }
}
