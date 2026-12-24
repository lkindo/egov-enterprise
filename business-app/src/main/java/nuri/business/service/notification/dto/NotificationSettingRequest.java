package nuri.business.service.notification.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

/** 종류를 주소가 아니라 본문으로 받는다. 주소는 웹 접속 기록에 사용자와 함께 남아 누가 무엇을 껐는지 드러난다. */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Schema(description = "알림 수신 설정 변경 요청")
public class NotificationSettingRequest {

    @NotBlank
    @Size(max = 12)
    @Schema(description = "알림 종류 코드")
    private String notiSeCd;

    @NotNull
    @Schema(description = "받을지 여부")
    private Boolean received;
}
