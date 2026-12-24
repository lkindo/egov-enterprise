package nuri.business.service.notification.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

@Schema(description = "알림 분류 하나와 그 안의 종류별 수신 설정")
public record NotificationSettingGroupDto(
        @Schema(description = "분류 식별자(목록 조회의 category 조건)", requiredMode = Schema.RequiredMode.REQUIRED) String category,
        @Schema(description = "분류 이름", requiredMode = Schema.RequiredMode.REQUIRED) String categoryNm,
        @Schema(description = "종류별 설정", requiredMode = Schema.RequiredMode.REQUIRED) List<NotificationSettingItemDto> items) {
}
