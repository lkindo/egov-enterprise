package nuri.business.service.workrequest;

import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.domain.workrequest.RequestDesk;
import nuri.business.domain.workrequest.RequestDeskChange;
import nuri.business.domain.workrequest.RequestDeskChangeRepository;
import nuri.business.domain.workrequest.RequestDeskHandler;
import nuri.business.domain.workrequest.RequestDeskHandlerRepository;
import nuri.business.domain.workrequest.RequestDeskRepository;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.business.service.workrequest.dto.RequestDeskDetailDto;
import nuri.business.service.workrequest.dto.RequestDeskDto;
import nuri.business.service.workrequest.dto.RequestDeskRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 요청 창구의 관리. 요청의 내용은 보이지 않고 끝나지 않은 건수만 보인다.
 *
 * <p>담당자가 되면 그 창구의 지난 요청까지 보므로 누구도 자기 자신을 새로 넣지 못한다. 담당자를 넣고 뺀 일은 기록으로 남기고
 * 당사자와 다른 담당자에게 알린다.</p>
 */
@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class RequestDeskService {

    private final RequestDeskRepository deskRepository;
    private final RequestDeskHandlerRepository handlerRepository;
    private final RequestDeskChangeRepository changeRepository;
    private final WorkRequestRepository requestRepository;
    private final UserRepository userRepository;
    private final WorkRequestPeople people;

    public RequestDeskService(RequestDeskRepository deskRepository, RequestDeskHandlerRepository handlerRepository,
                              RequestDeskChangeRepository changeRepository, WorkRequestRepository requestRepository,
                              UserRepository userRepository, ApplicationEventPublisher eventPublisher) {
        this.deskRepository = deskRepository;
        this.handlerRepository = handlerRepository;
        this.changeRepository = changeRepository;
        this.requestRepository = requestRepository;
        this.userRepository = userRepository;
        this.people = new WorkRequestPeople(userRepository, handlerRepository, eventPublisher);
    }

    public Page<RequestDeskDto> getDesks(Pageable pageable) {
        SecurityUtil.assertPermission("DMND_CNTER_READ");
        Page<RequestDesk> page = deskRepository.findForAdmin(Objects.requireNonNull(pageable));
        List<Long> deskSns = page.map(RequestDesk::getDmndCnterSn).getContent();
        Map<Long, List<String>> rosters = handlerRepository.findSeats(deskSns).stream().collect(Collectors.groupingBy(
                RequestDeskHandlerRepository.Seat::dmndCnterSn, Collectors.mapping(RequestDeskHandlerRepository.Seat::picId, Collectors.toList())));
        Set<String> ready = people.ready(rosters.values().stream().flatMap(List::stream).collect(Collectors.toSet()));
        Map<Long, Long> open = requestRepository.countOpen(deskSns).stream()
                .collect(Collectors.toMap(WorkRequestRepository.OpenCount::dmndCnterSn, WorkRequestRepository.OpenCount::count));
        return page.map(desk -> {
            List<String> roster = rosters.getOrDefault(desk.getDmndCnterSn(), List.of());
            return new RequestDeskDto(desk.getDmndCnterSn(), desk.getDmndCnterNm(), desk.getUseYn(), roster.size(),
                    Math.toIntExact(roster.stream().filter(ready::contains).count()), open.getOrDefault(desk.getDmndCnterSn(), 0L));
        });
    }

    public RequestDeskDetailDto getDesk(Long dmndCnterSn) {
        SecurityUtil.assertPermission("DMND_CNTER_READ");
        RequestDesk desk = deskRepository.findById(Objects.requireNonNull(dmndCnterSn)).orElseThrow(RequestDeskService::missing);
        List<String> roster = handlerRepository.findPicIds(dmndCnterSn);
        List<RequestDeskChange> changes = changeRepository.findTop50ByDmndCnterSnOrderByDmndCnterChgHstrySnDesc(dmndCnterSn);
        Map<String, String> names = namesOf(Stream.concat(roster.stream(),
                changes.stream().flatMap(change -> Stream.of(change.getPicId(), change.getChgUserIdntfr()))).filter(Objects::nonNull).toList());
        Set<String> ready = people.ready(roster);
        return new RequestDeskDetailDto(dmndCnterSn, desk.getVersion(), desk.getDmndCnterNm(), desk.getDmndCnterExpln(), desk.getUseYn(),
                roster.stream().map(id -> new RequestDeskDetailDto.Handler(id, names.get(id), ready.contains(id))).toList(),
                changes.stream().map(change -> new RequestDeskDetailDto.Change(change.getChgTypeCd(), names.get(change.getPicId()),
                        names.get(change.getChgUserIdntfr()), change.getCrtDt())).toList());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Long createDesk(RequestDeskRequest input) {
        SecurityUtil.assertPermission("DMND_CNTER_CREATE");
        String me = WorkRequestPeople.currentUser();
        Set<String> wanted = new LinkedHashSet<>(input.handlerIds());
        LockedUsers users = people.lock(wanted);
        assertJoinable(wanted, me, users);
        assertNameFree(input.dmndCnterNm().trim(), null);
        RequestDesk desk = deskRepository.save(RequestDesk.open(input.dmndCnterNm().trim(), blankToNull(input.dmndCnterExpln()), "Y".equals(input.useYn())));
        add(desk, wanted, me);
        people.tellAboutDesk(wanted, users, "요청 창구의 담당자가 되었습니다", nameOf(desk) + "에 온 요청을 접수함에서 처리해 주세요.");
        return desk.getDmndCnterSn();
    }

    /**
     * 창구의 이름·안내글·사용 여부와 담당자 명단을 함께 바꾼다. 새로 들어가고 빠진 사람은 창구를 잠근 뒤의 명단과 견줘 정한다.
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void updateDesk(Long dmndCnterSn, RequestDeskRequest input) {
        SecurityUtil.assertPermission("DMND_CNTER_UPDATE");
        String me = WorkRequestPeople.currentUser();
        Set<String> wanted = new LinkedHashSet<>(input.handlerIds());
        LockedUsers users = people.lock(Stream.concat(handlerRepository.findPicIds(Objects.requireNonNull(dmndCnterSn)).stream(), wanted.stream()).toList());
        RequestDesk desk = deskRepository.findByIdForUpdate(dmndCnterSn).orElseThrow(RequestDeskService::missing);
        EntityVersions.assertCurrent(input.version(), desk.getVersion());
        List<String> current = handlerRepository.findPicIds(dmndCnterSn);
        List<String> added = wanted.stream().filter(id -> !current.contains(id)).toList();
        List<String> removed = current.stream().filter(id -> !wanted.contains(id)).toList();
        assertJoinable(added, me, users);
        assertLeavable(dmndCnterSn, removed);
        assertNameFree(input.dmndCnterNm().trim(), dmndCnterSn);
        desk.change(input.dmndCnterNm().trim(), blankToNull(input.dmndCnterExpln()), "Y".equals(input.useYn()));
        if (added.isEmpty() && removed.isEmpty()) {
            return;
        }
        if (!removed.isEmpty()) {
            handlerRepository.removeFrom(dmndCnterSn, removed);
            removed.forEach(id -> changeRepository.save(RequestDeskChange.of(dmndCnterSn, RequestDeskChange.REMOVE, id, me)));
        }
        add(desk, added, me);
        deskRepository.touch(desk);
        people.tellAboutDesk(added, users, "요청 창구의 담당자가 되었습니다", nameOf(desk) + "에 온 요청을 접수함에서 처리해 주세요.");
        people.tellAboutDesk(removed, users, "요청 창구의 담당에서 빠졌습니다", nameOf(desk) + "의 요청은 이제 볼 수 없습니다.");
        people.tellAboutDesk(current.stream().filter(wanted::contains).toList(), users, "요청 창구의 담당자가 바뀌었습니다", nameOf(desk) + "의 담당자 명단이 바뀌었습니다.");
    }

    private void add(RequestDesk desk, Collection<String> picIds, String me) {
        picIds.forEach(id -> {
            handlerRepository.save(RequestDeskHandler.of(desk.getDmndCnterSn(), id));
            changeRepository.save(RequestDeskChange.of(desk.getDmndCnterSn(), RequestDeskChange.ADD, id, me));
        });
    }

    /** 새로 들어갈 사람. 넣을 수 있으면 창구 관리 권한만으로 지난 요청을 모두 보게 되므로 본인은 넣지 못한다. */
    private void assertJoinable(Collection<String> added, String me, LockedUsers users) {
        if (added.contains(me)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "자기 자신은 담당자로 넣을 수 없습니다. 창구를 관리하는 다른 사람에게 부탁해 주세요.").forField("handlerIds");
        }
        // 계정이 없는지, 쓰지 않는지, 권한이 없는지를 나누어 말하면 사용자 검색이 보이지 않는 사실이 새로 나간다.
        if (!added.stream().allMatch(users::isActive) || !people.ready(added).containsAll(added)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "담당자로 정할 수 없는 사용자가 있습니다. 담당자를 다시 골라 주세요.").forField("handlerIds");
        }
    }

    /** 저절로 옮기면 아무도 맡은 줄 모르는 요청이 생긴다. 몇 건을 맡았는지는 말하지 않는다. */
    private void assertLeavable(Long dmndCnterSn, List<String> removed) {
        List<String> busy = removed.isEmpty() ? List.of() : requestRepository.findBusyAmong(dmndCnterSn, removed);
        if (!busy.isEmpty()) {
            String names = namesOf(busy).values().stream().sorted().collect(Collectors.joining(", "));
            throw WorkRequestLocks.conflict("진행 중인 요청을 맡고 있어 뺄 수 없는 담당자가 있습니다: " + names + ". 다른 담당자에게 먼저 맡겨 주세요.");
        }
    }

    /** 동시에 등록한 것은 DB 의 고유 제약이 막는다. */
    private void assertNameFree(String name, Long exceptSn) {
        if (deskRepository.findByDmndCnterNm(name).filter(found -> !found.getDmndCnterSn().equals(exceptSn)).isPresent()) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "같은 이름의 창구가 있습니다. 사용 안 함이면 다시 사용으로 바꿔 주세요.");
        }
    }

    private Map<String, String> namesOf(Collection<String> esntlIds) {
        Map<String, String> names = new HashMap<>();
        if (!esntlIds.isEmpty()) {
            userRepository.findByEsntlIdIn(Set.copyOf(esntlIds)).stream().filter(user -> user.getUserNm() != null)
                    .forEach((User user) -> names.put(user.getEsntlId(), user.getUserNm()));
        }
        return names;
    }

    private static String nameOf(RequestDesk desk) {
        return WorkRequestService.nameOf(desk) + " 창구";
    }

    private static BusinessException missing() {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "요청 창구를 찾을 수 없습니다.");
    }

    private static String blankToNull(String value) {
        return StringUtils.hasText(value) ? value.trim() : null;
    }
}
