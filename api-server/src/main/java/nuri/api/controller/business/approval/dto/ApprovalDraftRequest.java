package nuri.api.controller.business.approval.dto;

import nuri.business.service.informalsanction.dto.ApprovalFormValueRequest;
import com.fasterxml.jackson.annotation.JsonIgnore;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.Setter;
import nuri.business.service.informalsanction.dto.ApprovalStageRequest;
import nuri.foundation.core.validation.Ymd;
import java.util.List;

/**
 * 결재 기안(상신) 입력 계약.
 *
 * <p>신청자는 항상 현재 사용자다 — 요청 본문으로 받지 않는다. 종전 {@code POST /informal-sanctions} 는
 * 도메인 DTO 를 그대로 받아 {@code aplcntId} 가 {@code @NotBlank} 인 채 검증된 뒤 서버가 덮어썼으므로,
 * 클라이언트가 <b>덮어써질 값을 채워 보내야 통과하는</b> 계약이었다. 이 요청은 화면이 실제로 아는 세
 * 값만 받는다.
 */
@Getter
@Setter
@Schema(description = "전자결재 기안 요청 — 신청자는 현재 사용자로 고정된다")
public class ApprovalDraftRequest {

    @Schema(description = "업무 구분 코드(공통코드 COM075 의 사용 중 상세코드)", maxLength = 12)
    @NotBlank
    @Size(max = 12)
    private String taskSeCd;

    @Schema(description = "결재자 esntlId(사용자 검색이 돌려주는 식별자)", maxLength = 20)
    @Size(max = 20)
    private String aprvrId;

    @Schema(description = "문서 제목 (기안 화면 필수, API에서 생략 가능하나 공백만 입력할 수 없음)", maxLength = 256)
    // Java 기본 \s에 없는 JavaScript trim() 공백도 제외한다. 생성 계약도 같은 정규식을 쓴다.
    @Pattern(regexp = "^[\\s\\S]*[^\\s\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF][\\s\\S]*$",
            message = "제목을 입력해 주세요.")
    @Size(max = 256)
    private String docTtl;

    @Schema(description = "결재를 요청하는 문서 내용", maxLength = 4000)
    @Size(max = 4000)
    private String docCn;

    @Schema(description = "진행 순서대로 나열한 결재 단계. 생략하면 aprvrId의 단일 결재로 처리합니다.")
    @Size(min = 1, max = 10)
    @Getter(AccessLevel.NONE)
    @Setter(AccessLevel.NONE)
    private List<@NotNull @Valid ApprovalStageRequest> stages;

    /**
     * [2026-10-04 D4 개정 1] 참조자. 재상신 요청이 이 클래스를 상속하므로 재상신에서도 지정한다. 보낸 사람은 모두 이 차수의
     * 참조자가 된다 — 이전 차수 참조자를 다시 보내면 이 차수의 지정이 되고(알림은 다시 가지 않는다), 빼도 그 사람은 이전 차수의
     * 지정으로 계속 읽는다(참조는 추가만 한다). 자격·결재선 겹침·문서 누적 20명은 서비스가 본다.
     */
    @Schema(description = "참조자 esntlId 목록(최대 20명). 사용 중이고 결재 조회 권한이 있는 사람만 지정할 수 있고, 같은 차수의 "
            + "결재선과 겹칠 수 없습니다. 보낸 사람은 이 차수의 참조자가 되며(이전 차수 참조자를 다시 보내도 같다) 한 문서에 서로 다른 "
            + "사람 누적 20명까지입니다.")
    @Size(max = 20)
    @Getter(AccessLevel.NONE)
    @Setter(AccessLevel.NONE)
    private List<@NotBlank @Size(max = 20) String> references;

    @Schema(description = "신청 일자(yyyyMMdd). 비우면 서버가 오늘(Asia/Seoul)로 채운다", pattern = Ymd.OPTIONAL_PATTERN)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "신청일을 확인해 주세요.")
    private String reqYmd;

    /**
     * [V2_151] 첨부 묶음. 재상신 요청이 이 클래스를 상속하므로 재상신에서는 새 차수의 묶음이다 — 지금 묶음을 그대로 보내면 유지하고,
     * 새로 올린 묶음을 보내면 바꾸며, 비우면 새 차수는 첨부가 없다(앞 차수의 묶음은 그 차수 이력에 남는다).
     */
    @Schema(description = "첨부파일 일련번호(파일 업로드가 돌려준 값). 직접 올린 첨부만 붙일 수 있습니다. 결재가 진행 중이거나 끝나면 "
            + "첨부를 바꾸거나 지울 수 없고, 재상신에서 새 묶음으로 바꿀 수 있습니다(앞 차수의 첨부는 남습니다).")
    @Positive
    private Long atchFileSn;

    @Schema(description = "입력 양식 코드(/forms 가 돌려주는 code). 빈 글이면 양식 없이 글로 쓴 문서입니다. 양식이 있던 "
            + "문서나 임시저장을 고쳐 올릴 때 이 값을 보내지 않으면 400 입니다", maxLength = 12)
    @Size(max = 12)
    private String formSeCd;

    @Schema(description = "입력 양식의 값. 항목마다 하나이며 formSeCd 와 함께 보냅니다")
    @Size(max = 30)
    @Getter(AccessLevel.NONE)
    @Setter(AccessLevel.NONE)
    private List<@NotNull @Valid ApprovalFormValueRequest> formValues;

    // Lombok @Getter/@Setter on List<@Valid/@NotBlank ...> copies TYPE_USE constraints onto getter return types.
    public List<ApprovalStageRequest> getStages() {
        return stages;
    }

    public void setStages(List<ApprovalStageRequest> stages) {
        this.stages = stages;
    }

    public List<String> getReferences() {
        return references;
    }

    public void setReferences(List<String> references) {
        this.references = references;
    }

    public List<ApprovalFormValueRequest> getFormValues() {
        return formValues;
    }

    public void setFormValues(List<ApprovalFormValueRequest> formValues) {
        this.formValues = formValues;
    }

    @AssertTrue(message = "결재자를 지정하거나 결재선을 구성해 주세요.")
    @JsonIgnore
    @Schema(hidden = true)
    public boolean isApprovalLinePresent() {
        return (stages != null && !stages.isEmpty()) || (aprvrId != null && !aprvrId.isBlank());
    }
}
