package nuri.business.domain.comment;

import java.io.Serializable;
import nuri.foundation.domain.common.BaseEntity;
import nuri.business.domain.board.Board;
import jakarta.persistence.*;
import lombok.*;

/**
 * 게시물 댓글 엔티티(tb_bbs_comment).
 *
 * <p>물리 컬럼 {@code pswd} 는 매핑하지 않아 새 행은 이 컬럼을 쓰지 않는다 — 익명 댓글 비밀번호는 쓰는 경로가 없는 폐기 필드라
 * 요청 본문의 평문을 저장하지 않는다(만족도도 ADR-0011 로 같은 경로를 걷었다). 컬럼 삭제와 기존 값 파기는 별도 DB 결정·승인
 * 대상이라 그대로 둔다.
 */
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
@Entity
@Table(name = "tb_bbs_comment")
public class Comment extends BaseEntity implements Serializable {

    @Id
    @GeneratedValue(strategy = GenerationType.SEQUENCE, generator = "answerNoSeq")
    @SequenceGenerator(name = "answerNoSeq", sequenceName = "sq_answer_no", allocationSize = 1)
        private Long ansSn;

    @Column(name = "pst_sn")
    private Long pstSn;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "pst_sn", referencedColumnName = "pst_sn", insertable = false, updatable = false,
        foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT))
    private Board board;

    @Column(length = 20)
    private String bbsId;

    @Column(length = 20)
    private String wrterId;

    @Column(length = 100)
    private String wrterNm;

    @Column(length = 4000)
    private String ansCn;

    @Column(length = 1)
    private String useYn = "Y";

    /**
     * 팩토리 전용 생성자 (private).
     * 팩토리 파라미터(= 빌더로 설정되는 own 필드의 합집합)를 위임받는다.
     * 감사 필드(frstRgtrId/lastMdfrId/crtDt/mdfcnDt)와
     * 읽기전용 연관(board: insertable=false, updatable=false)은 제외한다.
     * useYn 이 널이면 기본값 "Y" 다.
     */
    private Comment(Long ansSn, Long pstSn, String bbsId, String wrterId, String wrterNm,
                    String ansCn, String useYn) {
        this.ansSn = ansSn;
        this.pstSn = pstSn;
        this.bbsId = bbsId;
        this.wrterId = wrterId;
        this.wrterNm = wrterNm;
        this.ansCn = ansCn;
        this.useYn = useYn != null ? useYn : "Y";
    }

    /** 표준 정적 팩토리. 기존 Comment.builder()...build() 호출부와 완전 호환된다. */
    @Builder
    public static Comment create(Long ansSn, Long pstSn, String bbsId, String wrterId, String wrterNm,
                                 String ansCn, String useYn) {
        return new Comment(ansSn, pstSn, bbsId, wrterId, wrterNm, ansCn, useYn);
    }

    public void update(String ansCn) {
        this.ansCn = ansCn;
    }

    public void delete() {
        this.useYn = "N";
    }

}
