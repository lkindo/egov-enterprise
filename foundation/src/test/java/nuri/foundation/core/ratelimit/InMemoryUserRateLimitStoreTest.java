package nuri.foundation.core.ratelimit;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("UserRateLimitStore SPI 및 InMemoryUserRateLimitStore 단위 테스트")
class InMemoryUserRateLimitStoreTest {

    @Test
    @DisplayName("공유 저장소는 mail/sms 네임스페이스를 격리하고 단조 시계 만료 및 idempotent 예약 반환을 보장한다")
    void isolatesNamespacesEnforcesWindowAndReleasesReservations() {
        AtomicLong now = new AtomicLong(1_000_000_000L);
        long window = Duration.ofHours(1).toNanos();
        InMemoryUserRateLimitStore store = new InMemoryUserRateLimitStore(now::get, 10);

        assertThat(store.canConsume("mail", "absent", 0, 2, window)).isTrue();
        assertThat(store.canConsume("mail", "absent", 3, 2, window)).isFalse();
        assertThat(store.canConsume("mail", "absent", 2, 2, window)).isTrue();

        UserRateLimitStore.ReserveResult noop = store.tryReserve("mail", "actor1", 0, 2, window);
        assertThat(noop.isReserved()).isTrue();
        noop.reservation().release();

        UserRateLimitStore.ReserveResult oversized = store.tryReserve("mail", "actor1", 3, 2, window);
        assertThat(oversized.isReserved()).isFalse();
        assertThat(oversized.rejectReason()).isEqualTo(UserRateLimitStore.RejectReason.OVERSIZED_BATCH);

        UserRateLimitStore.ReserveResult mailFirst = store.tryReserve("mail", "actor1", 2, 2, window);
        assertThat(mailFirst.isReserved()).isTrue();
        assertThat(store.canConsume("mail", "actor1", 1, 2, window)).isFalse();
        assertThat(store.canConsume("sms", "actor1", 2, 2, window)).isTrue();
        assertThat(store.tryReserve("sms", "actor1", 2, 2, window).isReserved()).isTrue();

        // 예약 반환 및 중복 release 호출은 안전해야 한다.
        mailFirst.reservation().release();
        mailFirst.reservation().release();
        assertThat(store.canConsume("mail", "actor1", 2, 2, window)).isTrue();

        // 한도 초과 후 창 경과 전에는 거부되고 경과 후에는 canConsume·tryReserve 모두 다시 허용된다.
        assertThat(store.tryReserve("mail", "actor1", 2, 2, window).isReserved()).isTrue();
        assertThat(store.tryReserve("mail", "actor1", 1, 2, window).rejectReason())
                .isEqualTo(UserRateLimitStore.RejectReason.LIMIT_EXCEEDED);
        now.addAndGet(window);
        assertThat(store.canConsume("mail", "actor1", 2, 2, window)).isTrue();
        assertThat(store.tryReserve("mail", "actor1", 2, 2, window).isReserved()).isTrue();
    }

    @Test
    @DisplayName("창은 예약 시각에서 흐른 시간으로 만료하며, 예약 시도만으로도 만료된 몫을 비운다")
    void expiresByElapsedTimeSinceReservationAndTryReserveEvictsOnItsOwn() {
        long window = Duration.ofSeconds(10).toNanos();
        AtomicLong now = new AtomicLong(10 * window);
        InMemoryUserRateLimitStore store = new InMemoryUserRateLimitStore(now::get, 10);

        assertThat(store.tryReserve("mail", "actor", 1, 1, window).isReserved()).isTrue();
        now.addAndGet(window - 1);
        assertThat(store.canConsume("mail", "actor", 1, 1, window)).as("창이 끝나기 1ns 전").isFalse();

        now.addAndGet(1);
        assertThat(store.tryReserve("mail", "actor", 1, 1, window).isReserved())
                .as("소비 가능 조회 없이 예약만 해도 만료된 몫을 비운다").isTrue();
    }

    @Test
    @DisplayName("버킷 상한 포화 시 미만료 버킷은 조기 축출하지 않고 CAPACITY_EXHAUSTED 로 거부하며 잘못된 상한은 거부한다")
    void rejectsNewActorsWhenCapacityExhaustedAndValidatesMaxBuckets() {
        assertThatThrownBy(() -> new InMemoryUserRateLimitStore(System::nanoTime, 0))
                .isInstanceOf(IllegalStateException.class);

        AtomicLong now = new AtomicLong(100L);
        long window = Duration.ofHours(1).toNanos();
        InMemoryUserRateLimitStore store = new InMemoryUserRateLimitStore(now::get, 2);

        assertThat(store.tryReserve("sms", "u1", 1, 5, window).isReserved()).isTrue();
        assertThat(store.tryReserve("sms", "u2", 1, 5, window).isReserved()).isTrue();
        assertThat(store.tryReserve("sms", "u3", 1, 5, window).rejectReason())
                .isEqualTo(UserRateLimitStore.RejectReason.CAPACITY_EXHAUSTED);

        // u1 만료 후 재정리로 회수되고, 이후 신규 주체 u3 및 재진입 u1 모두 정상 동작한다.
        now.addAndGet(window);
        assertThat(store.tryReserve("sms", "u3", 1, 5, window).isReserved()).isTrue();
        assertThat(store.tryReserve("sms", "u1", 1, 5, window).isReserved()).isTrue();
    }

    @Test
    @DisplayName("한 네임스페이스가 포화돼도 다른 네임스페이스의 용량과 서로 다른 창 길이 만료를 간섭하지 않는다")
    void isolatesNamespaceCapacitiesAndWindowLengths() {
        AtomicLong now = new AtomicLong(1_000L);
        long mailWindow = Duration.ofHours(1).toNanos();
        long shortWindow = Duration.ofSeconds(10).toNanos();
        InMemoryUserRateLimitStore store = new InMemoryUserRateLimitStore(now::get, 1);

        assertThat(store.tryReserve("mail", "m1", 1, 1, mailWindow).isReserved()).isTrue();
        assertThat(store.tryReserve("mail", "m2", 1, 1, mailWindow).rejectReason())
                .isEqualTo(UserRateLimitStore.RejectReason.CAPACITY_EXHAUSTED);

        // sms 는 mail 용량 포화와 무관하게 독립 1개 버킷을 사용할 수 있다.
        assertThat(store.tryReserve("sms", "s1", 1, 1, shortWindow).isReserved()).isTrue();

        // 짧은 창만 지난 뒤 sms 버킷이 정리돼도 mail 의 1시간 창은 만료되지 않는다.
        now.addAndGet(shortWindow);
        assertThat(store.tryReserve("sms", "s2", 1, 1, shortWindow).isReserved()).isTrue();
        assertThat(store.canConsume("mail", "m1", 1, 1, mailWindow)).isFalse();
    }
}
