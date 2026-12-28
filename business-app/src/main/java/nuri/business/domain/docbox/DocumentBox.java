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

/**
 * 문서함(ADR-0088). 볼 사람과 저장 한도를 문서함이 정한다.
 *
 * <p>그 문서함의 폴더·문서·버전을 바꾸는 저장은 모두 이 행을 먼저 잠근다. 한도와 버전 수를 동시에 넘기지 않고, 되돌리기와 영구 삭제가 엇갈리지 않는다.</p>
 */
@Entity
@Table(name = "tb_doc_box_info", uniqueConstraints = @UniqueConstraint(name = "uk_tb_doc_box_info_doc_box_nm", columnNames = "doc_box_nm"))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class DocumentBox extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "doc_box_sn")
    private Long docBoxSn;

    @Version
    private Integer version;

    @Column(nullable = false, length = 100)
    private String docBoxNm;

    @Column(length = 4000)
    private String docBoxExpln;

    /** 휴지통을 포함한 모든 버전의 합이 넘지 못하는 크기(바이트). */
    @Column(nullable = false)
    private Long limSz;

    @Column(nullable = false, length = 1)
    private String useYn;

    public static DocumentBox open(String name, String description, long limit, boolean used) {
        DocumentBox box = new DocumentBox();
        box.change(name, description, limit, used);
        return box;
    }

    public void change(String name, String description, long limit, boolean used) {
        this.docBoxNm = Objects.requireNonNull(name, "name");
        this.docBoxExpln = description;
        this.limSz = limit;
        this.useYn = used ? "Y" : "N";
    }

    /** 사용 안 함이면 읽기만 한다. */
    public boolean inUse() {
        return "Y".equals(useYn);
    }
}
