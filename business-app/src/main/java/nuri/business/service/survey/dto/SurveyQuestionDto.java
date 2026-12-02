package nuri.business.service.survey.dto;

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
@Schema(description = "설문문항 DTO (표준화)")
public class SurveyQuestionDto {

    @Schema(description = "설문 문항 일련번호")
    private Long srvyQstnSn;

    @Schema(description = "설문 일련번호")
    private Long srvySn;

    @Schema(description = "질문 순번")
    private Long qstnSn;

    @Schema(description = "질문 유형 코드")
    @Size(max = 12)
    private String qstnTypeCd;

    @Schema(description = "질문 내용")
    @Size(max = 4000)
    private String qstnCn;

    @Schema(description = "최대 선택 수")
    private Integer maxChcCnt;

    @Schema(description = "설문 템플릿 일련번호")
    private Long srvyTmpltSn;

    @Schema(description = "등록자 ID")
    private String frstRgtrId;

    @Schema(description = "등록 일시")
    private LocalDateTime crtDt;

    @Schema(description = "설문 항목 목록")
    private List<SurveyArticleDto> items;

    /**
     * 설문 머리 버전. 문항 목록 조회는 이 문항을 읽기 전에 읽은 설문 버전을 싣고, 등록·수정 요청은 그 값을 돌려보낸다 — 내용과 같은
     * 응답에서 온 버전이라야 낡은 내용에 새 버전을 붙여 앞선 저장을 덮는 일이 없다. 하위 항목에는 버전이 없어 설문 머리로 대조한다.
     */
    @Schema(description = "설문의 낙관적 잠금 버전. 문항 목록 조회가 내용과 함께 싣고, 문항을 등록·수정할 때 그대로 돌려보낸다 — "
            + "다르면 409, 저장하면 1 오른다.", requiredMode = Schema.RequiredMode.REQUIRED)
    @NotNull
    @Min(0)
    private Integer srvyVersion;
}
