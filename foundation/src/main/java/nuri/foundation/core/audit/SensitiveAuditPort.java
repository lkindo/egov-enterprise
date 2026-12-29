package nuri.foundation.core.audit;

/** Durable minimum audit boundary. No request body, credential, or response body belongs here. */
public interface SensitiveAuditPort {
    String REQUEST_ATTRIBUTE = "nuri.audit.sensitiveContext";

    /** {@code download} 는 개인정보를 파일로 내려받는 요청인가다. */
    record Context(String requestId, String operation, String actorLoginId, String actorEsntlId,
                   String clientIp, String description, String targetId, boolean download) {

        /** 화면 조회나 개인정보를 돌려주지 않는 작업. */
        public Context(String requestId, String operation, String actorLoginId, String actorEsntlId,
                       String clientIp, String description, String targetId) {
            this(requestId, operation, actorLoginId, actorEsntlId, clientIp, description, targetId, false);
        }
    }

    enum Outcome { ATTEMPTED, PREPARED, SUCCEEDED, DENIED, FAILED, INTERRUPTED, NOT_MODIFIED, COMMITTED }

    void attempted(Context context);
    void prepared(Context context);
    void completed(Context context, Outcome outcome, int httpStatus);

    /** 보안 필터 거부(401·403)의 시도(ATTEMPTED)와 거부(DENIED) 두 행을 단일 원자 트랜잭션으로 기록한다. */
    void recordDenied(Context context, int httpStatus);

    /** Must join the caller's transaction: audit failure rolls back the sensitive mutation. */
    void recordMutation(String operation, String targetId);

    /**
     * A committed mutation that carries the operator's case reference (complaint or incident number).
     * The reference must match {@code [A-Za-z0-9][A-Za-z0-9._-]{0,199}}; free-text reasons never enter the ledger.
     * Must join the caller's transaction.
     */
    void recordReferencedMutation(String operation, String targetId, String reference);
    void recordMfaRecovery(String targetId, String verificationReference);
}
