package nuri.business.service.code.dto;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.constraints.*;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

@Getter
@Setter
@Builder
@NoArgsConstructor(onConstructor_ = @JsonCreator)
// ConstructorProperties must not turn read-only audit fields into JSON creator inputs.
@AllArgsConstructor(onConstructor_ = @JsonCreator(mode = JsonCreator.Mode.DISABLED))
@Schema(description = "공통 상세 코드 정보 DTO")
public class CmmnDetailCodeDto {

    @Schema(description = "코드 ID")
    @Size(max = 20)
    private String cdId;

    @Schema(description = "코드 ID명")
    @Size(max = 100)
    private String cdIdNm;

    @Schema(description = "상세코드")
    @Size(max = 12)
    private String dtlCd;

    @Schema(description = "상세코드명")
    @Size(max = 100)
    private String dtlCdNm;

    @Schema(description = "상세코드설명")
    @Size(max = 4000)
    private String dtlCdExpln;

    @Schema(description = "사용여부", allowableValues = {"Y", "N"})
    @Size(max = 1)
    @NotBlank
    @Pattern(regexp = "^(?:Y|N)$")
    private String useYn;

    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "최초등록자 ID", accessMode = Schema.AccessMode.READ_ONLY)
    private String frstRgtrId;

    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(description = "최종수정자 ID", accessMode = Schema.AccessMode.READ_ONLY)
    private String lastMdfrId;

    @Schema(description = "낙관적 잠금 버전(V2_133). 조회한 값을 수정 요청에 그대로 돌려보내며 수정할 때 필수다 — 다르면 409. 등록에서는 무시한다.")
    @Min(0)
    private Integer version;

}

