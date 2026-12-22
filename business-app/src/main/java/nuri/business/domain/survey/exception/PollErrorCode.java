package nuri.business.domain.survey.exception;

import lombok.Getter;
import lombok.RequiredArgsConstructor;
import nuri.foundation.core.exception.ErrorCode;
import org.springframework.http.HttpStatus;

/** 온라인 투표 전용 오류 코드. */
@Getter
@RequiredArgsConstructor
public enum PollErrorCode implements ErrorCode {

    /** 화면이 이 코드로 결과 보기로 바꾼다. 409 는 화면이 '투표가 바뀌었다'(버전 충돌)로 읽으므로 400 이다. */
    ALREADY_VOTED(HttpStatus.BAD_REQUEST, "PL001", "Already Voted");

    private final HttpStatus status;
    private final String code;
    private final String message;
}
