package nuri.business.service.sms;

import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.sms.SmsRepository;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkHandler;
import nuri.foundation.core.job.DurableWorkPort;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/** Recovers committed batches; recipient claims prevent another POST after an unknown outcome. */
@Component
@RequiredArgsConstructor
public class SmsDeliveryWorkHandler implements DurableWorkHandler {
    public static final String TYPE = "SMS_DELIVERY";
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private final SmsRepository repository;
    private final SmsAsyncProcessor processor;
    private final DurableWorkPort jobs;

    record Intent(long transmissionId, String senderEsntlId) {}

    static DurableWork work(long transmissionId, String senderEsntlId) {
        UUID key = UUID.nameUUIDFromBytes((TYPE + ":" + transmissionId).getBytes(StandardCharsets.UTF_8));
        return new DurableWork(key, TYPE, payload(transmissionId, senderEsntlId));
    }

    /** 작업 payload — 같은 의도 키로 한 번만 접수하는 경로(enqueueOnce)도 같은 모양을 쓴다. */
    static String payload(long transmissionId, String senderEsntlId) {
        return JSON.writeValueAsString(new Intent(transmissionId, senderEsntlId));
    }

    static long transmissionId(DurableWork work) {
        if (!TYPE.equals(work.type())) throw new IllegalArgumentException("Unexpected work type");
        return JSON.readValue(work.payload(), Intent.class).transmissionId();
    }

    @Override public String type() { return TYPE; }

    @Override public int maximumConcurrentExecutions() { return 1; }

    @Override public void execute(DurableWork work) {
        if (!TYPE.equals(work.type())) throw new IllegalArgumentException("Unexpected work type");
        Intent intent = JSON.readValue(work.payload(), Intent.class);
        // Explicit deletion is authoritative. Never reconstruct a deleted batch from queue data.
        repository.findById(intent.transmissionId()).ifPresent(sms ->
                await(processor.dispatchCommitted(sms.getSmsTrsmSn(), sms.getSndngTelno(), sms.getSndngCn(),
                        intent.senderEsntlId())));
    }

    @Override public void onTerminal(DurableWork work, boolean succeeded) {
        if (succeeded) return;
        Intent intent = JSON.readValue(work.payload(), Intent.class);
        // 수신자 상태와 FAILED가 확정되는 트랜잭션에서 알림 의도도 함께 저장한다.
        if (processor.finishExhausted(intent.transmissionId())
                && intent.senderEsntlId() != null && !intent.senderEsntlId().isBlank()) {
            jobs.enqueue(SmsExhaustionNoticeWorkHandler.work(intent));
        }
    }

    @Override public void onRetry(DurableWork work) {
        processor.reopenUnsent(transmissionId(work));
    }

    private static void await(java.util.concurrent.CompletableFuture<Void> delivery) {
        try {
            delivery.get();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("SMS delivery wait interrupted", interrupted);
        } catch (ExecutionException failed) {
            throw new IllegalStateException("SMS delivery worker failed", failed.getCause());
        }
    }
}
