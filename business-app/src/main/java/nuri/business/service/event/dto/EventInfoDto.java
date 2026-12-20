package nuri.business.service.event.dto;

import nuri.foundation.core.validation.Ymd;
import nuri.foundation.core.validation.YmdRange;

import jakarta.validation.constraints.*;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import io.swagger.v3.oas.annotations.media.Schema;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import java.time.LocalDateTime;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@JsonIgnoreProperties(ignoreUnknown = true)
@Schema(description = "행사 정보 상세 DTO")
@YmdRange(start = "evntBgngYmd", end = "evntEndYmd")
public class EventInfoDto {

    @Schema(description = "행사 내부 일련번호", example = "1")
    private Long evntSn;

    @Schema(description = "행사 명칭", example = "사내 인공지능 해커톤 캠페인", maxLength = 200)
    @Size(max = 200)
    private String evntNm;

    @Schema(description = "행사 연도", example = "2026")
    @Size(max = 4)
    private String bizYr;

    @Schema(description = "행사 상세내용", example = "기업용 차세대 거울 동기화 실증을 위한 전사 활동입니다.", maxLength = 4000)
    @Size(max = 4000)
    private String evntCn;

    @Schema(description = "행사 시작일", example = "20260525")
    @Size(max = 8)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
    private String evntBgngYmd;

    @Schema(description = "행사 종료일", example = "20260526")
    @Size(max = 8)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
    private String evntEndYmd;

    @Schema(description = "참여 정원 (Capacity)", example = "150")
    @PositiveOrZero
    private Long evntUseCnt;

    @Schema(description = "담당자명", example = "홍길동")
    @Size(max = 100)
    private String picNm;

    @Schema(description = "준비 사항", example = "개인 노트북 지참 및 API 토큰 설정")
    @Size(max = 2500)
    private String prepMttr;

    @Schema(description = "행사 유형 코드", example = "EVT01")
    @Size(max = 12)
    private String evntTypeCd;

    @Schema(description = "온라인 참가 신청 정원(V2_152). 승인 대기·승인 신청 수가 이 값에 이르면 새 신청을 받지 않는다. 비우면 정원 없음 — '참여 정원'(evntUseCnt)은 신청을 막지 않는 안내 값이다.", example = "40")
    @Positive
    private Integer pscpNope;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @Schema(description = "현재 신청(대기·승인) 인원 수", accessMode = Schema.AccessMode.READ_ONLY)
    private Long seatsTaken;

    @Schema(description = "참가 신청 마감일(yyyyMMdd, 한국 날짜). 정하면 사용자 '행사 참가' 화면에서 이날까지 신청을 받고, 비우면 신청을 받지 않는다. 등록하거나 시작일·마감일을 바꿀 때는 오늘 이후이며 행사 시작일(없으면 종료일) 이하이어야 한다(종료일 초과는 항상 거부).", example = "20260520")
    @Size(max = 8)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
    private String aplyDdlnYmd;

    // [2026-10-19] 승인 여부·승인일(evntAprvYn·evntAprvYmd)을 걷었다 — 행사 승인 처리 흐름이 제품에 없어 늘 대기·빈값이었다.

    @Schema(description = "최초 등록자 ID", example = "webmaster")
    private String frstRgtrId;

    @Schema(description = "최초 등록 일시")
    private LocalDateTime crtDt;

    @Schema(description = "최종 수정자 ID", example = "webmaster")
    private String lastMdfrId;

    @Schema(description = "최종 수정 일시")
    private LocalDateTime mdfcnDt;

    @Schema(description = "낙관적 잠금 버전(V2_149). 조회한 값을 수정 요청에 그대로 돌려보내며 수정할 때 필수다 — 다르면 409. 등록에서는 무시한다.")
    @Min(0)
    private Integer version;


    // 수기 from(EventInfo) 은 EventInfoMapper(MapStruct, 프레임워크 표준)로 대체됨.
}
