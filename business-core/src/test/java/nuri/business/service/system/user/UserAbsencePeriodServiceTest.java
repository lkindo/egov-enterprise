package nuri.business.service.system.user;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import java.time.LocalDate;
import java.util.Collections;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.entity.UserAbsencePeriod;
import nuri.business.domain.user.repository.UserAbsencePeriodRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.service.user.dto.AbsentTodayDto;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

@DisplayName("부재 기간")
class UserAbsencePeriodServiceTest {

    private static final LocalDate FROM = LocalDate.of(2026, 12, 28);
    private static final LocalDate TO = LocalDate.of(2026, 12, 30);

    private final UserAbsencePeriodRepository periods = mock(UserAbsencePeriodRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final SensitiveAuditPort audit = mock(SensitiveAuditPort.class);
    private final UserAbsencePeriodService service = new UserAbsencePeriodService(periods, users, audit);

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static void signIn(String loginId, String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId(loginId).esntlId("E_" + loginId).userNm(loginId)
                .password("test").permissions(List.of(permissions)).enabled(true).lockAt("N")
                .authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @Test
    @DisplayName("승인한 사람의 권한을 보지 않고 확정된 기간을 더하며 감사 원장은 건드리지 않는다")
    void registersPeriod() {
        given(users.findByEsntlIdForUpdate("USER_A")).willReturn(Optional.of(mock(User.class)));

        assertThat(service.register("USER_A", FROM, TO, "APPROVAL-1")).isTrue();

        ArgumentCaptor<UserAbsencePeriod> saved = ArgumentCaptor.forClass(UserAbsencePeriod.class);
        verify(periods).save(saved.capture());
        assertThat(saved.getValue().getAbsnBgngYmd()).isEqualTo("20261228");
        assertThat(saved.getValue().getAbsnEndYmd()).isEqualTo("20261230");
        assertThat(saved.getValue().getBssDocNo()).isEqualTo("APPROVAL-1");
        assertThat(saved.getValue().isCancelled()).isFalse();
        verifyNoInteractions(audit);
    }

    @Test
    @DisplayName("계정이 이미 삭제됐거나 같은 문서로 더했으면 아무것도 더하지 않는다")
    void skipsMissingUserAndRepeatedDocument() {
        given(users.findByEsntlIdForUpdate("GONE")).willReturn(Optional.empty());
        given(users.findByEsntlIdForUpdate("USER_A")).willReturn(Optional.of(mock(User.class)));
        given(periods.existsByBssDocNo("APPROVAL-1")).willReturn(true);

        assertThat(service.register("GONE", FROM, TO, "APPROVAL-2")).isFalse();
        assertThat(service.register("USER_A", FROM, TO, "APPROVAL-1")).isFalse();
        verify(periods, never()).save(any());
    }

    @Test
    @DisplayName("부재를 보는 사람에게는 오늘 부재인 사람만 알려 주고 권한과 한 번의 수를 본다")
    void tellsOnlyWhoIsAbsentToday() {
        given(periods.findUserIdsAbsentOn(List.of("USER_A", "USER_B"), UserAbsencePeriod.todayYmd())).willReturn(List.of("USER_A"));

        signIn("admin", "ABSENCE_READ");
        assertThat(service.absentToday(List.of("USER_A", "USER_B")))
                .isEqualTo(new AbsentTodayDto(UserAbsencePeriod.todayYmd(), List.of("USER_A")));
        assertThat(service.absentToday(List.of()).userIds()).isEmpty();
        assertThatThrownBy(() -> service.absentToday(Collections.nCopies(101, "USER_A"))).isInstanceOf(BusinessException.class);

        signIn("admin", "USER_READ");
        assertRefused(() -> service.absentToday(List.of("USER_A")), CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    @DisplayName("오늘을 포함한 기간은 겹친 것까지 모두 끝내고 행은 남긴다")
    void endsEveryPeriodOfToday() {
        UserAbsencePeriod first = UserAbsencePeriod.create("USER_A", "20261228", "20261230", "APPROVAL-1");
        UserAbsencePeriod second = UserAbsencePeriod.create("USER_A", "20261229", "20261231", "APPROVAL-2");
        given(periods.findOnForUpdate("USER_A", UserAbsencePeriod.todayYmd())).willReturn(List.of(first, second));

        signIn("admin", "ABSENCE_READ");
        String today = UserAbsencePeriod.todayYmd();
        assertRefused(() -> service.endToday("USER_A", today), CommonErrorCode.ACCESS_DENIED);
        assertThat(first.isCancelled()).isFalse();

        signIn("admin", "ABSENCE_UPDATE");
        for (String staleDay : new String[] {"20200101", null}) {
            assertRefused(() -> service.endToday("USER_A", staleDay), CommonErrorCode.CONCURRENT_MODIFICATION);
        }
        assertThat(first.isCancelled()).as("다른 날에 읽은 화면으로는 끝내지 못한다").isFalse();
        clearInvocations(users);
        clearInvocations(periods);
        service.endToday("USER_A", today);
        InOrder order = inOrder(users, periods);
        order.verify(users).findByEsntlIdForUpdate("USER_A");
        order.verify(periods).findOnForUpdate("USER_A", today);
        assertThat(List.of(first, second)).allMatch(UserAbsencePeriod::isCancelled);
        verify(audit).recordMutation("USER_ABSENCE_PERIOD_END", "USER_A");
        verify(periods, never()).delete(any());

        assertRefused(() -> service.endToday("USER_B", today), CommonErrorCode.INVALID_STATE);
    }

    @Test
    @DisplayName("부재 표시는 본인만, 남아 있을 때만 거둔다")
    void applicantWithdrawsOwnPeriod() {
        String today = UserAbsencePeriod.todayYmd();
        UserAbsencePeriod mine = UserAbsencePeriod.create("E_kim", today, today, "APPROVAL-1");
        UserAbsencePeriod other = UserAbsencePeriod.create("E_lee", today, today, "APPROVAL-2");
        UserAbsencePeriod past = UserAbsencePeriod.create("E_kim", "20200101", "20200102", "APPROVAL-3");
        given(periods.findByBssDocNoForUpdate("APPROVAL-1")).willReturn(Optional.of(mine));
        given(periods.findByBssDocNoForUpdate("APPROVAL-2")).willReturn(Optional.of(other));
        given(periods.findByBssDocNoForUpdate("APPROVAL-3")).willReturn(Optional.of(past));
        given(periods.findByBssDocNo("APPROVAL-1")).willReturn(Optional.of(mine));
        given(periods.findByBssDocNo("APPROVAL-3")).willReturn(Optional.of(past));
        signIn("kim");

        assertRefused(() -> service.withdraw("E_lee", "APPROVAL-2"), CommonErrorCode.ACCESS_DENIED);
        assertRefused(() -> service.withdraw("E_kim", "APPROVAL-2"), CommonErrorCode.INVALID_STATE);
        assertRefused(() -> service.withdraw("E_kim", "APPROVAL-3"), CommonErrorCode.INVALID_STATE);
        assertThat(service.remains("APPROVAL-3")).isFalse();
        assertThat(service.remains("APPROVAL-1")).isTrue();

        service.withdraw("E_kim", "APPROVAL-1");
        assertThat(mine.isCancelled()).isTrue();
        assertThat(other.isCancelled()).isFalse();
        assertThat(service.remains("APPROVAL-1")).isFalse();
        verify(audit).recordMutation("USER_ABSENCE_PERIOD_WITHDRAW", "APPROVAL-1");
        assertRefused(() -> service.withdraw("E_kim", "APPROVAL-1"), CommonErrorCode.INVALID_STATE);
    }

    private static void assertRefused(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, CommonErrorCode expected) {
        assertThatThrownBy(call).isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(expected));
    }
}
