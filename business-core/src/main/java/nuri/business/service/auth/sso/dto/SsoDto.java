package nuri.business.service.auth.sso.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import nuri.business.service.auth.dto.LoginRequest;
import java.time.Instant;
import java.time.LocalDateTime;

/** 통합로그인(ADR-0086)의 요청과 응답. */
public final class SsoDto {

    private SsoDto() {
    }

    @Schema(description = "통합로그인을 시작한 결과. BFF 가 ticket 을 HttpOnly 쿠키에 넣고 브라우저에는 주소만 준다")
    public record SsoStart(
            @Schema(description = "브라우저를 보낼 인증 서버의 주소", requiredMode = Schema.RequiredMode.REQUIRED) String authorizationUrl,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String ticket,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) Instant expiresAt) {
    }

    public record SsoComplete(
            @NotBlank @Size(max = 512) @Schema(description = "BFF 가 쿠키에서 옮긴 표", requiredMode = Schema.RequiredMode.REQUIRED) String ticket,
            @NotBlank @Size(max = 2048) @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String code,
            @NotBlank @Size(max = 200) @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String state) {
    }

    @Schema(description = "잇거나 끊기 전의 본인 확인")
    public record SsoConfirm(
            @NotBlank @Size(max = LoginRequest.MAX_PASSWORD_LENGTH) @Schema(requiredMode = Schema.RequiredMode.REQUIRED) String password,
            @Size(max = 6) @Schema(description = "2단계 인증을 쓰면 인증앱 코드", nullable = true, types = {"string", "null"}) String code) {
    }

    public record SsoLink(
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) boolean linked,
            @Schema(nullable = true, types = {"string", "null"}, format = "date-time") LocalDateTime linkedAt,
            @Schema(description = "잇거나 끊을 때 인증앱 코드도 필요한가", requiredMode = Schema.RequiredMode.REQUIRED) boolean codeRequired) {
    }
}
