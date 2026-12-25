package nuri.business.service.workrequest;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.domain.workrequest.RequestDesk;
import nuri.business.domain.workrequest.RequestDeskHandlerRepository;
import nuri.business.domain.workrequest.RequestDeskRepository;
import nuri.business.domain.workrequest.WorkRequest;
import nuri.business.domain.workrequest.WorkRequestRecord;
import nuri.business.domain.workrequest.WorkRequestRecordRepository;
import nuri.business.domain.workrequest.WorkRequestRecordType;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.business.domain.workrequest.WorkRequestStatus;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.business.service.workrequest.WorkRequestPeople.Standing;
import nuri.business.service.workrequest.dto.WorkRequestAssignRequest;
import nuri.business.service.workrequest.dto.WorkRequestCreateRequest;
import nuri.business.service.workrequest.dto.WorkRequestDeskDto;
import nuri.business.service.workrequest.dto.WorkRequestDto;
import nuri.business.service.workrequest.dto.WorkRequestDto.Action;
import nuri.business.service.workrequest.dto.WorkRequestReasonRequest;
import nuri.business.service.workrequest.dto.WorkRequestSummaryDto;
import nuri.business.service.workrequest.dto.WorkRequestTransferRequest;
import nuri.business.service.workrequest.dto.WorkRequestUpdateRequest;
import nuri.business.service.workrequest.dto.WorkRequestVersionRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 창구로 보내는 업무 요청(ADR-0078). 요청한 사람과 지금 그 창구의 담당자만 본다.
 *
 * <p>조회는 볼 수 있는지의 판정과 자료를 같은 시점으로 읽는다. 따로 읽으면 판정한 뒤 다른 창구로 넘어간 요청의 새 내용을 앞 창구의
 * 담당자가 읽을 수 있다. 쓰기는 창구를 기다린 뒤 방금 끝난 저장을 보아야 하므로 READ COMMITTED 다.</p>
 */
