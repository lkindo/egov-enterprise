package nuri.business.service.file;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import java.util.List;
import java.util.Optional;
import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

class AttachmentQuotaTest {

    private static final long MB = 1024L * 1024;

    private final FileDetailRepository details = mock(FileDetailRepository.class);
    private final UserRepository users = mock(UserRepository.class);

    @BeforeEach
    void authenticate() {
        var principal = CustomUserDetails.builder().userId("uploader").esntlId("USR_UPLOADER").enabled(true).lockAt("N")
                .groups(List.of()).permissions(List.of()).authorizationVersion("quota-test").build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
        given(users.findByUserIdForUpdate("uploader")).willReturn(Optional.of(mock(User.class)));
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("올려 남아 있는 합에 이번 크기를 더해 한도까지는 받고, 1바이트라도 넘으면 사용량을 밝혀 거부한다")
    void acceptsUpToTheLimitAndRejectsBeyondIt() {
        AttachmentQuota quota = new AttachmentQuota(details, users, 100);
        given(details.sumFileSizeByUploader("uploader")).willReturn(90 * MB);

        assertThatCode(() -> quota.precheck(10 * MB)).doesNotThrowAnyException();
        assertThatCode(() -> quota.reserve(10 * MB)).doesNotThrowAnyException();

        assertThatThrownBy(() -> quota.reserve(10 * MB + 1))
                .isInstanceOf(BusinessException.class)
                .hasMessage("첨부는 한 사람이 모두 합쳐 100MB 까지 올릴 수 있습니다(지금 90MB 사용). 쓰지 않는 첨부를 지운 뒤 다시 올려 주세요.")
                .extracting(failure -> ((BusinessException) failure).getErrorCode())
                .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> quota.precheck(10 * MB + 1)).isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("사용량이 MB 로 나누어떨어지지 않으면 소수 한 자리까지 밝힌다")
    void reportsUsageWithOneDecimal() {
        AttachmentQuota quota = new AttachmentQuota(details, users, 1);
        given(details.sumFileSizeByUploader("uploader")).willReturn(MB / 2);

        assertThatThrownBy(() -> quota.precheck(MB))
                .hasMessageContaining("1MB 까지")
                .hasMessageContaining("(지금 0.5MB 사용)");
    }

    @Test
    @DisplayName("최종 판정은 사용자 행을 잠근 뒤 합을 읽는다 — 같은 사람의 동시 업로드가 서로의 미커밋 행을 못 보고 함께 넘지 않게")
    void reserveLocksTheUserRowBeforeReadingTheSum() {
        AttachmentQuota quota = new AttachmentQuota(details, users, 100);

        quota.reserve(MB);

        var order = inOrder(users, details);
        order.verify(users).findByUserIdForUpdate("uploader");
        order.verify(details).sumFileSizeByUploader("uploader");
    }

    @Test
    @DisplayName("잠글 사용자 행이 없으면(삭제된 계정) 줄을 세울 수 없으니 합을 보기 전에 거부한다")
    void reserveRejectsWhenTheUserRowIsGone() {
        AttachmentQuota quota = new AttachmentQuota(details, users, 100);
        given(users.findByUserIdForUpdate("uploader")).willReturn(Optional.empty());

        assertThatThrownBy(() -> quota.reserve(MB))
                .isInstanceOf(BusinessException.class)
                .extracting(failure -> ((BusinessException) failure).getErrorCode())
                .isEqualTo(CommonErrorCode.ACCESS_DENIED);
        verify(details, never()).sumFileSizeByUploader(anyString());
    }

    @Test
    @DisplayName("사전 검사는 잠그지 않는다 — 저장소에 쓰기 전, 트랜잭션 밖에서 부른다")
    void precheckDoesNotLock() {
        AttachmentQuota quota = new AttachmentQuota(details, users, 100);

        quota.precheck(MB);

        verify(details).sumFileSizeByUploader("uploader");
        verify(users, never()).findByUserIdForUpdate(anyString());
    }

    @Test
    @DisplayName("한도 0 이하·로그인 주체 없음·빈 업로드는 세지 않는다")
    void skipsWhenDisabledAnonymousOrEmpty() {
        given(details.sumFileSizeByUploader(anyString())).willReturn(Long.MAX_VALUE / 2);
        UserRepository untouched = mock(UserRepository.class);

        AttachmentQuota disabled = new AttachmentQuota(details, untouched, 0);
        disabled.precheck(MB);
        disabled.reserve(MB);
        new AttachmentQuota(details, untouched, -5).reserve(MB);
        AttachmentQuota.disabled().reserve(MB);

        AttachmentQuota enabled = new AttachmentQuota(details, untouched, 100);
        enabled.reserve(0);
        SecurityContextHolder.clearContext();
        enabled.precheck(MB);
        enabled.reserve(MB);

        verify(details, never()).sumFileSizeByUploader(anyString());
        verifyNoInteractions(untouched);
        assertThat(AttachmentQuota.disabled()).isSameAs(AttachmentQuota.disabled());
    }
}
