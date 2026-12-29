package nuri.business.service.docbox.attachment;

import nuri.business.domain.docbox.DocumentVersion;
import nuri.business.domain.file.PersonalQuotaExemption;
import org.springframework.stereotype.Component;

/** 문서함의 파일은 문서함의 한도에 센다. 올린 사람의 한도에 넣으면 부서 자료를 맡은 사람이 먼저 막힌다. */
@Component
public class DocumentQuotaExemption implements PersonalQuotaExemption {
    @Override
    public Class<?> reference() {
        return DocumentVersion.class;
    }
}
