package nuri.business.security.iam;

import nuri.business.domain.user.repository.UserRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.security.authorization.AuthorizationSnapshotService;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 비밀번호 변경 전 발급된 access token 거부는 이 어댑터가 변경 시각을 인증 주체에 실어야
 * 동작한다. 매핑이 빠지면 JwtTokenProvider 의 비교가 늘 "시각 모름" 으로 통과해 기능이 오류 없이 꺼진다.
 */
class JpaUserAuthAdapterTest {

    private final UserRepository userRepository = mock(UserRepository.class);
    private final AuthorizationSnapshotService snapshots = mock(AuthorizationSnapshotService.class);
    private final nuri.business.domain.auth.mfa.MfaCredentialRepository mfaCredentials = mock(nuri.business.domain.auth.mfa.MfaCredentialRepository.class);
    private final nuri.business.service.auth.mfa.MfaSettings mfaSettings = new nuri.business.service.auth.mfa.MfaSettings("", "", false);
    private final nuri.business.domain.auth.AuthSiteSettingRepository siteSettings = mock(nuri.business.domain.auth.AuthSiteSettingRepository.class);
    private final JpaUserAuthAdapter adapter = new JpaUserAuthAdapter(userRepository, snapshots, mfaCredentials, mfaSettings,
            new nuri.business.service.auth.mfa.MfaSitePolicy(siteSettings), nuri.business.service.user.PasswordExpiryPolicy.DISABLED);

    private User user(LocalDateTime changedAt) {
        User user = User.builder().esntlId("USR_ESNTL_1").userId("staff").userNm("직원").pswd("{bcrypt}x")
                .lckYn("N").userSttsCd("P").chgPswdLastDt(changedAt).build();
        when(userRepository.findByEsntlId("USR_ESNTL_1")).thenReturn(Optional.of(user));
        when(snapshots.load("USR_ESNTL_1")).thenReturn(new AuthorizationSnapshotService.Snapshot(List.of("USER"), List.of(), "v1"));
        return user;
    }

