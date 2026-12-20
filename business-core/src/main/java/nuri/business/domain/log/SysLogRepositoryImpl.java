package nuri.business.domain.log;

import nuri.business.domain.code.QCommonCode;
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
import java.util.List;
import java.util.Objects;

@RequiredArgsConstructor
public class SysLogRepositoryImpl implements SysLogRepositoryCustom {

    private final JPAQueryFactory queryFactory;

    @jakarta.persistence.PersistenceContext
    private final EntityManager entityManager;

    @Override
    public Page<SysLog> searchSysLogs(String searchWrd, String searchBgnDe, String searchEndDe, Pageable pageable) {
        QCommonCode commonCode = QCommonCode.commonCode;

        List<SysLog> content = queryFactory
                .selectFrom(QSysLog.sysLog)
                .leftJoin(commonCode).on(QSysLog.sysLog.prcsSeCd.trim().eq(commonCode.dtlCd)
                        .and(commonCode.cdId.eq("COM033")))
                .where(
                        isFailedRequest(),
                        searchWordLike(searchWrd),
                        occrrncDeBetween(searchBgnDe, searchEndDe))
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .orderBy(sysLogOrder(pageable))
                .fetch();

        JPAQuery<Long> countQuery = queryFactory
                .select(QSysLog.sysLog.count())
                .from(QSysLog.sysLog)
                .leftJoin(commonCode).on(QSysLog.sysLog.prcsSeCd.trim().eq(commonCode.dtlCd)
                        .and(commonCode.cdId.eq("COM033")))
                .where(
                        isFailedRequest(),
                        searchWordLike(searchWrd),
                        occrrncDeBetween(searchBgnDe, searchEndDe));

        return PageableExecutionUtils.getPage(Objects.requireNonNull(content), Objects.requireNonNull(pageable),
                countQuery::fetchOne);
    }

    /** 허용 목록(컨트롤러)이 넘긴 인덱스 컬럼 정렬을 적용하고, 같은 값은 일련번호로 끊는다. */
    private static com.querydsl.core.types.OrderSpecifier<?>[] sysLogOrder(Pageable pageable) {
        var dmndId = pageable.getSort().getOrderFor("dmndId");
        if (dmndId != null) {
            return dmndId.isAscending()
                    ? new com.querydsl.core.types.OrderSpecifier<?>[] {QSysLog.sysLog.dmndId.asc(), QSysLog.sysLog.sysLogSn.asc()}
                    : new com.querydsl.core.types.OrderSpecifier<?>[] {QSysLog.sysLog.dmndId.desc(), QSysLog.sysLog.sysLogSn.desc()};
        }
        var ocrnYmd = pageable.getSort().getOrderFor("ocrnYmd");
        if (ocrnYmd != null && ocrnYmd.isAscending()) {
            return new com.querydsl.core.types.OrderSpecifier<?>[] {QSysLog.sysLog.ocrnYmd.asc(), QSysLog.sysLog.sysLogSn.asc()};
        }
        return new com.querydsl.core.types.OrderSpecifier<?>[] {QSysLog.sysLog.ocrnYmd.desc(), QSysLog.sysLog.sysLogSn.desc()};
    }

    @Override
    @Transactional
    public int deleteExpiredBatch(String cutoffYmd, int batchSize) {
        String validCutoff = LogRetentionBatch.requireCutoffYmd(cutoffYmd);
        int validBatchSize = LogRetentionBatch.requireBatchSize(batchSize);
        List<Long> ids = entityManager.createQuery(
                        "SELECT s.sysLogSn FROM SysLog s WHERE s.ocrnYmd < :cutoffYmd ORDER BY s.ocrnYmd ASC",
                        Long.class)
                .setParameter("cutoffYmd", validCutoff)
                .setMaxResults(validBatchSize)
                .getResultList();
        if (ids.isEmpty()) {
            return 0;
        }
        int deleted = entityManager.createQuery(
                        "DELETE FROM SysLog s WHERE s.sysLogSn IN :ids AND s.ocrnYmd < :cutoffYmd")
                .setParameter("ids", ids)
                .setParameter("cutoffYmd", validCutoff)
                .executeUpdate();
        entityManager.clear();
        return deleted;
    }

    /**
     * 검색어 술어.
     *
     * <p>[2026-08-29] 종전에는 조인한 공통코드의 {@code dtlCdNm}(처리구분 코드명)을 검색했다.
     * 화면은 '서비스 설명 · 요청ID' 로 검색된다고 안내하고 표에도 같은 이름의 열을 보여 주므로,
     * 관리자는 그 열의 값을 붙여 넣는다 — 그러면 언제나 0건이다. 두 열이 읽는 필드
     * ({@code srvcNm}·{@code dmndId})를 그대로 검색한다.
     *
     * <p>공통코드 조인은 남긴다 — '처리구분' 열 표시에 여전히 쓰인다.
     */
    @Override
    public long countFailedByOcrnYmd(String ocrnYmd) {
        Long count = queryFactory
                .select(QSysLog.sysLog.count())
                .from(QSysLog.sysLog)
                .where(
                        QSysLog.sysLog.ocrnYmd.eq(ocrnYmd),
                        isFailedRequest())
                .fetchOne();
        return count == null ? 0L : count;
    }

    /**
     * 실패 요청 판정 — 정상(2xx/N) 시드 행과 미기록(NULL) 행을 실패 건수·목록에서 제외한다.
     * SystemErrorLogListener 는 SERVER/CLIENT 를, 기존 시드 실패 행은 Y 와 4xx·5xx 응답 코드를 쓴다.
     */
    private static BooleanExpression isFailedRequest() {
        return QSysLog.sysLog.rspnsCd.startsWith("4")
                .or(QSysLog.sysLog.rspnsCd.startsWith("5"))
                .or(QSysLog.sysLog.errSeCd.in("SERVER", "CLIENT", "Y"));
    }

    private BooleanExpression searchWordLike(String searchWrd) {
        if (!StringUtils.hasText(searchWrd)) return null;
        return QSysLog.sysLog.srvcNm.contains(searchWrd)
                .or(QSysLog.sysLog.dmndId.contains(searchWrd));
    }

    /**
     * 발생일자 범위. {@code ocrnYmd} 는 8자리 문자열 컬럼이라 하이픈이 섞인 값을 그대로 비교하면
     * 조용히 빈 결과가 된다 — 두 형식을 모두 받아 8자리로 정규화하고, 해석 불가 값은 즉시 실패시킨다.
     */
    private BooleanExpression occrrncDeBetween(String searchBgnDe, String searchEndDe) {
        if (!StringUtils.hasText(searchBgnDe) || !StringUtils.hasText(searchEndDe)) {
            return null;
        }
        LogSearchPeriod.requireOrdered(searchBgnDe, searchEndDe);
        return QSysLog.sysLog.ocrnYmd.trim().between(
                LogSearchPeriod.toCompact(searchBgnDe, "searchKeywordFrom"),
                LogSearchPeriod.toCompact(searchEndDe, "searchKeywordTo"));
    }
}
