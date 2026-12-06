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
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.List;
import java.util.Objects;
import static nuri.business.domain.log.QLoginLog.loginLog;

@RequiredArgsConstructor
public class LoginLogRepositoryImpl implements LoginLogRepositoryCustom {

    private final JPAQueryFactory queryFactory;
    private final EntityManager entityManager;

    @Override
    public Page<LoginLog> searchLoginLogs(String searchWrd, String searchBgnDe, String searchEndDe, Pageable pageable) {
        List<LoginLog> content = queryFactory
                .selectFrom(loginLog)
                .where(
                        searchWordLike(searchWrd),
                        creatDtBetween(searchBgnDe, searchEndDe))
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .orderBy(loginLogOrder(pageable))
                .fetch();

        JPAQuery<Long> countQuery = queryFactory
                .select(loginLog.count())
                .from(loginLog)
                .where(
                        searchWordLike(searchWrd),
                        creatDtBetween(searchBgnDe, searchEndDe));

        return PageableExecutionUtils.getPage(Objects.requireNonNull(content), Objects.requireNonNull(pageable),
                countQuery::fetchOne);
    }

    /**
     * 접속일시 정렬(GAP-UI-001). 허용 목록(컨트롤러)이 고른 접속일시 오름차순만 바꾸고, 그 밖은 기본 최신순
     * {@code loginLog.crtDt.desc()} 다. 같은 시각은 로그인 일련번호로 끊어 페이지가 바뀌어도 순서가 흔들리지 않게 한다.
     */
    private static com.querydsl.core.types.OrderSpecifier<?>[] loginLogOrder(Pageable pageable) {
        var crtDt = pageable.getSort().getOrderFor("crtDt");
        if (crtDt != null && crtDt.isAscending()) {
            return new com.querydsl.core.types.OrderSpecifier<?>[] {loginLog.crtDt.asc(), loginLog.lgnSn.asc()};
        }
        return new com.querydsl.core.types.OrderSpecifier<?>[] {loginLog.crtDt.desc(), loginLog.lgnSn.desc()};
    }

    /**
     * 검색어 술어 — 화면이 안내하는 두 축('사용자ID · 접속IP')을 그대로 검색한다. 안내와 다른 축을 검색하면 계정이나 IP 를
     * 넣었을 때 오류가 아니라 0건이 나와 "그 계정의 접속 기록이 없다" 로 잘못 읽힌다 — 보안 조사에서 가장 나쁜 오독이다.
     * 접속 방법 코드({@code cntnMthdCd})는 화면에 검색 축으로 안내되지 않으므로 검색하지 않는다.
     */
    private BooleanExpression searchWordLike(String searchWrd) {
        if (!StringUtils.hasText(searchWrd)) return null;
        return loginLog.userId.contains(searchWrd)
                .or(loginLog.lgnIpAddr.contains(searchWrd));
    }

    private BooleanExpression creatDtBetween(String searchBgnDe, String searchEndDe) {
        if (!StringUtils.hasText(searchBgnDe) || !StringUtils.hasText(searchEndDe)) {
            return null;
        }
        /*
         * 두 형식(yyyyMMdd·yyyy-MM-dd)을 모두 받아들이고, 해석 불가 값은 조용히 버리지 않고 실패시킨다 — 실패를 삼켜 조건을
         * null 로 만들면 **필터가 통째로 무시된 채 전체 결과**가 나가, 화면은 기간을 좁혔다고 표시하는데 실제로는 아닌
         * 감사 조회의 가장 위험한 실패 형태가 된다.
         */
        LogSearchPeriod.requireOrdered(searchBgnDe, searchEndDe);
        LocalDateTime start = LogSearchPeriod.toLocalDate(searchBgnDe, "searchKeywordFrom").atStartOfDay();
        LocalDateTime end = LogSearchPeriod.toLocalDate(searchEndDe, "searchKeywordTo").atTime(LocalTime.MAX);
        return loginLog.crtDt.between(start, end);
    }

    @Override
    @Transactional
    public void deleteOldLogs(int months) {
        // 컬럼 원형(timestamp)을 컷오프 시각과 직접 비교한다 — TO_CHAR(CRT_DT,...) 같은 함수 적용은 인덱스/스캔
        // 최적화를 막는다(sargable).
        LocalDateTime cutoffTs = LocalDate.now().minusMonths(months).atStartOfDay();
        String sql = "DELETE FROM tb_login_log WHERE CRT_DT < :cutoffTs";
        entityManager.createNativeQuery(sql)
                .setParameter("cutoffTs", cutoffTs)
                .executeUpdate();
    }

    @Override
    @Transactional
    public int deleteExpiredBatch(LocalDateTime cutoff, int batchSize) {
        LocalDateTime validCutoff = LogRetentionBatch.requireCutoff(cutoff);
        int validBatchSize = LogRetentionBatch.requireBatchSize(batchSize);
        List<Long> ids = entityManager.createQuery(
                        "SELECT l.lgnSn FROM LoginLog l WHERE l.crtDt < :cutoff ORDER BY l.crtDt ASC",
                        Long.class)
                .setParameter("cutoff", validCutoff)
                .setMaxResults(validBatchSize)
                .getResultList();
        if (ids.isEmpty()) {
            return 0;
        }
        int deleted = entityManager.createQuery(
                        "DELETE FROM LoginLog l WHERE l.lgnSn IN :ids AND l.crtDt < :cutoff")
                .setParameter("ids", ids)
                .setParameter("cutoff", validCutoff)
                .executeUpdate();
        entityManager.clear();
        return deleted;
    }
}