    @Test
    @DisplayName("마지막 비밀번호 변경 시각을 JVM 기본 시간대 기준 Instant 로 싣는다")
    void carriesCredentialChangeTime() {
        LocalDateTime changedAt = LocalDateTime.of(2026, 9, 14, 10, 0, 0);
        user(changedAt);

        CustomUserDetails details = (CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1");

        assertThat(details.getCredentialsChangedAt()).isEqualTo(changedAt.atZone(ZoneId.systemDefault()).toInstant());
    }

    @Test
    @DisplayName("변경 이력이 없으면 시각을 비워 둔다 — 없는 시각을 지어내 기존 세션을 끊지 않는다")
    void leavesChangeTimeEmptyWhenUnknown() {
        user(null);

        CustomUserDetails details = (CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1");

        assertThat(details.getCredentialsChangedAt()).isNull();
    }

    @Test
    @DisplayName("등록을 시작한 적 없는 자격 행은 세션 버전을 비우고, 해제한 행은 새 버전으로 묶는다")
    void unenrolledCredentialKeepsPasswordOnlySessionButDisabledCredentialDoesNotReviveIt() {
        user(null);
        var credential = nuri.business.domain.auth.mfa.MfaCredential.create("USR_ESNTL_1");
        when(mfaCredentials.findBySubject("USR_ESNTL_1")).thenReturn(Optional.of(credential));

        assertThat(((CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1")).getMfaCredentialVersion()).isNull();

        credential.revoke(false);
        assertThat(credential.getState()).isEqualTo("NONE");
        assertThat(((CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1")).getMfaCredentialVersion())
                .isNotNull().isEqualTo(credential.getCredentialVersion());
    }

    @Test
    @DisplayName("사이트에서 2단계 인증을 끄면 등록한 계정도 필수가 아니고, 다시 켜면 필수로 돌아온다 — 자격 버전은 그대로 싣는다")
    void siteSwitchDecidesWhetherAnEnrolledAccountRequiresMfa() {
        user(null);
        var credential = nuri.business.domain.auth.mfa.MfaCredential.create("USR_ESNTL_1");
        credential.beginEnrollment("encrypted-fixture", "version-fixture");
        credential.activate();
        when(mfaCredentials.findBySubject("USR_ESNTL_1")).thenReturn(Optional.of(credential));

        var enabled = (CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1");
        assertThat(enabled.isMfaRequired()).isTrue();

        var setting = nuri.business.domain.auth.AuthSiteSetting.create("MFA", false);
        when(siteSettings.findByStngCd("MFA")).thenReturn(Optional.of(setting));
        var disabled = (CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1");
        assertThat(disabled.isMfaRequired()).isFalse();
        assertThat(disabled.getMfaCredentialVersion()).isEqualTo("version-fixture");

        setting.use(true);
        assertThat(((CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1")).isMfaRequired()).isTrue();
    }

    @Test
    @DisplayName("2단계 인증이 필수가 아닌 계정은 사이트 설정을 읽지 않는다 — 요청마다 도는 경로에 조회를 더하지 않는다")
    void accountsOutsideMfaDoNotReadTheSiteSetting() {
        user(null);

        assertThat(((CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1")).isMfaRequired()).isFalse();

        org.mockito.Mockito.verifyNoInteractions(siteSettings);
    }

    @Test
    void signedSubjectCannotResolveToAnotherAccountsCollidingLoginId() {
        user(null);
        var collision = User.builder().esntlId("OTHER_INTERNAL_ID").userId("USR_ESNTL_1")
                .userNm("collision fixture").pswd("{bcrypt}x").lckYn("N").userSttsCd("P").build();
        when(userRepository.findByUserId("USR_ESNTL_1")).thenReturn(Optional.of(collision));
        when(snapshots.load("OTHER_INTERNAL_ID")).thenReturn(new AuthorizationSnapshotService.Snapshot(
                List.of("ROLE_ADMIN"), List.of("USER_READ"), "other-version"));

        var details = (CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1");

        assertThat(details.getEsntlId()).isEqualTo("USR_ESNTL_1");
        assertThat(details.getUserId()).isEqualTo("staff");
        assertThat(details.getPermissions()).isEmpty();
        org.mockito.Mockito.verify(userRepository, org.mockito.Mockito.never()).findByUserId(org.mockito.ArgumentMatchers.anyString());
        org.mockito.Mockito.verify(mfaCredentials).findBySubject("USR_ESNTL_1");
    }

    @Test
    @DisplayName("[DEC-OPS-419] 연속 실패로 잠긴 계정도 세션 주체는 잠기지 않는다 — 남이 낸 로그인 실패로 이미 로그인한 사람을 쫓아내지 않는다")
    void failureLockDoesNotLockTheSessionPrincipal() {
        User locked = user(null);
        locked.lockAccount();

        var details = (CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1");

        assertThat(details.isAccountNonLocked()).isTrue();
        // 요청마다 토큰 검증·재발급이 부르는 검사도 통과한다.
        new org.springframework.security.authentication.AccountStatusUserDetailsChecker().check(details);
    }

    @Test
    @DisplayName("[DEC-OPS-419] 정지·탈퇴 등 상태로 막은 계정은 세션 주체에서도 그대로 막힌다 — 잠금만 세션에서 뺐다")
    void inactiveStatusStillDisablesTheSessionPrincipal() {
        User inactive = user(null);
        org.springframework.test.util.ReflectionTestUtils.setField(inactive, "userSttsCd", "D");

        var details = (CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1");

        assertThat(details.isEnabled()).isFalse();
        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                        new org.springframework.security.authentication.AccountStatusUserDetailsChecker().check(details))
                .isInstanceOf(org.springframework.security.authentication.DisabledException.class);
    }

    @Test
    @DisplayName("비밀번호 사용 기간은 기본 꺼짐이라 오래된 비밀번호도 변경을 요구하지 않고, 켜면 지난 비밀번호만 변경을 요구한다")
    void passwordExpiryRequiresChangeOnlyWhenEnabledAndElapsed() {
        user(LocalDateTime.now().minusDays(400));
        assertThat(((CustomUserDetails) adapter.loadUserByUsername("USR_ESNTL_1")).isPasswordChangeRequired())
                .as("기본(꺼짐)은 지금 동작과 같다").isFalse();

        var expiring = new JpaUserAuthAdapter(userRepository, snapshots, mfaCredentials, mfaSettings,
                new nuri.business.service.auth.mfa.MfaSitePolicy(siteSettings), new nuri.business.service.user.PasswordExpiryPolicy(90));
        assertThat(((CustomUserDetails) expiring.loadUserByUsername("USR_ESNTL_1")).isPasswordChangeRequired()).isTrue();

        user(LocalDateTime.now().minusDays(10));
        assertThat(((CustomUserDetails) expiring.loadUserByUsername("USR_ESNTL_1")).isPasswordChangeRequired()).isFalse();
    }

    @Test
    void missingInternalSubjectDoesNotFallBackToAnExistingLoginId() {
        var existing = user(null);
        when(userRepository.findByUserId("staff")).thenReturn(Optional.of(existing));
        assertThat(adapter.loadUserByUsername("staff")).isNull();
        org.mockito.Mockito.verify(userRepository, org.mockito.Mockito.never()).findByUserId(org.mockito.ArgumentMatchers.anyString());
    }
}
