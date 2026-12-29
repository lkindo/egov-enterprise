package nuri.business.domain.docbox;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 문서함을 볼 대상. 이 행이 있는 동안만 보거나 쓴다. */
@Entity
@Table(name = "tb_doc_box_trgt", uniqueConstraints = {
        @UniqueConstraint(name = "uk_tb_doc_box_trgt_ognz_id", columnNames = {"doc_box_sn", "ognz_id"}),
        @UniqueConstraint(name = "uk_tb_doc_box_trgt_user_insd_idntfr", columnNames = {"doc_box_sn", "user_insd_idntfr"})
})
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class DocumentBoxTarget extends BaseEntity {

    public static final String READ = "READ";
    public static final String WRITE = "WRITE";

    public enum Kind {
        /** 전 직원 */
        ALL,
        /** 바로 그 부서에 속한 사람. 하위 부서는 들지 않는다 */
        DEPT,
        USER
    }

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "doc_box_trgt_sn")
    private Long docBoxTrgtSn;

    @Column(nullable = false)
    private Long docBoxSn;

    @Column(nullable = false, length = 12)
    private String trgtSeCd;

    @Column(nullable = false, length = 12)
    private String authrtSeCd;

    @Column(length = 20)
    private String ognzId;

    @Column(length = 20)
    private String userInsdIdntfr;

    public static DocumentBoxTarget of(Long docBoxSn, Kind kind, String targetId, boolean writes) {
        DocumentBoxTarget target = new DocumentBoxTarget();
        target.docBoxSn = Objects.requireNonNull(docBoxSn, "docBoxSn");
        target.trgtSeCd = kind.name();
        target.ognzId = kind == Kind.DEPT ? Objects.requireNonNull(targetId, "targetId") : null;
        target.userInsdIdntfr = kind == Kind.USER ? Objects.requireNonNull(targetId, "targetId") : null;
        target.allow(writes);
        return target;
    }

    public void allow(boolean writes) {
        this.authrtSeCd = writes ? WRITE : READ;
    }

    public Kind kind() {
        return Kind.valueOf(trgtSeCd);
    }

    /** 부서나 사람의 번호. 전 직원이면 비어 있다. */
    public String targetId() {
        return kind() == Kind.DEPT ? ognzId : userInsdIdntfr;
    }

    public boolean writes() {
        return WRITE.equals(authrtSeCd);
    }
}
