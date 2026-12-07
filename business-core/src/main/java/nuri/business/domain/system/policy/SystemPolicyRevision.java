package nuri.business.domain.system.policy;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import org.hibernate.annotations.Immutable;

import java.time.LocalDateTime;
import java.util.Objects;

/**
 * 시스템 정책의 한 판(V2_165). 정책을 저장할 때마다 한 행을 더하고 고치거나 지우지 않는다 — DB 트리거가 수정·삭제를 거부한다.
 * 가장 최근 행이 지금 판이다. 수정자 컬럼이 없는 추가 전용 이력이라 감사 두 컬럼을 서비스가 직접 채운다(콘텐츠 게시본과 같은 형태).
 */
@Entity
@Immutable
@Table(name = "tb_plcy_rvsn")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class SystemPolicyRevision {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "plcy_rvsn_sn", nullable = false, updatable = false)
    private Long plcyRvsnSn;

    @Column(name = "plcy_type_cd", nullable = false, length = 12, updatable = false)
    private String plcyTypeCd;

    /** 저장한 판의 제목. 원본 표의 plcy_ttl 이다(표준 용어 정책명). */
    @Column(name = "plcy_nm", nullable = false, length = 300, updatable = false)
    private String plcyNm;

    @Column(name = "plcy_cn", nullable = false, length = 4000, updatable = false)
    private String plcyCn;

    /** 이 판을 저장한 한국 시각. 앱이 남긴 판은 늘 있고, V2_165 가 옮긴 첫 판은 정책에 저장 시각이 없었으면 비어 있다. */
    @Column(name = "rvsn_dt", updatable = false)
    private LocalDateTime rvsnDt;

    /** 저장한 관리자(공통 감사 계약의 로그인 ID). */
    @Column(name = "frst_rgtr_id", length = 20, updatable = false)
    private String frstRgtrId;

    @Column(name = "crt_dt", nullable = false, updatable = false)
    private LocalDateTime crtDt;

    public static SystemPolicyRevision create(String plcyTypeCd, String plcyNm, String plcyCn, String frstRgtrId,
            LocalDateTime savedAt) {
        SystemPolicyRevision revision = new SystemPolicyRevision();
        revision.plcyTypeCd = Objects.requireNonNull(plcyTypeCd);
        revision.plcyNm = Objects.requireNonNull(plcyNm);
        revision.plcyCn = Objects.requireNonNull(plcyCn);
        revision.rvsnDt = Objects.requireNonNull(savedAt);
        revision.frstRgtrId = frstRgtrId;
        revision.crtDt = savedAt;
        return revision;
    }
}
