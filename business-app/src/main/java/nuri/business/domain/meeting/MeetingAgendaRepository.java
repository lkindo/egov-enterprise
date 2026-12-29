package nuri.business.domain.meeting;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MeetingAgendaRepository extends JpaRepository<MeetingAgenda, MeetingAgendaId> {

    List<MeetingAgenda> findByMtgSnOrderBySortSeqAsc(Long mtgSn);

    long countByMtgSn(Long mtgSn);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM MeetingAgenda a WHERE a.mtgSn = :mtgSn")
    int removeAll(@Param("mtgSn") Long mtgSn);
}
