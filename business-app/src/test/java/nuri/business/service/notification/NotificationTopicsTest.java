package nuri.business.service.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalStateException;

import java.util.List;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("NotificationTopics 단위 테스트")
class NotificationTopicsTest {

    private static final NotificationTopic A = NotificationTopic.always("A", "가 알림", "가");
    private static final NotificationTopic B = NotificationTopic.declinable("B", "나 알림", "나");

    @Test
    @DisplayName("분류 이름 순서로 늘어놓고, 코드에서 이름과 분류를 찾는다")
    void findsNamesByStoredCode() {
        NotificationTopics topics = new NotificationTopics(List.of(provider("X", "일정", B), provider("Y", "결재", A)));

        assertThat(topics.providers()).extracting(NotificationTopicProvider::categoryName).containsExactly("결재", "일정");
        assertThat(topics.nameOf("B")).isEqualTo("나 알림");
        assertThat(topics.categoryNameOf("B")).isEqualTo("일정");
        assertThat(topics.codesIn("X")).contains(List.of("B"));
    }

    @Test
    @DisplayName("종류가 없던 때의 알림과 이 구성에 없는 종류에는 이름이 없고, 모르는 분류는 비어 있다")
    void unknownCodesHaveNoName() {
        NotificationTopics topics = new NotificationTopics(List.of(provider("X", "일정", B)));

        assertThat(topics.nameOf(null)).isNull();
        assertThat(topics.categoryNameOf("A")).isNull();
        assertThat(topics.codesIn("Y")).isEmpty();
    }

    @Test
    @DisplayName("같은 코드나 같은 분류가 둘이면 시작하지 않는다")
    void duplicatesStopTheApplication() {
        assertThatIllegalStateException().isThrownBy(() -> new NotificationTopics(List.of(provider("X", "일정", A), provider("Y", "결재", A))))
                .withMessageContaining("A");
        assertThatIllegalStateException().isThrownBy(() -> new NotificationTopics(List.of(provider("X", "일정", A), provider("X", "결재", B))))
                .withMessageContaining("X");
    }

    private static NotificationTopicProvider provider(String category, String name, NotificationTopic... topics) {
        return new NotificationTopicProvider() {
            @Override
            public String category() {
                return category;
            }

            @Override
            public String categoryName() {
                return name;
            }

            @Override
            public List<NotificationTopic> topics() {
                return List.of(topics);
            }
        };
    }
}
