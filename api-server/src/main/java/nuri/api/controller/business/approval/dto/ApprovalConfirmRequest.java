package nuri.api.controller.business.approval.dto;

import com.fasterxml.jackson.annotation.JsonIgnore;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Getter;
import lombok.Setter;
import nuri.business.domain.informalsanction.SanctionStatus;

/** 승인·반려 입력 계약. 응답 모델이나 도메인 DTO를 재정의하지 않는다. */
@Getter
@Setter
@Schema(description = "전자결재 승인·반려 요청")
public class ApprovalConfirmRequest {

    @Schema(description = "결재 상태 코드", allowableValues = {"C", "R"}, minLength = 1, maxLength = 1)
    @NotBlank
    @Size(min = 1, max = 1)
    @Pattern(regexp = "^[CR]$")
    private String status;

    @Schema(description = "처리 의견. 반려(status=R)일 때는 필수", maxLength = 4000)
    @Size(max = 4000)
    private String reason;

    // [2026-10-27] 다른 결재 쓰기(재상신·보완·결재자 교체)와 같이 필수다 — 비우면 서비스가 버전 대조를 건너뛰어,
    //   다른 사람이 먼저 처리한 문서를 낡은 화면으로 덮을 수 있었다. 화면의 두 경로(결재함·알림 카드)는 늘 보낸다.
    @Schema(description = "상세 조회 시 받은 문서 버전. 달라졌으면 최신 상태를 확인해야 합니다.")
    @NotNull
    @Min(0)
    private Integer version;

    /** [V2_151] 대리결재 — 대신 결정할 원결재자. 상세의 onBehalfOfId 를 그대로 보낸다. 맡긴 사람이 하나면 비워도 된다. */
    @Schema(description = "대리결재로 대신 결정할 원결재자 esntlId(상세의 onBehalfOfId). 본인 차례면 비웁니다.", maxLength = 20)
    @Size(max = 20)
    private String onBehalfOf;

    /** 입력 양식으로 올린 문서의 승인에만 필수다. 양식을 모르는 화면은 값을 보여 주지 않은 채 승인할 수 있어 서비스가 거절한다. */
    @Schema(description = "입력 양식으로 올린 문서를 승인할 때 상세의 form.confirmToken 을 그대로 보냅니다. 없거나 다르면 400 입니다. "
            + "반려와 글로 쓴 문서에는 비웁니다.", maxLength = 64)
    @Size(max = 64)
    private String formToken;

    @AssertTrue(message = "반려 사유는 필수입니다.")
    @JsonIgnore
    @Schema(hidden = true)
    public boolean isRejectionReasonValid() {
        return !SanctionStatus.REJECTED.getCode().equals(status) || (reason != null && !reason.isBlank());
    }
}
