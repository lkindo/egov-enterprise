package nuri.business.service.reservation.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import nuri.business.domain.reservation.ReservationResource;

@Schema(description = "예약 자원")
public record ReservationResourceDto(
        @Schema(description = "자원일련번호") Long rsrcSn,
        @Schema(description = "버전") Integer version,
        @Schema(description = "자원구분코드", allowableValues = {"ROOM", "VHCL"}) String rsrcSeCd,
        @Schema(description = "자원명") String rsrcNm,
        @Schema(description = "자원위치명") String rsrcPstnNm,
        @Schema(description = "수용인원수") Integer actcNope,
        @Schema(description = "자원설명") String rsrcExpln,
        @Schema(description = "사용여부", allowableValues = {"Y", "N"}) String useYn) {

    public static ReservationResourceDto from(ReservationResource resource) {
        return new ReservationResourceDto(resource.getRsrcSn(), resource.getVersion(), resource.getRsrcSeCd(), resource.getRsrcNm(),
                resource.getRsrcPstnNm(), resource.getActcNope(), resource.getRsrcExpln(), resource.getUseYn());
    }
}
