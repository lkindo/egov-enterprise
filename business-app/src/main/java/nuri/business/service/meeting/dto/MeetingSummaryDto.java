package nuri.business.service.meeting.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import nuri.business.domain.meeting.MeetingAttendeeRepository;
import nuri.business.domain.meeting.MeetingRepository;

@Schema(description = "회의록 목록의 한 줄")
public record MeetingSummaryDto(
        @Schema(description = "회의일련번호") Long mtgSn,
        @Schema(description = "회의명") String mtgNm,
        @Schema(description = "회의일자(yyyyMMdd)") String mtgYmd,
        @Schema(description = "회의시작시분(HHmm)") String mtgBgngHm,
        @Schema(description = "회의종료시분(HHmm)") String mtgEndHm,
        @Schema(description = "회의장소명") String mtgPlcNm,
        @Schema(description = "회의상태코드", allowableValues = {"DRAFT", "CFMTN"}) String mtgSttsCd,
        @Schema(description = "작성자명. 계정이 지워졌으면 비어 있다") String authorNm,
        @Schema(description = "내가 적었는가") boolean mine,
        @Schema(description = "참석자 수") long attendees,
        @Schema(description = "확인한 참석자 수") long acknowledged) {

    public static MeetingSummaryDto of(MeetingRepository.Row row, String me, MeetingAttendeeRepository.Tally tally) {
        long attendees = tally == null ? 0L : tally.attendees();
        long acknowledged = tally == null ? 0L : tally.acknowledged();
        return new MeetingSummaryDto(row.mtgSn(), row.mtgNm(), row.mtgYmd(), row.mtgBgngHm(), row.mtgEndHm(), row.mtgPlcNm(), row.mtgSttsCd(), row.authorNm(),
                me.equals(row.authorId()), attendees, acknowledged);
    }
}
