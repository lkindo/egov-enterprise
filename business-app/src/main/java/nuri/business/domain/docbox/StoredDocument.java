package nuri.business.domain.docbox;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.LocalDateTime;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 문서함에 둔 문서. 내용은 늘 파일이고 {@link DocumentVersion} 이 가진다. 제목은 겹쳐도 된다 — 막으면 되돌리기와 옮기기가 이름 때문에 실패한다. */
@Entity
@Table(name = "tb_kpng_doc_info")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class StoredDocument extends BaseEntity {

    /** 휴지통에 두는 날수. 지나면 모든 버전의 파일까지 지운다. */
    public static final int TRASH_DAYS = 30;
    public static final int MAX_VERSIONS = 50;

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "kpng_doc_sn")
    private Long kpngDocSn;

    @Version
    private Integer version;

    /** 문서함 사이로는 옮기지 못한다. 볼 수 있는 사람이 조용히 달라진다. */
    @Column(nullable = false, updatable = false)
    private Long docBoxSn;

    @Column(nullable = false)
    private Long docFldrSn;

    @Column(nullable = false, length = 256)
    private String docTtl;

    @Column(length = 4000)
    private String docCn;

    /** 마지막 버전. */
    @Column(nullable = false)
    private int verSeq;

    /** 휴지통으로 옮긴 때. 되돌리면 비운다. */
    private LocalDateTime delDt;

    public static StoredDocument first(DocumentFolder folder, String title, String description) {
        StoredDocument document = new StoredDocument();
        document.docBoxSn = folder.getDocBoxSn();
        document.verSeq = 1;
        document.describe(folder, title, description);
        return document;
    }

    public void describe(DocumentFolder folder, String title, String description) {
        this.docFldrSn = Objects.requireNonNull(folder.getDocFldrSn(), "docFldrSn");
        this.docTtl = Objects.requireNonNull(title, "title");
        this.docCn = description;
    }

    public int nextVersion() {
        return ++verSeq;
    }

    public boolean trashed() {
        return delDt != null;
    }

    public void discard(LocalDateTime now) {
        this.delDt = Objects.requireNonNull(now, "now");
    }

    public void restore() {
        this.delDt = null;
    }
}
