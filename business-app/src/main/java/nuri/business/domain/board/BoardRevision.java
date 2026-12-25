package nuri.business.domain.board;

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
 * 글을 고치기 직전의 제목과 본문(V2_183, ADR-0077). 한 번 쓴 행은 고치지 않는다. 볼 수 있는 사람은 글의 작성자와
 * {@link #chgUserIdntfr} 뿐이고, 판정은 {@code BoardRevisionSupport} 가 한다.
 */
@Entity
@Immutable
@Table(name = "tb_bbs_item_rvsn")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class BoardRevision {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "pst_rvsn_sn", nullable = false, updatable = false)
    private Long pstRvsnSn;

    @Column(name = "pst_sn", nullable = false, updatable = false)
    private Long pstSn;

    @Column(name = "pst_ttl", length = 256, updatable = false)
    private String pstTtl;

    /** 저장된 본문 그대로다. 앱 밖에서 들어온 긴 본문도 자르지 않는다(물리 컬럼은 길이 비적용 text). */
    @Column(name = "pst_cn", length = Board.PST_CN_MAX_LENGTH, updatable = false)
    private String pstCn;

    /** 이 내용을 보고 고친 사람의 고유번호(esntlId). 볼 수 없는 채로 고쳤으면 비운다. 계정이 삭제돼도 남는다. */
    @Column(name = "chg_user_idntfr", length = 20, updatable = false)
    private String chgUserIdntfr;

    /** 공통 감사 계약의 로그인 ID. */
    @Column(name = "frst_rgtr_id", nullable = false, length = 20, updatable = false)
    private String frstRgtrId;

    /** 고친 때. */
    @Column(name = "crt_dt", nullable = false, updatable = false)
    private LocalDateTime crtDt;

    /** 고치기 직전의 글을 옮겨 담는다. {@code editorEsntlId} 는 이 내용을 볼 수 있던 사람일 때만 준다. */
    public static BoardRevision before(Board post, String editorEsntlId, String editorLoginId, LocalDateTime editedAt) {
        BoardRevision revision = new BoardRevision();
        revision.pstSn = Objects.requireNonNull(post.getPstSn());
        revision.pstTtl = post.getPstTtl();
        revision.pstCn = post.getPstCn();
        revision.chgUserIdntfr = editorEsntlId;
        revision.frstRgtrId = Objects.requireNonNull(editorLoginId);
        revision.crtDt = Objects.requireNonNull(editedAt);
        return revision;
    }
}
