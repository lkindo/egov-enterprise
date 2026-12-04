package nuri.api.controller.foundation.auth.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/** 끄는 요청({@code enabled=false})은 인증앱 코드를 함께 보낸다 — 없으면 서비스가 거부한다. 켜는 요청은 비밀번호만 본다. */
public record MfaSitePolicyRequest(@NotNull Boolean enabled, @NotBlank @Size(max = 256) String password,
        @Pattern(regexp = "[0-9]{6}") String code) {
    @Override public String toString() { return "MfaSitePolicyRequest[redacted]"; }
}
