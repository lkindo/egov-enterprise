package nuri.business.security.iam;

import nuri.business.domain.auth.mfa.MfaCredential;
import nuri.business.domain.auth.mfa.MfaCredentialRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.AuthorizationSnapshotService;
import nuri.business.service.auth.mfa.MfaSettings;
import nuri.business.service.auth.mfa.MfaSitePolicy;
import nuri.business.service.user.PasswordExpiryPolicy;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.Test;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigInteger;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class JpaUserAuthAdapterBatchTest {

    @Test
    void loadUsersByUsernamesMatchesSingleLookupAndReadsSitePolicyAtMostOnce() {
        UserRepository users = mock(UserRepository.class);
        AuthorizationSnapshotService snapshots = mock(AuthorizationSnapshotService.class);
        MfaCredentialRepository mfaCredentials = mock(MfaCredentialRepository.class);
        MfaSettings mfaSettings = mock(MfaSettings.class);
        MfaSitePolicy mfaSitePolicy = mock(MfaSitePolicy.class);
        PasswordExpiryPolicy passwordExpiry = mock(PasswordExpiryPolicy.class);
        JpaUserAuthAdapter adapter = new JpaUserAuthAdapter(
                users, snapshots, mfaCredentials, mfaSettings, mfaSitePolicy, passwordExpiry);

        User u1 = User.builder().esntlId("U1").userId("user1").userNm("하나").pswd("h1").userSttsCd("P").build();
        User u2 = User.builder().esntlId("U2").userId("user2").userNm("둘").pswd("h2").userSttsCd("D").build();
        ReflectionTestUtils.setField(u1, "ssnCycl", BigInteger.valueOf(2));
        ReflectionTestUtils.setField(u2, "ssnCycl", BigInteger.valueOf(5));

        var snap1 = new AuthorizationSnapshotService.Snapshot(List.of("GRP1"), List.of("DASHBOARD_READ"), "ver-1");
        var snap2 = new AuthorizationSnapshotService.Snapshot(List.of("GRP2"), List.of("USER_UPDATE"), "ver-2");
        MfaCredential cred1 = mock(MfaCredential.class);
        when(cred1.getSubject()).thenReturn("U1");
        when(cred1.isActive()).thenReturn(true);
        when(cred1.sessionVersion()).thenReturn("mfa-v1");

        when(mfaSettings.requireProtected()).thenReturn(true);
        when(mfaSitePolicy.enabled()).thenReturn(true);
        when(passwordExpiry.changeRequired(u1)).thenReturn(false);
        when(passwordExpiry.changeRequired(u2)).thenReturn(true);

        when(users.findByEsntlIdIn(anyCollection())).thenReturn(List.of(u1, u2));
        when(snapshots.loadAll(List.of("U1", "U2"))).thenReturn(Map.of("U1", snap1, "U2", snap2));
        when(mfaCredentials.findBySubjectIn(List.of("U1", "U2"))).thenReturn(List.of(cred1));

        Map<String, UserDetails> batch = adapter.loadUsersByUsernames(List.of("U1", "U2", "U1", "MISSING"));

        assertThat(batch).containsOnlyKeys("U1", "U2");
        verify(users, times(1)).findByEsntlIdIn(anyCollection());
        verify(snapshots, times(1)).loadAll(List.of("U1", "U2"));
        verify(mfaCredentials, times(1)).findBySubjectIn(List.of("U1", "U2"));
        verify(mfaSitePolicy, times(1)).enabled();
        verify(users, never()).findByEsntlId("U1");

        when(users.findByEsntlId("U1")).thenReturn(Optional.of(u1));
        when(snapshots.load("U1")).thenReturn(snap1);
        when(mfaCredentials.findBySubject("U1")).thenReturn(Optional.of(cred1));
        CustomUserDetails single = (CustomUserDetails) adapter.loadUserByUsername("U1");
        CustomUserDetails fromBatch = (CustomUserDetails) batch.get("U1");

        assertThat(fromBatch.getEsntlId()).isEqualTo(single.getEsntlId());
        assertThat(fromBatch.getPermissions()).isEqualTo(single.getPermissions());
        assertThat(fromBatch.getAuthorizationVersion()).isEqualTo(single.getAuthorizationVersion());
        assertThat(fromBatch.getMfaCredentialVersion()).isEqualTo(single.getMfaCredentialVersion());
        assertThat(fromBatch.isMfaRequired()).isEqualTo(single.isMfaRequired());
        assertThat(fromBatch.getSessionCycle()).isEqualTo(single.getSessionCycle());
        assertThat(fromBatch.isEnabled()).isEqualTo(single.isEnabled());

        CustomUserDetails disabled = (CustomUserDetails) batch.get("U2");
        assertThat(disabled.isEnabled()).isFalse();
        assertThat(disabled.isPasswordChangeRequired()).isTrue();
    }
}
