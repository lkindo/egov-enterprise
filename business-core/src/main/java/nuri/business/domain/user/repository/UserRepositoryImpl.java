package nuri.business.domain.user.repository;

import nuri.business.domain.user.entity.UserAbsencePeriod;
import static nuri.business.domain.organization.QOrganizationManage.organizationManage;
import static nuri.business.domain.user.entity.QUser.user;
import static nuri.business.domain.user.entity.QUserAbsence.userAbsence;
import static nuri.business.domain.user.entity.QUserAbsencePeriod.userAbsencePeriod;

import com.querydsl.core.types.Order;
import com.querydsl.core.types.OrderSpecifier;
import com.querydsl.core.types.Projections;
import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.jpa.impl.JPAQuery;
import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.user.entity.User;
import nuri.business.service.user.dto.UserDto;
import nuri.business.service.user.dto.UserSearchDto;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.persistence.VendorSqlDialect.RowLock;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.util.StringUtils;

@RequiredArgsConstructor
public class UserRepositoryImpl implements UserRepositoryCustom {

    private final JPAQueryFactory queryFactory;

    private final EntityManager entityManager;

    private final VendorSqlDialect vendorSql;

    /** 삭제 잠금 문장. 통합 시험이 같은 문장으로 자식 FK 입력이 기다리는지 본다. 바인딩 이름은 {@code esntlId} 다. */
    public static String lockForDeletionSql(VendorSqlDialect vendorSql) {
        return vendorSql.selectForLock("esntl_id", "tb_user_info", "WHERE esntl_id = :esntlId",
                RowLock.FOR_UPDATE);
    }

    @Override
    public Optional<String> lockForDeletion(String esntlId) {
        List<?> rows = entityManager.createNativeQuery(lockForDeletionSql(vendorSql)).setParameter("esntlId", esntlId)
                .getResultList();
        return rows.stream().findFirst().map(String::valueOf);
    }

    @Override
    public void lockByGroupIdsInOrder(Collection<String> groupIds) {
        entityManager.createNativeQuery(vendorSql.selectForLock("esntl_id", "tb_user_info",
                "WHERE group_id IN (:groupIds) ORDER BY esntl_id", RowLock.FOR_NO_KEY_UPDATE))
                .setParameter("groupIds", groupIds).getResultList();
    }

    /**
     * 이미 읽어 둔 사용자 행을 쓰기 잠금으로 다시 읽어 메모리 상태를 DB 의 현재 값으로 덮는다.
     *
     * <p>잠금 조회({@code findByUserIdForUpdate})는 같은 영속성 컨텍스트에 이미 있는 엔티티를 그대로 돌려줘 상태를
     * 새로 읽지 않는다 — 잠금만 걸리고 낡은 실패 횟수로 계산하게 된다. {@code refresh} 는 잠금과 재조회를 한 문장으로 한다.
     * 메모리에서 바꾼 값은 버려지므로 호출자는 잠근 뒤에 상태를 바꾼다.
     */
    @Override
    public void refreshForUpdate(User target) {
        entityManager.refresh(Objects.requireNonNull(target), LockModeType.PESSIMISTIC_WRITE);
    }

    @Override
    public Page<UserDto> getPagedUserList(String searchKeyword, UserListFilter filter,
            Pageable pageable) {
        BooleanExpression condition = null;
        if (StringUtils.hasText(searchKeyword)) {
            condition = user.userId.containsIgnoreCase(searchKeyword)
                    .or(user.userNm.containsIgnoreCase(searchKeyword));
        }
        // 계정 상태·소속 부서·로그인 잠금 조건. 비어 있으면 걸지 않는다.
        //   잠금 'N' 은 잠기지 않은 계정이며 값이 비어 있는(잠긴 적 없는) 행도 포함한다.
        if (filter != null) {
            if (filter.absentOnly()) {
                condition = and(condition, com.querydsl.jpa.JPAExpressions.selectOne().from(userAbsence)
                        .where(userAbsence.userId.eq(user.esntlId), userAbsence.userAbsnYn.eq("Y")).exists()
                        .or(inAbsencePeriodToday()));
            }
            if (filter.userSttsCd() != null) condition = and(condition, user.userSttsCd.eq(filter.userSttsCd()));
            if (filter.ognzId() != null) condition = and(condition, user.ognzId.eq(filter.ognzId()));
            if ("Y".equals(filter.lckYn())) condition = and(condition, user.lckYn.eq("Y"));
            if ("N".equals(filter.lckYn())) condition = and(condition, user.lckYn.isNull().or(user.lckYn.ne("Y")));
        }

        List<UserDto> content = queryFactory
                .select(Projections.constructor(UserDto.class,
                        user.userId,
                        user.userNm,
                        user.esntlId,
                        user.role.stringValue(),
                        user.emplNo,
                        user.officeTelno,
                        user.mblTelno,
                        user.emlAddr,
                        user.ofcpsNm,
                        user.ognzId,
                        user.userSttsCd,
                        user.lckYn,
                        user.crtDt))
                .from(user)
                .where(condition)
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .orderBy(userListOrder(pageable))
                .fetch()
                // 목록은 휴대전화·이메일을 가린다. 원문은 정보주체를 기록하는 상세 조회에서만 나간다(UserDto#withMaskedContacts).
                .stream().map(UserDto::withMaskedContacts).toList();

        long total = queryFactory
                .select(user.count())
                .from(user)
                .where(condition)
                .fetchOne();

        return new PageImpl<>(content, pageable, total);
    }

