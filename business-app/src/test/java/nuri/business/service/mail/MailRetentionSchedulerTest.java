package nuri.business.service.mail;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDateTime;
import java.util.List;
import java.util.function.Consumer;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import nuri.business.domain.config.JpaConfig;
import nuri.business.domain.mail.SentMail;
import nuri.business.domain.mail.SentMailRepository;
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
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/** 메일 발송 이력 보존 정리 — 기간이 지난 확정(S·F) 발송만 지우고, 대기·미확정·미설정은 건드리지 않는다. */
@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("MailRetentionScheduler")
class MailRetentionSchedulerTest {

    @TestConfiguration
    static class QuerydslTestConfig {
        @Bean
        JPAQueryFactory jpaQueryFactory(EntityManager entityManager) {
            return new JPAQueryFactory(entityManager);
        }
    }

    @Autowired private SentMailRepository mailRepository;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private EntityManager entityManager;

    @Test
    @DisplayName("기간이 지난 성공·실패 발송만 지우고, 기간 안의 발송과 대기·결과 미확정 발송은 남긴다")
    void purgesOnlyExpiredFinishedDispatches() {
        LocalDateTime old = ServiceTime.now().minusMonths(7);
        SentMail sent = mail("S", old);
        SentMail failed = mail("F", old);
        SentMail uncertain = mail("U", old);
        SentMail queued = mail("Q", old);
        SentMail inFlight = mail("P", old);
        SentMail recent = mail("S", ServiceTime.now().minusMonths(5));

        scheduler(6).purgeExpiredHistory();
        entityManager.clear();

        assertThat(mailRepository.findById(sent.getEmlDsptchSn())).isEmpty();
        assertThat(mailRepository.findById(failed.getEmlDsptchSn())).isEmpty();
        assertThat(mailRepository.findById(uncertain.getEmlDsptchSn())).isPresent();
        assertThat(mailRepository.findById(queued.getEmlDsptchSn())).isPresent();
        assertThat(mailRepository.findById(inFlight.getEmlDsptchSn())).isPresent();
        assertThat(mailRepository.findById(recent.getEmlDsptchSn())).isPresent();
    }

    @Test
    @DisplayName("기간이 지난 확정 발송이라도 첨부가 있으면 지우지 않는다 — 그 행이 첨부의 개인 참조다")
    void keepsExpiredDispatchesThatCarryAnAttachment() {
        LocalDateTime old = ServiceTime.now().minusYears(2);
        SentMail withAttachment = mailRepository.saveAndFlush(SentMail.builder().emlTtl("보존 시험").emlCn("본문")
                .rcvrNm("수신자").dsptchRsltCd("S").atchFileSn(990_001L).build());
        entityManager.createNativeQuery("UPDATE tb_email_dsptch_manage SET crt_dt = :old, dsptch_dt = :old WHERE eml_dsptch_sn = :id")
                .setParameter("old", old).setParameter("id", withAttachment.getEmlDsptchSn()).executeUpdate();
        SentMail plain = mail("S", old);

        scheduler(6).purgeExpiredHistory();
        entityManager.clear();

        assertThat(mailRepository.findById(withAttachment.getEmlDsptchSn())).isPresent();
        assertThat(mailRepository.findById(plain.getEmlDsptchSn())).isEmpty();
    }

    @Test
    @DisplayName("오래전에 만든 발송이라도 최근에 재발송해 결과가 확정됐으면 마지막 시도 시각으로 판정해 남긴다")
    void keepsAnOldDispatchThatWasResentRecently() {
        SentMail resent = mail("S", ServiceTime.now().minusMonths(1), ServiceTime.now().minusYears(2));

        scheduler(6).purgeExpiredHistory();
        entityManager.clear();

        assertThat(mailRepository.findById(resent.getEmlDsptchSn())).isPresent();
    }

