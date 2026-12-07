package nuri.business.service.user;

import nuri.business.domain.user.entity.PasswordChangeHistory;
import nuri.business.domain.user.repository.PasswordChangeHistoryRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** 최근 비밀번호 재사용 금지 — 로그인 정책의 선택 항목. 기본은 꺼져 있어 이력 표를 읽지도 쓰지도 않는다. */
@DisplayName("PasswordReuseGuard — 최근 비밀번호 재사용 금지")
class PasswordReuseGuardTest {

    private final PasswordChangeHistoryRepository histories = mock(PasswordChangeHistoryRepository.class);
    private final PasswordEncoder encoder = mock(PasswordEncoder.class);

    private static PasswordChangeHistory history(long sn, String hash) {
        PasswordChangeHistory row = PasswordChangeHistory.create("E1", hash, "u1", LocalDateTime.of(2026, 12, 1, 9, 0));
        ReflectionTestUtils.setField(row, "pswdChgHstrySn", sn);
        return row;
    }

    @Test
    @DisplayName("개수는 0(끔)~10 이고, 켜면 저장소와 해시 비교기가 있어야 한다")
    void validatesTheConfiguredCount() {
        assertThatThrownBy(() -> new PasswordReuseGuard(histories, encoder, -1))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("password-history-count");
        assertThatThrownBy(() -> new PasswordReuseGuard(histories, encoder, PasswordReuseGuard.MAX_HISTORY_COUNT + 1))
                .isInstanceOf(IllegalStateException.class);
        assertThat(new PasswordReuseGuard(histories, encoder, PasswordReuseGuard.MAX_HISTORY_COUNT).enabled()).isTrue();
        assertThatThrownBy(() -> new PasswordReuseGuard(null, encoder, 3)).isInstanceOf(NullPointerException.class);
        assertThatThrownBy(() -> new PasswordReuseGuard(histories, null, 3)).isInstanceOf(NullPointerException.class);
        assertThat(PasswordReuseGuard.DISABLED.enabled()).isFalse();
    }

    @Test
    @DisplayName("꺼져 있으면 이력을 읽지도 남기지도 않는다")
    void disabledTouchesNothing() {
        PasswordReuseGuard off = new PasswordReuseGuard(histories, encoder, 0);

        assertThat(off.recentHashes("E1")).isEmpty();
        off.recordReplaced("E1", "old-hash", false, "u1");

        assertThat(off.enabled()).isFalse();
        verifyNoInteractions(histories, encoder);
    }

    @Test
    @DisplayName("최근 해시를 정한 개수만큼 최근 것부터 읽는다")
    void readsTheConfiguredNumberOfRecentHashes() {
        PasswordReuseGuard guard = new PasswordReuseGuard(histories, encoder, 3);
        when(histories.findByUserInsdIdntfrOrderByPswdChgHstrySnDesc("E1", PageRequest.of(0, 3)))
                .thenReturn(List.of(history(9, "h9"), history(8, "h8")));

        assertThat(guard.recentHashes("E1")).containsExactly("h9", "h8");
    }

    @Test
    @DisplayName("같은 해시를 찾아도 끝까지 대조하고, 읽을 수 없는 옛 형식은 같지 않은 것으로 본다")
    void comparesEveryHashWithoutShortCircuit() {
        PasswordReuseGuard guard = new PasswordReuseGuard(histories, encoder, 3);
        when(encoder.matches("new", "h1")).thenReturn(true);
        when(encoder.matches("new", "legacy")).thenThrow(new IllegalArgumentException("unsupported"));
        when(encoder.matches("new", "h3")).thenReturn(false);

        assertThat(guard.reusesAny("new", List.of("h1", "legacy", "h3"))).isTrue();
        verify(encoder).matches("new", "legacy");
        verify(encoder).matches("new", "h3");

        assertThat(guard.reusesAny("new", List.of("legacy", "h3"))).isFalse();
        assertThat(guard.reusesAny("new", List.of())).isFalse();
    }

    @Test
    @DisplayName("본인이 고른 비밀번호가 바뀌면 그 해시를 남기고, 개수를 넘친 오래된 행을 지운다")
    void recordsTheReplacedHashAndTrimsOlderRows() {
        PasswordReuseGuard guard = new PasswordReuseGuard(histories, encoder, 2);
        when(histories.findByUserInsdIdntfrOrderByPswdChgHstrySnDesc("E1", PageRequest.of(0, 2)))
                .thenReturn(List.of(history(12, "old-hash"), history(7, "older")));

        guard.recordReplaced("E1", "old-hash", false, "u1");

        ArgumentCaptor<PasswordChangeHistory> saved = ArgumentCaptor.forClass(PasswordChangeHistory.class);
        verify(histories).saveAndFlush(saved.capture());
        assertThat(saved.getValue().getUserInsdIdntfr()).isEqualTo("E1");
        assertThat(saved.getValue().getUserEnpswd()).isEqualTo("old-hash");
        assertThat(saved.getValue().getFrstRgtrId()).isEqualTo("u1");
        assertThat(saved.getValue().getCrtDt()).isNotNull();
        verify(histories).deleteOlderThan("E1", 7L);
    }

    @Test
    @DisplayName("아직 개수를 채우지 않았으면 지우지 않는다")
    void keepsRowsBelowTheLimit() {
        PasswordReuseGuard guard = new PasswordReuseGuard(histories, encoder, 3);
        when(histories.findByUserInsdIdntfrOrderByPswdChgHstrySnDesc("E1", PageRequest.of(0, 3)))
                .thenReturn(List.of(history(12, "old-hash")));

        guard.recordReplaced("E1", "old-hash", false, null);

        verify(histories).saveAndFlush(any(PasswordChangeHistory.class));
        verify(histories, never()).deleteOlderThan(anyString(), anyLong());
    }

    @Test
    @DisplayName("관리자가 정한 임시 비밀번호나 해시가 없는 행은 남기지 않는다")
    void skipsTemporaryOrMissingHashes() {
        PasswordReuseGuard guard = new PasswordReuseGuard(histories, encoder, 3);

        guard.recordReplaced("E1", "temp-hash", true, "u1");
        guard.recordReplaced("E1", null, false, "u1");

        verifyNoInteractions(histories);
    }
}
