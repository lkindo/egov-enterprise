package nuri.business.domain.docbox;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import jakarta.persistence.Version;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 문서함의 폴더. 문서함마다 맨 위 폴더 한 행이 있고 그 아래로 {@value #MAX_DEPTH}단계까지 둔다. */
@Entity
@Table(name = "tb_doc_fldr", uniqueConstraints = @UniqueConstraint(name = "uk_tb_doc_fldr_fldr_nm", columnNames = {"up_doc_fldr_sn", "fldr_nm"}))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class DocumentFolder extends BaseEntity {

    public static final int MAX_DEPTH = 3;
    private static final String ROOT_NAME = "맨 위 폴더";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "doc_fldr_sn")
    private Long docFldrSn;

    @Version
    private Integer version;

    @Column(nullable = false, updatable = false)
    private Long docBoxSn;

    @Column(updatable = false)
    private Long upDocFldrSn;

    @Column(nullable = false, length = 300)
    private String fldrNm;

    @Column(nullable = false, updatable = false)
    private int fldrDpth;

    public static DocumentFolder rootOf(Long docBoxSn) {
        DocumentFolder root = new DocumentFolder();
        root.docBoxSn = Objects.requireNonNull(docBoxSn, "docBoxSn");
        root.fldrNm = ROOT_NAME;
        return root;
    }

    public DocumentFolder child(String name) {
        DocumentFolder child = new DocumentFolder();
        child.docBoxSn = docBoxSn;
        child.upDocFldrSn = Objects.requireNonNull(docFldrSn, "docFldrSn");
        child.fldrDpth = fldrDpth + 1;
        child.rename(name);
        return child;
    }

    public void rename(String name) {
        this.fldrNm = Objects.requireNonNull(name, "name");
    }

    public boolean root() {
        return upDocFldrSn == null;
    }

    public boolean deepest() {
        return fldrDpth >= MAX_DEPTH;
    }
}
