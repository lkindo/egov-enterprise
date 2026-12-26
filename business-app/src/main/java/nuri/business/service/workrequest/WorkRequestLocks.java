package nuri.business.service.workrequest;

import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.function.Predicate;
import java.util.stream.Stream;
import nuri.business.domain.workrequest.RequestDesk;
import nuri.business.domain.workrequest.RequestDeskRepository;
import nuri.business.domain.workrequest.WorkRequest;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.business.service.workrequest.WorkRequestPeople.Standing;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;

/**
 * 요청을 바꾸거나 요청에 말을 남기기 전에 창구와 요청을 잠그고, 잠근 뒤의 자격으로 다시 판정한다.
 *
 * <p>담당자 명단은 창구 행을 잠근 저장만 바꾼다. 그래서 창구를 잠근 뒤에 본 자격과 명단은 저장이 끝날 때까지 바뀌지 않는다.</p>
 */
final class WorkRequestLocks {

    private final RequestDeskRepository deskRepository;
    private final WorkRequestRepository requestRepository;
    private final WorkRequestPeople people;

    WorkRequestLocks(RequestDeskRepository deskRepository, WorkRequestRepository requestRepository, WorkRequestPeople people) {
        this.deskRepository = Objects.requireNonNull(deskRepository, "deskRepository");
        this.requestRepository = Objects.requireNonNull(requestRepository, "requestRepository");
        this.people = Objects.requireNonNull(people, "people");
    }

    /** 잠그기 전에 자격을 보고 잠글 대상을 읽는다. 자격이 없으면 없는 요청과 같은 답을 한다. */
    public WorkRequestRepository.Reference read(Long taskDmndSn, Predicate<Standing> allowed) {
        WorkRequestRepository.Reference read = requestRepository.findReference(Objects.requireNonNull(taskDmndSn))
                .orElseThrow(WorkRequestLocks::missing);
        if (!allowed.test(people.standing(read.dmndUserId(), read.dmndCnterSn()))) {
            throw missing();
        }
        return read;
    }

    Map<Long, RequestDesk> desks(Long... deskSns) {
        Map<Long, RequestDesk> locked = new HashMap<>();
        Stream.of(deskSns).distinct().sorted().forEach(deskSn -> locked.put(deskSn, deskRepository.findByIdForUpdate(deskSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "요청할 창구를 찾을 수 없습니다."))));
        return locked;
    }

    /** 볼 수 있는 사람인지 먼저 보고 버전을 견준다. 순서를 바꾸면 볼 수 없는 사람이 요청이 바뀐 사실을 알게 된다. */
    public WorkRequest unchanged(WorkRequestRepository.Reference read, Integer version, Predicate<Standing> allowed) {
        WorkRequest request = request(read, allowed);
        EntityVersions.assertCurrent(version, request.getVersion());
        return request;
    }

    /** 버전을 견주지 않는 저장(대화)이 쓴다. 기다리는 사이 창구가 바뀌었으면 409 다. */
    public WorkRequest request(WorkRequestRepository.Reference read, Predicate<Standing> allowed) {
        WorkRequest request = requestRepository.findByIdForUpdate(read.taskDmndSn()).orElseThrow(WorkRequestLocks::missing);
        if (!allowed.test(people.standing(request.getDmndUserId(), request.getDmndCnterSn()))) {
            throw missing();
        }
        if (!read.dmndCnterSn().equals(request.getDmndCnterSn())) {
            throw movedElsewhere();
        }
        return request;
    }

    static BusinessException missing() {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "요청을 찾을 수 없습니다.");
    }

    static BusinessException movedElsewhere() {
        return new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                "그 사이 요청이 다른 창구로 넘어갔습니다. 저장하지 않았으니 바뀐 창구를 확인한 뒤 다시 보내 주세요.");
    }

    static BusinessException conflict(String message) {
        return new BusinessException(CommonErrorCode.RESOURCE_IN_USE, message);
    }
}
