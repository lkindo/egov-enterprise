package nuri.business.service.system.job;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;
import nuri.business.domain.system.job.DurableJob;
import nuri.business.domain.system.job.DurableJobRepository;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.persistence.VendorSqlDialect;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class DurableWorkServiceTest {

    private final DurableJobRepository repository = mock(DurableJobRepository.class);
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final VendorSqlDialect vendorSql = mock(VendorSqlDialect.class);
    private final DurableWorkService service = new DurableWorkService(repository, jdbc, vendorSql);

    @Test
    @DisplayName("신규 작업은 SHA-256 네임스페이스 잠금 뒤 PENDING 상태로 즉시 flush 저장한다")
    void enqueueLocksAndSavesNewPendingJob() throws Exception {
        UUID key = UUID.fromString("12345678-1234-5678-9012-1234567890ab");
        DurableWork work = new DurableWork(key, "FILE_DELETE", "{\"path\":\"a/b\"}");
        long expectedLockKey = ByteBuffer.wrap(
                MessageDigest.getInstance("SHA-256")
                        .digest(("nuri.durable-work.v1:" + key).getBytes(StandardCharsets.UTF_8)))
                .getLong();
        when(repository.findByJobMngNo(key.toString())).thenReturn(Optional.empty());

        service.enqueue(work);

        verify(vendorSql).lockForTransaction(jdbc, expectedLockKey);
        ArgumentCaptor<DurableJob> captor = ArgumentCaptor.forClass(DurableJob.class);
        verify(repository).saveAndFlush(captor.capture());
        DurableJob saved = captor.getValue();
        assertThat(saved.getJobMngNo()).isEqualTo(key.toString());
        assertThat(saved.getJobSeNm()).isEqualTo("FILE_DELETE");
        assertThat(saved.getJobCn()).isEqualTo("{\"path\":\"a/b\"}");
        assertThat(saved.getPrcsSttsNm()).isEqualTo("PENDING");
        assertThat(saved.work()).isEqualTo(work);
    }

    @Test
    @DisplayName("같은 key와 payload의 enqueue 재호출은 멱등 통과하고 다른 payload는 거부한다")
    void enqueueAcceptsIdenticalExistingAndRejectsDifferentPayload() {
        UUID key = UUID.randomUUID();
        DurableWork existingWork = new DurableWork(key, "MAIL_SEND", "{\"id\":1}");
        DurableJob existing = DurableJob.pending(existingWork, LocalDateTime.now());
        when(repository.findByJobMngNo(key.toString())).thenReturn(Optional.of(existing));

        service.enqueue(existingWork);
        verify(repository, never()).saveAndFlush(any());

        DurableWork conflicting = new DurableWork(key, "MAIL_SEND", "{\"id\":2}");
        assertThatThrownBy(() -> service.enqueue(conflicting))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    @DisplayName("enqueueOnce는 입력과 factory를 먼저 검증하고 기존 키가 있으면 factory를 호출하지 않는다")
    void enqueueOncePrevalidatesAndSkipsFactoryOnDuplicateOrTypeMismatch() {
        UUID key = UUID.randomUUID();
        AtomicBoolean factoryCalled = new AtomicBoolean(false);
        Supplier<String> guardedFactory = () -> {
            factoryCalled.set(true);
            return "{\"v\":1}";
        };

        assertThatThrownBy(() -> service.enqueueOnce(null, "TYPE_A", guardedFactory))
                .isInstanceOf(NullPointerException.class);
        assertThatThrownBy(() -> service.enqueueOnce(key, "invalid-type", guardedFactory))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.enqueueOnce(key, "TYPE_A", null))
                .isInstanceOf(NullPointerException.class);
        assertThat(factoryCalled).isFalse();
        verifyNoInteractions(vendorSql, repository);

        DurableWork existingWork = new DurableWork(key, "TYPE_A", "{\"v\":99}");
        when(repository.findByJobMngNo(key.toString()))
                .thenReturn(Optional.of(DurableJob.pending(existingWork, LocalDateTime.now())));

        assertThat(service.enqueueOnce(key, "TYPE_A", guardedFactory)).isEqualTo(existingWork);
        assertThat(factoryCalled).isFalse();
        verify(repository, never()).saveAndFlush(any());

        assertThatThrownBy(() -> service.enqueueOnce(key, "TYPE_B", guardedFactory))
                .isInstanceOf(IllegalStateException.class);
        assertThat(factoryCalled).isFalse();
    }

    @Test
    @DisplayName("enqueueOnce는 신규 작업일 때만 factory를 실행해 payload 검증 후 저장한다")
    void enqueueOnceInvokesFactoryAndSavesWhenAbsent() {
        UUID key = UUID.randomUUID();
        when(repository.findByJobMngNo(key.toString())).thenReturn(Optional.empty());

        DurableWork result = service.enqueueOnce(key, "SMS_SEND", () -> "{\"to\":\"masked\"}");

        assertThat(result).isEqualTo(new DurableWork(key, "SMS_SEND", "{\"to\":\"masked\"}"));
        verify(repository).saveAndFlush(any(DurableJob.class));
    }
}
