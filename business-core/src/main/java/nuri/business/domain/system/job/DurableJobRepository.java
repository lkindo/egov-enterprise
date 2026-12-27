package nuri.business.domain.system.job;

import jakarta.persistence.LockModeType;
import java.math.BigInteger;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.Optional;
import java.util.List;
import jakarta.persistence.QueryHint;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;

public interface DurableJobRepository extends JpaRepository<DurableJob, BigInteger> {
    Optional<DurableJob> findByJobMngNo(String key);

    /** 그 처리 상태인 작업 수 — 관리자 홈의 운영 신호(OperationalSignalService)가 FAILED 를 센다. 본문·식별자는 읽지 않는다. */
    long countByPrcsSttsNm(String prcsSttsNm);

    /** 관리 화면의 상태별 목록 — 관리자 홈의 '실패한 후속 작업' 신호가 FAILED 로 이 목록을 연다. */
    org.springframework.data.domain.Page<DurableJob> findByPrcsSttsNm(String prcsSttsNm, Pageable pageable);

    org.springframework.data.domain.Page<DurableJob> findByJobSeNm(String jobSeNm, Pageable pageable);

    org.springframework.data.domain.Page<DurableJob> findByPrcsSttsNmAndJobSeNm(
            String prcsSttsNm, String jobSeNm, Pageable pageable);

    /** 잠긴 행은 건너뛴다. 페이징과 잠금 절은 Hibernate 가 벤더 문법으로 만든다(-2 는 SKIP LOCKED 다). */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("SELECT j FROM DurableJob j WHERE j.prcsSttsNm IN ('PENDING','RETRY','RUNNING') "
            + "AND j.jobPrnmntDt <= :now AND j.jobSeNm IN :types "
            + "ORDER BY j.jobPrnmntDt, j.jobSn")
    List<DurableJob> findClaimable(@Param("now") LocalDateTime now, @Param("types") Collection<String> types, Limit limit);

    default Optional<DurableJob> claimNext(LocalDateTime now, Collection<String> types) {
        return findClaimable(now, types, Limit.of(1)).stream().findFirst();
    }

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT j FROM DurableJob j WHERE j.jobSn = :id")
    Optional<DurableJob> findLocked(@Param("id") BigInteger id);

    /** Same ownership predicate as DurableJob.ownsAttempt; renewal never consumes an attempt. */
    @org.springframework.data.jpa.repository.Modifying
    @Query("UPDATE DurableJob j SET j.jobPrnmntDt = :leaseUntil "
            + "WHERE j.jobSn = :id AND j.prcsSttsNm = 'RUNNING' AND j.jobNo = :attempt")
    @QueryHints(@QueryHint(name = "jakarta.persistence.query.timeout", value = "2000"))
    int renewLease(@Param("id") BigInteger id, @Param("attempt") String attempt,
            @Param("leaseUntil") LocalDateTime leaseUntil);

    /** Read-only finite-state aggregation; payloads, identifiers and handler names never leave this query. */
    @Query(value = "SELECT prcs_stts_nm AS status, count(*) AS \"jobCount\", "
            + "min(CASE WHEN prcs_stts_nm IN ('PENDING','RETRY','RUNNING') AND job_prnmnt_dt <= :now "
            + "THEN job_prnmnt_dt ELSE NULL END) AS \"oldestDueAt\" FROM tb_sys_job GROUP BY prcs_stts_nm", nativeQuery = true)
    @QueryHints(@QueryHint(name = "jakarta.persistence.query.timeout", value = "3000"))
    @org.springframework.transaction.annotation.Transactional(readOnly = true, timeout = 5)
    List<QueueStateAggregate> summarizeQueue(@Param("now") LocalDateTime now);

    /** 보존 기간이 지난 성공(SUCCEEDED) 작업 전체 건수를 센다(콜드 스타트 창 회전 계산용). */
    @Query("SELECT count(j) FROM DurableJob j WHERE j.prcsSttsNm = 'SUCCEEDED' "
            + "AND j.jobCmptnDt IS NOT NULL AND j.jobCmptnDt < :cutoff")
    long countSucceededCompletedBefore(@Param("cutoff") LocalDateTime cutoff);

