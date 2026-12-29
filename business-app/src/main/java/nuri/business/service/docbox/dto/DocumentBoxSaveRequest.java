package nuri.business.service.docbox.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import nuri.business.domain.docbox.DocumentBoxTarget;

@Schema(description = "문서함 저장 요청")
public record DocumentBoxSaveRequest(
        @Schema(description = "화면이 읽은 버전. 고칠 때만 보낸다", nullable = true, types = {"integer", "null"}) @Min(0) Integer version,
        @Schema(description = "문서함명. 문서함끼리 겹치지 않는다") @NotBlank(message = "문서함 이름을 입력해 주세요.")
        @Size(max = 100, message = "문서함 이름은 100자까지 입력할 수 있습니다.") String docBoxNm,
        @Schema(description = "문서함설명", nullable = true, types = {"string", "null"})
        @Size(max = 1000, message = "안내글은 1,000자까지 입력할 수 있습니다.") String docBoxExpln,
        @Schema(description = "한도크기(바이트). 1MB 부터 100GB 까지") @NotNull(message = "저장 한도를 입력해 주세요.")
        @Min(value = 1_048_576L, message = "저장 한도는 1MB 이상이어야 합니다.")
        @Max(value = 107_374_182_400L, message = "저장 한도는 100GB까지 정할 수 있습니다.") Long limSz,
        @Schema(description = "사용여부", allowableValues = {"Y", "N"})
        @NotNull(message = "사용 여부를 선택해 주세요.") @Pattern(regexp = "^(?:Y|N)$") String useYn,
        @Schema(description = "볼 대상. 쓰기 대상이 하나 이상 있어야 한다") @NotNull @Size(min = 1, max = 100, message = "대상은 1곳부터 100곳까지 정할 수 있습니다.")
        List<@NotNull @Valid DocumentBoxTargetInput> targets) {

    @Schema(description = "문서함을 볼 대상")
    public record DocumentBoxTargetInput(
            @Schema(description = "대상구분코드. ALL 전 직원, DEPT 바로 그 부서, USER 사람") @NotNull DocumentBoxTarget.Kind trgtSeCd,
            @Schema(description = "부서나 사람의 번호. 전 직원이면 비운다", nullable = true, types = {"string", "null"}) @Size(max = 20) String targetId,
            @Schema(description = "쓰기까지 여는가. 전 직원에게는 읽기만 열 수 있다") @NotNull Boolean writes) {
    }
}
