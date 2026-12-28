package nuri.business.service.docbox.attachment;

import java.util.Collection;
import java.util.List;
import nuri.business.service.file.AttachmentSource;
import nuri.business.service.file.AttachmentSourceContributor;
import org.springframework.stereotype.Component;

@Component
public class DocumentAttachmentSourceContributor implements AttachmentSourceContributor {
    @Override
    public Collection<AttachmentSource> sources() {
        return List.of(AttachmentSource.DOCUMENT);
    }
}
