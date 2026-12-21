package nuri.foundation.core.ratelimit;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.PreparedStatement;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 다중 API 노드 환경에서 사용자별 발송 한도(메일·SMS)를 공유 PostgreSQL 원장
 * ({@code tb_sys_rate_lmt})으로 집계하는 {@link UserRateLimitStore} 구현.
 *
 * <p>{@code nuri.rate-limit.store=database} 로 opt-in 활성화된다. {@code PROPAGATION_REQUIRED}로
 * 동작해 상위 {@code @Transactional} 호출자({@code MailService}·{@code SmsService}) 안에서도 추가 DB
 * 연결을 점유해 연결 풀을 고갈시키지 않으며, 독립 호출 시에도 자체 트랜잭션으로 커밋된다.
 */
@Component
@Primary
@ConditionalOnProperty(name = "nuri.rate-limit.store", havingValue = "database")
public class JdbcUserRateLimitStore implements UserRateLimitStore {

    /** 2-인자 트랜잭션 자문 잠금용 네임스페이스("RATL"). Scheduler('SCHD'/'SCHW')와 키 공간을 분리한다. */
    static final int LOCK_NAMESPACE = 0x5241544C;
    static final Duration LOCK_WAIT = Duration.ofSeconds(5);

    private static final int MAX_NAMESPACE_LENGTH = 100;
    private static final int MAX_ACTOR_KEY_LENGTH = 50;
    private static final String RAW_PREFIX = "r:";
    private static final String HASHED_PREFIX = "h:";
    private static final String SYSTEM_ACTOR = "SYSTEM";

    private static final String DELETE_EXPIRED_ACTOR_SQL =
            "delete from tb_sys_rate_lmt where se_nm = ? and mng_no = ? and expry_dt <= ?";
    private static final String DELETE_EXPIRED_BEFORE_SQL =
            "delete from tb_sys_rate_lmt where expry_dt <= ?";
    private static final String SUM_ACTIVE_SQL =
            "select coalesce(sum(dmnd_nocs), 0) from tb_sys_rate_lmt where se_nm = ? and mng_no = ? and expry_dt > ?";
    private static final String INSERT_SQL =
            "insert into tb_sys_rate_lmt "
                    + "(se_nm, mng_no, dmnd_nocs, expry_dt, frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt) "
                    + "values (?, ?, ?, ?, ?, ?, ?, ?)";
    private static final String DELETE_RESERVATION_SQL =
            "delete from tb_sys_rate_lmt where dmnd_sn = ?";
    private static final String[] GENERATED_KEY_COLUMNS = new String[] {"dmnd_sn"};

    private final JdbcTemplate jdbcTemplate;
    private final VendorSqlDialect vendorSql;
    private final TransactionTemplate writeTx;
    private final TransactionTemplate releaseAfterTx;
    private final TransactionTemplate readOnlyTx;
    private final Clock clock;

    @Autowired
    public JdbcUserRateLimitStore(
            JdbcTemplate jdbcTemplate,
            PlatformTransactionManager transactionManager,
            VendorSqlDialect vendorSql) {
        this(jdbcTemplate, transactionManager, vendorSql, ServiceTime.clock());
    }

    public JdbcUserRateLimitStore(
            JdbcTemplate jdbcTemplate,
            PlatformTransactionManager transactionManager,
            VendorSqlDialect vendorSql,
            Clock clock) {
        this.jdbcTemplate = Objects.requireNonNull(jdbcTemplate, "jdbcTemplate");
        this.vendorSql = Objects.requireNonNull(vendorSql, "vendorSql");
        Objects.requireNonNull(transactionManager, "transactionManager");
        this.clock = Objects.requireNonNull(clock, "clock");

        // 상위 @Transactional 안에서 2번째 풀 연결을 점유해 고갈시키는 데드락을 막기 위해 REQUIRED 로 참여한다.
        this.writeTx = new TransactionTemplate(transactionManager);
        this.writeTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRED);

