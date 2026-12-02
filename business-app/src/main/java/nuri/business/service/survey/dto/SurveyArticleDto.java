package nuri.business.service.survey.dto;

import jakarta.validation.constraints.*;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import java.time.LocalDateTime;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@Schema(description = "설문항목 DTO (표준화)")
public class SurveyArticleDto {

    @Schema(description = "설문 항목 일련번호")
    private Long srvyArtclSn;

    @Schema(description = "설문 문항 일련번호")
    private Long srvyQstnSn;

    @Schema(description = "설문 일련번호")
    private Long srvySn;

    @Schema(description = "항목 순번")
    private Long artclSn;

    @Schema(description = "항목 내용")
    @Size(max = 4000)
    private String artclCn;

    @Schema(description = "기타 답변 여부")
    @Size(max = 1)
    private String etcAnsYn;

    @Schema(description = "설문 템플릿 일련번호")
    private Long srvyTmpltSn;

    @Schema(description = "등록자 ID")
    private String frstRgtrId;

    @Schema(description = "등록 일시")
    private LocalDateTime crtDt;

    /** 선택 항목을 등록·수정할 때 화면이 읽은 설문 버전. 하위 항목 편집이 서로 덮어쓰지 않게 설문 머리 버전으로 대조한다. */
    @Schema(description = "설문의 낙관적 잠금 버전(설문 조회의 version). 선택 항목을 등록·수정할 때 필수다 — 다르면 409, 저장하면 1 오른다. "
            + "조회 응답에서는 비어 있다.", nullable = true)
    @Min(0)
    private Integer srvyVersion;
}
