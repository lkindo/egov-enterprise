package nuri.business.service.sms;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;

@DisplayName("SmsReceiptReconciler")
class SmsReceiptReconcilerTest {

    @Test
    @DisplayName("분산 잠금 소유 스레드에서 대사를 동기 실행하고 잠금 임대 여부를 전달한다")
    void runsSynchronouslyOnLockOwningThreadAndForwardsLeaseState() {
        SmsAsyncProcessor processor = mock(SmsAsyncProcessor.class);
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        DistributedSchedulerLock.LockLease lease = mock(DistributedSchedulerLock.LockLease.class);
        when(lease.isHeld()).thenReturn(true, false);

        AtomicReference<Thread> lockThread = new AtomicReference<>();
        AtomicReference<Thread> workerThread = new AtomicReference<>();
        AtomicBoolean sawHeldTrue = new AtomicBoolean();
        AtomicBoolean sawHeldFalse = new AtomicBoolean();
        AtomicBoolean finishedBeforeUnlock = new AtomicBoolean();

        doAnswer(invocation -> {
            BooleanSupplier shouldContinue = invocation.getArgument(0);
            workerThread.set(Thread.currentThread());
            sawHeldTrue.set(shouldContinue.getAsBoolean());
            sawHeldFalse.set(!shouldContinue.getAsBoolean());
            finishedBeforeUnlock.set(true);
            return null;
        }).when(processor).reconcilePendingNow(any());

        when(lock.runExclusive(eq(SmsReceiptReconciler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any())).thenAnswer(invocation -> {
            Consumer<DistributedSchedulerLock.LockLease> task = invocation.getArgument(1);
            lockThread.set(Thread.currentThread());
            task.accept(lease);
            assertThat(finishedBeforeUnlock).isTrue();
            return true;
        });

        new SmsReceiptReconciler(processor, lock).reconcile();

        verify(lock).runExclusive(eq(SmsReceiptReconciler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());
        verify(processor).reconcilePendingNow(any());
        assertThat(workerThread.get()).isSameAs(lockThread.get());
        assertThat(sawHeldTrue).isTrue();
        assertThat(sawHeldFalse).isTrue();
    }

    @Test
    @DisplayName("다른 인스턴스가 잠금을 보유해 실행이 생략되면 대사를 호출하지 않는다")
    void skipsWhenClusterLockUnavailable() {
        SmsAsyncProcessor processor = mock(SmsAsyncProcessor.class);
        DistributedSchedulerLock lock = mock(DistributedSchedulerLock.class);
        when(lock.runExclusive(eq(SmsReceiptReconciler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any())).thenReturn(false);

        new SmsReceiptReconciler(processor, lock).reconcile();

        verify(lock).runExclusive(eq(SmsReceiptReconciler.LOCK_NAME),
                ArgumentMatchers.<Consumer<DistributedSchedulerLock.LockLease>>any());
        verify(processor, never()).reconcilePendingNow(any());
        verify(processor, never()).reconcilePending();
    }

    @Test
    @DisplayName("동기 대사 중 발생한 런타임 예외는 외부 스케줄러로 전파하지 않는다")
    void absorbsRuntimeFailure() {
        SmsAsyncProcessor processor = mock(SmsAsyncProcessor.class);
        doThrow(new IllegalStateException("provider failure")).when(processor).reconcilePendingNow(any());

        assertThatCode(() -> new SmsReceiptReconciler(processor).reconcile()).doesNotThrowAnyException();
    }
}
