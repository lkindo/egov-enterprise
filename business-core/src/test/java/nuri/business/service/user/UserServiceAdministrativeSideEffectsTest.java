package nuri.business.service.user;

import nuri.business.domain.user.entity.Role;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.core.event.UserCredentialsChangedEvent;
import nuri.foundation.core.exception.BusinessException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

/**
 * 관리자의 사용자 변경이 남기는 보안 부작용(2026-10-19, PIT 범위 확대 — 살아남은 변이가 드러낸 단언 공백).
 *
 * <p>권한 잠금 재확인({@code lockAndAuthorize})·보호 계정 가드·재발급 토큰 폐기·자격 변경 이벤트·민감 작업 감사·마지막 관리자 보호는
 * 호출을 지워도 반환값이 바뀌지 않아, 결과만 보는 시험으로는 빠져도 모른다. 여기서 호출 자체를 단언한다.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("UserService 관리자 변경의 보안 부작용")
class UserServiceAdministrativeSideEffectsTest {

    @Mock private UserRepository userRepository;
    @Mock private nuri.business.domain.auth.RefreshTokenRepository refreshTokenRepository;
    @Mock private nuri.business.domain.login.LoginPolicyRepository loginPolicyRepository;
    @Mock private nuri.business.domain.user.repository.UserAbsenceRepository userAbsenceRepository;
    @Mock private nuri.business.domain.log.UserLogRepository userLogRepository;
    @Mock private nuri.business.domain.deptjob.DeptJobRepository deptJobRepository;
    @Mock private PasswordEncoder passwordEncoder;
    @Mock private org.springframework.context.ApplicationEventPublisher eventPublisher;
    @Mock private nuri.business.domain.user.repository.DeptManageRepository deptManageRepository;
    @Mock private nuri.business.security.authorization.AuthorizationSnapshotService authorizationSnapshots;
    @Mock private nuri.business.service.auth.AuthorizationAdministrationService authorizationAdministration;
    @Mock private nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;
    @Mock private nuri.business.domain.auth.mfa.MfaCredentialRepository mfaCredentials;
    @Mock private LoginIdReuseGuard loginIdReuseGuard;

    @InjectMocks private UserService userService;

    @BeforeEach
    void signInAsAdministrator() {
        SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("admin", "ADMIN_ESNTL", "ROLE_ADMIN"));
    }

    @AfterEach
    void clearAuthorization() {
        SecurityContextHolder.clearContext();
    }

    private static User lockedUser(String loginId, String esntlId) {
        return User.builder().userId(loginId).esntlId(esntlId).userNm("대상").pswd("old-hash")
                .lckYn("Y").lckCnt(5).userSttsCd("P").build();
    }

    @Test
    @DisplayName("관리자 비밀번호 초기화는 권한을 잠근 채 재확인하고, 보호 계정을 거르며, 임시 비밀번호·잠금 해제·토큰 폐기·감사를 남긴다")
    void adminPasswordResetLeavesEverySecuritySideEffect() {
        User target = lockedUser("target", "USR_TARGET");
        given(userRepository.findByUserId("target")).willReturn(Optional.of(target));
        given(passwordEncoder.encode("Temp1234!")).willReturn("new-hash");

        userService.updatePasswordByAdmin("target", "Temp1234!");

        verify(authorizationAdministration).lockAndAuthorize("USER_PASSWORD");
        verify(authorizationAdministration).authorizeProtectedAccountChange("USR_TARGET");
        assertThat(target.getPswd()).isEqualTo("new-hash");
        assertThat(target.isTemporaryPassword()).as("관리자가 정한 비밀번호는 임시다").isTrue();
        assertThat(target.getLckYn()).as("초기화는 잠금도 푼다").isEqualTo("N");
        assertThat(target.getLckCnt()).isZero();
        InOrder revoke = inOrder(userRepository, eventPublisher, refreshTokenRepository);
        revoke.verify(userRepository).flush();
        revoke.verify(eventPublisher).publishEvent(any(UserCredentialsChangedEvent.class));
        revoke.verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("USR_TARGET"));
        verify(sensitiveAudit).recordMutation("ADMIN_PASSWORD_RESET", "USR_TARGET");
    }

    @Test
    @DisplayName("관리자 비밀번호 초기화가 보호 계정 가드에 막히면 비밀번호·토큰·감사를 건드리지 않는다")
    void adminPasswordResetStopsAtProtectedAccountGuard() {
        User target = lockedUser("target", "USR_TARGET");
        given(userRepository.findByUserId("target")).willReturn(Optional.of(target));
        org.mockito.Mockito.doThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED))
                .when(authorizationAdministration).authorizeProtectedAccountChange("USR_TARGET");
        PasswordReuseGuard reuse = org.mockito.Mockito.mock(PasswordReuseGuard.class);
        userService.usePasswordLifecycle(PasswordExpiryPolicy.DISABLED, reuse);

        assertThatThrownBy(() -> userService.updatePasswordByAdmin("target", "Temp1234!"))
                .isInstanceOf(BusinessException.class);

        assertThat(target.getPswd()).isEqualTo("old-hash");
        verify(userRepository, org.mockito.Mockito.never()).flush();
        verifyNoInteractions(refreshTokenRepository, sensitiveAudit, reuse);
    }

    @Test
    @DisplayName("재사용 금지가 켜져 있으면 관리자 초기화도 바뀌기 전 비밀번호를 남긴다 — 초기화를 거쳐 옛 비밀번호로 돌아가지 못한다")
    void adminPasswordResetRecordsTheReplacedPassword() {
        User target = lockedUser("target", "USR_TARGET");
        given(userRepository.findByUserId("target")).willReturn(Optional.of(target));
        given(passwordEncoder.encode("Temp1234!")).willReturn("new-hash");
        PasswordReuseGuard reuse = org.mockito.Mockito.mock(PasswordReuseGuard.class);
        org.mockito.Mockito.doAnswer(invocation -> {
            assertThat(target.getPswd()).as("바뀌기 전에 남긴다").isEqualTo("old-hash");
            return null;
        }).when(reuse).recordReplaced("USR_TARGET", "old-hash", false, "admin");
        userService.usePasswordLifecycle(PasswordExpiryPolicy.DISABLED, reuse);

        userService.updatePasswordByAdmin("target", "Temp1234!");

        verify(reuse).recordReplaced("USR_TARGET", "old-hash", false, "admin");
        assertThat(target.getPswd()).isEqualTo("new-hash");
    }

    @Test
    @DisplayName("사용 기간이 지난 사용자는 상세에서 변경 필요·기간 지남으로, 임시 비밀번호는 기간 지남 없이 보인다")
    void detailCarriesTheExpiryReason() {
        java.time.ZoneId seoul = java.time.ZoneId.of("Asia/Seoul");
        java.time.LocalDateTime now = java.time.LocalDateTime.of(2026, 12, 7, 10, 0);
        PasswordExpiryPolicy ninetyDays = new PasswordExpiryPolicy(90,
                java.time.Clock.fixed(now.atZone(seoul).toInstant(), seoul));
        userService.usePasswordLifecycle(ninetyDays, PasswordReuseGuard.DISABLED);
        User stale = User.builder().userId("stale").esntlId("USR_STALE").userNm("오래된").pswd("hash")
                .chgPswdLastDt(now.minusDays(100)).build();
        User fresh = User.builder().userId("fresh").esntlId("USR_FRESH").userNm("최근").pswd("hash")
                .chgPswdLastDt(now.minusDays(1)).build();
        User temporary = User.builder().userId("temp").esntlId("USR_TEMP").userNm("임시").pswd("hash").build();
        temporary.issueTemporaryPassword("temp-hash");
        org.springframework.test.util.ReflectionTestUtils.setField(temporary, "chgPswdLastDt", now.minusDays(100));
        given(userRepository.findByUserId(org.mockito.ArgumentMatchers.anyString())).willAnswer(invocation ->
                Optional.of(switch ((String) invocation.getArgument(0)) {
                    case "stale" -> stale;
                    case "fresh" -> fresh;
                    default -> temporary;
                }));
        given(authorizationSnapshots.load(org.mockito.ArgumentMatchers.anyString())).willReturn(
                new nuri.business.security.authorization.AuthorizationSnapshotService.Snapshot(List.of(), List.of(), "v"));

        var staleDetail = userService.getUserById("stale");
        var freshDetail = userService.getUserById("fresh");
        var temporaryDetail = userService.getUserById("temp");

        assertThat(staleDetail.passwordChangeRequired()).isTrue();
        assertThat(staleDetail.passwordExpired()).isTrue();
        assertThat(freshDetail.passwordChangeRequired()).isFalse();
        assertThat(freshDetail.passwordExpired()).isFalse();
        assertThat(temporaryDetail.passwordChangeRequired()).isTrue();
        assertThat(temporaryDetail.passwordExpired()).as("이유는 임시 비밀번호다").isFalse();
    }

    @Test
    @DisplayName("잠금 해제는 상태 권한을 잠근 채 재확인하고 보호 계정을 거른 뒤 잠금만 푼다")
    void unlockRechecksAuthorityAndProtectedAccount() {
        User target = lockedUser("target", "USR_TARGET");
        given(userRepository.findByUserId("target")).willReturn(Optional.of(target));

        userService.unlockUser("target");

        verify(authorizationAdministration).lockAndAuthorize("USER_STATUS");
        verify(authorizationAdministration).authorizeProtectedAccountChange("USR_TARGET");
        assertThat(target.getLckYn()).isEqualTo("N");
        assertThat(target.getPswd()).as("잠금 해제는 비밀번호를 건드리지 않는다").isEqualTo("old-hash");
        verifyNoInteractions(refreshTokenRepository);
    }

    @Test
    @DisplayName("일괄 상태 변경은 대상마다 보호 계정을 거르고 저장한 뒤 마지막 관리자를 지킨다")
    void bulkStatusChangeGuardsEveryTargetAndTheLastManager() {
        User first = lockedUser("first", "USR_1");
        User second = lockedUser("second", "USR_2");
        given(authorizationAdministration.managerCounts()).willReturn(new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1", "M2", "M3"), java.util.Set.of("M1", "M2", "M3")));
        given(userRepository.findByUserIdIn(List.of("first", "second"))).willReturn(List.of(first, second));

        userService.updateUsersStatus(List.of("first", "second"), "D");

        verify(authorizationAdministration).lockAndAuthorize("USER_STATUS");
        verify(authorizationAdministration).authorizeProtectedAccountChange("USR_1");
        verify(authorizationAdministration).authorizeProtectedAccountChange("USR_2");
        assertThat(List.of(first.getUserSttsCd(), second.getUserSttsCd())).containsExactly("D", "D");
        InOrder save = inOrder(userRepository, authorizationAdministration);
        save.verify(userRepository).saveAllAndFlush(List.of(first, second));
        save.verify(authorizationAdministration).protectLastManager(new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1", "M2", "M3"), java.util.Set.of("M1", "M2", "M3")));
        verify(userRepository).advanceSessionCycle(List.of("USR_1", "USR_2"));
        verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("USR_1", "USR_2"));
    }

    @Test
    @DisplayName("일괄 상태 변경은 잠근 뒤 다시 읽은 값으로 상태가 실제로 바뀐 사람의 세션만 끊고, 감사에는 요청 대상 전원을 남긴다")
    void bulkStatusChangeRevokesOnlyTheSessionsOfChangedUsers() {
        // 잠금을 기다리는 사이 다른 관리자가 두 사람의 상태를 서로 바꿔 놓았다 — 처음 읽은 값으로 가르면 끊는 대상이 뒤집힌다.
        User alreadyActive = User.builder().userId("active").esntlId("USR_1").userNm("대상").pswd("old-hash").userSttsCd("A").build();
        User pending = User.builder().userId("pending").esntlId("USR_2").userNm("대상").pswd("old-hash").userSttsCd("P").build();
        given(userRepository.findByUserIdIn(List.of("active", "pending"))).willReturn(List.of(alreadyActive, pending));
        org.mockito.BDDMockito.willAnswer(invocation -> { alreadyActive.updateStatus("P"); return null; })
                .given(userRepository).refreshForUpdate(alreadyActive);
        org.mockito.BDDMockito.willAnswer(invocation -> { pending.updateStatus("A"); return null; })
                .given(userRepository).refreshForUpdate(pending);

        userService.updateUsersStatus(List.of("active", "pending"), "P");

        verify(authorizationAdministration).authorizeProtectedAccountChange("USR_1");
        verify(authorizationAdministration).authorizeProtectedAccountChange("USR_2");
        assertThat(List.of(alreadyActive.getUserSttsCd(), pending.getUserSttsCd())).containsExactly("P", "P");
        verify(userRepository).advanceSessionCycle(List.of("USR_2"));
        verify(refreshTokenRepository).deleteAllByEsntlIdIn(List.of("USR_2"));
        verify(sensitiveAudit).recordMutation("ADMIN_STATUS_CHANGE", "USR_1,USR_2");
    }

    @Test
    @DisplayName("전원이 이미 그 상태면 세션은 하나도 끊지 않지만 마지막 관리자 검사와 감사는 그대로 한다")
    void bulkStatusChangeToTheSameStatusKeepsEverySession() {
        User first = lockedUser("first", "USR_1");
        User second = lockedUser("second", "USR_2");
        var managers = new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("M1"), java.util.Set.of("M1"));
        given(authorizationAdministration.managerCounts()).willReturn(managers);
        given(userRepository.findByUserIdIn(List.of("first", "second"))).willReturn(List.of(first, second));

        userService.updateUsersStatus(List.of("first", "second"), "P");

        verify(userRepository, never()).advanceSessionCycle(any());
        verifyNoInteractions(refreshTokenRepository);
        verify(authorizationAdministration).protectLastManager(managers);
        verify(sensitiveAudit).recordMutation("ADMIN_STATUS_CHANGE", "USR_1,USR_2");
    }

    @Test
    @DisplayName("일괄 상태 변경은 이미 그 상태인 보호 계정이 섞여도 가드에서 멈추고 아무것도 바꾸지 않는다")
    void bulkStatusChangeStopsAtAProtectedAccountEvenWhenItsStatusWouldNotChange() {
        User protectedActive = lockedUser("protected", "USR_1");
        User pending = User.builder().userId("pending").esntlId("USR_2").userNm("대상").pswd("old-hash").userSttsCd("A").build();
        given(userRepository.findByUserIdIn(List.of("protected", "pending"))).willReturn(List.of(protectedActive, pending));
        org.mockito.BDDMockito.willThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED))
                .given(authorizationAdministration).authorizeProtectedAccountChange("USR_1");

        assertThatThrownBy(() -> userService.updateUsersStatus(List.of("protected", "pending"), "P"))
                .isInstanceOf(BusinessException.class);

        assertThat(pending.getUserSttsCd()).as("가드가 막으면 다른 대상도 바뀌지 않는다").isEqualTo("A");
        verify(userRepository, never()).saveAllAndFlush(any());
        verify(userRepository, never()).advanceSessionCycle(any());
        verifyNoInteractions(refreshTokenRepository, sensitiveAudit);
    }

    @Test
    @DisplayName("마지막 관리자 검사가 막으면 일괄 상태 변경은 예외로 끝나 감사에 성공을 남기지 않는다")
    void bulkStatusChangeFailsWhenItWouldRemoveTheLastManager() {
        User manager = lockedUser("manager", "USR_1");
        var managers = new nuri.business.service.login.ProtectedAccountChangeGuard.ManagerCounts(java.util.Set.of("USR_1"), java.util.Set.of("USR_1"));
        given(authorizationAdministration.managerCounts()).willReturn(managers);
        given(userRepository.findByUserIdIn(List.of("manager"))).willReturn(List.of(manager));
        org.mockito.BDDMockito.willThrow(new BusinessException(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED))
                .given(authorizationAdministration).protectLastManager(managers);

        assertThatThrownBy(() -> userService.updateUsersStatus(List.of("manager"), "D"))
                .isInstanceOf(BusinessException.class);

        verifyNoInteractions(sensitiveAudit);
    }

    @Test
    @DisplayName("일괄 부서 이동은 부서 권한을 잠근 채 재확인하고 바뀐 소속을 저장한다")
    void bulkDepartmentMoveRechecksAuthorityAndSaves() {
        User first = lockedUser("first", "USR_1");
        given(deptManageRepository.existsById("ORG_1")).willReturn(true);
        given(userRepository.findByUserIdIn(List.of("first"))).willReturn(List.of(first));

        userService.moveUsersToDept(List.of("first"), "ORG_1");

        verify(authorizationAdministration).lockAndAuthorize("USER_DEPT");
        assertThat(first.getOgnzId()).isEqualTo("ORG_1");
        verify(userRepository).saveAll(List.of(first));
    }

    @Test
    @DisplayName("단일 역할 일괄 변경은 종료됐다 — 권한이 있어도 400 으로 거부하고 아무것도 저장하지 않는다")
    void retiredSingleRoleChangeIsRejected() {
        assertThatThrownBy(() -> userService.updateUsersRole(List.of("first"), Role.USER))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("단일 role 변경은 종료되었습니다");
        verifyNoInteractions(userRepository);
    }
}
