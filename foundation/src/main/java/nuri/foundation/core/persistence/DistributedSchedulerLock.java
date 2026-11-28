package nuri.foundation.core.persistence;

import com.zaxxer.hikari.HikariDataSource;
import io.micrometer.core.instrument.MeterRegistry;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import javax.sql.DataSource;
import lombok.extern.slf4j.Slf4j;
import nuri.foundation.core.persistence.VendorSqlDialect.SessionLockAttempt;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 다중 인스턴스 환경에서 클러스터 전역 1회 실행 배치 스케줄러를 직렬화하는 분산 자문 잠금 조정자.
 *
 * <p>두 키 계층으로 동시 실행과 중간 세션 종료 경합을 모두 막는다. 먼저 {@link #SCHEDULER_NAMESPACE}({@code "SCHD"})에서
 * 세션 범위 비차단 잠금을 전용 {@link Connection} 으로 획득해 대기 노드를 즉시 건너뛰고, 각 배치 트랜잭션 내부에서는 DML
 * 직전에 {@link LockLease#acquireTransactionBarrier(TransactionStatus)} 로 {@link #SCHEDULER_WORK_NAMESPACE}({@code "SCHW"})
 * 트랜잭션 자문 잠금(대기 상한 {@value #TRANSACTION_LOCK_WAIT})과 세션 임대 유지 여부를 원자적으로 확인한다. 따라서 실행 중
 * {@code SCHD} 세션이 끊겨 새 노드가 잠금을 획득하더라도, 진행 중이던 기존 배치 트랜잭션이 커밋 또는 롤백될 때까지 새 노드의
 * {@code SCHW} 배리어가 대기해 두 노드의 DML 이 동시에 겹치지 않는다.
 *
 * <p>임베디드 인메모리 H2 폴백은 {@code nuri.scheduler.lock.allow-local-test-fallback=true} 로 명시적으로 켠 테스트
 * 프로파일에서만 허용되며, 운영 기본값은 {@code false} 로 미지원 벤더·H2 원격/파일 모드와 함께 fail-closed 건너뛴다.
 * 잠금 연결이 작업용 DB 연결을 굶기지 않도록 Hikari 풀 크기가 2 이상인 배포를 전제하며, 동시 잠금 연결 슬롯을 풀 절반
 * 이하(최대 4개)로 제한한다. 해제에 실패하면 연결을 풀에서 폐기해 PostgreSQL 세션 종료와 함께 잠금이 회수된다.
 */
@Slf4j
@Component
public class DistributedSchedulerLock {

    /** 2-인자 세션 자문 잠금용 고정 네임스페이스("SCHD"). AdministCode('ADMC')와 키 공간을 분리한다. */
    public static final int SCHEDULER_NAMESPACE = 0x53434844;
    /** 배치 작업 트랜잭션 직렬화 배리어용 2-인자 트랜잭션 자문 잠금 네임스페이스("SCHW"). */
    public static final int SCHEDULER_WORK_NAMESPACE = 0x53434857;
    public static final String LOCK_OUTCOME_METRIC = "nuri.scheduler.lock.attempts";
    private static final int MAX_CONCURRENT_DB_LOCK_SLOTS = 4;
    private static final Duration TRANSACTION_LOCK_WAIT = Duration.ofSeconds(5);

    public interface LockLease {
        boolean isHeld();

        /**
         * 현재 활성화된 배치 트랜잭션 안에서 작업 배리어 잠금을 확보하고 세션 잠금이 아직 유효한지 검증한다.
         *
         * @return 배치를 진행해도 안전하면 {@code true}, 세션 상실 또는 배리어 확보 실패로 배치를 중단·롤백해야 하면 {@code false}
         */
        boolean acquireTransactionBarrier(TransactionStatus status);
    }

    private static final LockLease LOCAL_JVM_LEASE = new LockLease() {
        @Override
        public boolean isHeld() {
            return true;
        }

        @Override
        public boolean acquireTransactionBarrier(TransactionStatus status) {
            Objects.requireNonNull(status, "status");
            return true;
        }
    };

    private final DataSource dataSource;
    private final VendorSqlDialect vendorSql;
    private final JdbcTemplate jdbcTemplate;
    private final ObjectProvider<MeterRegistry> meterRegistryProvider;
    private final boolean allowLocalTestFallback;
    private final Set<String> localActive = ConcurrentHashMap.newKeySet();
    private final Set<String> loggedFallbackLocks = ConcurrentHashMap.newKeySet();
    private final AtomicInteger activeDbLockConnections = new AtomicInteger();

    @Autowired
    public DistributedSchedulerLock(DataSource dataSource, VendorSqlDialect vendorSql,
            ObjectProvider<MeterRegistry> meterRegistryProvider,
            @Value("${nuri.scheduler.lock.allow-local-test-fallback:false}") boolean allowLocalTestFallback) {
        this.dataSource = Objects.requireNonNull(dataSource, "dataSource");
        this.vendorSql = Objects.requireNonNull(vendorSql, "vendorSql");
        this.jdbcTemplate = new JdbcTemplate(this.dataSource);
        this.meterRegistryProvider = meterRegistryProvider;
        this.allowLocalTestFallback = allowLocalTestFallback;
    }

    public DistributedSchedulerLock(DataSource dataSource, VendorSqlDialect vendorSql,
            ObjectProvider<MeterRegistry> meterRegistryProvider) {
        this(dataSource, vendorSql, meterRegistryProvider, false);
    }

    private DistributedSchedulerLock() {
        this.dataSource = null;
        this.vendorSql = null;
        this.jdbcTemplate = null;
        this.meterRegistryProvider = null;
        this.allowLocalTestFallback = true;
    }

    /** DB 연결이 없는 단위 테스트·순수 Spring 컨텍스트용 프로세스 내 배타 잠금 인스턴스. */
    public static DistributedSchedulerLock inJvmOnly() {
        return new DistributedSchedulerLock();
    }

    /**
     * {@code lockName} 배타 잠금을 획득한 경우에만 {@code action} 을 실행한다.
     *
     * @return 잠금을 획득해 실행했으면 {@code true}, 이미 실행 중이거나 잠금 획득에 실패해 건너뛰었으면 {@code false}
     */
    public boolean runExclusive(String lockName, Runnable action) {
        Objects.requireNonNull(action, "action");
        return runExclusive(lockName, lease -> action.run());
    }

    /** {@link LockLease} 를 전달해 작업 단계마다 세션 잠금 유지를 확인할 수 있는 실행 진입점. */
    public boolean runExclusive(String lockName, Consumer<LockLease> action) {
        Objects.requireNonNull(action, "action");
        return Boolean.TRUE.equals(callExclusive(lockName, lease -> {
            action.accept(lease);
            return Boolean.TRUE;
        }, () -> Boolean.FALSE));
    }

    /** {@code lockName} 배타 잠금을 획득한 경우에만 {@code action} 을 실행하고, 건너뛰면 {@code skippedFallback} 결과를 돌려준다. */
    public <T> T callExclusive(String lockName, Supplier<T> action, Supplier<T> skippedFallback) {
        Objects.requireNonNull(action, "action");
        return callExclusive(lockName, lease -> action.get(), skippedFallback);
    }

    /** {@link LockLease} 를 전달해 작업 단계마다 세션 잠금 유지를 확인할 수 있는 결과 반환 진입점. */
    public <T> T callExclusive(String lockName, Function<LockLease, T> action, Supplier<T> skippedFallback) {
        String keyName = requireLockName(lockName);
        Objects.requireNonNull(action, "action");
        Objects.requireNonNull(skippedFallback, "skippedFallback");

        if (!localActive.add(keyName)) {
            recordOutcome(keyName, "skipped");
            log.info("[scheduler-lock] lock={} 이미 현재 인스턴스에서 실행 중 — 건너뜀", keyName);
            return skippedFallback.get();
        }

        try {
            if (dataSource == null) {
                recordOutcome(keyName, "acquired");
                return action.apply(LOCAL_JVM_LEASE);
            }
            return executeWithDatabaseLock(keyName, action, skippedFallback);
        } finally {
            localActive.remove(keyName);
        }
    }

    /** {@code lockName} 에서 파생한 PostgreSQL 2-인자 세션 자문 잠금 키(int32). */
    public static int lockKey(String lockName) {
        String valid = requireLockName(lockName);
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(("nuri.scheduler.lock.v1:" + valid).getBytes(StandardCharsets.UTF_8));
            return ByteBuffer.wrap(digest).getInt();
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is required", impossible);
        }
    }

    private <T> T executeWithDatabaseLock(String keyName, Function<LockLease, T> action, Supplier<T> skippedFallback) {
        if (!tryReservePoolSlot(keyName)) {
            recordOutcome(keyName, "failed");
            return skippedFallback.get();
        }

        boolean slotHeld = true;
        Connection connection = null;
        try {
            try {
                connection = dataSource.getConnection();
            } catch (SQLException | RuntimeException failure) {
                recordOutcome(keyName, "failed");
                log.warn("[scheduler-lock] lock={} DB 연결 획득 실패 — 중복 실행 방지를 위해 건너뜀 (errorType={})",
                        keyName, failure.getClass().getSimpleName());
                return skippedFallback.get();
            }

            int key = lockKey(keyName);
            boolean dbLockHeld = false;
            AtomicBoolean evictOnClose = new AtomicBoolean();
            AtomicBoolean leaseLost = new AtomicBoolean();
            try {
                SessionLockAttempt attempt;
                try {
                    attempt = Objects.requireNonNull(
                            vendorSql.tryLockSession(connection, SCHEDULER_NAMESPACE, key), "tryLockSession");
                } catch (SQLException | RuntimeException failure) {
                    evictOnClose.set(true);
                    recordOutcome(keyName, "failed");
                    log.warn("[scheduler-lock] lock={} 세션 자문 잠금 시도 실패 — 중복 실행 방지를 위해 건너뜀 (errorType={})",
                            keyName, failure.getClass().getSimpleName());
                    return skippedFallback.get();
                }

                LockLease lease;
                switch (attempt) {
                    case ACQUIRED -> {
                        dbLockHeld = true;
                        Connection lockConnection = connection;
                        lease = new LockLease() {
                            @Override
                            public boolean isHeld() {
                                return checkSessionHeld(lockConnection, key, leaseLost, evictOnClose);
                            }

                            @Override
                            public boolean acquireTransactionBarrier(TransactionStatus status) {
                                Objects.requireNonNull(status, "status");
                                return acquireWorkTransactionBarrier(
                                        lockConnection, keyName, key, leaseLost, evictOnClose, status);
                            }
                        };
                    }
                    case BUSY -> {
                        recordOutcome(keyName, "skipped");
                        log.info("[scheduler-lock] lock={} 다른 노드가 잠금을 보유 중 — 건너뜀", keyName);
                        return skippedFallback.get();
                    }
                    case LOCAL_TEST_FALLBACK -> {
                        if (!allowLocalTestFallback) {
                            recordOutcome(keyName, "unsupported");
                            log.warn("[scheduler-lock] lock={} 임베디드 H2 테스트 폴백이 비활성(allow-local-test-fallback=false) — 건너뜀",
                                    keyName);
                            return skippedFallback.get();
                        }
                        // 임베디드 테스트 DB(H2)에서는 작업 중 커넥션을 쥐어 단일 연결 테스트 풀을 막지 않도록 즉시 반납한다.
                        closeQuietly(connection, false);
                        connection = null;
                        releasePoolSlot();
                        slotHeld = false;
                        if (loggedFallbackLocks.add(keyName)) {
                            log.debug("[scheduler-lock] lock={} H2 테스트 환경 감지 — 프로세스 내 배타 잠금만 사용", keyName);
                        }
                        lease = LOCAL_JVM_LEASE;
                    }
                    case UNSUPPORTED -> {
                        recordOutcome(keyName, "unsupported");
                        log.warn("[scheduler-lock] lock={} 벤더({})가 분산 세션 잠금을 지원하지 않음 — 다중 노드 중복 실행 방지를 위해 건너뜀",
                                keyName, vendorSql.databaseProductName());
                        return skippedFallback.get();
                    }
                    default -> throw new IllegalStateException("Unexpected SessionLockAttempt: " + attempt);
                }

                recordOutcome(keyName, "acquired");
                return action.apply(lease);
            } finally {
                if (connection != null) {
                    final Connection managedConnection = connection;
                    try {
                        if (dbLockHeld) {
                            if (leaseLost.get()) {
                                evictOnClose.set(true);
                            } else {
                                releaseDatabaseLock(managedConnection, keyName, key, evictOnClose);
                            }
                        }
                    } finally {
                        closeQuietly(managedConnection, evictOnClose.get());
                    }
                }
            }
        } finally {
            if (slotHeld) {
                releasePoolSlot();
            }
        }
    }

    private boolean acquireWorkTransactionBarrier(Connection lockConnection, String keyName, int key,
            AtomicBoolean leaseLost, AtomicBoolean evictOnClose, TransactionStatus status) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("acquireTransactionBarrier requires an active database transaction");
        }
        if (!checkSessionHeld(lockConnection, key, leaseLost, evictOnClose)) {
            status.setRollbackOnly();
            return false;
        }
        try {
            jdbcTemplate.execute(vendorSql.transactionLockWaitSql(TRANSACTION_LOCK_WAIT));
            vendorSql.lockForTransaction(jdbcTemplate, SCHEDULER_WORK_NAMESPACE, key);
        } catch (DataAccessException failure) {
            status.setRollbackOnly();
            recordOutcome(keyName, "barrier_failed");
            log.warn("[scheduler-lock] lock={} 배치 트랜잭션 배리어 잠금 확보 실패 — 중복 실행 방지를 위해 배치 롤백 (errorType={})",
                    keyName, failure.getClass().getSimpleName());
            return false;
        }
        if (!checkSessionHeld(lockConnection, key, leaseLost, evictOnClose)) {
            status.setRollbackOnly();
            return false;
        }
        return true;
    }

    private boolean checkSessionHeld(Connection lockConnection, int key,
            AtomicBoolean leaseLost, AtomicBoolean evictOnClose) {
        if (leaseLost.get()) {
            return false;
        }
        try {
            if (vendorSql.isSessionLockHeld(lockConnection, SCHEDULER_NAMESPACE, key)) {
                return true;
            }
        } catch (SQLException | RuntimeException failure) {
            log.debug("[scheduler-lock] 세션 잠금 상태 확인 실패 — 상실로 간주 (errorType={})",
                    failure.getClass().getSimpleName());
        }
        evictOnClose.set(true);
        leaseLost.set(true);
        return false;
    }

    private void releaseDatabaseLock(Connection connection, String keyName, int key, AtomicBoolean evictOnClose) {
        boolean interrupted = Thread.interrupted();
        try {
            boolean released = vendorSql.unlockSession(connection, SCHEDULER_NAMESPACE, key);
            if (!released) {
                evictOnClose.set(true);
                recordOutcome(keyName, "release_failed");
                log.warn("[scheduler-lock] lock={} 세션 자문 잠금 해제 응답이 false — 연결 폐기", keyName);
            }
        } catch (SQLException | RuntimeException failure) {
            evictOnClose.set(true);
            recordOutcome(keyName, "release_failed");
            log.warn("[scheduler-lock] lock={} 세션 자문 잠금 해제 실패 — 연결 폐기 (errorType={})",
                    keyName, failure.getClass().getSimpleName());
        } finally {
            if (interrupted) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private boolean tryReservePoolSlot(String keyName) {
        int maxSlots = MAX_CONCURRENT_DB_LOCK_SLOTS;
        try {
            if (dataSource.isWrapperFor(HikariDataSource.class)) {
                int maxPoolSize = dataSource.unwrap(HikariDataSource.class).getMaximumPoolSize();
                if (maxPoolSize > 0) {
                    maxSlots = maxPoolSize < 2 ? 0 : Math.min(MAX_CONCURRENT_DB_LOCK_SLOTS, maxPoolSize / 2);
                }
            }
        } catch (SQLException | RuntimeException failure) {
            log.debug("[scheduler-lock] Hikari 풀 크기 조회 생략 (errorType={})", failure.getClass().getSimpleName());
        }
        if (maxSlots <= 0) {
            log.warn("[scheduler-lock] lock={} DB 풀 최대 크기가 2 미만이라 잠금·작업 연결 교착을 막기 위해 건너뜀", keyName);
            return false;
        }
        while (true) {
            int current = activeDbLockConnections.get();
            if (current >= maxSlots) {
                log.warn("[scheduler-lock] lock={} 동시 분산 잠금 연결 상한({}/{}) 도달 — 작업용 DB 연결 보호를 위해 건너뜀",
                        keyName, current, maxSlots);
                return false;
            }
            if (activeDbLockConnections.compareAndSet(current, current + 1)) {
                return true;
            }
        }
    }

    private void releasePoolSlot() {
        activeDbLockConnections.updateAndGet(current -> Math.max(0, current - 1));
    }

    private void closeQuietly(Connection connection, boolean evict) {
        if (evict) {
            evictConnection(connection);
        }
        try {
            if (!connection.isClosed()) {
                connection.close();
            }
        } catch (SQLException | RuntimeException failure) {
            log.debug("[scheduler-lock] 연결 정리 예외 무시 (errorType={})", failure.getClass().getSimpleName());
        }
    }

    private void evictConnection(Connection connection) {
        try {
            if (dataSource != null && dataSource.isWrapperFor(HikariDataSource.class)) {
                dataSource.unwrap(HikariDataSource.class).evictConnection(connection);
                return;
            }
        } catch (SQLException | RuntimeException failure) {
            log.debug("[scheduler-lock] Hikari 연결 폐기 실패 — abort 폴백 (errorType={})",
                    failure.getClass().getSimpleName());
        }
        try {
            connection.abort(Runnable::run);
        } catch (SQLException | RuntimeException failure) {
            log.debug("[scheduler-lock] JDBC 연결 abort 실패 무시 (errorType={})", failure.getClass().getSimpleName());
        }
    }

    private void recordOutcome(String keyName, String outcome) {
        try {
            MeterRegistry registry = meterRegistryProvider != null ? meterRegistryProvider.getIfAvailable() : null;
            if (registry != null) {
                registry.counter(LOCK_OUTCOME_METRIC, "lock", keyName, "outcome", outcome).increment();
            }
        } catch (RuntimeException failure) {
            log.debug("[scheduler-lock] 메트릭 기록 실패 무시 (errorType={})", failure.getClass().getSimpleName());
        }
    }

    private static String requireLockName(String lockName) {
        if (lockName == null || lockName.isBlank() || !lockName.equals(lockName.trim())) {
            throw new IllegalArgumentException("lockName must be non-blank without surrounding whitespace");
        }
        return lockName;
    }
}
