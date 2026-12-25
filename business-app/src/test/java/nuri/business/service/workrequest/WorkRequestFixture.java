package nuri.business.service.workrequest;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.domain.workrequest.RequestDesk;
import nuri.business.domain.workrequest.RequestDeskHandlerRepository;
import nuri.business.domain.workrequest.RequestDeskRepository;
import nuri.business.domain.workrequest.WorkRequest;
import nuri.business.domain.workrequest.WorkRequestRecord;
import nuri.business.domain.workrequest.WorkRequestRecordRepository;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;

/**
 * 전산 창구(1)의 담당자는 H1·H2 와 수정 권한이 없는 X, 시설 창구(2)의 담당자는 F1 이다. R 이 전산 창구에 요청 하나(1번, 버전 3)를 했고 아직
 * 아무도 맡지 않았다.
 */
final class WorkRequestFixture {

    static final String[] MEMBER = {"TASK_DMND_READ", "TASK_DMND_CREATE", "TASK_DMND_UPDATE"};
    static final String TITLE = "노트북이 켜지지 않습니다";

    final WorkRequestRepository requests = mock(WorkRequestRepository.class);
    final WorkRequestRecordRepository records = mock(WorkRequestRecordRepository.class);
    final RequestDeskRepository desks = mock(RequestDeskRepository.class);
    final RequestDeskHandlerRepository handlers = mock(RequestDeskHandlerRepository.class);
    final UserRepository users = mock(UserRepository.class);
    final List<NotificationRequestedEvent> events = new ArrayList<>();

    final Map<Long, RequestDesk> deskRows = new TreeMap<>();
    final Map<Long, List<String>> rosters = new HashMap<>();
    final List<WorkRequestRecord> written = new ArrayList<>();
    /** 조회 권한과 수정 권한을 그룹 배정으로 가진 사람. */
    final Set<String> readers = new java.util.HashSet<>(Set.of("R", "H1", "H2", "X", "F1", "A", "Z"));
    final Set<String> updaters = new java.util.HashSet<>(Set.of("R", "H1", "H2", "F1", "A", "Z"));
    final WorkRequest request;

