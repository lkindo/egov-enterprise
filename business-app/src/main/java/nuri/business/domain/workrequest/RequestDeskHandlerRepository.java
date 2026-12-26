package nuri.business.domain.workrequest;

import java.util.Collection;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RequestDeskHandlerRepository extends JpaRepository<RequestDeskHandler, RequestDeskHandlerId> {

    /** 담당자의 번호만 읽는다. 잠그기 전에 엔티티로 읽으면 잠근 뒤에도 옛 명단이 남는다. */
    @Query("SELECT h.picId FROM RequestDeskHandler h WHERE h.dmndCnterSn = :deskSn ORDER BY h.picId ASC")
    List<String> findPicIds(@Param("deskSn") Long deskSn);

    @Query("SELECT count(h) > 0 FROM RequestDeskHandler h WHERE h.dmndCnterSn = :deskSn AND h.picId = :picId")
    boolean isHandler(@Param("deskSn") Long deskSn, @Param("picId") String picId);

    @Query("SELECT h.dmndCnterSn FROM RequestDeskHandler h WHERE h.picId = :picId")
    List<Long> findDeskSns(@Param("picId") String picId);

    record Seat(Long dmndCnterSn, String picId) {
    }

    @Query("SELECT new nuri.business.domain.workrequest.RequestDeskHandlerRepository$Seat(h.dmndCnterSn, h.picId) "
            + "FROM RequestDeskHandler h WHERE h.dmndCnterSn IN :deskSns ORDER BY h.dmndCnterSn ASC, h.picId ASC")
    List<Seat> findSeats(@Param("deskSns") Collection<Long> deskSns);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM RequestDeskHandler h WHERE h.dmndCnterSn = :deskSn AND h.picId IN :picIds")
    int removeFrom(@Param("deskSn") Long deskSn, @Param("picIds") Collection<String> picIds);

    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM RequestDeskHandler h WHERE h.picId IN :picIds")
    int removeEverywhere(@Param("picIds") Collection<String> picIds);
}
