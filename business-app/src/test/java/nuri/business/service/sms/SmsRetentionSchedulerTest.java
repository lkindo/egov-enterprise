package nuri.business.service.sms;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDateTime;
import java.util.function.Consumer;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import nuri.business.domain.config.JpaConfig;
import nuri.business.domain.sms.Sms;
import nuri.business.domain.sms.SmsRecptn;
import nuri.business.domain.sms.SmsRecptnRepository;
import nuri.business.domain.sms.SmsRepository;
import nuri.business.security.audit.LoginUserAuditorAware;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;

/** SMS 발송 이력 보존 정리 — 보존 기간이 지난 발송 건과 그 수신자만 지우고, 미설정이면 지우지 않는다(2026-11-21). */
@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("SmsRetentionScheduler")
class SmsRetentionSchedulerTest {

    @TestConfiguration
    static class QuerydslTestConfig {
        @Bean
        JPAQueryFactory jpaQueryFactory(EntityManager entityManager) {
            return new JPAQueryFactory(entityManager);
        }
    }

    @Autowired private SmsRepository smsRepository;
    @Autowired private SmsRecptnRepository recipientRepository;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private EntityManager entityManager;

    @Test
    @DisplayName("보존 기간이 지난 발송 건과 그 수신자를 지우고, 기간 안의 발송 건은 남긴다")
    void purgesOnlyExpiredDispatchesAndTheirRecipients() {
        Sms expired = dispatch("expired", ServiceTime.now().minusMonths(7), "01011112222", "01033334444");
        Sms recent = dispatch("recent", ServiceTime.now().minusMonths(5), "01055556666");

        scheduler(6).purgeExpiredHistory();
        entityManager.clear();

        assertThat(smsRepository.findById(expired.getSmsTrsmSn())).isEmpty();
        assertThat(recipientRepository.findByIdSmsTrsmSn(expired.getSmsTrsmSn())).isEmpty();
        assertThat(smsRepository.findById(recent.getSmsTrsmSn())).isPresent();
        assertThat(recipientRepository.findByIdSmsTrsmSn(recent.getSmsTrsmSn()))
                .extracting(SmsRecptn::getRcptnTelno).containsExactly("01055556666");
    }

