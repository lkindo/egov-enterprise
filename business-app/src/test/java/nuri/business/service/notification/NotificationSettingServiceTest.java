package nuri.business.service.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;
import nuri.business.domain.notification.NotificationSetting;
import nuri.business.domain.notification.NotificationSettingId;
import nuri.business.domain.notification.NotificationSettingRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.notification.dto.NotificationSettingItemDto;
import nuri.business.service.notification.dto.NotificationSettingRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

@DisplayName("NotificationSettingService 단위 테스트")
class NotificationSettingServiceTest {

    private static final String ME = "USRCNFRM_0001";
    private static final NotificationTopic ALWAYS = NotificationTopic.always("ALWAYS", "배정", "배정된 때");
    private static final NotificationTopic CHOICE = NotificationTopic.declinable("CHOICE", "댓글", "댓글이 달린 때");

    private final NotificationSettingRepository repository = mock(NotificationSettingRepository.class);
    private final UserRepository userRepository = mock(UserRepository.class);
    private final NotificationSettingService service = new NotificationSettingService(repository,
            new NotificationTopics(List.of(new Provider())), userRepository);

    @Test
    @DisplayName("설정이 없으면 모두 받고, 끌 수 없는 종류는 저장된 거부가 있어도 받는 것으로 보인다")
    void reportsWhatIsActuallyDelivered() {
        when(repository.findDeclinedCodes(ME)).thenReturn(List.of("ALWAYS", "CHOICE"));

        assertThat(service.getSettings(ME)).singleElement().satisfies(group ->
                assertThat(group.items()).extracting(NotificationSettingItemDto::notiSeCd, NotificationSettingItemDto::received)
                        .containsExactly(org.assertj.core.groups.Tuple.tuple("ALWAYS", true), org.assertj.core.groups.Tuple.tuple("CHOICE", false)));
    }

    @Test
    @DisplayName("내 사용자 행을 잠근 뒤에 설정을 읽고 저장한다")
    void locksMyselfBeforeReadingTheSetting() {
        when(userRepository.findByEsntlIdForUpdate(ME)).thenReturn(Optional.of(mock(User.class)));
        when(repository.findById(new NotificationSettingId(ME, "CHOICE"))).thenReturn(Optional.empty());

        service.change(ME, new NotificationSettingRequest("CHOICE", false));

        var order = inOrder(userRepository, repository);
        order.verify(userRepository).findByEsntlIdForUpdate(ME);
        order.verify(repository).findById(any());
        ArgumentCaptor<NotificationSetting> saved = ArgumentCaptor.forClass(NotificationSetting.class);
        order.verify(repository).save(saved.capture());
        assertThat(saved.getValue().getId()).isEqualTo(new NotificationSettingId(ME, "CHOICE"));
        assertThat(saved.getValue().getRcptnRjtYn()).isEqualTo("Y");
    }

    @Test
    @DisplayName("끌 수 없는 종류를 끄거나 모르는 종류를 보내면 아무것도 잠그거나 저장하지 않는다")
    void rejectsBeforeTouchingAnything() {
        assertThatThrownBy(() -> service.change(ME, new NotificationSettingRequest("ALWAYS", false)))
                .isInstanceOf(BusinessException.class).hasMessage("'배정' 알림은 끌 수 없습니다.");
        assertThatThrownBy(() -> service.change(ME, new NotificationSettingRequest("NOPE", true)))
                .isInstanceOf(BusinessException.class).hasMessageContaining("모르는 알림 종류");

        verifyNoInteractions(userRepository);
        verify(repository, never()).save(any());
    }

    @Test
    @DisplayName("끌 수 없는 종류는 설정을 읽지 않고, 끌 수 있는 종류는 거부로 저장된 때만 껐다고 본다")
    void declinesOnlyStoredRefusalOfDeclinableKind() {
        assertThat(service.declines(ME, ALWAYS)).isFalse();
        verifyNoInteractions(repository);

        NotificationSetting setting = NotificationSetting.of(ME, "CHOICE");
        when(repository.findById(new NotificationSettingId(ME, "CHOICE"))).thenReturn(Optional.empty()).thenReturn(Optional.of(setting));
        assertThat(service.declines(ME, CHOICE)).isFalse();
        setting.receive(false);
        assertThat(service.declines(ME, CHOICE)).isTrue();
        setting.receive(true);
        assertThat(service.declines(ME, CHOICE)).isFalse();
        verifyNoInteractions(userRepository);
    }

    @Test
    @DisplayName("등록에서 빠진 종류는 전에 끈 기록을 찾지 않고 보낸다. 설정 화면에 없어 다시 켤 수 없다")
    void unregisteredKindIsAlwaysDelivered() {
        assertThat(service.declines(ME, NotificationTopic.declinable("RETIRED", "빠진 종류", "빠진 때"))).isFalse();
        verifyNoInteractions(repository);
    }

    private static final class Provider implements NotificationTopicProvider {
        @Override
        public String category() {
            return "JOB";
        }

        @Override
        public String categoryName() {
            return "업무";
        }

        @Override
        public List<NotificationTopic> topics() {
            return List.of(ALWAYS, CHOICE);
        }
    }
}
