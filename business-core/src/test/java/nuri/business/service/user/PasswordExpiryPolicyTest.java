package nuri.business.service.user;

import nuri.business.domain.user.entity.User;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneId;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** 비밀번호 사용 기간 — 로그인 정책의 선택 항목. 기본은 꺼져 있어 지금 동작을 바꾸지 않는다. */
@DisplayName("PasswordExpiryPolicy — 비밀번호 사용 기간")
class PasswordExpiryPolicyTest {

    private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");
    /** 시험의 고정 기준 시각(한국 시각 2026-12-07 10:00). */
    private static final LocalDateTime NOW = LocalDateTime.of(2026, 12, 7, 10, 0);
    private static final Clock CLOCK = Clock.fixed(NOW.atZone(SEOUL).toInstant(), SEOUL);

    private static User user(LocalDateTime changedAt, String signupYmd) {
        return User.builder().userId("u1").esntlId("E1").userNm("사용자").pswd("hash")
                .chgPswdLastDt(changedAt).sbscrbYmd(signupYmd).build();
    }

    @Test
    @DisplayName("꺼져 있으면 바꾼 시각을 몰라도 지나지 않은 것으로 보고, 임시 비밀번호만 변경을 요구한다")
    void disabledNeverExpires() {
        PasswordExpiryPolicy off = new PasswordExpiryPolicy(0, CLOCK);
        User ancient = user(NOW.minusYears(5), null);
        User unknown = user(null, null);

        assertThat(off.isExpired(ancient)).isFalse();
        assertThat(off.isExpired(unknown)).isFalse();
        assertThat(off.changeRequired(ancient)).isFalse();
        assertThat(PasswordExpiryPolicy.DISABLED.isExpired(unknown)).isFalse();

        ancient.issueTemporaryPassword("temp-hash");
        assertThat(off.changeRequired(ancient)).isTrue();
    }

    @Test
    @DisplayName("음수 일수는 설정 오류로 기동을 멈춘다")
    void rejectsNegativeDays() {
        assertThatThrownBy(() -> new PasswordExpiryPolicy(-1, CLOCK))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("password-expiry-days");
    }

    @Test
    @DisplayName("마지막으로 바꾼 뒤 정한 일수가 되는 순간부터 지난 것이다")
    void expiresExactlyAtTheBoundary() {
        PasswordExpiryPolicy ninety = new PasswordExpiryPolicy(90, CLOCK);

        assertThat(ninety.isExpired(user(NOW.minusDays(90).plusSeconds(1), "20200101"))).isFalse();
        assertThat(ninety.isExpired(user(NOW.minusDays(90), "20200101"))).isTrue();
        assertThat(ninety.changeRequired(user(NOW.minusDays(91), null))).isTrue();
        assertThat(ninety.changeRequired(user(NOW.minusDays(10), null))).isFalse();
    }

    @Test
    @DisplayName("바꾼 시각이 없으면 가입일 0시부터 세고, 둘 다 없거나 가입일을 읽을 수 없으면 지난 것으로 본다")
    void fallsBackToSignupDateThenTreatsUnknownAsExpired() {
        PasswordExpiryPolicy ninety = new PasswordExpiryPolicy(90, CLOCK);

        // 가입일 0시 + 90일 = 2026-12-07 00:00 → 지금(10:00)은 지났다. 하루 뒤 가입이면 아직이다.
        assertThat(ninety.isExpired(user(null, "20260908"))).isTrue();
        assertThat(ninety.isExpired(user(null, "20260909"))).isFalse();
        assertThat(ninety.isExpired(user(null, " 20260909 "))).isFalse();
        assertThat(ninety.isExpired(user(null, null))).isTrue();
        assertThat(ninety.isExpired(user(null, " "))).isTrue();
        assertThat(ninety.isExpired(user(null, "2026-09-"))).isTrue();
    }
}
