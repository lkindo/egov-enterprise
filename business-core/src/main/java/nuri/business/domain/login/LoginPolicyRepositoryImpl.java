package nuri.business.domain.login;

import com.querydsl.core.types.Order;
import com.querydsl.core.types.OrderSpecifier;
import com.querydsl.core.types.Projections;
import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.core.types.dsl.Expressions;
import com.querydsl.jpa.impl.JPAQueryFactory;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.util.StringUtils;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

import static nuri.business.domain.login.QLoginPolicy.loginPolicy;
import static nuri.business.domain.user.entity.QUser.user;

@RequiredArgsConstructor
public class LoginPolicyRepositoryImpl implements LoginPolicyRepositoryCustom {

    private final JPAQueryFactory queryFactory;

    @Override
    public Page<LoginPolicySearchResult> searchLoginPolicies(
            String searchKeyword,
            LoginPolicyListFilter filter,
            Pageable pageable) {
        String trimmed = searchKeyword == null ? "" : searchKeyword.trim();
        BooleanExpression condition = StringUtils.hasText(trimmed)
                ? user.userId.containsIgnoreCase(trimmed).or(user.userNm.containsIgnoreCase(trimmed))
                : null;
        if (filter != null) {
            if ("Y".equals(filter.regYn())) {
                condition = and(condition, loginPolicy.userId.isNotNull());
            } else if ("N".equals(filter.regYn())) {
                condition = and(condition, loginPolicy.userId.isNull());
            }
            if ("Y".equals(filter.lmtYn())) {
                condition = and(condition, loginPolicy.lmtYn.eq("Y"));
            } else if ("N".equals(filter.lmtYn())) {
                condition = and(condition, loginPolicy.lmtYn.isNull().or(loginPolicy.lmtYn.ne("Y")));
            }
        }
        List<LoginPolicySearchResult> results = queryFactory
                .select(Projections.fields(LoginPolicySearchResult.class,
                        user.userId,
                        user.userNm,
                        loginPolicy.ipAddr,
                        loginPolicy.dpcnPrmYn,
                        loginPolicy.lmtYn,
                        loginPolicy.bgngTm,
                        loginPolicy.endTm,
                        loginPolicy.otpUseYn,
                        loginPolicy.version,
                        Expressions.stringTemplate("CASE WHEN {0} IS NULL THEN 'N' ELSE 'Y' END", loginPolicy.userId)
                                .as("regYn")))
                .from(user)
                .leftJoin(loginPolicy).on(user.userId.eq(loginPolicy.userId))
                .where(condition)
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .orderBy(loginPolicyOrder(pageable))
                .fetch();

        Long total = queryFactory
                .select(user.count())
                .from(user)
                .leftJoin(loginPolicy).on(user.userId.eq(loginPolicy.userId))
                .where(condition)
                .fetchOne();

        return new PageImpl<>(Objects.requireNonNull(results), pageable, total != null ? total : 0L);
    }

    /** 컨트롤러 허용 목록이 통과시킨 인덱스 열(userId·userNm)만 고정 경로로 매핑하고, userId 를 마지막 타이브레이커로 둔다. */
    private static OrderSpecifier<?>[] loginPolicyOrder(Pageable pageable) {
        List<OrderSpecifier<?>> orders = new ArrayList<>();
        for (Sort.Order order : pageable.getSort()) {
            Order direction = order.isAscending() ? Order.ASC : Order.DESC;
            switch (order.getProperty()) {
                case "userId" -> orders.add(new OrderSpecifier<>(direction, user.userId));
                case "userNm" -> orders.add(new OrderSpecifier<>(direction, user.userNm));
                default -> { }
            }
        }
        if (orders.stream().noneMatch(order -> order.getTarget().equals(user.userId))) {
            orders.add(user.userId.asc());
        }
        return orders.toArray(new OrderSpecifier<?>[0]);
    }

    private static BooleanExpression and(BooleanExpression left, BooleanExpression right) {
        return left == null ? right : left.and(right);
    }
}
