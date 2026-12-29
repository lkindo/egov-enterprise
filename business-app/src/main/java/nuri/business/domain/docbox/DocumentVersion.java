package nuri.business.domain.docbox;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 문서의 버전 하나. 파일 하나와 바뀐 점이며, 올린 뒤에는 고치거나 따로 지우지 못한다. */
@Entity
@Table(name = "tb_kpng_doc_ver", uniqueConstraints = @UniqueConstraint(name = "uk_tb_kpng_doc_ver_atch_file_sn", columnNames = "atch_file_sn"))
@IdClass(DocumentVersionId.class)
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class DocumentVersion extends BaseEntity {

    @Id
    @Column(name = "kpng_doc_sn")
    private Long kpngDocSn;

    @Id
    @Column(name = "ver_seq")
    private Integer verSeq;

    /** 이 버전만 쓰는 첨부 묶음. */
    @Column(nullable = false, updatable = false)
    private Long atchFileSn;

    /** 올릴 때의 파일 이름과 크기. 파일은 바뀌지 않으므로 목록과 한도 계산이 첨부 표를 다시 읽지 않는다. */
    @Column(nullable = false, length = 300, updatable = false)
    private String orgnlFileNm;

    @Column(nullable = false, updatable = false)
    private Long fileSz;

    @Column(length = 4000, updatable = false)
    private String chgCn;

    /** 올린 사람의 내부 번호. 계정이 지워지면 비운다. */
    @Column(length = 20)
    private String userInsdIdntfr;

    /** 저장소에 올린 파일. */
    public record StoredFile(Long atchFileSn, String name, long size) {
    }

    public static DocumentVersion of(StoredDocument document, int sequence, StoredFile file, String change, String uploaderId) {
        DocumentVersion version = new DocumentVersion();
        version.kpngDocSn = Objects.requireNonNull(document.getKpngDocSn(), "kpngDocSn");
        version.verSeq = sequence;
        version.atchFileSn = Objects.requireNonNull(file.atchFileSn(), "atchFileSn");
        version.orgnlFileNm = Objects.requireNonNull(file.name(), "name");
        version.fileSz = file.size();
        version.chgCn = change;
        version.userInsdIdntfr = Objects.requireNonNull(uploaderId, "uploaderId");
        return version;
    }
}
