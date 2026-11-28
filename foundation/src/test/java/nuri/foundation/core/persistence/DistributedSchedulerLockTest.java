package nuri.foundation.core.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.zaxxer.hikari.HikariDataSource;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import javax.sql.DataSource;
import nuri.foundation.core.persistence.VendorSqlDialect.SessionLockAttempt;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@DisplayName("DistributedSchedulerLock 단위 테스트")
class DistributedSchedulerLockTest {

    @SuppressWarnings("unchecked")
    private static ObjectProvider<MeterRegistry> provider(MeterRegistry registry) {
        ObjectProvider<MeterRegistry> provider = mock(ObjectProvider.class);
        when(provider.getIfAvailable()).thenReturn(registry);
        return provider;
    }

    @Test
    @DisplayName("유효하지 않은 락 이름·null 인자를 즉시 거부하고 스케줄러 락 키가 서로 충돌하지 않는다")
    void validatesInputsAndProducesDistinctLockKeys() {
        DistributedSchedulerLock lock = DistributedSchedulerLock.inJvmOnly();
        assertThatThrownBy(() -> lock.runExclusive(null, () -> { })).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> lock.runExclusive("   ", () -> { })).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> lock.runExclusive(" leading", () -> { })).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> lock.runExclusive("trailing ", () -> { })).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> lock.runExclusive("valid", (Runnable) null)).isInstanceOf(NullPointerException.class);
        assertThatThrownBy(() -> lock.runExclusive("valid", (java.util.function.Consumer<DistributedSchedulerLock.LockLease>) null))
                .isInstanceOf(NullPointerException.class);
        assertThatThrownBy(() -> lock.callExclusive("valid", () -> "ok", null)).isInstanceOf(NullPointerException.class);

        List<String> names = List.of(
                "log-retention",
                "durable-job-retention",
                "notification-retention",
                "sms-retention",
                "local-file-deletions-gc");
        Set<Integer> keys = new HashSet<>();
        for (String name : names) {
            int first = DistributedSchedulerLock.lockKey(name);
            int second = DistributedSchedulerLock.lockKey(name);
            assertThat(first).isEqualTo(second);
            assertThat(keys.add(first)).as("lockKey for %s should not collide", name).isTrue();
        }
    }

    @Test
    @DisplayName("같은 JVM 안에서 동일 락이 이미 실행 중이면 동시 재진입을 건너뛰고 완료 뒤 다시 실행할 수 있다")
    void rejectsConcurrentReentryWithinSameJvmAndAllowsSubsequentRun() throws Exception {
        DistributedSchedulerLock lock = DistributedSchedulerLock.inJvmOnly();
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger runs = new AtomicInteger();

        var executor = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> first = executor.submit(() -> lock.runExclusive("same-node-job", lease -> {
                assertThat(lease.isHeld()).isTrue();
                runs.incrementAndGet();
                entered.countDown();
                try {
                    assertThat(release.await(5, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }));
            assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();

            assertThat(lock.runExclusive("same-node-job", runs::incrementAndGet)).isFalse();
            assertThat(lock.callExclusive("same-node-job", () -> "executed", () -> "skipped")).isEqualTo("skipped");

            release.countDown();
            assertThat(first.get(5, TimeUnit.SECONDS)).isTrue();
            assertThat(runs.get()).isEqualTo(1);
            assertThat(lock.runExclusive("same-node-job", runs::incrementAndGet)).isTrue();
            assertThat(runs.get()).isEqualTo(2);
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test
    @DisplayName("DB 세션 잠금 획득 시 LockLease 확인과 작업 완료 후 같은 연결로 해제·반납하고 acquired 메트릭을 기록한다")
    void acquiresChecksLeaseReleasesAndRecordsMetricOnSuccess() throws SQLException {
        DataSource ds = mock(DataSource.class);
        Connection conn = mock(Connection.class);
        VendorSqlDialect dialect = mock(VendorSqlDialect.class);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        int key = DistributedSchedulerLock.lockKey("log-retention");

        when(ds.getConnection()).thenReturn(conn);
        when(dialect.tryLockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(SessionLockAttempt.ACQUIRED);
        when(dialect.isSessionLockHeld(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(true);
        when(dialect.unlockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(true);

        DistributedSchedulerLock lock = new DistributedSchedulerLock(ds, dialect, provider(registry));
        AtomicBoolean executed = new AtomicBoolean();
        boolean outcome = lock.runExclusive("log-retention", lease -> {
            assertThat(lease.isHeld()).isTrue();
            executed.set(true);
        });

        assertThat(outcome).isTrue();
        assertThat(executed).isTrue();
        InOrder order = inOrder(dialect, conn);
        order.verify(dialect).tryLockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key);
        order.verify(dialect).isSessionLockHeld(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key);
        order.verify(dialect).unlockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key);
        order.verify(conn).close();
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "log-retention", "outcome", "acquired").count()).isEqualTo(1.0);
    }

    @Test
    @DisplayName("다른 노드가 잠금을 보유 중이면 작업을 건너뛰고 fallback 값과 skipped 메트릭을 반환한다")
    void skipsWithoutRunningWhenDatabaseLockHeldByAnotherNode() throws SQLException {
        DataSource ds = mock(DataSource.class);
        Connection conn = mock(Connection.class);
        VendorSqlDialect dialect = mock(VendorSqlDialect.class);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        int key = DistributedSchedulerLock.lockKey("sms-retention");

        when(ds.getConnection()).thenReturn(conn);
        when(dialect.tryLockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(SessionLockAttempt.BUSY);

        DistributedSchedulerLock lock = new DistributedSchedulerLock(ds, dialect, provider(registry));
        AtomicBoolean executed = new AtomicBoolean();
        String result = lock.callExclusive("sms-retention", () -> {
            executed.set(true);
            return "ran";
        }, () -> "skipped");

        assertThat(result).isEqualTo("skipped");
        assertThat(executed).isFalse();
        verify(dialect, never()).unlockSession(any(), anyInt(), anyInt());
        verify(conn).close();
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "sms-retention", "outcome", "skipped").count()).isEqualTo(1.0);
    }

    @Test
    @DisplayName("H2 테스트 환경 폴백에서는 작업 전에 커넥션을 먼저 반납하고 작업을 실행하며, 미지원 벤더는 fail-closed 로 건너뛴다")
    void handlesH2FallbackAndFailsClosedOnUnsupportedVendor() throws SQLException {
        DataSource h2Ds = mock(DataSource.class);
        Connection h2Conn = mock(Connection.class);
        VendorSqlDialect h2Dialect = mock(VendorSqlDialect.class);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        when(h2Ds.getConnection()).thenReturn(h2Conn);
        when(h2Dialect.tryLockSession(eq(h2Conn), eq(DistributedSchedulerLock.SCHEDULER_NAMESPACE), anyInt()))
                .thenReturn(SessionLockAttempt.LOCAL_TEST_FALLBACK);

        // 명시적 테스트 opt-in 이 꺼진 기본 생성자에서는 임베디드 H2 폴백도 fail-closed 로 건너뛴다.
        DistributedSchedulerLock closedByDefault = new DistributedSchedulerLock(h2Ds, h2Dialect, provider(registry));
        AtomicBoolean ranClosed = new AtomicBoolean();
        assertThat(closedByDefault.runExclusive("notification-retention", () -> ranClosed.set(true))).isFalse();
        assertThat(ranClosed).isFalse();
        verify(h2Conn, times(1)).close();
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "notification-retention", "outcome", "unsupported").count()).isEqualTo(1.0);

        DistributedSchedulerLock h2Lock = new DistributedSchedulerLock(h2Ds, h2Dialect, provider(registry), true);
        AtomicBoolean ranH2 = new AtomicBoolean();
        SimpleTransactionStatus status = new SimpleTransactionStatus();
        assertThat(h2Lock.runExclusive("notification-retention", lease -> {
            assertThat(lease.isHeld()).isTrue();
            assertThat(lease.acquireTransactionBarrier(status)).isTrue();
            ranH2.set(true);
        })).isTrue();

        assertThat(ranH2).isTrue();
        assertThat(status.isRollbackOnly()).isFalse();
        verify(h2Conn, times(2)).close();
        verify(h2Dialect, never()).lockForTransaction(any(), anyInt(), anyInt());
        verify(h2Dialect, never()).unlockSession(any(), anyInt(), anyInt());
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "notification-retention", "outcome", "acquired").count()).isEqualTo(1.0);

        DataSource unsupportedDs = mock(DataSource.class);
        Connection unsupportedConn = mock(Connection.class);
        VendorSqlDialect unsupportedDialect = mock(VendorSqlDialect.class);
        when(unsupportedDs.getConnection()).thenReturn(unsupportedConn);
        when(unsupportedDialect.tryLockSession(eq(unsupportedConn), eq(DistributedSchedulerLock.SCHEDULER_NAMESPACE), anyInt()))
                .thenReturn(SessionLockAttempt.UNSUPPORTED);
        when(unsupportedDialect.databaseProductName()).thenReturn("Oracle");

        DistributedSchedulerLock unsupportedLock = new DistributedSchedulerLock(
                unsupportedDs, unsupportedDialect, provider(registry));
        AtomicBoolean ranUnsupported = new AtomicBoolean();
        assertThat(unsupportedLock.runExclusive("notification-retention", () -> ranUnsupported.set(true))).isFalse();
        assertThat(ranUnsupported).isFalse();
        verify(unsupportedConn).close();
        verify(unsupportedDialect, never()).unlockSession(any(), anyInt(), anyInt());
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "notification-retention", "outcome", "unsupported").count()).isEqualTo(2.0);
    }

    @Test
    @DisplayName("Hikari 풀 크기가 2 미만이면 즉시 fail-closed 로 건너뛰고, 크기 2 이상에서는 동시 잠금 연결 슬롯 상한으로 작업 연결 기아를 막는다")
    void enforcesPoolSlotBudgetToPreventConnectionStarvation() throws Exception {
        HikariDataSource poolOfOne = mock(HikariDataSource.class);
        when(poolOfOne.isWrapperFor(HikariDataSource.class)).thenReturn(true);
        when(poolOfOne.unwrap(HikariDataSource.class)).thenReturn(poolOfOne);
        when(poolOfOne.getMaximumPoolSize()).thenReturn(1);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        DistributedSchedulerLock tinyLock = new DistributedSchedulerLock(
                poolOfOne, mock(VendorSqlDialect.class), provider(registry));
        AtomicBoolean ranTiny = new AtomicBoolean();
        assertThat(tinyLock.runExclusive("log-retention", () -> ranTiny.set(true))).isFalse();
        assertThat(ranTiny).isFalse();
        verify(poolOfOne, never()).getConnection();
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "log-retention", "outcome", "failed").count()).isEqualTo(1.0);

        HikariDataSource poolOfTwo = mock(HikariDataSource.class);
        Connection conn = mock(Connection.class);
        VendorSqlDialect dialect = mock(VendorSqlDialect.class);
        when(poolOfTwo.isWrapperFor(HikariDataSource.class)).thenReturn(true);
        when(poolOfTwo.unwrap(HikariDataSource.class)).thenReturn(poolOfTwo);
        when(poolOfTwo.getMaximumPoolSize()).thenReturn(2);
        when(poolOfTwo.getConnection()).thenReturn(conn);
        when(dialect.tryLockSession(eq(conn), anyInt(), anyInt())).thenReturn(SessionLockAttempt.ACQUIRED);
        when(dialect.unlockSession(eq(conn), anyInt(), anyInt())).thenReturn(true);

        DistributedSchedulerLock twoPoolLock = new DistributedSchedulerLock(poolOfTwo, dialect, provider(registry));
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        var executor = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> first = executor.submit(() -> twoPoolLock.runExclusive("log-retention", () -> {
                entered.countDown();
                try {
                    assertThat(release.await(5, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }));
            assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();

            assertThat(twoPoolLock.runExclusive("sms-retention", () -> { })).isFalse();
            verify(poolOfTwo, times(1)).getConnection();

            release.countDown();
            assertThat(first.get(5, TimeUnit.SECONDS)).isTrue();
            assertThat(twoPoolLock.runExclusive("sms-retention", () -> { })).isTrue();
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test
    @DisplayName("DB 연결 또는 잠금 시도 예외 시 fail-closed 로 작업을 건너뛰고 잠금 시도 예외 시 연결을 폐기한다")
    void failsClosedWhenConnectionOrLockAttemptThrows() throws SQLException {
        DataSource brokenDs = mock(DataSource.class);
        VendorSqlDialect dialect = mock(VendorSqlDialect.class);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        when(brokenDs.getConnection()).thenThrow(new SQLException("pool exhausted"));

        DistributedSchedulerLock lock = new DistributedSchedulerLock(brokenDs, dialect, provider(registry));
        AtomicBoolean ran = new AtomicBoolean();
        assertThat(lock.runExclusive("log-retention", () -> ran.set(true))).isFalse();
        assertThat(ran).isFalse();
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "log-retention", "outcome", "failed").count()).isEqualTo(1.0);

        HikariDataSource hikari = mock(HikariDataSource.class);
        Connection badConn = mock(Connection.class);
        when(hikari.getConnection()).thenReturn(badConn);
        when(hikari.isWrapperFor(HikariDataSource.class)).thenReturn(true);
        when(hikari.unwrap(HikariDataSource.class)).thenReturn(hikari);
        when(hikari.getMaximumPoolSize()).thenReturn(20);
        when(dialect.tryLockSession(eq(badConn), anyInt(), anyInt())).thenThrow(new SQLException("broken socket"));

        DistributedSchedulerLock lock2 = new DistributedSchedulerLock(hikari, dialect, provider(registry));
        assertThat(lock2.runExclusive("log-retention", () -> ran.set(true))).isFalse();
        assertThat(ran).isFalse();
        verify(hikari).evictConnection(badConn);
        verify(badConn).close();
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "log-retention", "outcome", "failed").count()).isEqualTo(2.0);
    }

    @Test
    @DisplayName("작업 예외나 메트릭 기록 실패가 겹쳐도 연결 해제·폐기·반납과 원본 예외·인터럽트 상태가 유지된다")
    void cleansUpConnectionEvenWhenMeterRegistryAndActionThrow() throws SQLException {
        HikariDataSource hikari = mock(HikariDataSource.class);
        Connection conn = mock(Connection.class);
        VendorSqlDialect dialect = mock(VendorSqlDialect.class);
        MeterRegistry brokenMetrics = mock(MeterRegistry.class);
        when(brokenMetrics.counter(anyString(), any(String[].class)))
                .thenThrow(new IllegalStateException("metrics unavailable"));

        int key = DistributedSchedulerLock.lockKey("durable-job-retention");
        when(hikari.getConnection()).thenReturn(conn);
        when(hikari.isWrapperFor(HikariDataSource.class)).thenReturn(true);
        when(hikari.unwrap(HikariDataSource.class)).thenReturn(hikari);
        when(hikari.getMaximumPoolSize()).thenReturn(20);
        when(dialect.tryLockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(SessionLockAttempt.ACQUIRED);
        when(dialect.unlockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(false);

        DistributedSchedulerLock lock = new DistributedSchedulerLock(hikari, dialect, provider(brokenMetrics));
        try {
            assertThatThrownBy(() -> lock.runExclusive("durable-job-retention", () -> {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("boom");
            })).isInstanceOf(IllegalStateException.class).hasMessage("boom");

            assertThat(Thread.currentThread().isInterrupted()).isTrue();
        } finally {
            Thread.interrupted();
        }

        verify(dialect).unlockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key);
        verify(hikari).evictConnection(conn);
        verify(conn).close();
        assertThat(lock.runExclusive("durable-job-retention", () -> { })).isTrue();
    }

    @Test
    @DisplayName("세션 잠금 상실 시 LockLease 는 즉시 false 를 고정하고 연결을 폐기한다")
    void marksConnectionForEvictionWhenLeaseCheckDetectsLossOrError() throws SQLException {
        DataSource ds = mock(DataSource.class);
        Connection conn = mock(Connection.class);
        VendorSqlDialect dialect = mock(VendorSqlDialect.class);
        int key = DistributedSchedulerLock.lockKey("log-retention");

        when(ds.getConnection()).thenReturn(conn);
        when(dialect.tryLockSession(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(SessionLockAttempt.ACQUIRED);
        when(dialect.isSessionLockHeld(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenThrow(new SQLException("terminated"));

        DistributedSchedulerLock lock = new DistributedSchedulerLock(ds, dialect, null);
        assertThat(lock.runExclusive("log-retention", lease -> {
            assertThat(lease.isHeld()).isFalse();
            assertThat(lease.isHeld()).isFalse();
        })).isTrue();

        verify(dialect, times(1)).isSessionLockHeld(conn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key);
        verify(dialect, never()).unlockSession(any(), anyInt(), anyInt());
        verify(conn).abort(any());
        verify(conn).close();
    }

    @Test
    @DisplayName("acquireTransactionBarrier 는 활성 트랜잭션과 SCHW 배리어·세션 유지 검증을 강제하고 실패 시 롤백 전용으로 표시한다")
    void transactionBarrierEnforcesActiveTxChecksSessionAndRollsBackOnTimeoutOrLoss() throws SQLException {
        DataSource ds = mock(DataSource.class);
        Connection lockConn = mock(Connection.class);
        Connection workConn = mock(Connection.class);
        Statement workStmt = mock(Statement.class);
        VendorSqlDialect dialect = mock(VendorSqlDialect.class);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        int key = DistributedSchedulerLock.lockKey("sms-retention");

        when(ds.getConnection()).thenReturn(lockConn, workConn);
        when(workConn.createStatement()).thenReturn(workStmt);
        when(dialect.tryLockSession(lockConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(SessionLockAttempt.ACQUIRED);
        when(dialect.transactionLockWaitSql(Duration.ofSeconds(5))).thenReturn("SET LOCAL lock_timeout = '5000ms'");
        when(dialect.isSessionLockHeld(lockConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(true, true, false);
        when(dialect.unlockSession(lockConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(true);

        DistributedSchedulerLock lock = new DistributedSchedulerLock(ds, dialect, provider(registry));
        assertThat(lock.runExclusive("sms-retention", lease -> {
            SimpleTransactionStatus noTxStatus = new SimpleTransactionStatus();
            assertThatThrownBy(() -> lease.acquireTransactionBarrier(noTxStatus))
                    .isInstanceOf(IllegalStateException.class);

            TransactionSynchronizationManager.setActualTransactionActive(true);
            try {
                SimpleTransactionStatus okStatus = new SimpleTransactionStatus();
                assertThat(lease.acquireTransactionBarrier(okStatus)).isTrue();
                assertThat(okStatus.isRollbackOnly()).isFalse();

                // 배리어 획득은 첫 호출 뒤 세션이 이미 죽은 것으로 바뀌면 롤백 전용으로 표시하고 중단한다.
                SimpleTransactionStatus lostAfterStatus = new SimpleTransactionStatus();
                assertThat(lease.acquireTransactionBarrier(lostAfterStatus)).isFalse();
                assertThat(lostAfterStatus.isRollbackOnly()).isTrue();
            } finally {
                TransactionSynchronizationManager.setActualTransactionActive(false);
            }
        })).isTrue();

        verify(workStmt).execute("SET LOCAL lock_timeout = '5000ms'");
        verify(dialect).lockForTransaction(any(), eq(DistributedSchedulerLock.SCHEDULER_WORK_NAMESPACE), eq(key));
        verify(lockConn).abort(any());

        // 배리어 대기 중 타임아웃이 나면 barrier_failed 메트릭과 롤백 전용 표시를 남긴다.
        DataSource timeoutDs = mock(DataSource.class);
        Connection timeoutLockConn = mock(Connection.class);
        Connection timeoutWorkConn = mock(Connection.class);
        Statement timeoutWorkStmt = mock(Statement.class);
        VendorSqlDialect timeoutDialect = mock(VendorSqlDialect.class);
        when(timeoutDs.getConnection()).thenReturn(timeoutLockConn, timeoutWorkConn);
        when(timeoutWorkConn.createStatement()).thenReturn(timeoutWorkStmt);
        when(timeoutDialect.tryLockSession(timeoutLockConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(SessionLockAttempt.ACQUIRED);
        when(timeoutDialect.isSessionLockHeld(timeoutLockConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(true);
        when(timeoutDialect.transactionLockWaitSql(Duration.ofSeconds(5))).thenReturn("SET LOCAL lock_timeout = '5000ms'");
        doThrow(new CannotAcquireLockException("lock timeout"))
                .when(timeoutDialect).lockForTransaction(any(), eq(DistributedSchedulerLock.SCHEDULER_WORK_NAMESPACE), eq(key));
        when(timeoutDialect.unlockSession(timeoutLockConn, DistributedSchedulerLock.SCHEDULER_NAMESPACE, key))
                .thenReturn(true);

        DistributedSchedulerLock timeoutLock = new DistributedSchedulerLock(timeoutDs, timeoutDialect, provider(registry));
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            assertThat(timeoutLock.runExclusive("sms-retention", lease -> {
                SimpleTransactionStatus status = new SimpleTransactionStatus();
                assertThat(lease.acquireTransactionBarrier(status)).isFalse();
                assertThat(status.isRollbackOnly()).isTrue();
            })).isTrue();
        } finally {
            TransactionSynchronizationManager.setActualTransactionActive(false);
        }
        assertThat(registry.counter(DistributedSchedulerLock.LOCK_OUTCOME_METRIC,
                "lock", "sms-retention", "outcome", "barrier_failed").count()).isEqualTo(1.0);
    }
}
