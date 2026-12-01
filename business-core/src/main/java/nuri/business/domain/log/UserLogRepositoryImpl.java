package nuri.business.domain.log;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import jakarta.persistence.TypedQuery;
import jakarta.persistence.criteria.*;
import lombok.RequiredArgsConstructor;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.persistence.VendorSqlDialect.UpsertColumn;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.transaction.annotation.Transactional;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

@RequiredArgsConstructor
public class UserLogRepositoryImpl implements UserLogRepositoryCustom {

    private static final List<UpsertColumn> ACTIVITY_KEYS = List.of(
            new UpsertColumn("ocrn_ymd", "ocrnYmd"),
            new UpsertColumn("dmnd_user_id", "dmndUserId"),
            new UpsertColumn("srvc_nm", "srvcNm"),
            new UpsertColumn("mthd_nm", "mthdNm"));
    private static final List<UpsertColumn> ACTIVITY_COUNTERS = List.of(
            new UpsertColumn("crt_cnt", "crtCnt"),
            new UpsertColumn("mdfcn_cnt", "mdfcnCnt"),
            new UpsertColumn("inq_cnt", "inqCnt"),
            new UpsertColumn("del_cnt", "delCnt"),
            new UpsertColumn("otpt_cnt", "otptCnt"),
            new UpsertColumn("err_cnt", "errCnt"));

    @PersistenceContext
    private final EntityManager entityManager;
    private final VendorSqlDialect vendorSql;

    @Override
    @Transactional
    public int upsertActivityCounts(String ocrnYmd, String dmndUserId, String srvcNm, String mthdNm,
            long crtCnt, long mdfcnCnt, long inqCnt, long delCnt, long otptCnt, long errCnt) {
        return entityManager.createNativeQuery(activityUpsertSql(vendorSql))
                .setParameter("ocrnYmd", ocrnYmd)
                .setParameter("dmndUserId", dmndUserId)
                .setParameter("srvcNm", srvcNm)
                .setParameter("mthdNm", mthdNm)
                .setParameter("crtCnt", crtCnt)
                .setParameter("mdfcnCnt", mdfcnCnt)
                .setParameter("inqCnt", inqCnt)
                .setParameter("delCnt", delCnt)
                .setParameter("otptCnt", otptCnt)
                .setParameter("errCnt", errCnt)
                .executeUpdate();
    }

    /** 활동 집계 upsert 문장. 통합 시험이 운영과 같은 문장을 실행하게 공개한다. */
    public static String activityUpsertSql(VendorSqlDialect vendorSql) {
        return vendorSql.upsertAddingCounters("tb_user_log", "pk_tb_user_log",
                ACTIVITY_KEYS, ACTIVITY_COUNTERS, "crt_dt", "mdfcn_dt");
    }

