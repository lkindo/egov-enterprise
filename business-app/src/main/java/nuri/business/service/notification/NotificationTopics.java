package nuri.business.service.notification;

import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.core.notification.NotificationTopicProvider;
import org.mapstruct.Named;
import org.springframework.stereotype.Component;

/**
 * 이 구성에 등록된 알림 종류. 저장된 코드에서 이름과 분류를 찾는다 — 이름은 저장하지 않으므로, 기능을 뺐거나 종류가 없던 때의 알림에는
 * 이름이 없다.
 */
@Component
public class NotificationTopics {

    private final List<NotificationTopicProvider> providers;
    private final Map<String, NotificationTopic> byCode = new HashMap<>();
    private final Map<String, String> categoryNameByCode = new HashMap<>();

    public NotificationTopics(List<NotificationTopicProvider> providers) {
        this.providers = providers.stream()
                .sorted(Comparator.comparing(NotificationTopicProvider::categoryName)).toList();
        Set<String> categories = new HashSet<>();
        for (NotificationTopicProvider provider : this.providers) {
            if (!categories.add(provider.category())) {
                throw new IllegalStateException("알림 분류가 겹친다: " + provider.category());
            }
            for (NotificationTopic topic : provider.topics()) {
                if (byCode.putIfAbsent(topic.code(), topic) != null) {
                    throw new IllegalStateException("알림 종류의 코드가 겹친다: " + topic.code());
                }
                categoryNameByCode.put(topic.code(), provider.categoryName());
            }
        }
    }

    /** 분류 이름 순서로 늘어놓은 제공자. */
    public List<NotificationTopicProvider> providers() {
        return providers;
    }

    public Optional<NotificationTopic> find(String code) {
        return Optional.ofNullable(byCode.get(code));
    }

    /** 분류에 속한 종류의 코드. 모르는 분류면 비어 있다. */
    public Optional<List<String>> codesIn(String category) {
        return providers.stream().filter(provider -> provider.category().equals(category)).findFirst()
                .map(provider -> provider.topics().stream().map(NotificationTopic::code).toList());
    }

    @Named("topicName")
    public String nameOf(String code) {
        return find(code).map(NotificationTopic::name).orElse(null);
    }

    @Named("topicCategoryName")
    public String categoryNameOf(String code) {
        return categoryNameByCode.get(code);
    }
}