    WorkRequestFixture() {
        deskRows.put(1L, desk(1, "전산 지원", true));
        deskRows.put(2L, desk(2, "시설 관리", true));
        rosters.put(1L, new ArrayList<>(List.of("H1", "H2", "X")));
        rosters.put(2L, new ArrayList<>(List.of("F1")));
        request = WorkRequest.ask(1L, "R", TITLE, "어제부터 그렇습니다.", null, null);
        ReflectionTestUtils.setField(request, "taskDmndSn", 1L);
        ReflectionTestUtils.setField(request, "version", 3);

        lenient().when(desks.findByIdForUpdate(anyLong())).thenAnswer(call -> Optional.ofNullable(deskRows.get(call.<Long>getArgument(0))));
        lenient().when(desks.findById(anyLong())).thenAnswer(call -> Optional.ofNullable(deskRows.get(call.<Long>getArgument(0))));
        lenient().when(desks.findAllByName()).thenAnswer(call -> List.copyOf(deskRows.values()));
        lenient().when(handlers.findPicIds(anyLong())).thenAnswer(call -> List.copyOf(rosters.getOrDefault(call.<Long>getArgument(0), List.of())));
        lenient().when(handlers.isHandler(anyLong(), anyString())).thenAnswer(call ->
                rosters.getOrDefault(call.<Long>getArgument(0), List.of()).contains(call.<String>getArgument(1)));
        lenient().when(handlers.findSeats(anyCollection())).thenAnswer(call -> call.<Collection<Long>>getArgument(0).stream()
                .flatMap(sn -> rosters.getOrDefault(sn, List.of()).stream().map(id -> new RequestDeskHandlerRepository.Seat(sn, id))).toList());
        lenient().when(requests.findReference(1L)).thenAnswer(call -> Optional.of(reference()));
        lenient().when(requests.findByIdForUpdate(1L)).thenReturn(Optional.of(request));
        lenient().when(requests.findById(1L)).thenReturn(Optional.of(request));
        lenient().when(requests.findRow(1L)).thenAnswer(call -> Optional.of(row()));
        lenient().when(requests.save(any())).thenAnswer(call -> {
            ReflectionTestUtils.setField(call.<WorkRequest>getArgument(0), "taskDmndSn", 9L);
            return call.getArgument(0);
        });
        lenient().when(records.save(any())).thenAnswer(call -> {
            WorkRequestRecord saved = call.getArgument(0);
            ReflectionTestUtils.setField(saved, "taskDmndPrcsHstrySn", 100L + written.size());
            written.add(saved);
            return saved;
        });
        for (String id : List.of("R", "H1", "H2", "X", "F1", "A", "Z")) {
            User user = User.builder().userId(id.toLowerCase()).pswd("x").esntlId(id).userNm("이름" + id).userSttsCd("P").build();
            lenient().when(users.findByEsntlIdForUpdate(id)).thenReturn(Optional.of(user));
        }
        lenient().when(users.findByEsntlIdIn(anyCollection())).thenAnswer(call -> call.<Collection<String>>getArgument(0).stream()
                .map(id -> User.builder().userId(id.toLowerCase()).pswd("x").esntlId(id).userNm("이름" + id).userSttsCd("P").build()).toList());
        lenient().when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("TASK_DMND_READ"), anyCollection())).thenAnswer(call -> among(call.getArgument(1), readers));
        lenient().when(users.findActiveEsntlIdsHoldingPermissionAmong(eq("TASK_DMND_UPDATE"), anyCollection())).thenAnswer(call -> among(call.getArgument(1), updaters));
    }

    /** 창구 행을 기다리는 사이 다른 저장이 명단을 통째로 바꾼 것처럼 둔다. */
    void replaceRosterOnceLocked(Long deskSn, String... picIds) {
        lenient().when(desks.findByIdForUpdate(deskSn)).thenAnswer(call -> {
            rosters.put(deskSn, List.of(picIds));
            return Optional.of(deskRows.get(deskSn));
        });
    }

    private static List<String> among(Collection<String> candidates, Set<String> holders) {
        return candidates.stream().filter(holders::contains).toList();
    }

    void publish(Object event) {
        events.add((NotificationRequestedEvent) event);
    }

    static RequestDesk desk(long sn, String name, boolean usable) {
        RequestDesk desk = RequestDesk.open(name, "자산 번호를 적어 주세요.", usable);
        ReflectionTestUtils.setField(desk, "dmndCnterSn", sn);
        ReflectionTestUtils.setField(desk, "version", 5);
        return desk;
    }

    WorkRequestRepository.Reference reference() {
        return new WorkRequestRepository.Reference(1L, request.getDmndCnterSn(), request.getDmndUserId(), request.getPicId(), request.getAtchFileSn());
    }

    private WorkRequestRepository.Row row() {
        return new WorkRequestRepository.Row(1L, 3, request.getDmndCnterSn(), deskRows.get(request.getDmndCnterSn()).getDmndCnterNm(),
                request.getDmndUserId(), "이름R", "총무과", request.getPicId(), request.getPicId() == null ? null : "이름" + request.getPicId(),
                request.getDmndTtl(), request.getHopeYmd(), request.getDmndSttsCd(), ServiceTime.now(), request.getRcptDt(), request.getCmptnDt());
    }

    /** H1 이 맡은 상태로 둔다. */
    WorkRequestFixture taken() {
        request.assign("H1", ServiceTime.now());
        return this;
    }

    WorkRequestFixture completed(LocalDateTime when) {
        taken().request.complete(when);
        return this;
    }

    static void signIn(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId).enabled(true)
                .permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    /** 알림을 `종류→받는 사람` 으로 줄여 순서 없이 견준다. */
    List<String> told() {
        return events.stream().map(event -> event.topic().code() + "→" + event.receiverEsntlId()).sorted().toList();
    }

    NotificationRequestedEvent eventTo(String receiver) {
        return events.stream().filter(event -> event.receiverEsntlId().equals(receiver)).findFirst().orElseThrow();
    }

    static void assertCode(ThrowingCallable call, CommonErrorCode code) {
        assertThatThrownBy(call).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", code);
    }
}
