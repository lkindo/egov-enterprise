package nuri.business.service.survey.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import nuri.foundation.core.validation.Ymd;
import nuri.foundation.core.validation.YmdRange;
import io.swagger.v3.oas.annotations.media.Schema;

/**
 * Writes require calendar dates. Keep the legacy read DTO readable so existing
 * truncated dates can be inspected and corrected without fabricating a day.
 */
@Schema(description = "온라인 설문 등록·수정 입력")
@YmdRange(start = "pollBgngYmd", end = "pollEndYmd")
public class OnlinePollManageRequest extends OnlinePollManageDto {
    // 수정에서 목록을 생략하면 기존 항목을 유지한다. 교체할 때는 투표 가능한 목록이어야 한다.
    @Override
    @Size(min = 2, message = "선택 항목을 두 개 이상 입력해 주세요.")
    public List<OnlinePollArticleDto> getPollArticles() {
        return super.getPollArticles();
    }

    @Override
    @NotBlank
    @Size(min = 8, max = 8)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
    public String getPollBgngYmd() {
        return super.getPollBgngYmd();
    }

    @Override
    @NotBlank
    @Size(min = 8, max = 8)
    @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
    public String getPollEndYmd() {
        return super.getPollEndYmd();
    }
}
