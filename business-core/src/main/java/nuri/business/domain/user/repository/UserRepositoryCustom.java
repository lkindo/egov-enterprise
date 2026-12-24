package nuri.business.domain.user.repository;

import nuri.business.domain.user.entity.*;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

public interface UserRepositoryCustom {
    /**
     * 관리자 사용자 목록. 휴대전화·이메일은 가려서 싣는다 — 원문은 개인정보 접근 기록과 함께 상세 조회에서만 나간다.
     */
    Page<nuri.business.service.user.dto.UserDto> getPagedUserList(String searchKeyword,
            UserListFilter filter, Pageable pageable);

    /**
     * 이미 읽은 사용자 행에 쓰기 잠금을 걸고 상태를 DB 의 현재 값으로 다시 읽는다(로그인 실패 횟수의 원자적 갱신).
     * 메모리에서 바꾼 값은 버려진다.
     */
    void refreshForUpdate(User user);

    /**
     * 종속 행 정리 중 새 FK 참조를 막는다. PostgreSQL 의 JPA 쓰기 잠금(NO KEY UPDATE)으로는 부족해 자식 FK 입력을 막는 강도로 잠근다.
     * 잠금 구문은 벤더마다 달라 포트가 만든다(ADR-0047) — SQL Server 에는 {@code FOR UPDATE} 가 없다.
     */
    java.util.Optional<String> lockForDeletion(String esntlId);

    /**
     * 이 분류 그룹들에 든 사용자 행을 번호 순으로 잠근다. 한 문장으로 여러 사용자를 고치기 전에 부른다 — 갱신문은 잠그는 순서를 정하지
     * 않아, 여러 사람을 번호 순으로 잠그는 알림·계정 삭제와 서로 기다릴 수 있다.
     */
    void lockByGroupIdsInOrder(java.util.Collection<String> groupIds);

    /**
     * 담당자 지정용 사용자 검색. 성명(user_nm) 부분일치만 본다.
     *
     * <p>일반 사용자에게 열리는 경로이므로 {@link #getPagedUserList} 와 달리
     * <b>offset 이 없다</b>. 페이지를 넘겨가며 인명부 전체를 긁어내는 것을 막기 위해
     * 상위 {@code limit} 건만 돌려주고 끝낸다(총 건수도 세지 않는다 —
     * 조직 규모 자체가 정보다).</p>
     *
     * <p>키워드 최소 길이·limit 상한 검증은 호출부인
     * {@code UserService#searchAssignableUsers} 가 책임진다. 이 메서드는
     * <b>빈 키워드를 받으면 조건 없이 전체를 반환</b>하는 QueryDSL 의 기본 동작을
     * 그대로 노출하지 않도록 방어적으로 빈 목록을 돌려준다.</p>
     *
     * @param keyword 성명 일부(공백 제거 후 사용)
     * @param limit   최대 반환 건수
     */
    java.util.List<nuri.business.service.user.dto.UserSearchDto> searchAssignableUsers(String keyword, int limit);

    /**
     * 한 부서의 사용 중(P) 계정인 직속 소속 인원을 성명 순으로 최대 {@code limit} 건 돌려준다.
     * 하위 부서는 포함하지 않는다. 항목은 {@code searchAssignableUsers} 와 같은 최소 필드다.
     */
    java.util.List<nuri.business.service.user.dto.UserSearchDto> findActiveDepartmentMembers(String ognzId, int limit);

    /**
     * 식별자 목록의 사람을 검색 결과와 같은 최소 필드(이름·부서명·부재)로 돌려준다. 계정 상태로 거르지 않는다 —
     * 이미 결재선에 있는 사람이 사용 중지돼도 이름은 보여야 한다. 연락처는 싣지 않는다.
     */
    java.util.List<nuri.business.service.user.dto.UserSearchDto> findProfilesByEsntlIds(java.util.Collection<String> esntlIds);
}

