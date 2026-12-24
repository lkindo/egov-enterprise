package nuri.business.domain.notification;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;
import java.io.Serial;
import java.io.Serializable;
import lombok.AccessLevel;
import lombok.AllArgsConstructor;
import lombok.EqualsAndHashCode;
import lombok.Getter;
import lombok.NoArgsConstructor;

/** 받는 사람과 알림 종류. */
@Embeddable
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@AllArgsConstructor
@EqualsAndHashCode
public class NotificationSettingId implements Serializable {

    @Serial
    private static final long serialVersionUID = 1L;

    @Column(name = "rcvr_id", length = 20)
    private String rcvrId;

    @Column(name = "noti_se_cd", length = 12)
    private String notiSeCd;
}
