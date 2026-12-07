package nuri.business.service.user;

import nuri.business.domain.user.entity.User;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Objects;

/**
 * 비밀번호 사용 기간 — 로그인 정책의 선택 항목({@code nuri.security.login.password-expiry-days}). 0 이면 끄며 기본값이다.
 *
 * <p>켜면 마지막으로 바꾼 뒤 그 일수가 지난 비밀번호는 관리자가 초기화한 임시 비밀번호처럼, 바꾸기 전까지 비밀번호 변경 밖의 기능을
 * 쓸 수 없다(PasswordChangeRequiredGuard). 바꾼 시각이 없으면 가입일부터 센다. 둘 다 없으면 사용 기간을 알 수 없어 지난 것으로
 * 본다 — 켜는 쪽이 기대하는 것은 오래된 비밀번호를 남기지 않는 것이다.
 */
@Component
public class PasswordExpiryPolicy {

    /** 꺼진 정책. 스프링 밖에서 만든 서비스(단위 시험)의 기본값이다. */
    public static final PasswordExpiryPolicy DISABLED = new PasswordExpiryPolicy(0, ServiceTime.clock());

    private final int expiryDays;
    private final Clock clock;

    @Autowired
    public PasswordExpiryPolicy(@Value("${nuri.security.login.password-expiry-days:0}") int expiryDays) {
        this(expiryDays, ServiceTime.clock());
    }

    PasswordExpiryPolicy(int expiryDays, Clock clock) {
        if (expiryDays < 0) {
            throw new IllegalStateException(
                    "nuri.security.login.password-expiry-days 는 0(끔) 이상이어야 합니다: " + expiryDays);
        }
        this.expiryDays = expiryDays;
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    /** 사용 기간이 지났는가. 임시 비밀번호인지는 보지 않는다 — 그것은 {@link #changeRequired} 가 함께 본다. */
    public boolean isExpired(User user) {
        if (expiryDays == 0) {
            return false;
        }
        LocalDateTime start = user.getChgPswdLastDt() != null ? user.getChgPswdLastDt() : signupStart(user.getSbscrbYmd());
        return start == null || !LocalDateTime.now(clock).isBefore(start.plusDays(expiryDays));
    }

    /** 비밀번호를 바꾸기 전까지 다른 기능을 막아야 하는가 — 임시 비밀번호이거나 사용 기간이 지났다. */
    public boolean changeRequired(User user) {
        return user.isTemporaryPassword() || isExpired(user);
    }

    private static LocalDateTime signupStart(String signupYmd) {
        if (signupYmd == null || signupYmd.isBlank()) {
            return null;
        }
        try {
            return LocalDate.parse(signupYmd.trim(), DateTimeFormatter.BASIC_ISO_DATE).atStartOfDay();
        } catch (DateTimeParseException malformed) {
            return null;
        }
    }
}
