package nuri.business.domain.docbox;

import java.io.Serializable;
import lombok.AllArgsConstructor;
import lombok.EqualsAndHashCode;
import lombok.NoArgsConstructor;

@NoArgsConstructor
@AllArgsConstructor
@EqualsAndHashCode
public class DocumentVersionId implements Serializable {

    private static final long serialVersionUID = 1L;

    private Long kpngDocSn;
    private Integer verSeq;
}
