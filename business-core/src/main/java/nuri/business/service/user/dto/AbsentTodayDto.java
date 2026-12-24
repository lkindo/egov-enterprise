package nuri.business.service.user.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

/** 결재로 확정된 부재 기간이 오늘을 포함하는 사용자. 기간의 날짜와 까닭은 싣지 않는다. */
@Schema(description = "오늘 부재 기간인 사용자")
public record AbsentTodayDto(
        @Schema(description = "서버가 판정한 날(yyyyMMdd, 한국 날짜). 부재 기간을 끝낼 때 seenYmd 로 그대로 보냅니다.",
                requiredMode = Schema.RequiredMode.REQUIRED) String ymd,
        @Schema(description = "부재 기간인 사용자 식별자(esntlId)", requiredMode = Schema.RequiredMode.REQUIRED) List<String> userIds) {
}