    /** 보존 기간이 지난 성공(SUCCEEDED) 작업의 일련번호를 오름차순으로 조회해 창 시작 커서를 찾는다. */
    @Query("SELECT j.jobSn FROM DurableJob j WHERE j.prcsSttsNm = 'SUCCEEDED' "
            + "AND j.jobCmptnDt IS NOT NULL AND j.jobCmptnDt < :cutoff "
            + "ORDER BY j.jobSn ASC")
    List<BigInteger> findSucceededJobSnsCompletedBefore(@Param("cutoff") LocalDateTime cutoff, Pageable pageable);

    /** 보존 기간이 지난 성공(SUCCEEDED) 작업 첫 배치를 잠그고 기본키 오름차순으로 읽는다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT j FROM DurableJob j WHERE j.prcsSttsNm = 'SUCCEEDED' "
            + "AND j.jobCmptnDt IS NOT NULL AND j.jobCmptnDt < :cutoff "
            + "ORDER BY j.jobSn ASC")
    List<DurableJob> findFirstSucceededBatchCompletedBeforeForUpdate(
            @Param("cutoff") LocalDateTime cutoff, Limit limit);

    /** 직전 배치의 마지막 jobSn 이후 성공(SUCCEEDED) 작업 다음 배치를 잠그고 읽는다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT j FROM DurableJob j WHERE j.prcsSttsNm = 'SUCCEEDED' "
            + "AND j.jobCmptnDt IS NOT NULL AND j.jobCmptnDt < :cutoff "
            + "AND j.jobSn > :afterJobSn "
            + "ORDER BY j.jobSn ASC")
    List<DurableJob> findNextSucceededBatchCompletedBeforeForUpdate(
            @Param("cutoff") LocalDateTime cutoff,
            @Param("afterJobSn") BigInteger afterJobSn,
            Limit limit);

    /** 선두로 순환한 배치에서 시작 커서(:maxJobSn) 상한까지만 잠그고 읽는다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT j FROM DurableJob j WHERE j.prcsSttsNm = 'SUCCEEDED' "
            + "AND j.jobCmptnDt IS NOT NULL AND j.jobCmptnDt < :cutoff "
            + "AND j.jobSn <= :maxJobSn "
            + "ORDER BY j.jobSn ASC")
    List<DurableJob> findFirstSucceededBatchCompletedBeforeUpToForUpdate(
            @Param("cutoff") LocalDateTime cutoff,
            @Param("maxJobSn") BigInteger maxJobSn,
            Limit limit);

    /** 선두로 순환한 배치에서 :afterJobSn 초과 :maxJobSn 이하 구간만 잠그고 읽는다. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT j FROM DurableJob j WHERE j.prcsSttsNm = 'SUCCEEDED' "
            + "AND j.jobCmptnDt IS NOT NULL AND j.jobCmptnDt < :cutoff "
            + "AND j.jobSn > :afterJobSn AND j.jobSn <= :maxJobSn "
            + "ORDER BY j.jobSn ASC")
    List<DurableJob> findNextSucceededBatchCompletedBeforeUpToForUpdate(
            @Param("cutoff") LocalDateTime cutoff,
            @Param("afterJobSn") BigInteger afterJobSn,
            @Param("maxJobSn") BigInteger maxJobSn,
            Limit limit);

    /** 선택된 성공(SUCCEEDED) 작업 배치만 지운다. 진행 중·실패 작업은 절대 건드리지 않는다. */
    @org.springframework.data.jpa.repository.Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("DELETE FROM DurableJob j WHERE j.jobSn IN :ids AND j.prcsSttsNm = 'SUCCEEDED'")
    int deleteSucceededByIdIn(@Param("ids") Collection<BigInteger> ids);

    /** 고아 아티팩트 정리 중 DB 작업 참조 여부를 대소문자 변형 키 집합 IN 조회(인덱스 스캔)로 확인한다. */
    @Query("SELECT CASE WHEN count(j) > 0 THEN true ELSE false END FROM DurableJob j "
            + "WHERE j.jobMngNo IN :keys")
    boolean existsByJobMngNoIn(@Param("keys") Collection<String> keys);

    interface QueueStateAggregate {
        String getStatus();
        Long getJobCount();
        LocalDateTime getOldestDueAt();
    }
}
