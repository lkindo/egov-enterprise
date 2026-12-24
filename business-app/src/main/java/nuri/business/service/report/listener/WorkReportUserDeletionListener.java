package nuri.business.service.report.listener;

import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.report.WorkReportReceiverRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 계정을 지우기 전에 그 사람을 업무 보고의 받는 사람에서 뗀다. 남긴 의견은 보고의 일부라 지우지 않는다. */
@Component
@RequiredArgsConstructor
public class WorkReportUserDeletionListener {

    private final WorkReportReceiverRepository receiverRepository;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }
        receiverRepository.releaseReceivers(esntlIds, SecurityUtil.getCurrentLoginId().orElse("SYSTEM"), ServiceTime.now());
    }
}
