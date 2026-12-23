package nuri.foundation.security.iam;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UsernameNotFoundException;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("CustomUserDetailsService 단위 테스트")
class CustomUserDetailsServiceTest {

    private final UserAuthPort userAuthPort = mock(UserAuthPort.class);
    private final CustomUserDetailsService service = new CustomUserDetailsService(userAuthPort);

    @Test
    @DisplayName("포트가 조회한 사용자 정보를 그대로 반환한다")
    void returnsLoadedUser() {
        UserDetails user = User.withUsername("tester")
                .password("encoded")
                .authorities("ROLE_USER")
                .build();
        when(userAuthPort.loadUserByUsername("tester")).thenReturn(user);

        UserDetails result = service.loadUserByUsername("tester");

        assertThat(result).isSameAs(user);
        verify(userAuthPort).loadUserByUsername("tester");
    }

    @Test
    @DisplayName("포트가 null을 반환하면 사용자 없음 예외로 변환한다")
    void rejectsMissingUser() {
        when(userAuthPort.loadUserByUsername("missing")).thenReturn(null);

        assertThatThrownBy(() -> service.loadUserByUsername("missing"))
                .isInstanceOf(UsernameNotFoundException.class)
                .hasMessage("User not found: missing");
    }

    @Test
    @DisplayName("UserAuthPort 기본 일괄 조회는 null·빈 입력과 중복·null 원소·누락 사용자를 안전하게 처리한다")
    void defaultBatchLookupHandlesNullEmptyDuplicatesAndMissing() {
        UserDetails first = User.withUsername("u1").password("encoded").authorities("ROLE_USER").build();
        AtomicInteger calls = new AtomicInteger();
        UserAuthPort port = username -> {
            calls.incrementAndGet();
            return "u1".equals(username) ? first : null;
        };

        assertThat(port.loadUsersByUsernames(null)).isEmpty();
        assertThat(port.loadUsersByUsernames(List.of())).isEmpty();
        assertThat(calls.get()).isZero();

        Map<String, UserDetails> loaded = port.loadUsersByUsernames(Arrays.asList("u1", null, "u1", "missing"));
        assertThat(loaded).containsExactly(Map.entry("u1", first));
        assertThat(calls.get()).isEqualTo(2);
    }

    @Test
    @DisplayName("서비스 일괄 조회는 포트에 그대로 위임한다")
    void delegatesBatchLookupToPort() {
        UserDetails user = User.withUsername("u1").password("encoded").authorities("ROLE_USER").build();
        List<String> subjects = List.of("u1", "u2");
        when(userAuthPort.loadUsersByUsernames(subjects)).thenReturn(Map.of("u1", user));

        assertThat(service.loadUsersByUsernames(subjects)).containsExactly(Map.entry("u1", user));
        verify(userAuthPort).loadUsersByUsernames(subjects);
    }
}
