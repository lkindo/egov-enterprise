package nuri.foundation.core.notification;

import java.util.regex.Pattern;

/**
 * 앱 안 알림의 종류. 알림을 보내는 업무가 상수로 선언하고 {@link NotificationTopicProvider} 로 등록한다.
 *
 * <p>받는 사람은 {@link #declinable()} 인 종류만 끌 수 있다. 모르고 지나가면 남이 기다리거나, 받는 사람이 헛걸음하거나, 그 사람 이름으로 된
 * 일·실패·사라진 것을 모르게 되는 알림은 끌 수 없게 둔다. 애매하면 끌 수 없게 두고, 같은 사건 번호로 다시 요청할 수 있는 알림도 끌 수
 * 없게 둔다 — 꺼서 만들지 않은 사실은 남지 않아, 다시 요청하면 그때의 설정으로 새로 정해진다(ADR-0075).
 *
 * @param code        저장하는 코드({@code noti_se_cd}). 저장된 알림과 설정이 가리키므로 한 번 쓴 코드는 바꾸지 않는다
 * @param name        수신 설정과 알림 센터에 보이는 이름
 * @param description 어떤 때에 오는 알림인지 받는 사람에게 설명하는 문장
 * @param declinable  받는 사람이 끌 수 있는가
 */
public record NotificationTopic(String code, String name, String description, boolean declinable) {

    private static final Pattern CODE = Pattern.compile("[A-Z][A-Z_]{0,11}");

    public NotificationTopic {
        if (code == null || !CODE.matcher(code).matches()) {
            throw new IllegalArgumentException("알림 종류의 코드는 영문 대문자와 밑줄로 12자까지다: " + code);
        }
        if (name == null || name.isBlank() || description == null || description.isBlank()) {
            throw new IllegalArgumentException("알림 종류에는 이름과 설명이 있어야 한다: " + code);
        }
    }

    /** 언제나 받는 종류. */
    public static NotificationTopic always(String code, String name, String description) {
        return new NotificationTopic(code, name, description, false);
    }

    /** 받는 사람이 끌 수 있는 종류. */
    public static NotificationTopic declinable(String code, String name, String description) {
        return new NotificationTopic(code, name, description, true);
    }
}
