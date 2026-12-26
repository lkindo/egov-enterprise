package nuri.business.service.workrequest.listener;

import java.time.LocalDateTime;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.workrequest.RequestDesk;
import nuri.business.domain.workrequest.RequestDeskHandlerRepository;
import nuri.business.domain.workrequest.RequestDeskRepository;
import nuri.business.domain.workrequest.WorkRequest;
import nuri.business.domain.workrequest.WorkRequestRecord;
import nuri.business.domain.workrequest.WorkRequestRecordRepository;
import nuri.business.domain.workrequest.WorkRequestRecordType;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 계정을 지우기 전에 그 사람을 창구 명단과 요청에서 뗀다. 요청과 기록은 창구가 한 일이라 남긴다.
 *
 * <p>지울 사람의 행은 이미 잠겨 있다. 다른 사용자를 가리키는 행을 만들거나 알리면 그 행까지 잠그게 되어, 사용자를 번호 순으로 잠그는
 * 일반 저장과 서로 기다릴 수 있다. 그래서 누가 지웠는지 기록하지 않고 아무에게도 알리지 않는다.</p>
 */
@Component
@RequiredArgsConstructor
public class WorkRequestUserDeletionListener {

    private final RequestDeskRepository deskRepository;
    private final RequestDeskHandlerRepository handlerRepository;
    private final WorkRequestRepository requestRepository;
    private final WorkRequestRecordRepository recordRepository;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }
        String actorLoginId = SecurityUtil.getCurrentLoginId().orElse("SYSTEM");
        LocalDateTime now = ServiceTime.now();
        List<RequestDesk> desks = deskRepository.lockDesksOf(esntlIds);
        for (WorkRequest request : requestRepository.lockOpenAssigned(esntlIds)) {
            request.release();
            recordRepository.save(WorkRequestRecord.of(request, WorkRequestRecordType.RELEASE, null, null, null));
        }
        // 명단만 바뀌어도 창구의 버전을 올린다. 올리지 않으면 옛 화면의 저장이 지운 담당자를 되살린다.
        desks.forEach(deskRepository::touch);
        handlerRepository.removeEverywhere(esntlIds);
        requestRepository.releaseHandlers(esntlIds, actorLoginId, now);
        requestRepository.releaseRequesters(esntlIds, actorLoginId, now);
        recordRepository.releaseActors(esntlIds, actorLoginId, now);
        recordRepository.releaseHandlers(esntlIds, actorLoginId, now);
    }
}
