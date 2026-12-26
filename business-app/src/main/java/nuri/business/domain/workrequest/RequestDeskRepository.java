package nuri.business.domain.workrequest;

import jakarta.persistence.LockModeType;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RequestDeskRepository extends JpaRepository<RequestDesk, Long>, RequestDeskRepositoryCustom {

    /** 이 창구의 요청과 담당자 명단을 바꾸는 저장을 한 줄로 세운다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT d FROM RequestDesk d WHERE d.dmndCnterSn = :deskSn")
    Optional<RequestDesk> findByIdForUpdate(@Param("deskSn") Long deskSn);

    /** 지울 계정이 담당자인 창구를 번호 순으로 잠근다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT d FROM RequestDesk d WHERE d.dmndCnterSn IN (SELECT h.dmndCnterSn FROM RequestDeskHandler h WHERE h.picId IN :picIds) "
            + "ORDER BY d.dmndCnterSn ASC")
    List<RequestDesk> lockDesksOf(@Param("picIds") Collection<String> picIds);

    Optional<RequestDesk> findByDmndCnterNm(String dmndCnterNm);

    @Query("SELECT d FROM RequestDesk d ORDER BY d.useYn DESC, d.dmndCnterNm ASC, d.dmndCnterSn ASC")
    Page<RequestDesk> findForAdmin(Pageable pageable);

    @Query("SELECT d FROM RequestDesk d ORDER BY d.dmndCnterNm ASC, d.dmndCnterSn ASC")
    List<RequestDesk> findAllByName();
}
