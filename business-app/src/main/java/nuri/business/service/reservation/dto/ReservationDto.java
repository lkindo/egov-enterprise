package nuri.business.service.reservation.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.LocalDateTime;

/** 예약 하나. 예약자와 관리자에게만 돌려준다. */
@Schema(description = "예약 상세")
public record ReservationDto(
        @Schema(description = "예약일련번호") Long rsvtSn,
        @Schema(description = "버전") Integer version,
        @Schema(description = "자원일련번호") Long rsrcSn,
        @Schema(description = "자원명") String rsrcNm,
        @Schema(description = "자원구분코드", allowableValues = {"ROOM", "VHCL"}) String rsrcSeCd,
        @Schema(description = "자원위치명") String rsrcPstnNm,
        @Schema(description = "예약자명") String bkrNm,
        @Schema(description = "예약명(사용 목적)") String rsvtNm,
        @Schema(description = "예약시작일시") LocalDateTime rsvtBgngDt,
        @Schema(description = "예약종료일시") LocalDateTime rsvtEndDt,
        @Schema(description = "예약취소일시. 비어 있으면 살아 있는 예약") LocalDateTime rsvtRtrcnDt,
        @Schema(description = "취소사유") String rtrcnRsn,
        @Schema(description = "내 예약인가") boolean mine,
        @Schema(description = "이미 시작했는가. 시작한 예약은 종료 일시와 사용 목적만 바꾼다") boolean started,
        @Schema(description = "지금 바꾸거나 취소할 수 있는가") boolean changeable) {
}
