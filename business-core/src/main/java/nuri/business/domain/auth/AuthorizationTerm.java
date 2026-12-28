package nuri.business.domain.auth;

import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import nuri.foundation.core.util.ServiceTime;

/**
 * 권한 배정의 종료일을 견주는 기준일. 배정({@code tb_authrt_user_map})을 읽는 조회는 모두 이 날로 끝난 배정을 뺀다(ADR-0083).
 *
 * <p>한국 날짜를 서버가 정해 넘긴다. DB 의 오늘은 UTC 로 도는 DB 에서 아홉 시간 늦다.
 */
public final class AuthorizationTerm {

    private AuthorizationTerm() {
    }

    /** 오늘(yyyyMMdd). 종료일이 이 값보다 앞서면 끝난 배정이다. */
    public static String today() {
        return today(ServiceTime.clock());
    }

    static String today(Clock clock) {
        return LocalDate.ofInstant(clock.instant(), ServiceTime.ZONE).format(DateTimeFormatter.BASIC_ISO_DATE);
    }
}
