package nuri.business.service.sms;

import io.micrometer.core.instrument.MeterRegistry;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkHandler;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/** 알림함 저장 실패는 이 작업만 재시도한다. 문자 발송 작업의 최종 상태는 바꾸지 않는다. */
@Component
@RequiredArgsConstructor
public class SmsExhaustionNoticeWorkHandler implements DurableWorkHandler {
    private static final String TYPE = "SMS_EXHAUSTION_NOTICE";
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private final SmsAsyncProcessor processor;
    private final MeterRegistry meters;

    static DurableWork work(SmsDeliveryWorkHandler.Intent intent) {
        UUID key = UUID.nameUUIDFromBytes((TYPE + ":" + intent.transmissionId()).getBytes(StandardCharsets.UTF_8));
        return new DurableWork(key, TYPE, JSON.writeValueAsString(intent));
    }

    @Override public String type() { return TYPE; }

    @Override public void execute(DurableWork work) {
        if (!TYPE.equals(work.type())) throw new IllegalArgumentException("Unexpected work type");
        var intent = JSON.readValue(work.payload(), SmsDeliveryWorkHandler.Intent.class);
        processor.notifyExhausted(intent.transmissionId(), intent.senderEsntlId());
    }

    @Override public void onTerminal(DurableWork work, boolean succeeded) {
        if (!succeeded) meters.counter("sms.dispatch.exhaustion.notices.lost").increment();
    }
}
