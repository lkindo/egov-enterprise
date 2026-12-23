package nuri.business.service.schedule.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.DayOfWeek;
import java.util.List;
import nuri.business.domain.schedule.ScheduleRepeat;
import nuri.foundation.core.validation.Ymd;

/** 등록할 때 정하는 반복 규칙. 날짜를 세는 데만 쓰고 저장하지 않는다. */
public record ScheduleRepeatDto(
        @NotBlank
        @Pattern(regexp = ScheduleRepeat.UNIT_PATTERN, message = "반복 단위는 DAY, WEEK, MONTH 중 하나를 입력해 주세요.")
        @Schema(description = "되풀이하는 단위", requiredMode = Schema.RequiredMode.REQUIRED, allowableValues = {"DAY", "WEEK", "MONTH"})
        String unit,
        @NotNull
        @Min(1)
        @Max(ScheduleRepeat.MAX_EVERY)
        @Schema(description = "몇 일·몇 주·몇 개월마다인가", requiredMode = Schema.RequiredMode.REQUIRED)
        Integer every,
        @Size(max = 7)
        @Schema(description = "매주일 때 되풀이하는 요일. 시작일의 요일이 들어 있어야 한다")
        List<@NotNull DayOfWeek> days,
        @NotBlank
        @Size(max = 8)
        @Pattern(regexp = Ymd.OPTIONAL_PATTERN, message = "날짜는 유효한 yyyyMMdd 형식이어야 합니다.")
        @Schema(description = "마지막 날(yyyyMMdd). 시작일부터 1년 안이다", requiredMode = Schema.RequiredMode.REQUIRED)
        String lastYmd) {
}
