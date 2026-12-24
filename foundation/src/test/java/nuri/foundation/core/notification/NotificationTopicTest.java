package nuri.foundation.core.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

@DisplayName("NotificationTopic 단위 테스트")
class NotificationTopicTest {

    @Test
    @DisplayName("언제나 받는 종류와 끌 수 있는 종류를 나눈다")
    void separatesAlwaysAndDeclinable() {
        assertThat(NotificationTopic.always("JOB_CHANGE", "배정", "배정된 때").declinable()).isFalse();
        assertThat(NotificationTopic.declinable("JOB_COMMENT", "댓글", "댓글이 달린 때").declinable()).isTrue();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"job", "JOB-1", "_JOB", "ABCDEFGHIJKLM"})
    @DisplayName("저장 열에 들어가지 않거나 형식이 다른 코드는 거절한다")
    void rejectsMalformedCode(String code) {
        assertThatIllegalArgumentException().isThrownBy(() -> NotificationTopic.always(code, "이름", "설명"));
    }

    @Test
    @DisplayName("열 길이에 꼭 맞는 12자 코드는 받는다")
    void acceptsTwelveCharacters() {
        assertThat(NotificationTopic.always("ABCDEFGHIJKL", "이름", "설명").code()).hasSize(12);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = " ")
    @DisplayName("이름이나 설명이 비면 거절한다. 수신 설정에 빈 줄로 보인다")
    void rejectsBlankTexts(String blank) {
        assertThatIllegalArgumentException().isThrownBy(() -> NotificationTopic.always("CODE", blank, "설명"));
        assertThatIllegalArgumentException().isThrownBy(() -> NotificationTopic.always("CODE", "이름", blank));
    }
}
