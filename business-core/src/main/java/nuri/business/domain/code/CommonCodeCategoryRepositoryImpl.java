package nuri.business.domain.code;

import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.util.StringUtils;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import nuri.foundation.core.util.LikePatterns;
import static nuri.business.domain.code.QCommonCodeCategory.commonCodeCategory;

@RequiredArgsConstructor
public class CommonCodeCategoryRepositoryImpl implements CommonCodeCategoryRepositoryCustom {

    private final JPAQueryFactory queryFactory;
    private final EntityManager entityManager;

    @Override
    public void insert(CommonCodeCategory code) {
        entityManager.persist(code);
        entityManager.flush();
    }

    @Override
    public Page<CommonCodeCategory> searchCommonCodeCategories(String searchCondition, String searchKeyword,
            Pageable pageable) {
        List<CommonCodeCategory> content = queryFactory
                .selectFrom(commonCodeCategory)
                .where(
                        conditionEq(searchCondition, searchKeyword))
                .orderBy(commonCodeCategory.clsfCd.asc())
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .fetch();

        long total = queryFactory
                .select(commonCodeCategory.count())
                .from(commonCodeCategory)
                .where(
                        conditionEq(searchCondition, searchKeyword))
                .fetchOne();

        return new PageImpl<>(Objects.requireNonNull(content), Objects.requireNonNull(pageable), total);
    }

    private BooleanExpression conditionEq(String searchCondition, String searchKeyword) {
        if (!StringUtils.hasText(searchKeyword)) {
            return null;
        }

        String pattern = "%" + LikePatterns.literal(searchKeyword.toLowerCase(Locale.ROOT)) + "%";
        if ("1".equals(searchCondition)) {
            return commonCodeCategory.clsfCd.lower().like(pattern, LikePatterns.ESCAPE);
        } else if ("2".equals(searchCondition)) {
            return commonCodeCategory.clsfCdNm.lower().like(pattern, LikePatterns.ESCAPE);
        }

        return null;
    }
}
