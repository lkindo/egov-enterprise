package nuri.business.domain.system.policy;

import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

/** 시스템 정책의 판(V2_165). 추가만 한다 — 수정·삭제는 DB 트리거가 거부한다. */
public interface SystemPolicyRevisionRepository extends JpaRepository<SystemPolicyRevision, Long> {

    /** 한 정책의 판을 최근 것부터 읽는다(ix_tb_plcy_rvsn_plcy_type_cd). */
    List<SystemPolicyRevision> findByPlcyTypeCdOrderByPlcyRvsnSnDesc(String plcyTypeCd, Pageable pageable);
}
