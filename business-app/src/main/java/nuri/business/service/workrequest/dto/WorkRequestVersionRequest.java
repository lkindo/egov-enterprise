package nuri.business.service.workrequest.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;

@Schema(description = "업무 요청 취소 요청")
public record WorkRequestVersionRequest(@Schema(description = "화면이 읽은 버전") @NotNull @Min(0) Integer version) {
}