    @Test
    @DisplayName("한 묶음보다 많이 쌓여도 한 번의 실행에서 묶음을 이어 지우고 누적 건수를 기록한다")
    void continuesAcrossBatches() {
        Logger logger = (Logger) LoggerFactory.getLogger(SmsRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            LocalDateTime old = ServiceTime.now().minusYears(2);
            for (int i = 0; i < SmsRetentionScheduler.BATCH_SIZE + 3; i++) {
                dispatch("bulk-" + i, old, String.format("010%08d", i));
            }

            scheduler(1).purgeExpiredHistory();
            entityManager.clear();

            assertThat(smsRepository.count()).isZero();
            assertThat(recipientRepository.count()).isZero();
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("SMS 발송 503건·수신자 503건 정리"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("만료 대상이 없으면 빈 배치로 종료하고 기간 안의 이력은 건드리지 않는다")
    void noExpiredDispatchesDeletesNothing() {
        Sms recent = dispatch("recent", ServiceTime.now().minusMonths(1), "01055556666");

        scheduler(6).purgeExpiredHistory();
        entityManager.clear();

        assertThat(smsRepository.findById(recent.getSmsTrsmSn())).isPresent();
        assertThat(recipientRepository.findByIdSmsTrsmSn(recent.getSmsTrsmSn())).hasSize(1);
    }

    @Test
    @DisplayName("보존 개월이 1 미만(미설정 0·음수)이면 켜져 있어도 아무것도 지우지 않는다")
    void unsetMonthsDeletesNothing() {
        Sms expired = dispatch("expired", ServiceTime.now().minusYears(3), "01011112222");

        for (int months : new int[] {0, -1}) {
            scheduler(months).purgeExpiredHistory();
        }
        entityManager.clear();

        assertThat(smsRepository.findById(expired.getSmsTrsmSn())).isPresent();
        assertThat(recipientRepository.findByIdSmsTrsmSn(expired.getSmsTrsmSn())).hasSize(1);
    }

    @Test
    @DisplayName("다른 노드가 분산 잠금을 보유 중이면 SMS 이력을 삭제하지 않고 건너뛴다")
    void skipsWhenDistributedLockBusy() {
        Sms expired = dispatch("expired", ServiceTime.now().minusYears(3), "01011112222");
        DistributedSchedulerLock lock = Mockito.mock(DistributedSchedulerLock.class);
        Mockito.when(lock.runExclusive(Mockito.eq(SmsRetentionScheduler.LOCK_NAME),
                Mockito.<Consumer<DistributedSchedulerLock.LockLease>>any())).thenReturn(false);

        SmsRetentionScheduler scheduler = new SmsRetentionScheduler(
                smsRepository, recipientRepository, transactionManager, lock);
        ReflectionTestUtils.setField(scheduler, "months", 6);
        scheduler.purgeExpiredHistory();
        entityManager.clear();

        Mockito.verify(lock).runExclusive(Mockito.eq(SmsRetentionScheduler.LOCK_NAME),
                Mockito.<Consumer<DistributedSchedulerLock.LockLease>>any());
        assertThat(smsRepository.findById(expired.getSmsTrsmSn())).isPresent();
        assertThat(recipientRepository.findByIdSmsTrsmSn(expired.getSmsTrsmSn())).hasSize(1);
    }

    @Test
    @DisplayName("보존 개월 미만에서는 분산 잠금도 시도하지 않는다")
    void belowMinimumMonthsSkipsLockAcquisition() {
        DistributedSchedulerLock lock = Mockito.mock(DistributedSchedulerLock.class);
        SmsRetentionScheduler scheduler = new SmsRetentionScheduler(
                smsRepository, recipientRepository, transactionManager, lock);
        ReflectionTestUtils.setField(scheduler, "months", 0);
        scheduler.purgeExpiredHistory();

        Mockito.verify(lock, Mockito.never()).runExclusive(
                Mockito.any(), Mockito.<Consumer<DistributedSchedulerLock.LockLease>>any());
    }

    @Test
    @DisplayName("배치 루프 중 분산 잠금 세션을 잃으면 첫 묶음만 처리하고 남은 묶음을 중단한다")
    void stopsRemainingBatchesWhenLockLeaseLost() {
        LocalDateTime old = ServiceTime.now().minusYears(2);
        for (int i = 0; i < SmsRetentionScheduler.BATCH_SIZE + 3; i++) {
            dispatch("bulk-lease-" + i, old, String.format("0109%07d", i));
        }

        Logger logger = (Logger) LoggerFactory.getLogger(SmsRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            DistributedSchedulerLock lock = Mockito.mock(DistributedSchedulerLock.class);
            DistributedSchedulerLock.LockLease lease = Mockito.mock(DistributedSchedulerLock.LockLease.class);
            Mockito.when(lease.acquireTransactionBarrier(Mockito.any())).thenReturn(true, false);
            Mockito.doAnswer(invocation -> {
                invocation.<Consumer<DistributedSchedulerLock.LockLease>>getArgument(1).accept(lease);
                return true;
            }).when(lock).runExclusive(Mockito.eq(SmsRetentionScheduler.LOCK_NAME),
                    Mockito.<Consumer<DistributedSchedulerLock.LockLease>>any());

            SmsRetentionScheduler scheduler = new SmsRetentionScheduler(
                    smsRepository, recipientRepository, transactionManager, lock);
            ReflectionTestUtils.setField(scheduler, "months", 1);
            scheduler.purgeExpiredHistory();
            entityManager.clear();

            assertThat(smsRepository.count()).isEqualTo(3);
            Mockito.verify(lease, Mockito.times(2)).acquireTransactionBarrier(Mockito.any());
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("남은 SMS 이력 정리를 중단"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    private SmsRetentionScheduler scheduler(int months) {
        SmsRetentionScheduler scheduler = new SmsRetentionScheduler(smsRepository, recipientRepository, transactionManager);
        ReflectionTestUtils.setField(scheduler, "months", months);
        return scheduler;
    }

    private Sms dispatch(String content, LocalDateTime createdAt, String... recipients) {
        Sms sms = smsRepository.saveAndFlush(Sms.builder().sndngTelno("0212345678").sndngCn(content).build());
        for (String recipient : recipients) {
            recipientRepository.saveAndFlush(SmsRecptn.builder().smsTrsmSn(sms.getSmsTrsmSn())
                    .rcptnTelno(recipient).rsltCd("S").build());
        }
        entityManager.createNativeQuery("UPDATE tb_sms_info SET crt_dt = :createdAt WHERE sms_trsm_sn = :id")
                .setParameter("createdAt", createdAt)
                .setParameter("id", sms.getSmsTrsmSn())
                .executeUpdate();
        return sms;
    }
}
