package nuri.business.domain.addressbook;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;
import java.util.List;

@Repository
public interface AddressBookUserRepository extends JpaRepository<AddressBookUser, Long> {
    @org.springframework.data.jpa.repository.Query("select u from AddressBookUser u where u.addressBook.adbkSn = :adbkSn")
    List<AddressBookUser> findByAdbkSn(@org.springframework.data.repository.query.Param("adbkSn") Long adbkSn);

    /**
     * 사용자 삭제 때 그 사람이 만든 주소록의 구성원(제3자 연락처)을 지운다. 구성원 표가 주소록 표를 NO ACTION 으로
     * 참조하므로({@code fk_tb_adbk_info_tb_adbk_manage}) 주소록보다 먼저 지운다.
     */
    @org.springframework.data.jpa.repository.Modifying(clearAutomatically = true)
    @org.springframework.data.jpa.repository.Query("DELETE FROM AddressBookUser u WHERE u.addressBook.adbkSn IN "
            + "(SELECT a.adbkSn FROM AddressBook a WHERE a.wrterId IN :wrterIds)")
    int deleteByAddressBookWriterIn(@org.springframework.data.repository.query.Param("wrterIds") List<String> wrterIds);

    // [W1-25 P3① 삭제] deleteByAdbkIdAndUserId / deleteByAdbkId 제거 — 저장소 전역 호출부 0.
    //   AddressBookService.update() 의 삭제는 '새 목록에 없는 사용자만' 지우는 **선택적** 루프라
    //   deleteByAdbkId(전체 삭제)로 대체할 수 없고, 건별 삭제는 이미 delete(entity) 로 수행한다.
    //   즉 배선을 기다리던 더 나은 구현이 아니라 쓰이지 않는 @Modifying 벌크 삭제였다.
    //   ※ 감사 보고서의 'clearAutomatically 누락 1건' 은 실측과 다르다 — 해당 애노테이션이 없는 곳은
    //     4개소이고 그중 3개는 호출부 0, 나머지 1개(UserLogRepository.deleteByDmndUserIdIn)는
    //     같은 트랜잭션에서 UserLog 를 재조회하지 않으므로 무해하다. 4곳에 일괄 부착하는 것은
    //     AGENTS.md Evidence guardrails H4 위반이자 실익 0 이라 하지 않았다.
}
