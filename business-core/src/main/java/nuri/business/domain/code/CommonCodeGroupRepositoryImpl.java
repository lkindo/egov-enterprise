package nuri.business.domain.code;

import com.querydsl.core.types.Projections;
import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.jspecify.annotations.NonNull;
import org.springframework.util.StringUtils;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import nuri.foundation.core.util.LikePatterns;
import static nuri.business.domain.code.QCommonCodeCategory.commonCodeCategory;
import static nuri.business.domain.code.QCommonCodeGroup.commonCodeGroup;

@RequiredArgsConstructor
public class CommonCodeGroupRepositoryImpl implements CommonCodeGroupRepositoryCustom {

    private final JPAQueryFactory queryFactory;
    private final EntityManager entityManager;

    @Override
    public void insert(CommonCodeGroup code) {
        entityManager.persist(code);
        entityManager.flush();
    }

    @Override
    public Page<CommonCodeGroupProjection> searchCommonCodeGroups(String searchCondition, String searchKeyword,
            @NonNull Pageable pageable) {
        List<CommonCodeGroupProjection> content = queryFactory
                .select(Projections.constructor(CommonCodeGroupProjection.class,
                        commonCodeGroup.cdId,
                        commonCodeGroup.cdIdNm,
                        commonCodeGroup.cdIdExpln,
                        commonCodeGroup.clsfCd,
                        commonCodeCategory.clsfCdNm,
                        commonCodeGroup.useYn,
                        commonCodeGroup.version))
                .from(commonCodeGroup)
                .join(commonCodeCategory).on(commonCodeGroup.clsfCd.eq(commonCodeCategory.clsfCd))
                .where(
                        commonCodeCategory.useYn.eq("Y"),
                        conditionEq(searchCondition, searchKeyword))
                .orderBy(commonCodeGroup.cdId.asc())
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .fetch();

        long total = queryFactory
                .select(commonCodeGroup.count())
                .from(commonCodeGroup)
                .join(commonCodeCategory).on(commonCodeGroup.clsfCd.eq(commonCodeCategory.clsfCd))
                .where(
                        commonCodeCategory.useYn.eq("Y"),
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
            return commonCodeGroup.cdId.lower().like(pattern, LikePatterns.ESCAPE);
        } else if ("2".equals(searchCondition)) {
            return commonCodeGroup.cdIdNm.lower().like(pattern, LikePatterns.ESCAPE);
        }

        return null;
    }
}
