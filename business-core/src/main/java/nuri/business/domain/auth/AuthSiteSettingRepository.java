package nuri.business.domain.auth;

import jakarta.persistence.LockModeType;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface AuthSiteSettingRepository extends JpaRepository<AuthSiteSetting, Long> {

    Optional<AuthSiteSetting> findByStngCd(String stngCd);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT s FROM AuthSiteSetting s WHERE s.stngCd = :stngCd")
    Optional<AuthSiteSetting> findByStngCdForUpdate(@Param("stngCd") String stngCd);
}