    @Override
    public Page<UserLog> searchUserLogs(String searchWrd, String searchBgnDe, String searchEndDe, Pageable pageable) {
        CriteriaBuilder cb = entityManager.getCriteriaBuilder();
        CriteriaQuery<UserLog> cq = cb.createQuery(UserLog.class);
        Root<UserLog> root = cq.from(UserLog.class);

        // JOIN 으로 사용자 정보 조회 (N+1 방지)
        Join<UserLog, Object> userJoin = root.join("vnUserMaster", JoinType.LEFT);

        List<Predicate> predicates = new ArrayList<>();

        // 사용자명 검색 조건
        if (searchWrd != null && !searchWrd.isEmpty()) {
            predicates.add(cb.like(userJoin.get("userNm"), "%" + searchWrd + "%"));
        }

        // 발생일자 범위 조건
        if (searchBgnDe != null && !searchBgnDe.isEmpty() && searchEndDe != null && !searchEndDe.isEmpty()) {
            LogSearchPeriod.requireOrdered(searchBgnDe, searchEndDe);
            predicates.add(cb.between(root.get("ocrnYmd"),
                    LogSearchPeriod.toCompact(searchBgnDe, "searchKeywordFrom"),
                    LogSearchPeriod.toCompact(searchEndDe, "searchKeywordTo")));
        }

        cq.where(predicates.toArray(new Predicate[0]));
        // 같은 날짜 안에서도 복합 기본키 순서를 고정해 목록의 페이지 경계가 흔들리지 않게 한다.
        cq.orderBy(cb.desc(root.get("ocrnYmd")), cb.desc(root.get("dmndUserId")),
                cb.desc(root.get("srvcNm")), cb.desc(root.get("mthdNm")));

        TypedQuery<UserLog> query = entityManager.createQuery(cq);
        query.setFirstResult((int) pageable.getOffset());
        query.setMaxResults(pageable.getPageSize());

        List<UserLog> content = query.getResultList();

        // 카운트 쿼리
        CriteriaQuery<Long> countCq = cb.createQuery(Long.class);
        Root<UserLog> countRoot = countCq.from(UserLog.class);
        Join<UserLog, Object> countUserJoin = countRoot.join("vnUserMaster", JoinType.LEFT);

        List<Predicate> countPredicates = new ArrayList<>();
        if (searchWrd != null && !searchWrd.isEmpty()) {
            countPredicates.add(cb.like(countUserJoin.get("userNm"), "%" + searchWrd + "%"));
        }
        if (searchBgnDe != null && !searchBgnDe.isEmpty() && searchEndDe != null && !searchEndDe.isEmpty()) {
            countPredicates.add(cb.between(countRoot.get("ocrnYmd"),
                    LogSearchPeriod.toCompact(searchBgnDe, "searchKeywordFrom"),
                    LogSearchPeriod.toCompact(searchEndDe, "searchKeywordTo")));
        }

        countCq.where(countPredicates.toArray(new Predicate[0]));
        countCq.select(cb.count(countRoot));

        Long total = entityManager.createQuery(countCq).getSingleResult();

        return new PageImpl<>(Objects.requireNonNull(content), pageable, total);
    }

    @Override
    @Transactional
    public void deleteOldLogs(int months) {
        String targetDe = LocalDate.now().minusMonths(months).format(DateTimeFormatter.ofPattern("yyyyMMdd"));
        String sql = "DELETE FROM tb_user_log WHERE OCRN_YMD < :targetDe";
        entityManager.createNativeQuery(sql)
                .setParameter("targetDe", targetDe)
                .executeUpdate();
    }

    /**
     * {@code pk_tb_user_log(ocrn_ymd, dmnd_user_id, mthd_nm, srvc_nm)} 순서를 따라 한 묶음의 상한 경계를 잡아 삭제한다.
     * ({@code ORDER BY} 와 {@code <}·{@code =} 비교가 같은 컬럼의 결정적 대조를 쓴다는 전제에 선다 — 비결정적 대조 컬럼에는 쓰지 않는다.)
     */
    @Override
    @Transactional
    public int deleteExpiredBatch(String cutoffYmd, int batchSize) {
        String validCutoff = LogRetentionBatch.requireCutoffYmd(cutoffYmd);
        int validBatchSize = LogRetentionBatch.requireBatchSize(batchSize);
        List<Object[]> keys = entityManager.createQuery(
                        "SELECT u.ocrnYmd, u.dmndUserId, u.mthdNm, u.srvcNm FROM UserLog u "
                                + "WHERE u.ocrnYmd < :cutoffYmd "
                                + "ORDER BY u.ocrnYmd ASC, u.dmndUserId ASC, u.mthdNm ASC, u.srvcNm ASC",
                        Object[].class)
                .setParameter("cutoffYmd", validCutoff)
                .setMaxResults(validBatchSize)
                .getResultList();
        if (keys.isEmpty()) {
            return 0;
        }
        Object[] last = keys.getLast();
        int deleted = entityManager.createQuery(
                        "DELETE FROM UserLog u WHERE u.ocrnYmd < :cutoffYmd AND ("
                                + "u.ocrnYmd < :k1 "
                                + "OR (u.ocrnYmd = :k1 AND u.dmndUserId < :k2) "
                                + "OR (u.ocrnYmd = :k1 AND u.dmndUserId = :k2 AND u.mthdNm < :k3) "
                                + "OR (u.ocrnYmd = :k1 AND u.dmndUserId = :k2 AND u.mthdNm = :k3 AND u.srvcNm <= :k4))")
                .setParameter("cutoffYmd", validCutoff)
                .setParameter("k1", last[0])
                .setParameter("k2", last[1])
                .setParameter("k3", last[2])
                .setParameter("k4", last[3])
                .executeUpdate();
        entityManager.clear();
        return deleted;
    }
}
