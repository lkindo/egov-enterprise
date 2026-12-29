package nuri.business.service.auth;

import nuri.foundation.core.persistence.DistributedSchedulerLock;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("끝난 권한 배정의 예약 정리")
class AuthorizationExpirySchedulerTest {

    @Test
    @DisplayName("한 묶음을 채운 동안만 이어서 지운다")
    void continuesWhileBatchesAreFull() {
        int batch = AuthorizationExpiryScheduler.BATCH_SIZE;
        var administration = mock(AuthorizationAdministrationService.class);
        when(administration.removeExpiredMemberships(batch)).thenReturn(batch, batch, 3);

        new AuthorizationExpiryScheduler(administration, DistributedSchedulerLock.inJvmOnly()).removeExpired();

        verify(administration, times(3)).removeExpiredMemberships(batch);
    }
}
