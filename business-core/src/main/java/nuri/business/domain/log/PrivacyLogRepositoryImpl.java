package nuri.business.domain.log;

import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.jpa.impl.JPAQueryFactory;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;

@RequiredArgsConstructor
public class PrivacyLogRepositoryImpl implements PrivacyLogRepositoryCustom {

        private final JPAQueryFactory queryFactory;

        private final jakarta.persistence.EntityManager entityManager;

        private final nuri.foundation.core.persistence.VendorSqlDialect vendorSql;

        /**
         * V2_132 감사 원장 트리거 계약을 지키기 위해 삭제 대상이 있을 때만 현재 트랜잭션 지역 삭제 허가를 선언한다.
         */
        @Override
        @Transactional
        public int deleteExpiredBatch(LocalDateTime cutoff, int batchSize) {
                LocalDateTime validCutoff = LogRetentionBatch.requireCutoff(cutoff);
                int validBatchSize = LogRetentionBatch.requireBatchSize(batchSize);
                List<Long> ids = entityManager.createQuery(
                                "SELECT p.prvcLogSn FROM PrivacyLog p WHERE p.inqDt < :cutoff ORDER BY p.inqDt ASC",
                                Long.class)
                                .setParameter("cutoff", validCutoff)
                                .setMaxResults(validBatchSize)
                                .getResultList();
                if (ids.isEmpty()) {
                        return 0;
                }
                AuditLedgerRetention.permitDeletionInCurrentTransaction(entityManager, vendorSql);
                int deleted = entityManager.createQuery(
                                "DELETE FROM PrivacyLog p WHERE p.prvcLogSn IN :ids AND p.inqDt < :cutoff")
                                .setParameter("ids", ids)
                                .setParameter("cutoff", validCutoff)
                                .executeUpdate();
                entityManager.clear();
                return deleted;
        }

        @Override
        public Page<PrivacyLog> searchPrivacyLogs(String searchWrd, String searchBgnDe, String searchEndDe,
                        Pageable pageable) {
                List<PrivacyLog> content = queryFactory
                                .selectFrom(QPrivacyLog.privacyLog)
                                .where(
                                                inquiryInfoLike(searchWrd),
                                                inquiryDatetimeBetween(searchBgnDe, searchEndDe))
                                .offset(pageable.getOffset())
                                .limit(pageable.getPageSize())
                                .orderBy(privacyLogOrder(pageable))
                                .fetch();

                long total = queryFactory
                                .select(QPrivacyLog.privacyLog.count())
                                .from(QPrivacyLog.privacyLog)
                                .where(
                                                inquiryInfoLike(searchWrd),
                                                inquiryDatetimeBetween(searchBgnDe, searchEndDe))
                                .fetchOne();

                return new PageImpl<>(Objects.requireNonNull(content), Objects.requireNonNull(pageable), total);
        }

        /** 허용 목록(컨트롤러)이 넘긴 인덱스 컬럼 정렬을 적용하고, 같은 시각은 일련번호로 끊는다. */
        private static com.querydsl.core.types.OrderSpecifier<?>[] privacyLogOrder(Pageable pageable) {
                var inqDt = pageable.getSort().getOrderFor("inqDt");
                if (inqDt != null && inqDt.isAscending()) {
                        return new com.querydsl.core.types.OrderSpecifier<?>[] {
                                QPrivacyLog.privacyLog.inqDt.asc(), QPrivacyLog.privacyLog.prvcLogSn.asc()};
                }
                return new com.querydsl.core.types.OrderSpecifier<?>[] {
                        QPrivacyLog.privacyLog.inqDt.desc(), QPrivacyLog.privacyLog.prvcLogSn.desc()};
        }

        private BooleanExpression inquiryInfoLike(String searchWrd) {
                return StringUtils.hasText(searchWrd) ? QPrivacyLog.privacyLog.inqInfo.contains(searchWrd) : null;
        }

        private BooleanExpression inquiryDatetimeBetween(String searchBgnDe, String searchEndDe) {
                if (!StringUtils.hasText(searchBgnDe) || !StringUtils.hasText(searchEndDe)) {
                        return null;
                }
                /*
                 * [2026-08-26] 종전에는 yyyy-MM-dd 만 파싱하고 실패를 catch 로 삼켜 조건을 null 로
                 * 만들었다 — 8자리 값이 오면 필터가 통째로 무시된 채 전체 결과가 나갔다.
                 * 개인정보 조회 이력에서 이 실패는 특히 위험하다(좁혔다고 믿고 전체를 본다).
                 */
                LogSearchPeriod.requireOrdered(searchBgnDe, searchEndDe);
                LocalDateTime start = LogSearchPeriod.toLocalDate(searchBgnDe, "searchKeywordFrom").atStartOfDay();
                LocalDateTime endExclusive = LogSearchPeriod.toLocalDate(searchEndDe, "searchKeywordTo").plusDays(1).atStartOfDay();
                return QPrivacyLog.privacyLog.inqDt.goe(start).and(QPrivacyLog.privacyLog.inqDt.lt(endExclusive));
        }
}
