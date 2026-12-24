package nuri.foundation.core.notification;

import java.util.List;

/**
 * 한 업무가 보내는 알림의 분류와 종류. 그 업무의 패키지에 스프링 빈으로 두면 수신 설정과 알림 센터의 분류에 오른다.
 *
 * <p>알림 기능이 없는 구성에서도 업무는 자기 종류를 그대로 선언한다. 모아 쓰는 곳만 알림 기능에 있다.
 */
public interface NotificationTopicProvider {

    /** 알림 센터에서 거를 때 쓰는 분류의 식별자. */
    String category();

    /** 화면에 보이는 분류의 이름. */
    String categoryName();

    List<NotificationTopic> topics();
}
