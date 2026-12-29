package nuri.business.service.informalsanction.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 입력 양식의 값 하나. 형식과 필수 여부는 양식의 정의로 서비스가 본다. */
@Schema(description = "입력 양식의 값")
public record ApprovalFormValueRequest(
        @Schema(description = "양식 정의의 항목 키", maxLength = 30) @NotBlank @Size(max = 30) String key,
        @Schema(description = "값. 날짜는 yyyyMMdd, 숫자는 소수점 표기, 선택은 선택지의 value 이고, 표는 줄의 목록(열 키와 칸의 짝)을 담은 "
                + "JSON 글입니다. 비우면 적지 않은 것과 같습니다. 표가 아닌 항목은 1000자까지입니다",
                maxLength = 4000) @Size(max = 4000) String value) {
}
