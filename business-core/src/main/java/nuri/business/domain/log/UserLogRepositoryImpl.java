package nuri.business.domain.log;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;
import jakarta.persistence.TypedQuery;
import jakarta.persistence.criteria.*;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.user.entity.User;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.persistence.VendorSqlDialect.UpsertColumn;
import nuri.foundation.core.util.LikePatterns;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.transaction.annotation.Transactional;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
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
        // 삭제와 같은 순서로 부모 행부터 잠근다. 다른 노드에 남은 버퍼도 삭제 확정 뒤에는 적재하지 않는다.
        // 삭제가 롤백되면 잠금을 얻은 뒤 정상 누적하고, 다른 저장 오류는 호출자에게 그대로 전달한다.
        if (entityManager.createQuery("select u.esntlId from User u where u.esntlId = :id", String.class)
                .setParameter("id", dmndUserId)
                .setLockMode(LockModeType.PESSIMISTIC_READ)
                .getResultList().isEmpty()) {
            return 0;
        }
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
        long offset = pageable.getOffset();
        if (offset < 0 || offset > Integer.MAX_VALUE) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "조회 가능한 페이지 범위를 초과했습니다.");
        }

        String namePattern = (searchWrd != null && !searchWrd.isEmpty())
                ? "%" + LikePatterns.literal(searchWrd.toLowerCase(Locale.ROOT)) + "%"
                : null;
        String compactFrom = null;
        String compactTo = null;
        if (searchBgnDe != null && !searchBgnDe.isEmpty() && searchEndDe != null && !searchEndDe.isEmpty()) {
            LogSearchPeriod.requireOrdered(searchBgnDe, searchEndDe);
            compactFrom = LogSearchPeriod.toCompact(searchBgnDe, "searchKeywordFrom");
            compactTo = LogSearchPeriod.toCompact(searchEndDe, "searchKeywordTo");
        }

        CriteriaBuilder cb = entityManager.getCriteriaBuilder();
        CriteriaQuery<UserLog> cq = cb.createQuery(UserLog.class);
        Root<UserLog> root = cq.from(UserLog.class);

        // FETCH JOIN 으로 사용자 정보 함께 조회 (N+1 방지)
        Fetch<UserLog, User> userFetch = root.fetch("vnUserMaster", JoinType.LEFT);

        List<Predicate> predicates = new ArrayList<>();

        // 사용자명 검색 조건
        if (namePattern != null) {
            @SuppressWarnings("unchecked")
            Join<UserLog, User> userJoin = (Join<UserLog, User>) userFetch;
            predicates.add(cb.like(cb.lower(userJoin.get("userNm")), namePattern, LikePatterns.ESCAPE));
        }

        // 발생일자 범위 조건
        if (compactFrom != null) {
            predicates.add(cb.between(root.get("ocrnYmd"), compactFrom, compactTo));
        }

        cq.where(predicates.toArray(new Predicate[0]));
        // pk_tb_user_log(ocrn_ymd, dmnd_user_id, mthd_nm, srvc_nm) 네 키를 같은 방향으로 함께 정렬해 페이지 경계를 고정한다.
        Sort.Order ocrnYmdOrder = pageable.getSort().getOrderFor("ocrnYmd");
        if (ocrnYmdOrder != null && ocrnYmdOrder.isAscending()) {
            cq.orderBy(cb.asc(root.get("ocrnYmd")), cb.asc(root.get("dmndUserId")),
                    cb.asc(root.get("mthdNm")), cb.asc(root.get("srvcNm")));
        } else {
            cq.orderBy(cb.desc(root.get("ocrnYmd")), cb.desc(root.get("dmndUserId")),
                    cb.desc(root.get("mthdNm")), cb.desc(root.get("srvcNm")));
        }

        TypedQuery<UserLog> query = entityManager.createQuery(cq);
        query.setFirstResult((int) offset);
        query.setMaxResults(pageable.getPageSize());

        List<UserLog> content = query.getResultList();

        // 카운트 쿼리
        CriteriaQuery<Long> countCq = cb.createQuery(Long.class);
        Root<UserLog> countRoot = countCq.from(UserLog.class);

        List<Predicate> countPredicates = new ArrayList<>();
        if (namePattern != null) {
            Join<UserLog, User> countUserJoin = countRoot.join("vnUserMaster", JoinType.LEFT);
            countPredicates.add(cb.like(cb.lower(countUserJoin.get("userNm")), namePattern, LikePatterns.ESCAPE));
        }
        if (compactFrom != null) {
            countPredicates.add(cb.between(countRoot.get("ocrnYmd"), compactFrom, compactTo));
        }

        countCq.where(countPredicates.toArray(new Predicate[0]));
        countCq.select(cb.count(countRoot));

        Long total = entityManager.createQuery(countCq).getSingleResult();

        return new PageImpl<>(Objects.requireNonNull(content), pageable, total);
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
