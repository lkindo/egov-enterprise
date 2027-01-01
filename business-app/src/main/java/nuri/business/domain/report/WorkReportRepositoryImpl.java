package nuri.business.domain.report;

import com.querydsl.core.BooleanBuilder;
import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.core.types.dsl.Expressions;
import com.querydsl.core.types.dsl.StringPath;
import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.util.StringUtils;

import java.util.List;
import java.util.Objects;

import static nuri.business.domain.report.QWorkReport.workReport;

public class WorkReportRepositoryImpl implements WorkReportRepositoryCustom {

    private final EntityManager entityManager;
    private final JPAQueryFactory queryFactory;

    public WorkReportRepositoryImpl(EntityManager em) {
        this.entityManager = em;
        this.queryFactory = new JPAQueryFactory(em);
    }

    @Override
    public void refreshForUpdate(WorkReport target) {
        entityManager.refresh(Objects.requireNonNull(target, "target"), LockModeType.PESSIMISTIC_WRITE);
    }

    @Override
    public void advanceVersion(WorkReport locked) {
        entityManager.lock(Objects.requireNonNull(locked, "locked"), LockModeType.PESSIMISTIC_FORCE_INCREMENT);
    }

    @Override
    public Page<WorkReport> searchWorkReports(String searchId, String searchCnd, String searchWrd, String searchSe,
            Pageable pageable) {
        BooleanBuilder builder = new BooleanBuilder();

        if (StringUtils.hasText(searchId)) {
            builder.and(workReport.userId.eq(searchId));
        }

        if (StringUtils.hasText(searchSe)) {
            builder.and(workReport.rptSeCd.eq(searchSe));
        }

        if (StringUtils.hasText(searchWrd)) {
            String likePattern = "%" + escapeLike(searchWrd.trim()) + "%";
            if ("1".equals(searchCnd)) {
                builder.and(ilike(workReport.rptCn, likePattern));
            } else if ("2".equals(searchCnd)) {
                builder.and(ilike(workReport.rptTtl, likePattern).or(ilike(workReport.rptCn, likePattern)));
            } else {
                builder.and(ilike(workReport.rptTtl, likePattern));
            }
        }

        List<WorkReport> results = queryFactory
                .selectFrom(workReport)
                .where(builder)
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .orderBy(workReport.rptpSn.desc())
                .fetch();

        Long totalResult = queryFactory
                .select(workReport.count())
                .from(workReport)
                .where(builder)
                .fetchOne();
        long total = totalResult != null ? totalResult : 0L;

        return new PageImpl<>(Objects.requireNonNull(results), pageable, total);
    }

    /** 제목의 글자 색인(pg_trgm)은 원래 열에 걸려 있어 {@code lower()} 로 감싸지 않는다. */
    private static BooleanExpression ilike(StringPath column, String pattern) {
        return Expressions.booleanTemplate("{0} ilike {1} escape '!'", column, pattern);
    }

    private static String escapeLike(String raw) {
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }
}
