package nuri.business.service.workrequest.attachment;

import java.util.Collection;
import java.util.List;
import nuri.business.service.file.AttachmentSource;
import nuri.business.service.file.AttachmentSourceContributor;
import org.springframework.stereotype.Component;

@Component
public class WorkRequestAttachmentSourceContributor implements AttachmentSourceContributor {
    @Override
    public Collection<AttachmentSource> sources() {
        return List.of(AttachmentSource.WORK_REQUEST);
    }
}
