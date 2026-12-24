package nuri.business.domain.notification;

import jakarta.persistence.Column;
import jakarta.persistence.EmbeddedId;
import jakarta.persistence.Entity;
import jakarta.persistence.PostLoad;
import jakarta.persistence.PostPersist;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;
import org.springframework.data.domain.Persistable;

/** 한 사람이 한 종류의 알림을 받을지 정한 것. 행이 없으면 받는다. 계정을 삭제하면 외래키가 함께 지운다. */
@Entity
@Table(name = "tb_user_noti_stng")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class NotificationSetting extends BaseEntity implements Persistable<NotificationSettingId> {

    @EmbeddedId
    private NotificationSettingId id;

    /** 받지 않기로 했으면 {@code Y}. */
    @Column(name = "rcptn_rjt_yn", nullable = false, length = 1)
    private String rcptnRjtYn = "N";

    /** 키를 미리 알고 넣으므로, 새 행임을 밝혀야 저장이 병합이 아니라 입력이 된다. */
    @Transient
    private boolean fresh = true;

    public static NotificationSetting of(String rcvrId, String notiSeCd) {
        NotificationSetting setting = new NotificationSetting();
        setting.id = new NotificationSettingId(rcvrId, notiSeCd);
        return setting;
    }

    public void receive(boolean received) {
        this.rcptnRjtYn = received ? "N" : "Y";
    }

    @Override
    @Transient
    public boolean isNew() {
        return fresh;
    }

    @PostLoad
    @PostPersist
    void markStored() {
        this.fresh = false;
    }
}
