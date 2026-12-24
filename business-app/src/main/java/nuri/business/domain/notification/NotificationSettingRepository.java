package nuri.business.domain.notification;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface NotificationSettingRepository extends JpaRepository<NotificationSetting, NotificationSettingId> {

    /** 이 사람이 받지 않기로 한 종류의 코드. */
    @Query("SELECT s.id.notiSeCd FROM NotificationSetting s WHERE s.id.rcvrId = :rcvrId AND s.rcptnRjtYn = 'Y'")
    List<String> findDeclinedCodes(@Param("rcvrId") String rcvrId);
}
