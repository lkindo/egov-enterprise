package nuri.business.domain.report;

/** 업무 보고 하나의 받는 사람 수, 의견 수, 읽은 사람 수. */
public record WorkReportTally(Long rptpSn, long receivers, long opinions, long reads) {

    public static WorkReportTally none(Long rptpSn) {
        return new WorkReportTally(rptpSn, 0, 0, 0);
    }
}
