package nuri.business.domain.log;

import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.jpa.impl.JPAQuery;
import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.support.PageableExecutionUtils;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Objects;

@RequiredArgsConstructor
public class WebLogRepositoryImpl implements WebLogRepositoryCustom {

    private final JPAQueryFactory queryFactory;
    private final EntityManager entityManager;

    @Override
    public Page<WebLog> searchWebLogs(String searchWrd, String searchBgnDe, String searchEndDe, Pageable pageable) {
        List<WebLog> content = queryFactory
                .selectFrom(QWebLog.webLog)
                .where(
                        searchWordLike(searchWrd),
                        occrrncDeBetween(searchBgnDe, searchEndDe))
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .orderBy(webLogOrder(pageable))
                .fetch();

        JPAQuery<Long> countQuery = queryFactory
                .select(QWebLog.webLog.count())
                .from(QWebLog.webLog)
                .where(
                        searchWordLike(searchWrd),
                        occrrncDeBetween(searchBgnDe, searchEndDe));

        return PageableExecutionUtils.getPage(Objects.requireNonNull(content), Objects.requireNonNull(pageable),
                countQuery::fetchOne);
    }

    /** 허용 목록(컨트롤러)이 넘긴 인덱스 컬럼 정렬을 적용하고, 같은 값은 일련번호로 끊는다. */
    private static com.querydsl.core.types.OrderSpecifier<?>[] webLogOrder(Pageable pageable) {
        var webLogSn = pageable.getSort().getOrderFor("webLogSn");
        if (webLogSn != null) {
            return webLogSn.isAscending()
                    ? new com.querydsl.core.types.OrderSpecifier<?>[] {QWebLog.webLog.webLogSn.asc()}
                    : new com.querydsl.core.types.OrderSpecifier<?>[] {QWebLog.webLog.webLogSn.desc()};
        }
        var occrYmd = pageable.getSort().getOrderFor("occrYmd");
        if (occrYmd != null && occrYmd.isAscending()) {
            return new com.querydsl.core.types.OrderSpecifier<?>[] {QWebLog.webLog.occrYmd.asc(), QWebLog.webLog.webLogSn.asc()};
        }
        return new com.querydsl.core.types.OrderSpecifier<?>[] {QWebLog.webLog.occrYmd.desc(), QWebLog.webLog.webLogSn.desc()};
    }

    /**
     * 검색어 술어.
     *
     * <p>[2026-08-29] 종전에는 {@code url} 만 검색했다. 화면은 'URL · IP' 로 두 축을 안내하고
     * 표에 '요청자IP' 열을 함께 보여 주므로, 관리자가 IP 를 붙여 넣으면 언제나 0건이었다.
     * 안내한 두 축을 그대로 검색한다.
     */
    private BooleanExpression searchWordLike(String searchWrd) {
        if (!StringUtils.hasText(searchWrd)) return null;
        return QWebLog.webLog.url.contains(searchWrd)
                .or(QWebLog.webLog.dmndUserIpAddr.contains(searchWrd));
    }

    private BooleanExpression occrrncDeBetween(String searchBgnDe, String searchEndDe) {
        if (!StringUtils.hasText(searchBgnDe) || !StringUtils.hasText(searchEndDe)) {
            return null;
        }
        // 종전에는 하이픈만 제거해 형식 검증이 없었다 — 해석 불가 값이 그대로 비교에 들어가
        // 조용히 빈 결과를 만들었다.
        LogSearchPeriod.requireOrdered(searchBgnDe, searchEndDe);
        return QWebLog.webLog.occrYmd.between(
                LogSearchPeriod.toCompact(searchBgnDe, "searchKeywordFrom"),
                LogSearchPeriod.toCompact(searchEndDe, "searchKeywordTo"));
    }

    @Override
    @Transactional
    public void deleteOldLogs(int months) {
        String targetDe = LocalDate.now().minusMonths(months).format(DateTimeFormatter.ofPattern("yyyyMMdd"));
        String sql = "DELETE FROM tb_web_log WHERE OCCR_YMD < :targetDe";
        entityManager.createNativeQuery(sql)
                .setParameter("targetDe", targetDe)
                .executeUpdate();
    }

    @Override
    @Transactional
    public int deleteExpiredBatch(String cutoffYmd, int batchSize) {
        String validCutoff = LogRetentionBatch.requireCutoffYmd(cutoffYmd);
        int validBatchSize = LogRetentionBatch.requireBatchSize(batchSize);
        List<Long> ids = entityManager.createQuery(
                        "SELECT w.webLogSn FROM WebLog w WHERE w.occrYmd < :cutoffYmd ORDER BY w.occrYmd ASC",
                        Long.class)
                .setParameter("cutoffYmd", validCutoff)
                .setMaxResults(validBatchSize)
                .getResultList();
        if (ids.isEmpty()) {
            return 0;
        }
        int deleted = entityManager.createQuery(
                        "DELETE FROM WebLog w WHERE w.webLogSn IN :ids AND w.occrYmd < :cutoffYmd")
                .setParameter("ids", ids)
                .setParameter("cutoffYmd", validCutoff)
                .executeUpdate();
        entityManager.clear();
        return deleted;
    }
}
