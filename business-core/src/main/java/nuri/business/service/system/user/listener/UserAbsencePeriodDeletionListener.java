package nuri.business.service.system.user.listener;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.user.repository.UserAbsencePeriodRepository;
import nuri.business.service.user.event.UserDeletionEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 계정 삭제 — 그 사람의 부재 기간을 지운다. 사용자 행을 지우는 문보다 먼저, 같은 트랜잭션에서 돈다(외래키가 지연되지 않는 NO ACTION
 * 이라 남아 있으면 삭제가 실패한다). 근거가 된 결재 문서는 그대로 남는다.
 */
@Component
@RequiredArgsConstructor
public class UserAbsencePeriodDeletionListener {

    private final UserAbsencePeriodRepository periodRepository;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        if (event.esntlIds() == null || event.esntlIds().isEmpty()) {
            return;
        }
        periodRepository.deleteByUserIds(event.esntlIds());
    }
}
