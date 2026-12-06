package nuri.business.domain.board;
import nuri.foundation.domain.common.BaseEntity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AccessLevel;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;

/**
 * 데이터 사용 통계 JPA Entity.
 *
 * <p>이 표에 쓰거나 집계하는 제품 경로는 없다. 매핑은 표가 남아 있는 동안 둔다 — 생성기가 {@code @Table} 로 이 표의 소유 기능
 * (게시판)을 읽고, 첨부 참조원 등록({@code AttachmentSource.DATA_USE_STATS})은 첨부 컬럼을 가진 엔티티와 짝을 이룬다.
 */
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@Entity
@Table(name = "tb_dta_use_stats")
public class DtaUseStats extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long dtaUseStatsSn;

    @Column(length = 20)
    private String bbsId;

    // [V2_69] 게시글 자동 PK와 참조 계약을 BIGINT로 통일한다.
    @Column
    private Long pstSn;
    private Long atchFileSn;

    private Integer fileSn;

    // 빌더 전용 생성자: 클래스 레벨 @SuperBuilder 제거에 따른 정적 팩토리 위임 대상
    private DtaUseStats(String bbsId, Long pstSn, Long atchFileSn, Integer fileSn) {
        this.bbsId = bbsId;
        this.pstSn = pstSn;
        this.atchFileSn = atchFileSn;
        this.fileSn = fileSn;
    }

    /**
     * 빌더 진입점 (기존 DtaUseStats.builder()...build() 호출 형태를 그대로 유지).
     * 감사 필드(frstRgtrId/lastMdfrId/crtDt/mdfcnDt)는 JPA Auditing 이 채우므로 제외한다.
     */
    @Builder
    public static DtaUseStats create(String bbsId, Long pstSn, Long atchFileSn, Integer fileSn) {
        return new DtaUseStats(bbsId, pstSn, atchFileSn, fileSn);
    }

}
