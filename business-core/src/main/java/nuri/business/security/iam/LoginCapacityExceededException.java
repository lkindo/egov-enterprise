package nuri.business.security.iam;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/**
 * 로그인 해시 작업의 동시 상한을 넘었다. 인증 실패가 아니라 처리 용량 부족이므로 429 로 끝나고, 로그인 실패 횟수·잠금·로그인
 * 실패 기록에 세지 않는다 — 세면 여러 IP 에서 몰아 보낸 요청이 정상 사용자의 실패 횟수를 올린다.
 */
public final class LoginCapacityExceededException extends BusinessException {

    private static final long serialVersionUID = 1L;

    public LoginCapacityExceededException() {
        super(CommonErrorCode.TOO_MANY_REQUESTS, "로그인 요청이 많습니다. 잠시 후 다시 시도해 주세요.");
    }
}