        // afterCompletion 정리 콜백은 종료 중이거나 중단된 외부 트랜잭션에 섞이지 않도록 새 트랜잭션으로 연다.
        this.releaseAfterTx = new TransactionTemplate(transactionManager);
        this.releaseAfterTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);

        this.readOnlyTx = new TransactionTemplate(transactionManager);
        this.readOnlyTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_SUPPORTS);
        this.readOnlyTx.setReadOnly(true);
    }

    @Override
    public boolean canConsume(String namespace, String actorKey, int count, int maxPerWindow, long windowNanos) {
        Objects.requireNonNull(namespace, "namespace");
        Objects.requireNonNull(actorKey, "actorKey");
        if (count < 1) {
            return true;
        }
        if (count > maxPerWindow) {
            return false;
        }
        String storageNs = storageKey(namespace, MAX_NAMESPACE_LENGTH);
        String storageActor = storageKey(actorKey, MAX_ACTOR_KEY_LENGTH);
        Timestamp nowTs = Timestamp.valueOf(ServiceTime.toLocal(clock.instant()));
        Long usedObj = readOnlyTx.execute(
                status -> jdbcTemplate.queryForObject(SUM_ACTIVE_SQL, Long.class, storageNs, storageActor, nowTs));
        long used = usedObj != null ? usedObj : 0L;
        return used + count <= maxPerWindow;
    }

    @Override
    public ReserveResult tryReserve(String namespace, String actorKey, int count, int maxPerWindow, long windowNanos) {
        Objects.requireNonNull(namespace, "namespace");
        Objects.requireNonNull(actorKey, "actorKey");
        if (count < 1) {
            return ReserveResult.reserved(Reservation.NOOP);
        }
        if (count > maxPerWindow) {
            return ReserveResult.rejected(RejectReason.OVERSIZED_BATCH);
        }
        String storageNs = storageKey(namespace, MAX_NAMESPACE_LENGTH);
        String storageActor = storageKey(actorKey, MAX_ACTOR_KEY_LENGTH);
        int lockKey = advisoryLockKey(storageNs, storageActor);
        boolean joinedOuterTx = TransactionSynchronizationManager.isActualTransactionActive();

        Long reservationId = writeTx.execute(status -> {
            vendorSql.lockForTransaction(jdbcTemplate, LOCK_NAMESPACE, lockKey, LOCK_WAIT);
            Instant now = clock.instant();
            Timestamp nowTs = Timestamp.valueOf(ServiceTime.toLocal(now));
            Timestamp expiresAt = Timestamp.valueOf(ServiceTime.toLocal(now.plusNanos(Math.max(0L, windowNanos))));

            jdbcTemplate.update(DELETE_EXPIRED_ACTOR_SQL, storageNs, storageActor, nowTs);
            Long usedObj = jdbcTemplate.queryForObject(SUM_ACTIVE_SQL, Long.class, storageNs, storageActor, nowTs);
            long used = usedObj != null ? usedObj : 0L;
            if (used + count > maxPerWindow) {
                return null;
            }

            KeyHolder keyHolder = new GeneratedKeyHolder();
            jdbcTemplate.update(connection -> {
                PreparedStatement ps = connection.prepareStatement(INSERT_SQL, GENERATED_KEY_COLUMNS);
                ps.setString(1, storageNs);
                ps.setString(2, storageActor);
                ps.setInt(3, count);
                ps.setTimestamp(4, expiresAt);
                ps.setString(5, SYSTEM_ACTOR);
                ps.setTimestamp(6, nowTs);
                ps.setString(7, SYSTEM_ACTOR);
                ps.setTimestamp(8, nowTs);
                return ps;
            }, keyHolder);
            Number key = keyHolder.getKey();
            if (key == null) {
                throw new IllegalStateException("tb_sys_rate_lmt insert did not return generated dmnd_sn");
            }
            return key.longValue();
        });

        if (reservationId == null) {
            return ReserveResult.rejected(RejectReason.LIMIT_EXCEEDED);
        }
        if (joinedOuterTx && TransactionSynchronizationManager.isSynchronizationActive()) {
            AtomicBoolean releaseRequested = new AtomicBoolean(false);
            AtomicBoolean deleted = new AtomicBoolean(false);
            AtomicBoolean outerCompleted = new AtomicBoolean(false);
            AtomicBoolean outerCommitted = new AtomicBoolean(false);
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void beforeCommit(boolean readOnly) {
                    if (!readOnly && releaseRequested.get() && deleted.compareAndSet(false, true)) {
                        jdbcTemplate.update(DELETE_RESERVATION_SQL, reservationId);
                    }
                }

                @Override
                public void afterCompletion(int status) {
                    boolean committed = (status == STATUS_COMMITTED);
                    outerCommitted.set(committed);
                    outerCompleted.set(true);
                    if (committed && releaseRequested.get() && deleted.compareAndSet(false, true)) {
                        releaseAfterTx.executeWithoutResult(
                                s -> jdbcTemplate.update(DELETE_RESERVATION_SQL, reservationId));
                    }
                }
            });
            return ReserveResult.reserved(() -> {
                releaseRequested.set(true);
                // 외부 트랜잭션이 진행 중(PostgreSQL 25P02 aborted 가능)이거나 커밋되지 않은 상태에서는 DELETE 를 생략해 원래 예외를 보존한다.
                if (!outerCompleted.get() || !outerCommitted.get()) {
                    return;
                }
                releaseReservation(reservationId, deleted);
            });
        }
        AtomicBoolean released = new AtomicBoolean(false);
        return ReserveResult.reserved(() -> releaseReservation(reservationId, released));
    }

    /** 만료 시각이 지난 원장 행을 일괄 정리한다(재방문하지 않는 행위자 행 누적 방지용). */
    public int purgeExpiredBefore(Instant cutoff) {
        Objects.requireNonNull(cutoff, "cutoff");
        Timestamp cutoffTs = Timestamp.valueOf(ServiceTime.toLocal(cutoff));
        Integer deleted = writeTx.execute(status -> jdbcTemplate.update(DELETE_EXPIRED_BEFORE_SQL, cutoffTs));
        return deleted != null ? deleted : 0;
    }

    private void releaseReservation(long reservationId, AtomicBoolean released) {
        if (!released.compareAndSet(false, true)) {
            return;
        }
        // 다른 활성 트랜잭션(25P02 aborted 가능) 안에서 해제되면 트랜잭션 종료 후 별도 쓰기 트랜잭션으로 정리한다.
        if (TransactionSynchronizationManager.isActualTransactionActive()
                && TransactionSynchronizationManager.isSynchronizationActive()) {
            try {
                TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                    @Override
                    public void afterCompletion(int status) {
                        try {
                            releaseAfterTx.executeWithoutResult(
                                    s -> jdbcTemplate.update(DELETE_RESERVATION_SQL, reservationId));
                        } catch (RuntimeException failure) {
                            released.set(false);
                            throw failure;
                        }
                    }
                });
            } catch (RuntimeException failure) {
                released.set(false);
                throw failure;
            }
            return;
        }
        try {
            writeTx.executeWithoutResult(
                    status -> jdbcTemplate.update(DELETE_RESERVATION_SQL, reservationId));
        } catch (RuntimeException failure) {
            released.set(false);
            throw failure;
        }
    }

    /**
     * 원문 키({@code r:...})와 축약 SHA-256 다이제스트({@code h:...})의 접두를 항상 분리해
     * 짧은 키가 긴 키의 해시 버킷과 우연히 겹치지 않게 한다.
     */
    public static String storageKey(String rawKey, int maxLength) {
        Objects.requireNonNull(rawKey, "rawKey");
        if (rawKey.length() <= maxLength - RAW_PREFIX.length()) {
            return RAW_PREFIX + rawKey;
        }
        // 해시 키(접두 + 64자)가 칸보다 길 때만 자른다 — 칸이 더 넓은 네임스페이스(100)에서 자르면 범위를 벗어난다.
        String hashed = HASHED_PREFIX + sha256Hex(rawKey);
        return hashed.length() > maxLength ? hashed.substring(0, maxLength) : hashed;
    }

    static int advisoryLockKey(String storageNamespace, String storageActorKey) {
        byte[] hash = sha256Bytes(storageNamespace + '\0' + storageActorKey);
        return ByteBuffer.wrap(hash, 0, Integer.BYTES).getInt();
    }

    private static String sha256Hex(String input) {
        return HexFormat.of().formatHex(sha256Bytes(input));
    }

    private static byte[] sha256Bytes(String input) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
