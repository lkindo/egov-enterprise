package nuri.business.service.notification.dto;

import io.swagger.v3.oas.annotations.media.Schema;

@Schema(description = "알림 한 종류의 수신 설정")
public record NotificationSettingItemDto(
        @Schema(description = "알림 종류 코드", requiredMode = Schema.RequiredMode.REQUIRED) String notiSeCd,
        @Schema(description = "알림 종류 이름", requiredMode = Schema.RequiredMode.REQUIRED) String notiSeNm,
        @Schema(description = "어떤 때에 오는 알림인지", requiredMode = Schema.RequiredMode.REQUIRED) String description,
        @Schema(description = "끌 수 있는 종류인가", requiredMode = Schema.RequiredMode.REQUIRED) boolean declinable,
        @Schema(description = "지금 받고 있는가", requiredMode = Schema.RequiredMode.REQUIRED) boolean received) {
}
