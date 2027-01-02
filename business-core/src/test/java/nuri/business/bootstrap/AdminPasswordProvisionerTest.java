package nuri.business.bootstrap;

import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.constants.Constants;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

@ExtendWith(MockitoExtension.class)
@DisplayName("AdminPasswordProvisioner 테스트")
class AdminPasswordProvisionerTest {

    @Mock
    private UserRepository userRepository;

    @Mock
    private PasswordEncoder passwordEncoder;

    private AdminPasswordProvisioner createProvisioner(String initialPassword) {
        AdminPasswordProvisioner provisioner = new AdminPasswordProvisioner(userRepository, passwordEncoder);
        ReflectionTestUtils.setField(provisioner, "initialPassword", initialPassword);
        return provisioner;
    }

    private static User seedAdminWithPassword(String encodedPassword) {
        return User.builder()
                .esntlId(Constants.User.SYSTEM_ADMIN_ESNTL_ID)
                .userId("webmaster")
                .userNm("관리자")
                .pswd(encodedPassword)
                .build();
    }

    @Test
    @DisplayName("정책을 만족하는 초기 비밀번호는 임시 비밀번호로 설정해 최초 로그인 시 변경을 강제한다")
    void provision_validPolicyPassword_setsTemporaryPassword() {
        String validSecret = "Provisioner-init-2026!";
        User admin = seedAdminWithPassword("{disabled}sentinel");
        given(userRepository.findById(Constants.User.SYSTEM_ADMIN_ESNTL_ID)).willReturn(Optional.of(admin));
        given(passwordEncoder.encode(validSecret)).willReturn("$2a$12$encoded");

        createProvisioner(validSecret).provision();

        verify(userRepository).refreshForUpdate(admin);
        verify(passwordEncoder).encode(validSecret);
        verify(userRepository).save(admin);
        assertThat(admin.getPswd()).isEqualTo("$2a$12$encoded");
        assertThat(admin.isTemporaryPassword()).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = { "Aa1!x", "weak-raw-secret", "alllowerdigits99", "NoSpecialCharAlpha99", "With SpaceAlpha99!" })
    @DisplayName("비밀번호 정책에 어긋나는 초기 비밀번호는 거부하고 평문 값을 예외 메시지에 노출하지 않는다")
    void provision_weakPassword_throwsWithoutEncodingOrExposingSecret(String weakPassword) {
        User admin = seedAdminWithPassword("{disabled}sentinel");
        given(userRepository.findById(Constants.User.SYSTEM_ADMIN_ESNTL_ID)).willReturn(Optional.of(admin));

        assertThatThrownBy(() -> createProvisioner(weakPassword).provision())
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("ADMIN_INITIAL_PASSWORD does not satisfy password policy")
                .hasMessageNotContaining(weakPassword);

        verifyNoInteractions(passwordEncoder);
        verify(userRepository, never()).save(admin);
        assertThat(admin.getPswd()).isEqualTo("{disabled}sentinel");
    }

    @ParameterizedTest
    @ValueSource(strings = { "Admin123!", "Webmaster1!", "Password1!", "Qwer1234!" })
    @DisplayName("추측하기 쉬운 초기 비밀번호는 거부하고 평문 값을 예외 메시지에 노출하지 않는다")
    void provision_guessablePassword_throwsWithoutEncodingOrExposingSecret(String guessablePassword) {
        User admin = seedAdminWithPassword("{disabled}sentinel");
        given(userRepository.findById(Constants.User.SYSTEM_ADMIN_ESNTL_ID)).willReturn(Optional.of(admin));

        assertThatThrownBy(() -> createProvisioner(guessablePassword).provision())
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("ADMIN_INITIAL_PASSWORD does not satisfy password policy")
                .hasMessageContaining(nuri.business.service.user.PasswordPolicy.GUESSABLE_MESSAGE)
                .hasMessageNotContaining(guessablePassword);

        verifyNoInteractions(passwordEncoder);
        verify(userRepository, never()).save(admin);
        assertThat(admin.getPswd()).isEqualTo("{disabled}sentinel");
    }

    @Test
    @DisplayName("이미 비밀번호가 설정된 관리자는 남아 있는 초기 환경변수를 무시한다")
    void provision_existingNonSentinelPassword_isIgnored() {
        User admin = seedAdminWithPassword("$2a$12$alreadyRotated");
        given(userRepository.findById(Constants.User.SYSTEM_ADMIN_ESNTL_ID)).willReturn(Optional.of(admin));

        createProvisioner("weak").provision();

        verify(userRepository).refreshForUpdate(admin);
        verifyNoInteractions(passwordEncoder);
        verify(userRepository, never()).save(admin);
    }

    @Test
    @DisplayName("초기 비밀번호가 비어 있으면 sentinel 상태를 유지하고 저장하지 않는다")
    void provision_blankInitialPassword_leavesSentinelUntouched() {
        User admin = seedAdminWithPassword("{disabled}sentinel");
        given(userRepository.findById(Constants.User.SYSTEM_ADMIN_ESNTL_ID)).willReturn(Optional.of(admin));

        createProvisioner("  ").provision();

        verifyNoInteractions(passwordEncoder);
        verify(userRepository, never()).save(admin);
    }
}
