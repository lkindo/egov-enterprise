package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;

@Schema(description = "요청 창구 등록·수정 요청")
public record RequestDeskRequest(
        @Schema(description = "요청창구명. 창구끼리 겹치지 않는다") @NotBlank(message = "창구 이름을 입력해 주세요.")
        @Size(max = 100, message = "창구 이름은 100자까지 입력할 수 있습니다.") String dmndCnterNm,
        @Schema(description = "요청하는 사람에게 보이는 안내글") @Size(max = 4000, message = "안내글은 4,000자까지 입력할 수 있습니다.") String dmndCnterExpln,
        @Schema(description = "담당자의 내부 번호. 저장하는 본인을 새로 넣지 못한다") @NotNull(message = "담당자를 선택해 주세요.")
        @Size(min = 1, max = 20, message = "담당자는 1명부터 20명까지 정할 수 있습니다.")
        List<@NotBlank(message = "담당자를 다시 선택해 주세요.") @Size(max = 20) String> handlerIds,
        @Schema(description = "사용여부", allowableValues = {"Y", "N"})
        @NotNull(message = "사용 여부를 선택해 주세요.") @Pattern(regexp = "^(?:Y|N)$") String useYn,
        @Schema(description = "화면이 읽은 버전. 수정할 때 필수") @Min(0) Integer version) {
}
