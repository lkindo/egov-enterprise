package nuri.business.service.reservation.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;
import java.util.List;

@Schema(description = "하루의 예약 시간표")
public record ReservationTimetableDto(
        @Schema(description = "조회한 날짜(yyyyMMdd)") String ymd,
        @Schema(description = "자원과 그날의 예약") List<Row> rows) {

    @Schema(name = "ReservationTimetableRow", description = "자원 하나와 그날의 예약")
    public record Row(
            @Schema(description = "자원일련번호") Long rsrcSn,
            @Schema(description = "자원구분코드", allowableValues = {"ROOM", "VHCL"}) String rsrcSeCd,
            @Schema(description = "자원명") String rsrcNm,
            @Schema(description = "자원위치명") String rsrcPstnNm,
            @Schema(description = "수용인원수") Integer actcNope,
            @Schema(description = "자원설명") String rsrcExpln,
            @Schema(description = "새 예약을 받는가") boolean usable,
            @Schema(description = "그날의 살아 있는 예약, 시작 순") List<Booking> bookings) {
    }

    @Schema(name = "ReservationTimetableBooking", description = "시간표의 예약 하나")
    public record Booking(
            @Schema(description = "예약일련번호. 상세를 열 수 없는 예약이면 비어 있다") Long rsvtSn,
            @Schema(description = "예약시작일시") LocalDateTime rsvtBgngDt,
            @Schema(description = "예약종료일시") LocalDateTime rsvtEndDt,
            @Schema(description = "예약자명. 내 예약이거나 전체 조회 권한이 있을 때만 싣는다") String bkrNm,
            @Schema(description = "예약자의 부서명. 싣는 조건은 예약자명과 같다") String deptNm,
            @Schema(description = "예약명(사용 목적). 싣는 조건은 예약자명과 같다") String rsvtNm,
            @Schema(description = "내 예약인가") boolean mine) {
    }
}
