package nuri.business.service.docbox.listener;

import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.docbox.DocumentBoxTargetRepository;
import nuri.business.domain.docbox.DocumentVersionRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.department.event.DepartmentDeletionEvent;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 계정이나 부서를 지우기 전에 문서함의 대상에서 빼고 올린 사람을 비운다. 문서함과 문서는 부서의 것이므로 남긴다. */
@Component
@RequiredArgsConstructor
public class DocumentBoxDeletionListener {

    private final DocumentBoxTargetRepository targets;
    private final DocumentVersionRepository versions;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }
        targets.removeUsers(esntlIds);
        versions.releaseUploaders(esntlIds, SecurityUtil.getCurrentLoginId().orElse("SYSTEM"), ServiceTime.now());
    }

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onDepartmentDeletion(DepartmentDeletionEvent event) {
        targets.removeDepartment(event.ognzId());
    }
}
