package nuri.business.service.survey.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotNull;
import java.util.List;

@Schema(description = "온라인 설문 등록 입력")
public class OnlinePollCreateRequest extends OnlinePollManageRequest {
    @Override
    @NotNull(message = "선택 항목을 입력해 주세요.")
    public List<OnlinePollArticleDto> getPollArticles() {
        return super.getPollArticles();
    }
}
