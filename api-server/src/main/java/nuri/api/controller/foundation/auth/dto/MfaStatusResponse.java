package nuri.api.controller.foundation.auth.dto;

/** siteEnabled 가 거짓이면 관리자가 사이트 전체 2단계 인증을 꺼 둔 것이다 — 등록·해제·복구 코드 재발급을 받지 않는다. */
public record MfaStatusResponse(boolean enabled, boolean required, boolean available, long recoveryCodesRemaining,
        boolean siteEnabled) {}
