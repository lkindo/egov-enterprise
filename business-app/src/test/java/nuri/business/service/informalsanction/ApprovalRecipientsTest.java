package nuri.business.service.informalsanction;

import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.Arrays;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

/**
 * 결재 알림을 받을 수 있는 사람 — 계정 삭제와 같은 esntlId 오름차순으로 행을 잠그며 계정이 있는 사람만 고른다.
 */
@ExtendWith(MockitoExtension.class)
class ApprovalRecipientsTest {

    @Mock
    private UserRepository userRepository;

    @InjectMocks
    private ApprovalRecipients recipients;

    @Test
    @DisplayName("지워진 계정은 빼고, 후보를 esntlId 오름차순으로 잠그며 고른다")
    void keepsOnlyExistingAccountsSortedAndDistinct() {
        given(userRepository.findByEsntlIdForUpdate("a")).willReturn(Optional.of(user("a")));
        given(userRepository.findByEsntlIdForUpdate("b")).willReturn(Optional.of(user("b")));
        given(userRepository.findByEsntlIdForUpdate("gone")).willReturn(Optional.empty());

        assertThat(recipients.existing(Arrays.asList("b", null, "gone", "a", "b"))).containsExactly("a", "b");
        InOrder order = inOrder(userRepository);
        order.verify(userRepository).findByEsntlIdForUpdate("a");
        order.verify(userRepository).findByEsntlIdForUpdate("b");
        order.verify(userRepository).findByEsntlIdForUpdate("gone");
        verify(userRepository, never()).findAllById(org.mockito.ArgumentMatchers.any());
    }

    @Test
    @DisplayName("후보가 없으면 조회하지 않고, 한 사람 판정은 같은 규칙을 쓴다")
    void emptyCandidatesSkipLookupAndSingleCheckFollowsTheSameRule() {
        assertThat(recipients.existing(Arrays.asList((String) null))).isEmpty();
        assertThat(recipients.exists(null)).isFalse();
        verify(userRepository, never()).findByEsntlIdForUpdate(anyString());

        given(userRepository.findByEsntlIdForUpdate("gone")).willReturn(Optional.empty());
        given(userRepository.findByEsntlIdForUpdate("kept")).willReturn(Optional.of(user("kept")));
        assertThat(recipients.exists("gone")).isFalse();
        assertThat(recipients.exists("kept")).isTrue();
    }

    private static User user(String esntlId) {
        return User.builder().esntlId(esntlId).userId(esntlId).userNm(esntlId).userSttsCd("P").build();
    }
}
