package nuri.business.service.workrequest;

import java.util.List;
import java.util.Objects;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.domain.workrequest.RequestDesk;
import nuri.business.domain.workrequest.RequestDeskHandlerRepository;
import nuri.business.domain.workrequest.RequestDeskRepository;
import nuri.business.domain.workrequest.WorkRequest;
import nuri.business.domain.workrequest.WorkRequestRecord;
import nuri.business.domain.workrequest.WorkRequestRecordRepository;
import nuri.business.domain.workrequest.WorkRequestRecordType;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.business.service.workrequest.WorkRequestPeople.Standing;
import nuri.business.service.workrequest.dto.WorkRequestRecordDto;
import nuri.business.service.workrequest.dto.WorkRequestTalkRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 업무 요청에서 주고받은 말과 처리 기록. 상태가 바뀐 기록은 {@link WorkRequestService} 가 쓰고 아무도 지우지 못한다.
 *
 * <p>말을 남겨도 요청의 버전은 올리지 않는다. 그때 요청을 처리하던 담당자의 저장이 409 가 되지 않게 한다.</p>
 */
@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class WorkRequestRecordService {

    private final WorkRequestRepository requestRepository;
    private final WorkRequestRecordRepository recordRepository;
    private final RequestDeskHandlerRepository handlerRepository;
    private final WorkRequestPeople people;
    private final WorkRequestLocks locks;

    public WorkRequestRecordService(WorkRequestRepository requestRepository, WorkRequestRecordRepository recordRepository,
                                    RequestDeskRepository deskRepository, RequestDeskHandlerRepository handlerRepository,
                                    UserRepository userRepository, ApplicationEventPublisher eventPublisher) {
        this.requestRepository = requestRepository;
        this.recordRepository = recordRepository;
        this.handlerRepository = handlerRepository;
        this.people = new WorkRequestPeople(userRepository, handlerRepository, eventPublisher);
        this.locks = new WorkRequestLocks(deskRepository, requestRepository, people);
    }

    /** 최근 것부터 읽는다. 열람 판정과 기록을 한 시점의 자료로 읽어, 판정한 뒤 넘어간 창구의 대화가 앞 창구에 보이지 않게 한다. */
    public Page<WorkRequestRecordDto> getRecords(Long taskDmndSn, Pageable pageable) {
        WorkRequestRepository.Reference read = requestRepository.findReference(Objects.requireNonNull(taskDmndSn))
                .orElseThrow(WorkRequestLocks::missing);
        Standing standing = people.standing(read.dmndUserId(), read.dmndCnterSn());
        if (!standing.visible()) {
            throw WorkRequestLocks.missing();
        }
        return recordRepository.findLines(taskDmndSn, pageable).map(line -> {
            boolean mine = standing.me().equals(line.actorId());
            boolean erased = line.delDt() != null;
            return new WorkRequestRecordDto(line.taskDmndPrcsHstrySn(), line.prcsSeCd(), line.prcsCn(), line.actorNm(), line.handlerNm(),
                    line.actorId() != null && line.actorId().equals(line.handlerId()), line.dmndCnterNm(), line.crtDt(), line.actorId() != null && line.actorId().equals(read.dmndUserId()), mine, erased,
                    mine && !erased && standing.talks() && WorkRequestRecordType.TALK.name().equals(line.prcsSeCd()));
        });
    }

    /** 쓰기 시작할 때 보던 창구와 지금 창구가 다르면 저장하지 않는다. 앞 창구에 쓰던 말이 새 창구의 담당자에게 가지 않게 한다. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Long talk(Long taskDmndSn, WorkRequestTalkRequest input) {
        WorkRequestRepository.Reference read = locks.read(taskDmndSn, Standing::talks);
        String me = WorkRequestPeople.currentUser();
        boolean asking = me.equals(read.dmndUserId());
        LockedUsers users = people.lock(asking ? handlerRepository.findPicIds(read.dmndCnterSn()) : List.of(), me, read.dmndUserId(), read.picId());
        people.assertStillHere(me, users);
        RequestDesk desk = locks.desks(read.dmndCnterSn()).get(read.dmndCnterSn());
        WorkRequest request = locks.request(read, Standing::talks);
        if (!request.getDmndCnterSn().equals(input.dmndCnterSn())) {
            throw WorkRequestLocks.movedElsewhere();
        }
        Long saved = recordRepository.save(WorkRequestRecord.of(request, WorkRequestRecordType.TALK, me, input.prcsCn(), null)).getTaskDmndPrcsHstrySn();
        String title = "업무 요청에 새 대화가 있습니다";
        String content = WorkRequestService.nameOf(desk) + " 창구의 요청입니다.";
        if (asking) {
            List<String> ready = people.readyHandlers(request.getDmndCnterSn(), users);
            people.tellHandlers(WorkRequestNotificationTopics.TALK, ready.contains(request.getPicId()) ? List.of(request.getPicId()) : ready,
                    title, content, taskDmndSn);
        } else {
            people.tellRequester(WorkRequestNotificationTopics.TALK, request.getDmndUserId(), users, title, content, taskDmndSn);
        }
        return saved;
    }

    /** 내가 쓴 말을 지운다. 사람을 먼저 잠가, 겹친 계정 삭제가 비운 이름을 되살리지 않게 한다. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void eraseTalk(Long taskDmndSn, Long recordSn) {
        WorkRequestRepository.Reference read = locks.read(taskDmndSn, Standing::talks);
        String me = WorkRequestPeople.currentUser();
        people.assertStillHere(me, people.lock(List.of(), me));
        locks.desks(read.dmndCnterSn());
        locks.request(read, Standing::talks);
        WorkRequestRecord record = recordRepository.findByTaskDmndPrcsHstrySnAndTaskDmndSn(Objects.requireNonNull(recordSn), taskDmndSn)
                .filter(found -> found.talk() && me.equals(found.getUserInsdIdntfr()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "지울 글을 찾을 수 없습니다."));
        if (record.getDelDt() == null) {
            record.erase(ServiceTime.now());
        }
    }
}
