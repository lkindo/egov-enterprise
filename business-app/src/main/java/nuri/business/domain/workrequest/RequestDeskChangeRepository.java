package nuri.business.domain.workrequest;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;

public interface RequestDeskChangeRepository extends JpaRepository<RequestDeskChange, Long> {

    List<RequestDeskChange> findTop50ByDmndCnterSnOrderByDmndCnterChgHstrySnDesc(Long dmndCnterSn);
}
