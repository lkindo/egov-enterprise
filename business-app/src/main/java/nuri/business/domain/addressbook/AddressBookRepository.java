package nuri.business.domain.addressbook;

import java.util.List;
import java.util.Optional;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface AddressBookRepository extends JpaRepository<AddressBook, Long>, AddressBookRepositoryCustom {
    /** 상태 토큰 검사부터 구성원 변경 커밋까지 주소록의 모든 수정·사용중지를 직렬화한다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select a from AddressBook a where a.adbkSn = :adbkSn")
    Optional<AddressBook> findByIdForUpdate(@Param("adbkSn") Long adbkSn);

    /**
     * 사용자 삭제 때 파기할 주소록 행을 번호 순으로 잠근다. 수정({@link #findByIdForUpdate})과 같은 '주소록 행 → 구성원'
     * 순서를 지켜 교착을 막고, 잠근 뒤에는 수정이 구성원을 더할 수 없어 주소록 삭제가 FK 위반으로 실패하지 않는다.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select a from AddressBook a where a.wrterId in :wrterIds order by a.adbkSn")
    List<AddressBook> lockByWrterIdIn(@Param("wrterIds") List<String> wrterIds);

    /**
     * 사용자 삭제 때 그 사람이 만든 주소록을 지운다. 주소록은 본인만 쓰는 제3자 연락처라 작성자가 사라지면 보존할 목적이
     * 없다. 작성자 FK({@code fk_tb_adbk_manage_tb_user_info})가 NO ACTION 이라 사용자 행보다 먼저, 구성원은
     * {@link AddressBookUserRepository#deleteByAddressBookWriterIn} 으로 이보다 먼저 지운다.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("DELETE FROM AddressBook a WHERE a.wrterId IN :wrterIds")
    int deleteByWrterIdIn(@Param("wrterIds") List<String> wrterIds);
}
