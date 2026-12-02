package nuri.foundation.core.ratelimit;

/**
 * 사용자별 발송 한도(메일·SMS) 슬라이딩 창 상태를 보관하는 SPI.
 *
 * <p>기본 구현({@link InMemoryUserRateLimitStore})은 단일 API 노드 프로세스 메모리에서 동작한다.
 * 다중 API 노드로 수평 확장할 때는 DB·Redis 등 공유 백엔드를 구현한 {@code @Primary} 빈을 등록해 전환할 수 있다.
 */
public interface UserRateLimitStore {

    /** 트랜잭션 롤백·발송 접수 실패 시 예약했던 한도를 되돌리는 핸들. */
    @FunctionalInterface
    interface Reservation {
        Reservation NOOP = () -> {};

        void release();
    }

    enum RejectReason {
        OVERSIZED_BATCH,
        LIMIT_EXCEEDED,
        CAPACITY_EXHAUSTED
    }

    record ReserveResult(Reservation reservation, RejectReason rejectReason) {
        public static ReserveResult reserved(Reservation reservation) {
            return new ReserveResult(reservation, null);
        }

        public static ReserveResult rejected(RejectReason reason) {
            return new ReserveResult(null, reason);
        }

        public boolean isReserved() {
            return rejectReason == null;
        }
    }

    /**
     * 한도를 차감하지 않고 현재 슬라이딩 창에서 {@code count}건 수용 가능한지 점검한다.
     * 존재하지 않는 주체는 새 버킷을 만들지 않고 수용 가능으로 본다({@code count <= maxPerWindow} 전제).
     */
    boolean canConsume(String namespace, String actorKey, int count, int maxPerWindow, long windowNanos);

    /**
     * 지정된 네임스페이스·사용자 창에서 {@code count}건 한도를 예약하거나 거부 사유를 반환한다.
     */
    ReserveResult tryReserve(String namespace, String actorKey, int count, int maxPerWindow, long windowNanos);
}
