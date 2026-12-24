package nuri.business.service.informalsanction.dto;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.constraints.*;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import java.time.LocalDateTime;
import java.util.List;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@Schema(description = "비정형 결재 DTO (표준화)")
public class InformalSanctionDto {

    @Schema(description = "비정형 결재 일련번호", example = "1")
    private Long ifmlAtrzSn;

    @Schema(description = "업무 구분 코드")
    @Size(max = 12)
    @NotBlank
    private String taskSeCd;

    @Schema(description = "업무 구분 명")
    private String taskSeNm;

    @Schema(description = "신청자 ID")
    @Size(max = 20)
    @NotBlank
    private String aplcntId;

    @Schema(description = "신청자 명")
    private String aplcntNm;

    @Schema(description = "신청 일자")
    @Size(max = 8)
    private String reqYmd;

    @Schema(description = "결재자 ID")
    @Size(max = 20)
    private String aprvrId;

    @Schema(description = "결재자 명")
    private String aprvrNm;

    @Schema(description = "결재자 조직 명")
    private String aprvrOrgnztNm;

    @Schema(description = "승인 여부")
    @Size(max = 1)
    private String aprvYn;

    @Schema(description = "결재 일시")
    private LocalDateTime atrzDt;

    @Schema(description = "반려 사유")
    @Size(max = 4000)
    private String rjctRsnCn;

    @Schema(description = "등록자 ID")
    private String frstRgtrId;

    @Schema(description = "등록 일시")
    private LocalDateTime crtDt;

    @Size(max = 256)
    private String docTtl;

    @Size(max = 4000)
    private String docCn;

    @Min(0)
    private Integer version;

    private Integer atrzCycl;
    private List<ApprovalStageDto> stages;
    private List<ApprovalRevisionDto> history;
    private boolean canApprove;
    private boolean canWithdraw;
    private boolean canResubmit;

    /** 지금 단계가 시작된 시각(진행 중인 현재 차수만). 목록이 며칠째 기다리는지 말한다. */
    private LocalDateTime currentStageSince;
    /** 아직 답하지 않은 보완 요청(진행 중인 현재 차수만). */
    private ApprovalSupplementDto openSupplement;
    /** 결재자 교체·보완 요청·답변·본문 수정·재알림 기록(상세만). */
    private List<ApprovalProcessDto> processHistory;
    /** 기안자가 지금 재알림을 보낼 수 있다(하루 한 번). */
    private boolean canRemind;
    /** 기안자가 오늘 이미 재알림을 보냈다. */
    private boolean remindedToday;
    /** 기안자가 아직 처리하지 않은 결재자를 바꿀 수 있다. */
    private boolean canReplaceApprover;
    /** 결재자가 보완을 요청할 수 있다(차례이고 열린 요청이 없을 때). */
    private boolean canRequestSupplement;
    /** 기안자가 열린 보완 요청에 답할 수 있다. */
    private boolean canAnswerSupplement;

    /*
     * 참조자. 아래 셋은 응답 전용이다 — 참조자는 상신·재상신 요청과 결재자 추가 요청으로만 받는다. 이 DTO 를 요청 본문으로 받는
     * 레거시 등록 경로는 없지만(ADR-0034) 다시 요청 본문이 되어도 값을 받지 않도록 표시를 둔다.
     */
    /**
     * 이 문서의 참조자 중 보는 사람이 볼 수 있는 가장 높은 차수까지 지정된 사람 — 사람마다 한 줄, 그 사람에게 보이는 가장 최근
     * 지정(상세만, 목록은 빈 목록).
     */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "참조자(상세만). 보는 사람이 볼 수 있는 가장 높은 차수까지 지정된 사람을 사람마다 한 줄로 싣는다",
            accessMode = Schema.AccessMode.READ_ONLY)
    private List<ApprovalReferenceDto> references;
    /** 보는 사람이 이 문서의 참조자다 — 화면이 '참조로 받은 문서·읽기만' 을 서버 판정으로 말한다. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "보는 사람이 이 문서의 참조자인가", accessMode = Schema.AccessMode.READ_ONLY)
    private boolean referenceViewer;
    /** 지금 차례인 결재자가 참조자를 더할 수 있다(기안자가 이 차수에 아무도 지정하지 않았고 20명이 차지 않았을 때). */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "지금 차례인 결재자가 참조자를 더할 수 있는가", accessMode = Schema.AccessMode.READ_ONLY)
    private boolean canAddReference;

    /**
     * [V2_151] 보는 차수의 첨부 묶음. 지금 차수면 문서의 묶음, 앞 차수만 보는 결재자면 그 차수 이력의 묶음이다. 첨부 열람은
     * 파일 API 가 본문 상세와 같은 조건(기안자·그 차수 결재선·참조자·유효한 대리결재자)으로 판정한다.
     */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "보는 차수의 첨부파일 일련번호(없으면 null)", accessMode = Schema.AccessMode.READ_ONLY)
    private Long atchFileSn;

    /** 보는 차수에 올린 입력 양식. 앞 차수만 보는 결재자면 그 차수 이력의 것이다. 목록에는 이름만 싣고 값은 상세에만 싣는다. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "보는 차수의 입력 양식(양식을 쓰지 않았으면 null). 값은 상세에만 실립니다",
            accessMode = Schema.AccessMode.READ_ONLY)
    private ApprovalFormDto form;

    /** 신청자가 이 휴가의 부재 표시를 거둘 수 있다(상세만). */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "신청자가 승인된 휴가의 부재 표시를 거둘 수 있는가(상세만)", accessMode = Schema.AccessMode.READ_ONLY)
    private boolean canEndAbsence;

    /** 올리려는 양식 코드와 값 — 컨트롤러가 요청에서 옮겨 담는 안쪽 전달용이라 응답에 싣지 않는다. */
    @JsonIgnore
    @Schema(hidden = true)
    private String formSeCd;
    @JsonIgnore
    @Schema(hidden = true)
    private List<ApprovalFormValueRequest> formValues;

    /**
     * [V2_151] 보는 사람이 대리결재자로서 결정할 수 있는 원결재자(esntlId) — 지금 차례인 줄의 원결재자가 오늘 부재 기간에 이 사람에게
     * 결재를 맡겼을 때만 있다. 화면은 '○○ 대신 결재' 를 이 값으로 말하고, 결정 요청의 onBehalfOf 로 돌려보낸다.
     */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "대리결재로 결정할 수 있는 원결재자 esntlId(대리결재자에게만)", accessMode = Schema.AccessMode.READ_ONLY)
    private String onBehalfOfId;

    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "대리결재로 결정할 수 있는 원결재자 이름", accessMode = Schema.AccessMode.READ_ONLY)
    private String onBehalfOfNm;
}