@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class WorkRequestService {

    private static final String ORDER = "taskDmndSn";

    private final WorkRequestRepository requestRepository;
    private final WorkRequestRecordRepository recordRepository;
    private final RequestDeskRepository deskRepository;
    private final RequestDeskHandlerRepository handlerRepository;
    private final UserRepository userRepository;
    private final AttachmentAssignmentPolicy attachments;
    private final WorkRequestPeople people;
    private final WorkRequestLocks locks;

    public WorkRequestService(WorkRequestRepository requestRepository, WorkRequestRecordRepository recordRepository,
                              RequestDeskRepository deskRepository, RequestDeskHandlerRepository handlerRepository,
                              UserRepository userRepository, AttachmentAssignmentPolicy attachments,
                              ApplicationEventPublisher eventPublisher) {
        this.requestRepository = requestRepository;
        this.recordRepository = recordRepository;
        this.deskRepository = deskRepository;
        this.handlerRepository = handlerRepository;
        this.userRepository = userRepository;
        this.attachments = attachments;
        this.people = new WorkRequestPeople(userRepository, handlerRepository, eventPublisher);
        this.locks = new WorkRequestLocks(deskRepository, requestRepository, people);
    }

    /** 요청할 수 있는 창구와 내 접수함의 창구. 둘 다 아닌 창구는 이름도 싣지 않는다. */
    public List<WorkRequestDeskDto> getDesks() {
        String me = WorkRequestPeople.currentUser();
        boolean readsAll = SecurityUtil.hasPermission(WorkRequestPeople.READ_ALL);
        List<RequestDesk> desks = deskRepository.findAllByName();
        Map<Long, List<String>> rosters = handlerRepository.findSeats(desks.stream().map(RequestDesk::getDmndCnterSn).toList()).stream()
                .collect(Collectors.groupingBy(RequestDeskHandlerRepository.Seat::dmndCnterSn,
                        Collectors.mapping(RequestDeskHandlerRepository.Seat::picId, Collectors.toList())));
        Set<String> ready = people.ready(rosters.values().stream().flatMap(List::stream).collect(Collectors.toSet()));
        return desks.stream().map(desk -> {
            List<String> roster = rosters.getOrDefault(desk.getDmndCnterSn(), List.of());
            return new WorkRequestDeskDto(desk.getDmndCnterSn(), desk.getDmndCnterNm(), desk.getDmndCnterExpln(),
                    desk.usable() && roster.stream().anyMatch(ready::contains), readsAll || roster.contains(me));
        }).filter(desk -> desk.accepting() || desk.inInbox()).toList();
    }

    /** 내가 한 요청. 최근에 한 것부터 보인다. */
    public Page<WorkRequestSummaryDto> getMine(WorkRequestFilter filter, Pageable pageable) {
        String me = WorkRequestPeople.currentUser();
        return requestRepository.findMine(me, filter.statuses(), sorted(pageable, Sort.Direction.DESC))
                .map(row -> WorkRequestSummaryDto.of(row, me));
    }

    /** 내가 담당하는 창구의 요청. 끝나지 않은 것은 오래 기다린 것부터, 끝난 것은 최근 것부터 보인다. */
    public Page<WorkRequestSummaryDto> getInbox(Long dmndCnterSn, WorkRequestFilter filter, Pageable pageable) {
        String me = WorkRequestPeople.currentUser();
        Set<Long> deskSns = new HashSet<>(SecurityUtil.hasPermission(WorkRequestPeople.READ_ALL)
                ? deskRepository.findAllByName().stream().map(RequestDesk::getDmndCnterSn).toList() : handlerRepository.findDeskSns(me));
        if (dmndCnterSn != null) {
            deskSns.retainAll(Set.of(dmndCnterSn));
        }
        if (deskSns.isEmpty()) {
            return Page.empty(pageable);
        }
        return requestRepository.findInbox(deskSns, filter.statuses(), sorted(pageable, filter.waiting() ? Sort.Direction.ASC : Sort.Direction.DESC))
                .map(row -> WorkRequestSummaryDto.of(row, me));
    }

    public WorkRequestDto getRequest(Long taskDmndSn) {
        WorkRequestRepository.Row row = requestRepository.findRow(Objects.requireNonNull(taskDmndSn)).orElseThrow(WorkRequestLocks::missing);
        Standing standing = people.standing(row.dmndUserId(), row.dmndCnterSn());
        if (!standing.visible()) {
            throw WorkRequestLocks.missing();
        }
        WorkRequest request = requestRepository.findById(taskDmndSn).orElseThrow(WorkRequestLocks::missing);
        List<Action> actions = actionsOf(request, standing);
        return new WorkRequestDto(taskDmndSn, row.version(), row.dmndCnterSn(), row.dmndCnterNm(), row.dmndTtl(), request.getDmndCn(),
                row.dmndSttsCd(), row.hopeYmd(), standing.party() ? request.getAtchFileSn() : null, request.getAtchFileSn() != null,
                row.requesterNm(), row.requesterDeptNm(), row.handlerNm(), row.crtDt(), row.rcptDt(), row.cmptnDt(), standing.requester(),
                actions, actions.contains(Action.ASSIGN) ? candidatesOf(request, standing.me()) : List.of());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Long createRequest(WorkRequestCreateRequest input) {
        String me = WorkRequestPeople.currentUser();
        Long file = input.atchFileSn();
        LockedUsers users = lockFilesAndPeople(null, file, () -> people.lock(handlerRepository.findPicIds(input.dmndCnterSn()), me));
        people.assertStillHere(me, users);
        RequestDesk desk = locks.desks(input.dmndCnterSn()).get(input.dmndCnterSn());
        List<String> ready = readyDesk(desk, users);
        WorkRequest request = requestRepository.save(WorkRequest.ask(desk.getDmndCnterSn(), me, input.dmndTtl().trim(), input.dmndCn(),
                blankToNull(input.hopeYmd()), file));
        record(request, WorkRequestRecordType.RQST, me, null, null);
        people.tellHandlers(WorkRequestNotificationTopics.ARRIVED, ready, "새 요청이 왔습니다", nameOf(desk) + " 창구에 접수를 기다리는 요청이 있습니다.",
                request.getTaskDmndSn());
        return request.getTaskDmndSn();
    }

    /** 아무도 맡은 적이 없는 내 요청의 내용과 첨부를 고친다. */
    @Transactional(propagation = Propagation.SUPPORTS)
    public void updateRequest(Long taskDmndSn, WorkRequestUpdateRequest input) {
        Runnable action = () -> {
            WorkRequestRepository.Reference read = locks.read(taskDmndSn, Standing::asks);
            Long previous = read.atchFileSn();
            Long file = input.atchFileSn();
            String me = WorkRequestPeople.currentUser();
            people.assertStillHere(me, lockFilesAndPeople(previous, file, () -> people.lock(List.of(), me)));
            locks.desks(read.dmndCnterSn());
            WorkRequest request = locks.unchanged(read, input.version(), Standing::asks);
            assertUntouched(request, "이미 담당자가 맡은 적이 있는 요청은 고칠 수 없습니다. 덧붙일 내용은 대화로 남겨 주세요.");
            String title = input.dmndTtl().trim();
            String hopeYmd = blankToNull(input.hopeYmd());
            if (title.equals(request.getDmndTtl()) && input.dmndCn().equals(request.getDmndCn())
                    && Objects.equals(hopeYmd, request.getHopeYmd()) && Objects.equals(file, previous)) {
                return;
            }
            request.edit(title, input.dmndCn(), hopeYmd, file);
            record(request, WorkRequestRecordType.EDIT, me, null, null);
            requestRepository.flush();
            if (previous != null && !previous.equals(file)) {
                attachments.releaseIfUnreferenced(previous);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachments)) {
            attachments.runWithPreparedDiscard(() -> {
                Long previous = locks.read(taskDmndSn, Standing::asks).atchFileSn();
                return Objects.equals(previous, input.atchFileSn()) ? null : previous;
            }, action);
            return;
        }
        action.run();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void cancelRequest(Long taskDmndSn, WorkRequestVersionRequest input) {
        WorkRequestRepository.Reference read = locks.read(taskDmndSn, Standing::asks);
        String me = WorkRequestPeople.currentUser();
        people.assertStillHere(me, people.lock(List.of(), me));
        locks.desks(read.dmndCnterSn());
        WorkRequest request = locks.unchanged(read, input.version(), Standing::asks);
        assertUntouched(request, "이미 담당자가 맡은 적이 있는 요청은 취소할 수 없습니다. 필요 없어졌으면 대화로 담당자에게 알려 주세요.");
        request.cancel();
        record(request, WorkRequestRecordType.RTRCN, me, null, null);
    }

    /** 요청을 맡거나, 같은 창구의 다른 담당자에게 맡기거나, 담당자를 바꾼다. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void assignRequest(Long taskDmndSn, WorkRequestAssignRequest input) {
        Handling handling = handle(taskDmndSn, input.version(), List.of(input.picId()));
        WorkRequest request = handling.request();
        String before = request.getPicId();
        if (input.picId().equals(before)) {
            throw WorkRequestLocks.conflict("이미 이 요청을 맡고 있는 담당자입니다.");
        }
        if (!people.readyHandlers(request.getDmndCnterSn(), handling.users()).contains(input.picId())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이 요청을 맡을 수 없는 담당자입니다. 담당자를 다시 골라 주세요.").forField("picId");
        }
        request.assign(input.picId(), ServiceTime.now());
        record(request, WorkRequestRecordType.ASSIGN, handling.me(), null, input.picId());
        String desk = nameOf(handling.desk());
        people.tellHandlers(WorkRequestNotificationTopics.RESULT, List.of(input.picId()), "맡을 요청이 정해졌습니다", desk + " 창구의 요청을 맡게 되었습니다.", taskDmndSn);
        if (!input.picId().equals(request.getDmndUserId())) {
            people.tellRequester(WorkRequestNotificationTopics.RESULT, request.getDmndUserId(), handling.users(),
                    before == null ? "요청을 처리하기 시작했습니다" : "요청의 담당자가 바뀌었습니다", desk + " 창구에 보낸 요청입니다.", taskDmndSn);
        }
        tellFormerHandler(before, handling);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void transferRequest(Long taskDmndSn, WorkRequestTransferRequest input) {
        WorkRequestRepository.Reference read = locks.read(taskDmndSn, Standing::handles);
        if (read.dmndCnterSn().equals(input.dmndCnterSn())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "지금 창구와 다른 창구를 골라 주세요.").forField("dmndCnterSn");
        }
        String me = WorkRequestPeople.currentUser();
        LockedUsers users = people.lock(handlerRepository.findPicIds(input.dmndCnterSn()), me, read.picId(), read.dmndUserId());
        people.assertStillHere(me, users);
        Map<Long, RequestDesk> desks = locks.desks(read.dmndCnterSn(), input.dmndCnterSn());
        WorkRequest request = openRequest(read, input.version());
        RequestDesk target = desks.get(input.dmndCnterSn());
        List<String> ready = readyDesk(target, users);
        String before = request.getPicId();
        request.transfer(target.getDmndCnterSn());
        record(request, WorkRequestRecordType.TRANSFER, me, input.prcsCn(), null);
        String requester = request.getDmndUserId();
        people.tellHandlers(WorkRequestNotificationTopics.ARRIVED, ready.stream().filter(id -> !id.equals(requester)).toList(),
                "다른 창구에서 요청이 넘어왔습니다", nameOf(target) + " 창구에 접수를 기다리는 요청이 있습니다.", taskDmndSn);
        people.tellRequester(WorkRequestNotificationTopics.RESULT, requester, users, "요청이 다른 창구로 넘어갔습니다",
                nameOf(target) + " 창구에서 접수를 기다립니다.", taskDmndSn);
        tellFormerHandler(before, new Handling(me, users, desks.get(read.dmndCnterSn()), request));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void rejectRequest(Long taskDmndSn, WorkRequestReasonRequest input) {
        Handling handling = handle(taskDmndSn, input.version(), List.of());
        handling.request().reject();
        close(handling, WorkRequestRecordType.RJCT, input.prcsCn(), "요청이 반려되었습니다");
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void completeRequest(Long taskDmndSn, WorkRequestReasonRequest input) {
        Handling handling = handle(taskDmndSn, input.version(), List.of());
        if (handling.request().status() != WorkRequestStatus.DOING) {
            throw WorkRequestLocks.conflict("아직 맡은 담당자가 없습니다. 먼저 맡은 뒤 완료해 주세요.");
        }
        handling.request().complete(ServiceTime.now());
        close(handling, WorkRequestRecordType.DONE, input.prcsCn(), "요청이 완료되었습니다");
    }

    /** 완료한 지 7일이 지나지 않은 내 요청을 다시 연다. 처리할 사람이 아무도 없으면 완료로 두고 거절한다. */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void reopenRequest(Long taskDmndSn, WorkRequestReasonRequest input) {
        WorkRequestRepository.Reference read = locks.read(taskDmndSn, Standing::asks);
        String me = WorkRequestPeople.currentUser();
        LockedUsers users = people.lock(handlerRepository.findPicIds(read.dmndCnterSn()), me, read.picId());
        people.assertStillHere(me, users);
        RequestDesk desk = locks.desks(read.dmndCnterSn()).get(read.dmndCnterSn());
        WorkRequest request = locks.unchanged(read, input.version(), Standing::asks);
        if (request.status() != WorkRequestStatus.DONE) {
            throw WorkRequestLocks.conflict("완료한 요청만 다시 열 수 있습니다.");
        }
        if (!request.reopenableOn(today())) {
            throw WorkRequestLocks.conflict("완료한 지 " + WorkRequest.REOPEN_DAYS + "일이 지나 다시 열 수 없습니다. 새로 요청해 주세요.");
        }
        List<String> ready = people.readyHandlers(desk.getDmndCnterSn(), users);
        if (!people.staffed(desk.getDmndCnterSn())) {
            throw WorkRequestLocks.conflict("지금은 이 창구에 요청을 처리할 담당자가 없습니다. 다른 창구에 새로 요청해 주세요.");
        }
        String handler = request.getPicId();
        boolean sameHandler = handler != null && ready.contains(handler);
        request.reopen(sameHandler);
        record(request, WorkRequestRecordType.REOPEN, me, input.prcsCn(), sameHandler ? handler : null);
        if (sameHandler) {
            people.tellHandlers(WorkRequestNotificationTopics.RESULT, List.of(handler), "완료한 요청이 다시 열렸습니다",
                    nameOf(desk) + " 창구에서 맡았던 요청입니다.", taskDmndSn);
        } else {
            people.tellHandlers(WorkRequestNotificationTopics.ARRIVED, ready, "완료한 요청이 다시 열렸습니다",
                    nameOf(desk) + " 창구에 접수를 기다리는 요청이 있습니다.", taskDmndSn);
        }
    }

    private record Handling(String me, LockedUsers users, RequestDesk desk, WorkRequest request) {
    }

    /** 담당자가 하는 일의 공통 앞부분. 나·요청자·지금 맡은 사람·새로 가리킬 사람을 잠그고 끝나지 않은 요청인지 본다. */
    private Handling handle(Long taskDmndSn, Integer version, List<String> alsoLock) {
        WorkRequestRepository.Reference read = locks.read(taskDmndSn, Standing::handles);
        String me = WorkRequestPeople.currentUser();
        LockedUsers users = people.lock(alsoLock, me, read.picId(), read.dmndUserId());
        people.assertStillHere(me, users);
        RequestDesk desk = locks.desks(read.dmndCnterSn()).get(read.dmndCnterSn());
        return new Handling(me, users, desk, openRequest(read, version));
    }

    private WorkRequest openRequest(WorkRequestRepository.Reference read, Integer version) {
        WorkRequest request = locks.unchanged(read, version, Standing::handles);
        if (!request.status().open()) {
            throw WorkRequestLocks.conflict("이미 끝난 요청입니다.");
        }
        return request;
    }

    /** 끝난 사실을 요청자와, 다른 담당자가 끝냈으면 맡고 있던 사람에게 알린다. */
    private void close(Handling handling, WorkRequestRecordType type, String content, String title) {
        WorkRequest request = handling.request();
        record(request, type, handling.me(), content, null);
        String desk = nameOf(handling.desk()) + " 창구의 요청입니다.";
        people.tellRequester(WorkRequestNotificationTopics.RESULT, request.getDmndUserId(), handling.users(), title, desk, request.getTaskDmndSn());
        String handler = request.getPicId();
        if (handler != null && !handler.equals(request.getDmndUserId())
                && people.readyHandlers(request.getDmndCnterSn(), handling.users()).contains(handler)) {
            people.tellHandlers(WorkRequestNotificationTopics.RESULT, List.of(handler), title, desk, request.getTaskDmndSn());
        }
    }

    private void tellFormerHandler(String before, Handling handling) {
        if (before != null) {
            people.tellAboutDesk(List.of(before), handling.users(), "맡던 요청의 담당이 바뀌었습니다", nameOf(handling.desk()) + " 창구에서 맡던 요청입니다.");
        }
    }

    /** 요청을 받을 수 있는 창구인지 보고 알릴 담당자를 돌려준다. 기다리는 사이 명단이 통째로 바뀌었으면 알릴 사람은 없을 수 있다. */
    private List<String> readyDesk(RequestDesk desk, LockedUsers users) {
        if (!desk.usable() || !people.staffed(desk.getDmndCnterSn())) {
            throw WorkRequestLocks.conflict("지금은 요청을 받지 않는 창구입니다. 창구를 다시 골라 주세요.");
        }
        return people.readyHandlers(desk.getDmndCnterSn(), users);
    }

    /**
     * 첨부 묶음을 사용자 행보다 먼저 잠그고, 붙일 묶음은 잠근 행으로 다시 본다. 요청의 묶음은 그 요청만 쓴다 — 함께 쓰는 업무가 있으면
     * 그쪽에서 더한 파일이 창구 담당자에게 열린다.
     */
    private LockedUsers lockFilesAndPeople(Long previous, Long next, Supplier<LockedUsers> lockPeople) {
        boolean attached = next != null && !next.equals(previous);
        if (attached) {
            attachments.assertAssignable(next);
        }
        if (!Objects.equals(previous, next)) {
            attachments.lockMastersInOrder(previous, next);
        }
        LockedUsers users = lockPeople.get();
        if (attached) {
            attachments.assertLockedAssignable(next);
            attachments.assertLockedUnused(next);
        }
        return users;
    }

    private static void assertUntouched(WorkRequest request, String otherwise) {
        if (!request.status().open()) {
            throw WorkRequestLocks.conflict("이미 끝난 요청입니다.");
        }
        if (!request.untouched()) {
            throw WorkRequestLocks.conflict(otherwise);
        }
    }

    private void record(WorkRequest request, WorkRequestRecordType type, String actor, String content, String handler) {
        recordRepository.save(WorkRequestRecord.of(request, type, actor, content, handler));
    }

    /** 화면에 보일 단추. 저장할 때 같은 조건을 다시 본다. */
    private static List<Action> actionsOf(WorkRequest request, Standing standing) {
        List<Action> actions = new ArrayList<>();
        if (standing.asks() && request.untouched()) {
            actions.add(Action.EDIT);
            actions.add(Action.CANCEL);
        }
        if (standing.handles() && request.status().open()) {
            actions.add(Action.ASSIGN);
            actions.add(Action.TRANSFER);
            actions.add(Action.REJECT);
            if (request.status() == WorkRequestStatus.DOING) {
                actions.add(Action.COMPLETE);
            }
        }
        if (standing.asks() && request.reopenableOn(today())) {
            actions.add(Action.REOPEN);
        }
        if (standing.talks()) {
            actions.add(Action.TALK);
        }
        return actions;
    }

    private List<WorkRequestDto.Handler> candidatesOf(WorkRequest request, String me) {
        List<String> others = people.ready(handlerRepository.findPicIds(request.getDmndCnterSn())).stream()
                .filter(id -> !id.equals(request.getPicId())).toList();
        return others.isEmpty() ? List.of() : userRepository.findByEsntlIdIn(others).stream()
                .sorted(Comparator.comparing(User::getUserNm).thenComparing(User::getEsntlId))
                .map(user -> new WorkRequestDto.Handler(user.getEsntlId(), user.getUserNm(), user.getEsntlId().equals(me))).toList();
    }

    private static Pageable sorted(Pageable pageable, Sort.Direction direction) {
        return PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(), Sort.by(direction, ORDER));
    }

    private static LocalDate today() {
        return ServiceTime.now().toLocalDate();
    }

    static String nameOf(RequestDesk desk) {
        return "「" + desk.getDmndCnterNm() + "」";
    }

    private static String blankToNull(String value) {
        return StringUtils.hasText(value) ? value.trim() : null;
    }
}
