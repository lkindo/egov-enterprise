package nuri.business.service.schedule.dto;

import com.fasterxml.jackson.annotation.JsonCreator;
import nuri.business.domain.schedule.SchedulePeriod;
import nuri.business.domain.schedule.ScheduleReminder;
import nuri.foundation.core.validation.Ymd;
import nuri.foundation.core.validation.YmdRange;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;

import java.time.LocalDateTime;
import java.util.List;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor(onConstructor_ = @JsonCreator)
// ConstructorProperties must not turn READ_ONLY fields into JSON creator inputs.
@AllArgsConstructor(onConstructor_ = @JsonCreator(mode = JsonCreator.Mode.DISABLED))
@YmdRange(start = "schdlBgngYmd", end = "schdlEndYmd")
public class ScheduleDto {
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private Long schdlSn;

    @Size(max = 12)
    private String schdlSeCd;

    @Size(max = 1)
    @Pattern(regexp = "^[123]$", message = "일정 주관을 확인해 주세요.")
    @io.swagger.v3.oas.annotations.media.Schema(description = "소유구분코드. 1 또는 미지정 개인, 2 부서 공식, 3 전사 공식. 주관은 등록 시에만 정한다.")
    private String psnSeCd;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.WRITE_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "공식 일정을 수정하는 대행 권한자가 담당을 인수한다.",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.WRITE_ONLY)
    private Boolean takeCharge;

    @Size(max = 300)
    @NotBlank
    private String schdlNm;

    @Size(max = 4000)
    private String schdlCn;

    @Size(max = 12)
    private String reptSeCd;

    /**
     * 시작일. [2026-10-18] 등록·수정에서는 필수다 — 월별·기간 조회가 시작일로 거르므로(ScheduleRepository) 시작일 없는
     * 일정은 어느 달력에도 나타나지 않았다. 필수 판정은 {@code ScheduleService} 가 한다: 이 DTO 는 응답에도 쓰이고 물리
     * 컬럼은 nullable 이라, 여기 {@code @NotBlank} 를 두면 생성 응답 계약이 시작일을 필수로 바꿔 시작일 없이 저장된
     * 기존 일정의 목록·달력 응답이 화면의 계약 검증에서 통째로 실패한다.
     */
    @Size(max = 8)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
    private String schdlBgngYmd;
    @Size(max = 8)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
    private String schdlEndYmd;

    /**
     * 시작·종료 시각(HHmm). 둘 다 없으면 종일이다. 수정에서 생략하거나 null 이면 지금 시각을 유지하고 빈 문자열이면 종일로 바꾼다 —
     * 시각을 모르는 옛 화면의 저장도 버전이 맞으면 통과하므로, 비움으로 보면 시각이 조용히 사라진다.
     */
    @Size(max = 4)
    @Pattern(regexp = SchedulePeriod.TIME_PATTERN, message = "시각은 HHmm 형식이어야 합니다.")
    private String schdlBgngHm;
    @Size(max = 4)
    @Pattern(regexp = SchedulePeriod.TIME_PATTERN, message = "시각은 HHmm 형식이어야 합니다.")
    private String schdlEndHm;

    /** 미리 알림을 보낼 때. 수정에서 생략하거나 null 이면 유지하고 빈 문자열이면 보내지 않는다. */
    @Size(max = 12)
    @Pattern(regexp = ScheduleReminder.PATTERN, message = "미리 알림을 확인해 주세요.")
    private String bfhdNotiSeCd;

    /** 참석자의 사용자 고유 ID(esntlId). 수정에서 생략하거나 null 이면 유지하고 빈 목록이면 모두 뺀다. */
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.WRITE_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "참석자의 사용자 고유 ID(최대 50명). 수정에서 생략하면 유지하고 빈 목록이면 모두 뺀다. "
            + "참석자가 있는 일정을 개인 일정으로 저장할 때는 생략할 수 없다.",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.WRITE_ONLY)
    @Size(max = 50)
    private List<@NotBlank @Size(max = 20) String> attendeeIds;

    /** 되풀이해 등록할 규칙. 등록에서만 받는다. */
    @Valid
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.WRITE_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "반복 규칙. 등록에서만 받으며 회차마다 일정을 만든다. 수정에 실으면 400 이다.",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.WRITE_ONLY)
    private ScheduleRepeatDto repeat;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "반복에 속한 일정인가",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private Boolean repeated;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "함께 고치거나 지울 수 있는 이후 회차(상세 조회에서 그 권한이 있는 사람에게만 싣는다)",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private List<ScheduleFollowingDto> following;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "지금 일정과 같은 답을 함께 할 수 있는 이후 회차(상세 조회에서 참석자에게만 싣는다)",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private List<ScheduleInvitationDto> followingInvitations;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "참석자(상세 조회에만 싣는다)",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private List<ScheduleAttendeeDto> attendees;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "참석자 수",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private Integer attendeeCount;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "내 참석 응답(WAIT 미응답·ACCEPT 참석·DECLINE 불참). 참석자가 아니면 null",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private String myAtndRspnsCd;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private String schdlIpAddr;

    @Size(max = 20)
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private String schdlPicId;
    private Long atchFileSn;
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "작성자 표시명(서버 조회, 미존재 시 null)",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private String authorNm;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private String managerNm;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private String frstRgtrId;
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private LocalDateTime crtDt;
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private String lastMdfrId;
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private LocalDateTime mdfcnDt;
    
    // Additional fields for service
    @Size(max = 20)
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private String schdlDeptId;

    @Size(max = 12)
    private String schdlKndCd;

    @Size(max = 100)
    private String schdlPlcNm;

    @Size(max = 12)
    private String schdlImprtCd;

    /** 현재 사용자가 이 일정을 고칠 수 있는가(서버 판정, 2026-09-26 DIP B4 P5). 인가는 쓰기 경로가 그대로 집행한다. */
    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "현재 사용자가 수정할 수 있는지(서버 판정)",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private Boolean editable;

    @com.fasterxml.jackson.annotation.JsonProperty(access = com.fasterxml.jackson.annotation.JsonProperty.Access.READ_ONLY)
    @io.swagger.v3.oas.annotations.media.Schema(description = "현재 사용자가 삭제할 수 있는지(서버 판정)",
            accessMode = io.swagger.v3.oas.annotations.media.Schema.AccessMode.READ_ONLY)
    private Boolean deletable;

    @io.swagger.v3.oas.annotations.media.Schema(description = "낙관적 잠금 버전(V2_133). 조회한 값을 수정 요청에 그대로 돌려보내며 수정할 때 필수다 — 다르면 409. 등록에서는 무시한다.")
    @Min(0)
    private Integer version;

    // 엔티티→DTO 변환은 프레임워크 표준 MapStruct 매퍼 {@link ScheduleMapper} 로 이관되었다.
}
