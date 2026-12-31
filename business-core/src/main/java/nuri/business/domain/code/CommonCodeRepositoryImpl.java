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
import static nuri.business.domain.code.QCommonCode.commonCode;
import static nuri.business.domain.code.QCommonCodeGroup.commonCodeGroup;

@RequiredArgsConstructor
public class CommonCodeRepositoryImpl implements CommonCodeRepositoryCustom {

    private final JPAQueryFactory queryFactory;
    private final EntityManager entityManager;

    @Override
    public void insert(CommonCode code) {
        entityManager.persist(code);
        entityManager.flush();
    }

    @Override
    public Page<CommonCodeDetailProjection> searchCommonCodeDetails(String searchCondition, String searchKeyword,
            @NonNull Pageable pageable) {
        List<CommonCodeDetailProjection> content = queryFactory
                .select(Projections.constructor(CommonCodeDetailProjection.class,
                        commonCode.cdId,
                        commonCodeGroup.cdIdNm,
                        commonCode.dtlCd,
                        commonCode.dtlCdNm,
                        commonCode.dtlCdExpln,
                        commonCode.useYn,
                        commonCode.version))
                .from(commonCode)
                .join(commonCodeGroup).on(commonCode.cdId.eq(commonCodeGroup.cdId))
                .where(
                        commonCodeGroup.useYn.eq("Y"),
                        conditionEq(searchCondition, searchKeyword))
                .orderBy(commonCode.cdId.asc(), commonCode.dtlCd.asc())
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .fetch();

        long total = queryFactory
                .select(commonCode.count())
                .from(commonCode)
                .join(commonCodeGroup).on(commonCode.cdId.eq(commonCodeGroup.cdId))
                .where(
                        commonCodeGroup.useYn.eq("Y"),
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
            return commonCode.cdId.lower().like(pattern, LikePatterns.ESCAPE);
        } else if ("2".equals(searchCondition)) {
            return commonCode.dtlCd.lower().like(pattern, LikePatterns.ESCAPE);
        } else if ("3".equals(searchCondition)) {
            return commonCode.dtlCdNm.lower().like(pattern, LikePatterns.ESCAPE);
        }

        return null;
    }
}