    /**
     * 목록 정렬(GAP-UI-001) — 컨트롤러 허용 목록이 고른 속성만 고정 경로로 바꾼다(임의 경로를 만들지 않는다). 같은 이름·등록일시
     * 끼리는 로그인 ID 로 끊어 페이지가 바뀌어도 순서가 흔들리지 않게 한다. 정렬이 없으면 로그인 ID 오름차순이다.
     */
    private static OrderSpecifier<?>[] userListOrder(Pageable pageable) {
        List<OrderSpecifier<?>> orders = new ArrayList<>();
        for (Sort.Order order : pageable.getSort()) {
            Order direction = order.isAscending() ? Order.ASC : Order.DESC;
            switch (order.getProperty()) {
                case "userId" -> orders.add(new OrderSpecifier<>(direction, user.userId));
                case "userNm" -> orders.add(new OrderSpecifier<>(direction, user.userNm));
                case "crtDt" -> orders.add(new OrderSpecifier<>(direction, user.crtDt));
                default -> { }
            }
        }
        if (orders.stream().noneMatch(order -> order.getTarget().equals(user.userId))) {
            orders.add(user.userId.asc());
        }
        return orders.toArray(new OrderSpecifier<?>[0]);
    }

    // 부서명(tb_ognz_info)·부재 여부(UserAbsence)는 연관관계 없이 leftJoin 한 번으로 묶어 N+1 과 부서가 없는(ognz_id 가 null 인) 사용자·미등록 조직 유실을 막는다.
    private JPAQuery<UserSearchDto> userSearchQuery() {
        return queryFactory
                .select(Projections.constructor(UserSearchDto.class,
                        user.esntlId,
                        user.userNm,
                        organizationManage.ognzNm,
                        // 부재 표시. 부재 행이 부재이거나 승인된 휴가 같은 부재 기간이 오늘에 걸치면 부재다. 이유와 기간은 싣지 않는다.
                        userAbsence.userAbsnYn.coalesce("N").eq("Y").or(inAbsencePeriodToday())))
                .from(user)
                .leftJoin(organizationManage).on(organizationManage.ognzId.eq(user.ognzId))
                .leftJoin(userAbsence).on(userAbsence.userId.eq(user.esntlId));
    }

    @Override
    public List<UserSearchDto> searchAssignableUsers(String keyword, int limit) {
        // [열거 방어] 빈 키워드에 조건을 붙이지 않으면 QueryDSL 은 where 절 없이 전체를 반환한다
        //   (바로 위 getPagedUserList 가 그 동작이다 — 관리자 전용이라 허용되는 것이다).
        //   이 메서드는 일반 사용자에게 열리므로 같은 실수를 되풀이하지 않는다.
        String trimmed = keyword == null ? "" : keyword.trim();
        if (!StringUtils.hasText(trimmed) || limit <= 0) {
            return List.of();
        }

        // 검색 축은 성명 하나다. userId(로그인 ID)로도 매칭하면 "kim01" 로 조회해
        // 로그인 ID ↔ 실명을 이어 붙이는 계정 열거 창구가 된다.
        // 사용 중(P)인 계정만 고를 수 있다. 승인 대기·사용 중지 계정을 담당자·결재자·수신자로
        //   고르면 서버가 거부하거나(결재) 아무도 받지 못한다.
        return userSearchQuery()
                .where(user.userNm.containsIgnoreCase(trimmed), user.userSttsCd.eq("P"))
                .orderBy(user.userNm.asc(), user.esntlId.asc())
                .limit(limit)
                .fetch();
    }

    @Override
    public List<UserSearchDto> findActiveDepartmentMembers(String ognzId, int limit) {
        // 빈 부서 식별자에 조건을 붙이지 않으면 전체가 나온다 — searchAssignableUsers 와 같은 방어.
        if (!StringUtils.hasText(ognzId) || limit <= 0) {
            return List.of();
        }
        return userSearchQuery()
                // 사용 중(P) 계정만 — 승인 대기·사용 중지 계정은 받을 사람이 없다(searchAssignableUsers 와 같은 판정).
                .where(user.ognzId.eq(ognzId), user.userSttsCd.eq("P"))
                .orderBy(user.userNm.asc(), user.esntlId.asc())
                .limit(limit)
                .fetch();
    }

    @Override
    public List<UserSearchDto> findProfilesByEsntlIds(Collection<String> esntlIds) {
        // 빈 목록에 in 조건을 붙이지 않는다 — 조건 없는 전체 조회가 되지 않게 먼저 끊는다.
        if (esntlIds == null || esntlIds.isEmpty()) {
            return List.of();
        }
        return userSearchQuery()
                .where(user.esntlId.in(esntlIds))
                .fetch();
    }

    /** 취소하지 않은 부재 기간이 한국 날짜로 오늘을 포함하는가. */
    private static BooleanExpression inAbsencePeriodToday() {
        String today = UserAbsencePeriod.todayYmd();
        return com.querydsl.jpa.JPAExpressions.selectOne().from(userAbsencePeriod)
                .where(userAbsencePeriod.userId.eq(user.esntlId), userAbsencePeriod.rtrcnDt.isNull(),
                        userAbsencePeriod.absnBgngYmd.loe(today), userAbsencePeriod.absnEndYmd.goe(today))
                .exists();
    }

    private static BooleanExpression and(BooleanExpression left, BooleanExpression right) {
        return left == null ? right : left.and(right);
    }
}
