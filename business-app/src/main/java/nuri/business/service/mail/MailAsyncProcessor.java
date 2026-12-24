package nuri.business.service.mail;

import io.micrometer.core.instrument.MeterRegistry;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import nuri.business.domain.mail.SentMailRepository;
import nuri.foundation.core.util.ServiceTime;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Lazy;
import org.springframework.dao.DataAccessException;
import org.springframework.retry.annotation.Backoff;
import org.springframework.retry.annotation.Recover;
import org.springframework.retry.annotation.Retryable;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Component;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 외부 SMTP IO 는 트랜잭션 밖에서 수행한다 — 발송이 tx 안에 있으면 SMTP 지연 동안
 * DB 커넥션을 점유하고, 발송 성공 후 커밋 실패 시 실제 발송과 기록이 어긋난다.
 * 상태와 실패 알림 의도를 짧은 REQUIRES_NEW 트랜잭션(markResult)으로 함께 커밋한다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class MailAsyncProcessor {

    private final EmailSender emailSender;
    private final SentMailRepository sentMailRepository;
    private final MeterRegistry meterRegistry;
    private final ApplicationEventPublisher eventPublisher;

    /** 발신 이력 화면. 실패 알림을 누르면 여기서 결과를 확인하고 다시 보낸다. */
    static final String MAIL_HISTORY_PATH = "/admin/collaboration/mail-history";

    private MailAsyncProcessor self;

    @Autowired
    public void setSelf(@Lazy MailAsyncProcessor self) {
        this.self = self;
    }

    /** The durable worker awaits this bounded executor task before acknowledging its job. */
    @Async("taskExecutor")
    public CompletableFuture<Void> dispatchCommitted(Long emlDsptchSn,
            LocalDateTime queuedAt, String sj, String emailCn, String dsptchPerson, String recptnPerson,
            String senderEsntlId) {
        if (Thread.currentThread().isInterrupted()) throw new IllegalStateException("Mail delivery interrupted");
        // MailService 의 접수 시각·재발송 판정과 같은 서비스 시계(한국 표준시)를 쓴다 — JVM 기본 시간대에 기대지 않는다.
        LocalDateTime claimedAt = ServiceTime.now().truncatedTo(ChronoUnit.MICROS);
        if (!self.claimQueued(emlDsptchSn, queuedAt, claimedAt)) {
            return CompletableFuture.completedFuture(null);
        }
        Delivery outcome = self.deliverMail(emlDsptchSn, sj, emailCn, dsptchPerson, recptnPerson);
        meterRegistry.counter("mail.dispatch.total", "result", outcome.metric).increment();
        self.recordResult(emlDsptchSn, queuedAt, claimedAt, outcome.code, senderEsntlId);
        return CompletableFuture.completedFuture(null);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean claimQueued(Long emlDsptchSn, LocalDateTime queuedAt, LocalDateTime claimedAt) {
        return sentMailRepository.claimQueued(emlDsptchSn, queuedAt, claimedAt) == 1;
    }

    public enum Delivery {
        SENT("S", "success"), FAILED("F", "failure"), UNCONFIRMED("U", "unconfirmed");

        private final String code;
        private final String metric;

        Delivery(String code, String metric) {
            this.code = code;
            this.metric = metric;
        }
    }

    /** 결과 CAS를 이긴 시도의 알림을 같은 트랜잭션에 저장한다. */
    private void notifyDeliveryIssue(Long emlDsptchSn, LocalDateTime queuedAt, String senderEsntlId, boolean uncertain) {
        // intent에서 전달받은 시각을 사용한다. DB 재조회 시각의 정밀도로 시도 식별자를 바꾸지 않는다.
        UUID eventId = UUID.nameUUIDFromBytes(
                ("MAIL_FAILURE:" + emlDsptchSn + ":" + queuedAt).getBytes(StandardCharsets.UTF_8));
        sentMailRepository.findById(emlDsptchSn).ifPresent(mail -> eventPublisher.publishEvent(
                new nuri.foundation.core.event.NotificationRequestedEvent(eventId, MailNotificationTopics.FAILED, senderEsntlId,
                        uncertain ? "메일 발송 결과 미확정" : "메일 발송 실패",
                        uncertain ? "메일이 이미 전달됐을 수 있습니다. 중복 발송을 피하려면 발신 이력과 수신 여부를 확인해 주세요."
                                : failureNotice(mail.getEmlTtl(), mail.getRcvrNm()), MAIL_HISTORY_PATH)));
    }

    static String failureNotice(String title, String receiverName) {
        String subject = hasText(title) ? "「" + title.trim() + "」 메일" : "메일";
        String receiver = hasText(receiverName) ? receiverName.trim() + "에게 " : "";
        return subject + "을 " + receiver + "보내지 못했습니다. 발신 이력에서 결과를 확인하고 다시 보낼 수 있습니다.";
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    /**
     * 발송만 재시도한다. 결과 기록이나 커밋 실패는 이 경계로 전파되지 않는다.
     *
     * <p>서버에 닿지도 못한 것이 확실한 실패({@link #failedBeforeTransmission})만 다시 보낸다 — SMTP 서버가 본문(DATA)을 받은 뒤
     * 응답이나 연결 종료에서 난 오류까지 재시도하면 받는 사람이 같은 메일을 두세 통 받는다. 결과를 알 수 없는 실패는 문자 발송과 같은
     * 원칙으로 한 번에 그친다(SmsAsyncProcessor — 수락 뒤 예외로는 두 번째 전송을 정당화할 수 없다). 미확정으로 기록되고 발신자에게 확인
     * 알림이 가며, 발신 이력에서 사람이 다시 보낼 수 있다.
     */
    @Retryable(
        retryFor = { MailNotTransmittedException.class },
        recover = "recoverSending",
        maxAttempts = 3,
        backoff = @Backoff(delay = 2000)
    )
    public Delivery deliverMail(Long emlDsptchSn, String sj, String emailCn, String dsptchPerson, String recptnPerson) {
        log.info("Async mail processing started for dispatch serial number: {}", emlDsptchSn);

        try {
            emailSender.send(sj, emailCn, dsptchPerson, recptnPerson);
        } catch (MailDeliveryUnavailableException | org.springframework.mail.MailAuthenticationException
                 | org.springframework.mail.MailParseException | jakarta.mail.internet.AddressException e) {
            log.warn("Mail delivery unavailable for dispatch serial number: {}", emlDsptchSn);
            return Delivery.FAILED;
        } catch (Exception e) {
            if (failedBeforeTransmission(e)) {
                throw new MailNotTransmittedException(e);
            }
            log.warn("Mail delivery outcome unconfirmed; not retried to avoid a duplicate: dispatch serial number: {}, errorType: {}",
                    emlDsptchSn, e.getClass().getSimpleName());
            return Delivery.UNCONFIRMED;
        }

        log.info("Mail sent successfully for dispatch serial number: {}", emlDsptchSn);
        return Delivery.SENT;
    }

    /**
     * 메일 서버에 연결하지 못한 실패인가 — 연결 거부·호스트 이름 해석 실패·경로 없음과 Angus 의 {@code MailConnectException}(소켓
     * 연결 시도의 실패, 연결 시간 초과 포함)은 연결 단계에서만 나므로 본문이 나가지 않은 것이 확실하다. 그 밖의 시간 초과(읽기 등)·인증
     * 실패·전송 중 오류는 다시 보내지 않는다(읽기 시간 초과는 본문 전송 뒤에도 나고, 인증은 2초 뒤에도 같다). Spring 의 연결 실패
     * 예외와 Jakarta Mail 의 예외는 원인 사슬({@code getCause()})에 이 예외들을 싣는다.
     */
    static boolean failedBeforeTransmission(Throwable failure) {
        Throwable current = failure;
        for (int depth = 0; current != null && depth < 16; depth++) {
            if (ANGUS_MAIL_CONNECT_EXCEPTION.equals(current.getClass().getName())
                    || current instanceof ConnectException
                    || current instanceof UnknownHostException
                    || current instanceof NoRouteToHostException) {
                return true;
            }
            Throwable next = current.getCause();
            if (next == current) break;
            current = next;
        }
        return false;
    }

    /**
     * Angus(Jakarta Mail 구현)의 연결 시도 실패 예외. 구현은 런타임 의존이라 컴파일 의존을 늘리지 않고 이름으로 본다 — 이름이 바뀌면
     * 단위 시험(실제 클래스를 런타임에서 만든다)이 붉어진다.
     */
    static final String ANGUS_MAIL_CONNECT_EXCEPTION = "org.eclipse.angus.mail.util.MailConnectException";

    /** 본문을 보내기 전에 연결이 실패해 다시 보내도 중복이 생기지 않는 실패. 이 예외만 재시도한다. */
    static final class MailNotTransmittedException extends RuntimeException {
        MailNotTransmittedException(Throwable cause) {
            super("Mail server connection failed before transmission", cause);
        }
    }

    @Recover
    public Delivery recoverSending(Exception e, Long emlDsptchSn, String sj, String emailCn, String dsptchPerson, String recptnPerson) {
        log.error("All retry attempts failed for mail dispatch serial number: {}, errorType: {}",
                emlDsptchSn, e.getClass().getSimpleName());
        return Delivery.FAILED;
    }

    /** 트랜잭션 프록시 밖에서 커밋 실패까지 포함해 기록만 재시도한다. */
    @Retryable(
        retryFor = { DataAccessException.class, TransactionException.class },
        recover = "recoverRecording",
        maxAttempts = 3,
        backoff = @Backoff(delay = 1000)
    )
    public boolean recordResult(Long emlDsptchSn, LocalDateTime queuedAt,
            LocalDateTime claimedAt, String resultCode, String senderEsntlId) {
        return self.markResult(emlDsptchSn, queuedAt, claimedAt, resultCode, senderEsntlId);
    }

    @Recover
    public boolean recoverRecording(Exception e, Long emlDsptchSn, LocalDateTime queuedAt,
            LocalDateTime claimedAt, String resultCode, String senderEsntlId) {
        log.error("Mail result recording exhausted for dispatch serial number: {}, intendedResult: {}, errorType: {}",
                emlDsptchSn, resultCode, e.getClass().getSimpleName());
        meterRegistry.counter("mail.dispatch.recording.failures").increment();
        if (!"F".equals(resultCode) && !"U".equals(resultCode)) return false;

        // 삭제된 발신자 등의 영구 알림 오류가 발송 결과까지 잃게 하지 않는다.
        // 결과 전용 CAS는 한 번만 시도하며 SMTP를 다시 호출하지 않는다.
        try {
            boolean recorded = self.markResultWithoutNotice(emlDsptchSn, claimedAt, resultCode);
            if (recorded && hasText(senderEsntlId)) {
                meterRegistry.counter("mail.dispatch.failure.notices.lost").increment();
                log.error("Mail failure notice was not recorded for dispatch serial number: {}, errorType: {}",
                        emlDsptchSn, e.getClass().getSimpleName());
            }
            // CAS 0은 이전 시도이거나 이미 커밋된 결과일 수 있다. 알림 유실로 세지 않는다.
            return recorded;
        } catch (RuntimeException failure) {
            log.error("Mail result-only recording failed for dispatch serial number: {}, errorType: {}",
                    emlDsptchSn, failure.getClass().getSimpleName());
            return false;
        }
    }

    /**
     * 발송 결과와 실패 알림을 함께 기록한다. 커밋 실패도 recordResult 프록시가 재시도한다.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean markResult(Long emlDsptchSn, LocalDateTime queuedAt,
            LocalDateTime claimedAt, String resultCode, String senderEsntlId) {
        if (sentMailRepository.recordResult(emlDsptchSn, claimedAt, resultCode) != 1) return false;
        if (("F".equals(resultCode) || "U".equals(resultCode)) && hasText(senderEsntlId)) {
            notifyDeliveryIssue(emlDsptchSn, queuedAt, senderEsntlId, "U".equals(resultCode));
        }
        return true;
    }

    /** 알림 저장이 소진돼도 실패·미확정 구분을 보존한다. 이 저장마저 실패하면 기존 P/UNKNOWN이 남는다. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean markResultWithoutNotice(Long emlDsptchSn, LocalDateTime claimedAt, String resultCode) {
        return sentMailRepository.recordResult(emlDsptchSn, claimedAt, resultCode) == 1;
    }
}
