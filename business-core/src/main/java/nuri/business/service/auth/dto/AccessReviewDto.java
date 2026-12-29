package nuri.business.service.auth.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.LocalDateTime;
import java.util.List;
import nuri.business.domain.auth.AccessReviewDecision;
import nuri.business.domain.auth.AccessReviewStatus;
import nuri.business.domain.auth.AccessReviewType;
import nuri.business.service.auth.dto.AuthorizationDto.DepartmentChoice;
import nuri.foundation.core.validation.Ymd;

/** 권한과 개인정보 조회 기록의 정기 점검(ADR-0084). */
public final class AccessReviewDto {

    private AccessReviewDto() {
    }

    /** 점검할 수 있는 그룹. 지금 유효한 배정이 하나라도 있는 그룹만 싣는다. */
    public record AccessReviewGroupChoice(
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String code,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String name,
            @Schema(description = "지금 배정된 사람 수", requiredMode = Schema.RequiredMode.REQUIRED) long members,
            @Schema(description = "권한·감사처럼 민감한 관리 권한이 든 그룹인가", requiredMode = Schema.RequiredMode.REQUIRED) boolean sensitive) {
    }

    public record AccessReviewScope(
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) List<AccessReviewGroupChoice> groups,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) List<DepartmentChoice> departments) {
    }

    /** 판정마다의 줄 수. */
    public record AccessReviewCounts(
            @Schema(description = "판정하지 않은 줄", requiredMode = Schema.RequiredMode.REQUIRED) long undecided,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) long keep,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) long revoke,
            @Schema(description = "회수로 판정했을 때 이미 배정이 없던 줄", requiredMode = Schema.RequiredMode.REQUIRED) long gone,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) long clear,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) long check,
            @Schema(description = "확인 필요로 두고 조치를 적지 않은 줄", requiredMode = Schema.RequiredMode.REQUIRED) long withoutAction,
            @Schema(description = "자기 줄을 스스로 판정한 적이 있는 줄", requiredMode = Schema.RequiredMode.REQUIRED) long self) {
    }

    public record AccessReviewSummary(
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) Long id,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String name,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) AccessReviewType type,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) AccessReviewStatus status,
            @Schema(description = "무엇을 점검하는지. 시작한 때의 그룹·부서 이름이나 기간이다", requiredMode = Schema.RequiredMode.REQUIRED) String scope,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) int targets,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) LocalDateTime startedAt,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) LocalDateTime completedAt,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) LocalDateTime cancelledAt,
            @Schema(description = "시작한 사람. 완료한 점검은 완료한 사람이다", requiredMode = Schema.RequiredMode.REQUIRED) String manager,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) AccessReviewCounts counts) {
    }

    public record AccessReviewDetail(
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) AccessReviewSummary summary,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String opinion,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String cancelReason,
            @Schema(description = "완료할 때 모든 줄로 계산한 확인값(SHA-256). 감사 원장에도 같은 값이 있다", requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String hash,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) Integer version) {
    }

    /** 점검의 한 줄. 권한 점검은 group 쪽 값이, 개인정보 조회 점검은 건수 쪽 값이 있다. */
    public record AccessReviewTargetRow(
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) Long id,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String loginId,
            @Schema(description = "시작한 때의 이름. 지워진 계정이면 null 이다", requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String userName,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String departmentName,
            @Schema(description = "시작한 때의 계정 상태 코드", requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String userStatus,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) LocalDateTime lastLoginAt,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String groupCode,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String groupName,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String endYmd,
            @Schema(description = "화면으로 조회한 건수", requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"integer", "null"}) Integer views,
            @Schema(description = "파일로 내려받은 건수", requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"integer", "null"}) Integer downloads,
            @Schema(description = "조회인지 내려받기인지 적기 전의 기록 건수", requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"integer", "null"}) Integer unclassified,
            @Schema(description = "모든 건 가운데 업무 시간 밖(토·일요일, 평일 20시~7시)의 건수", requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"integer", "null"}) Integer outOfHours,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true) AccessReviewDecision decision,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String reason,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) LocalDateTime decidedAt,
            @Schema(description = "판정한 사람의 로그인 ID", requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String decidedBy,
            @Schema(description = "자기 줄을 스스로 판정한 적이 있는가", requiredMode = Schema.RequiredMode.REQUIRED) boolean self,
            @Schema(description = "유지로 판정할 때 이미 시작한 때와 배정이 달랐는가", requiredMode = Schema.RequiredMode.REQUIRED) boolean changed,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) String action) {
    }

    /** 종류마다 마지막으로 완료한 때. 볼 수 없는 종류는 싣지 않는다. */
    public record AccessReviewLastCompletion(
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) AccessReviewType type,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, nullable = true, types = {"string", "null"}) LocalDateTime completedAt) {
    }

    public record StartAuthorizationReview(
            @NotBlank @Size(max = 100) @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String name,
            @NotEmpty @Size(max = 100) @Schema(requiredMode = Schema.RequiredMode.REQUIRED) List<@NotBlank @Size(max = 20) String> groupCodes,
            @Size(max = 20) @Schema(description = "이 부서 사람만 점검한다. 비우면 모든 부서다", nullable = true, types = {"string", "null"}) String departmentId) {
    }

    public record StartPrivacyReview(
            @NotBlank @Size(max = 100) @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String name,
            @NotBlank @Pattern(regexp = Ymd.OPTIONAL_PATTERN) @Schema(description = "기간의 첫날(yyyyMMdd)", requiredMode = Schema.RequiredMode.REQUIRED) String fromYmd,
            @NotBlank @Pattern(regexp = Ymd.OPTIONAL_PATTERN) @Schema(description = "기간의 마지막 날(yyyyMMdd). 어제까지 고를 수 있다", requiredMode = Schema.RequiredMode.REQUIRED) String toYmd) {
    }

    public record DecideAccessReview(
            @NotNull @Schema(description = "화면이 읽은 점검의 버전", requiredMode = Schema.RequiredMode.REQUIRED) Integer version,
            @NotEmpty @Size(max = 200) @Schema(requiredMode = Schema.RequiredMode.REQUIRED) List<@NotNull Long> targetIds,
            @NotNull @Schema(description = "권한 점검은 KEEP·REVOKE, 개인정보 조회 점검은 CLEAR·CHECK 다", requiredMode = Schema.RequiredMode.REQUIRED) AccessReviewDecision decision,
            @Size(max = 200) @Schema(description = "REVOKE·CHECK 이거나 이미 판정한 줄을 바꾸면 필요합니다", nullable = true, types = {"string", "null"}) String reason) {
    }

    public record RecordAccessReviewAction(
            @NotNull @Schema(requiredMode = Schema.RequiredMode.REQUIRED) Integer version,
            @NotBlank @Size(max = 1000) @Schema(description = "누구에게 무엇을 확인했고 어떻게 했는지", requiredMode = Schema.RequiredMode.REQUIRED) String action) {
    }

    public record CompleteAccessReview(
            @NotNull @Schema(requiredMode = Schema.RequiredMode.REQUIRED) Integer version,
            @NotBlank @Size(max = 2000) @Schema(description = "종합 의견", requiredMode = Schema.RequiredMode.REQUIRED) String opinion) {
    }

    public record CancelAccessReview(
            @NotNull @Schema(requiredMode = Schema.RequiredMode.REQUIRED) Integer version,
            @NotBlank @Size(max = 200) @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String reason) {
    }

    /** 증적 파일에 담을 것. {@code intact} 가 거짓이면 완료한 뒤 표가 바뀐 것이다. */
    public record AccessReviewEvidence(AccessReviewDetail review, String startedBy, boolean intact, List<AccessReviewTargetRow> targets) {
    }
}