    /**
     * 시험 트랜잭션 밖에서 실제로 커밋해 본다 — 시험 트랜잭션 안에서는 모든 묶음이 그 하나에 합류해 묶음별 커밋을 보이지 못한다.
     * 후보·판정·정리는 이 시험이 만든 행 번호로만 한다 — 묶음 크기를 자르기 전에 후보를 좁혀, 같은 DB 에 커밋된 다른 만료 행을
     * 지우지 않는다(시험 밖 행 하나를 두고 남는지 본다). 둘째 묶음은 실제로 지운 뒤 실패해, 그 삭제가 되돌아가는지도 본다.
     */
    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    @DisplayName("묶음마다 따로 커밋한다 — 두 번째 묶음이 지운 뒤 실패하면 그 묶음만 되돌아가고 첫 묶음의 삭제는 남는다")
    void commitsEachBatchInItsOwnTransaction() {
        LocalDateTime old = ServiceTime.now().minusYears(2);
        // 한 준비 트랜잭션에서 만든다 — 준비가 실패하면 함께 되돌아가 정리되지 않은 행이 남지 않는다.
        List<Long> rows = new TransactionTemplate(transactionManager).execute(status -> {
            List<Long> ids = new java.util.ArrayList<>();
            for (int i = 0; i < MailRetentionScheduler.BATCH_SIZE + 4; i++) {
                ids.add(mail("S", old).getEmlDsptchSn());
            }
            return ids;
        });
        // 첫 행은 시험 밖 행으로 둔다 — 번호가 가장 작아, 후보를 좁히지 않으면 첫 묶음에 섞인다.
        Long outsider = rows.getFirst();
        List<Long> created = rows.subList(1, rows.size());
        java.util.Set<Long> mine = java.util.Set.copyOf(created);
        try {
            SentMailRepository repository = Mockito.mock(SentMailRepository.class);
            Mockito.when(repository.findFinishedIdsBefore(Mockito.any(), Mockito.any()))
                    .thenAnswer(call -> mailRepository.findFinishedIdsBefore(call.getArgument(0),
                                    org.springframework.data.domain.Pageable.unpaged()).stream()
                            .filter(mine::contains)
                            .limit(call.<org.springframework.data.domain.Pageable>getArgument(1).getPageSize())
                            .toList());
            Mockito.when(repository.deleteFinishedByIdIn(Mockito.any(), Mockito.any()))
                    .thenAnswer(call -> mailRepository.deleteFinishedByIdIn(call.getArgument(0), call.getArgument(1)))
                    .thenAnswer(call -> {
                        assertThat(mailRepository.deleteFinishedByIdIn(call.getArgument(0), call.getArgument(1))).isEqualTo(3);
                        throw new IllegalStateException("second batch failed");
                    });

            MailRetentionScheduler scheduler = new MailRetentionScheduler(repository, transactionManager);
            ReflectionTestUtils.setField(scheduler, "months", 1);
            assertThatThrownBy(scheduler::purgeExpiredHistory).hasMessageContaining("second batch failed");

            assertThat(mailRepository.findAllById(created)).as("the first batch stays deleted, the failed one rolls back")
                    .hasSize(3);
            assertThat(mailRepository.findById(outsider)).as("a row this test did not create stays").isPresent();
        } finally {
            mailRepository.deleteAllByIdInBatch(rows);
        }
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    @DisplayName("묶음 상한은 설정으로 바꾸고, 상한에 닿아 남은 행이 있으면 WARN 으로 알린다")
    @org.junit.jupiter.api.extension.ExtendWith(org.springframework.boot.test.system.OutputCaptureExtension.class)
    void configuredCapWarnsWhenRowsRemain(org.springframework.boot.test.system.CapturedOutput output) {
        SentMailRepository repository = Mockito.mock(SentMailRepository.class);
        // 늘 가득 찬 묶음을 돌려준다 — 상한까지 돌고도 남은 행이 있는 회차다.
        Mockito.when(repository.findFinishedIdsBefore(Mockito.any(), Mockito.any()))
                .thenAnswer(call -> java.util.stream.LongStream
                        .rangeClosed(1, call.<org.springframework.data.domain.Pageable>getArgument(1).getPageSize()).boxed().toList());
        Mockito.when(repository.deleteFinishedByIdIn(Mockito.any(), Mockito.any()))
                .thenAnswer(call -> call.<List<Long>>getArgument(0).size());

        MailRetentionScheduler scheduler = new MailRetentionScheduler(repository, transactionManager);
        ReflectionTestUtils.setField(scheduler, "months", 1);
        ReflectionTestUtils.setField(scheduler, "maxBatchesPerRun", 2);
        scheduler.purgeExpiredHistory();

        Mockito.verify(repository, Mockito.times(2)).deleteFinishedByIdIn(Mockito.any(), Mockito.any());
        // 문구만 보면 같은 문구의 INFO 로 바뀌어도 통과한다 — 그 줄의 수준까지 본다.
        assertThat(output.getOut().lines().filter(line -> line.contains("[mail-retention] 한 회차 상한")).toList())
                .singleElement().asString().contains(" WARN ");
    }

    @Test
    @DisplayName("발송 시각이 없는 옛 행은 등록 시각으로 기간을 판정한다")
    void fallsBackToCreationTimeWhenDispatchTimeIsMissing() {
        SentMail legacyOld = mail("S", null, ServiceTime.now().minusYears(2));
        SentMail legacyRecent = mail("S", null, ServiceTime.now().minusMonths(1));

        scheduler(6).purgeExpiredHistory();
        entityManager.clear();

        assertThat(mailRepository.findById(legacyOld.getEmlDsptchSn())).isEmpty();
        assertThat(mailRepository.findById(legacyRecent.getEmlDsptchSn())).isPresent();
    }

    @Test
    @DisplayName("읽은 뒤 재발송으로 대기가 된 행은 같은 묶음에 들어 있어도 지우지 않는다")
    void keepsARowRequeuedAfterItWasRead() {
        LocalDateTime cutoff = ServiceTime.now().minusMonths(6);
        SentMail failed = mail("F", ServiceTime.now().minusMonths(7));
        List<Long> ids = mailRepository.findFinishedIdsBefore(cutoff, PageRequest.of(0, MailRetentionScheduler.BATCH_SIZE));
        assertThat(ids).contains(failed.getEmlDsptchSn());

        entityManager.createNativeQuery("UPDATE tb_email_dsptch_manage SET dsptch_rslt_cd = 'Q', dsptch_dt = :now "
                        + "WHERE eml_dsptch_sn = :id")
                .setParameter("now", ServiceTime.now()).setParameter("id", failed.getEmlDsptchSn()).executeUpdate();

        assertThat(mailRepository.deleteFinishedByIdIn(ids, cutoff)).isZero();
        entityManager.clear();
        assertThat(mailRepository.findById(failed.getEmlDsptchSn())).isPresent();
    }

    @Test
    @DisplayName("읽은 뒤 재발송이 곧바로 끝나 최근 확정(S)이 된 행은 지우는 쿼리가 시각을 다시 보아 남긴다")
    void keepsARowResentAndFinishedAfterItWasRead() {
        LocalDateTime cutoff = ServiceTime.now().minusMonths(6);
        SentMail failed = mail("F", ServiceTime.now().minusMonths(7));
        List<Long> ids = mailRepository.findFinishedIdsBefore(cutoff, PageRequest.of(0, MailRetentionScheduler.BATCH_SIZE));
        assertThat(ids).contains(failed.getEmlDsptchSn());

        entityManager.createNativeQuery("UPDATE tb_email_dsptch_manage SET dsptch_rslt_cd = 'S', dsptch_dt = :now "
                        + "WHERE eml_dsptch_sn = :id")
                .setParameter("now", ServiceTime.now()).setParameter("id", failed.getEmlDsptchSn()).executeUpdate();

        assertThat(mailRepository.deleteFinishedByIdIn(ids, cutoff)).isZero();
        entityManager.clear();
        assertThat(mailRepository.findById(failed.getEmlDsptchSn())).isPresent();
    }

    @Test
    @DisplayName("지우는 쿼리는 첨부가 있는 행을 번호로 받아도 지우지 않는다")
    void deleteQueryRefusesAnAttachmentRowEvenByItsId() {
        LocalDateTime old = ServiceTime.now().minusYears(2);
        SentMail withAttachment = mailRepository.saveAndFlush(SentMail.builder().emlTtl("보존 시험").emlCn("본문")
                .rcvrNm("수신자").dsptchRsltCd("S").atchFileSn(990_002L).build());
        entityManager.createNativeQuery("UPDATE tb_email_dsptch_manage SET crt_dt = :old, dsptch_dt = :old WHERE eml_dsptch_sn = :id")
                .setParameter("old", old).setParameter("id", withAttachment.getEmlDsptchSn()).executeUpdate();

        assertThat(mailRepository.deleteFinishedByIdIn(List.of(withAttachment.getEmlDsptchSn()), ServiceTime.now())).isZero();
        entityManager.clear();
        assertThat(mailRepository.findById(withAttachment.getEmlDsptchSn())).isPresent();
    }

    @Test
    @DisplayName("한 묶음보다 많이 쌓여도 한 번의 실행에서 묶음을 이어 지우고 누적 건수를 기록한다")
    void continuesAcrossBatches() {
        Logger logger = (Logger) LoggerFactory.getLogger(MailRetentionScheduler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            LocalDateTime old = ServiceTime.now().minusYears(2);
            for (int i = 0; i < MailRetentionScheduler.BATCH_SIZE + 3; i++) {
                mail(i % 2 == 0 ? "S" : "F", old);
            }

            scheduler(1).purgeExpiredHistory();
            entityManager.clear();

            assertThat(mailRepository.count()).isZero();
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("메일 발송 503건 정리"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("보존 개월이 1 미만(미설정 0·음수)이면 켜져 있어도 분산 잠금도 시도하지 않고 아무것도 지우지 않는다")
    void unsetMonthsDeletesNothing() {
        SentMail expired = mail("S", ServiceTime.now().minusYears(3));
        DistributedSchedulerLock lock = Mockito.mock(DistributedSchedulerLock.class);

        for (int months : new int[] {0, -1}) {
            MailRetentionScheduler scheduler = new MailRetentionScheduler(mailRepository, transactionManager, lock);
            ReflectionTestUtils.setField(scheduler, "months", months);
            scheduler.purgeExpiredHistory();
        }
        entityManager.clear();

        Mockito.verify(lock, Mockito.never()).runExclusive(
                Mockito.any(), Mockito.<Consumer<DistributedSchedulerLock.LockLease>>any());
        assertThat(mailRepository.findById(expired.getEmlDsptchSn())).isPresent();
    }

    @Test
    @DisplayName("다른 노드가 분산 잠금을 보유 중이면 메일 이력을 삭제하지 않고 건너뛴다")
    void skipsWhenDistributedLockBusy() {
        SentMail expired = mail("S", ServiceTime.now().minusYears(3));
        DistributedSchedulerLock lock = Mockito.mock(DistributedSchedulerLock.class);
        Mockito.when(lock.runExclusive(Mockito.eq(MailRetentionScheduler.LOCK_NAME),
                Mockito.<Consumer<DistributedSchedulerLock.LockLease>>any())).thenReturn(false);

        MailRetentionScheduler scheduler = new MailRetentionScheduler(mailRepository, transactionManager, lock);
        ReflectionTestUtils.setField(scheduler, "months", 6);
        scheduler.purgeExpiredHistory();
        entityManager.clear();

        Mockito.verify(lock).runExclusive(Mockito.eq(MailRetentionScheduler.LOCK_NAME),
                Mockito.<Consumer<DistributedSchedulerLock.LockLease>>any());
        assertThat(mailRepository.findById(expired.getEmlDsptchSn())).isPresent();
    }

    @Test
    @DisplayName("배치 루프 중 분산 잠금 세션을 잃으면 첫 묶음만 처리하고 남은 묶음을 중단한다")
    void stopsRemainingBatchesWhenLockLeaseLost() {
        LocalDateTime old = ServiceTime.now().minusYears(2);
        for (int i = 0; i < MailRetentionScheduler.BATCH_SIZE + 3; i++) {
            mail("S", old);
        }

        Logger logger = (Logger) LoggerFactory.getLogger(MailRetentionScheduler.class);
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
            }).when(lock).runExclusive(Mockito.eq(MailRetentionScheduler.LOCK_NAME),
                    Mockito.<Consumer<DistributedSchedulerLock.LockLease>>any());

            MailRetentionScheduler scheduler = new MailRetentionScheduler(mailRepository, transactionManager, lock);
            ReflectionTestUtils.setField(scheduler, "months", 1);
            scheduler.purgeExpiredHistory();
            entityManager.clear();

            assertThat(mailRepository.count()).isEqualTo(3);
            Mockito.verify(lease, Mockito.times(2)).acquireTransactionBarrier(Mockito.any());
            assertThat(appender.list).extracting(ILoggingEvent::getFormattedMessage)
                    .anyMatch(msg -> msg.contains("남은 메일 이력 정리를 중단"));
        } finally {
            logger.detachAppender(appender);
        }
    }

    private MailRetentionScheduler scheduler(int months) {
        MailRetentionScheduler scheduler = new MailRetentionScheduler(mailRepository, transactionManager);
        ReflectionTestUtils.setField(scheduler, "months", months);
        return scheduler;
    }

    private SentMail mail(String result, LocalDateTime dispatchedAt) {
        return mail(result, dispatchedAt, dispatchedAt);
    }

    private SentMail mail(String result, LocalDateTime dispatchedAt, LocalDateTime createdAt) {
        SentMail mail = mailRepository.saveAndFlush(SentMail.builder().emlTtl("보존 시험").emlCn("본문")
                .rcvrNm("수신자").dsptchRsltCd(result).build());
        entityManager.createNativeQuery("UPDATE tb_email_dsptch_manage SET crt_dt = :createdAt WHERE eml_dsptch_sn = :id")
                .setParameter("createdAt", createdAt).setParameter("id", mail.getEmlDsptchSn()).executeUpdate();
        var dispatch = dispatchedAt == null
                ? entityManager.createNativeQuery("UPDATE tb_email_dsptch_manage SET dsptch_dt = NULL WHERE eml_dsptch_sn = :id")
                : entityManager.createNativeQuery("UPDATE tb_email_dsptch_manage SET dsptch_dt = :dispatchedAt WHERE eml_dsptch_sn = :id")
                        .setParameter("dispatchedAt", dispatchedAt);
        dispatch.setParameter("id", mail.getEmlDsptchSn()).executeUpdate();
        return mail;
    }
}
