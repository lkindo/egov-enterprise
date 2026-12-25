package nuri.business.service.workrequest;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.workrequest.RequestDesk;
import nuri.business.domain.workrequest.RequestDeskChange;
import nuri.business.domain.workrequest.RequestDeskChangeRepository;
import nuri.business.domain.workrequest.RequestDeskHandler;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.business.service.workrequest.dto.RequestDeskDetailDto;
import nuri.business.service.workrequest.dto.RequestDeskDto;
import nuri.business.service.workrequest.dto.RequestDeskRequest;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

import static nuri.business.service.workrequest.WorkRequestFixture.assertCode;
import static nuri.business.service.workrequest.WorkRequestFixture.signIn;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("요청 창구 관리")
class RequestDeskServiceTest {

    private static final String[] MANAGER = {"DMND_CNTER_READ", "DMND_CNTER_CREATE", "DMND_CNTER_UPDATE"};

    private final WorkRequestFixture given = new WorkRequestFixture();
    private final RequestDeskChangeRepository changes = mock(RequestDeskChangeRepository.class);
    private final RequestDeskService service = new RequestDeskService(given.desks, given.handlers, changes, given.requests, given.users, given::publish);
    private final List<String> log = new ArrayList<>();

    @BeforeEach
    void setUp() {
        lenient().when(given.desks.save(any())).thenAnswer(call -> {
            ReflectionTestUtils.setField(call.<RequestDesk>getArgument(0), "dmndCnterSn", 9L);
            return call.getArgument(0);
        });
        lenient().when(given.handlers.save(any())).thenAnswer(call -> {
            RequestDeskHandler added = call.getArgument(0);
            given.rosters.computeIfAbsent(added.getDmndCnterSn(), sn -> new ArrayList<>()).add(added.getPicId());
            return added;
        });
        lenient().when(given.handlers.removeFrom(anyLong(), anyCollection())).thenAnswer(call ->
                given.rosters.get(call.<Long>getArgument(0)).removeAll(call.getArgument(1)) ? 1 : 0);
        lenient().when(changes.save(any())).thenAnswer(call -> {
            RequestDeskChange change = call.getArgument(0);
            log.add(change.getChgTypeCd() + " " + change.getPicId() + " by " + change.getChgUserIdntfr());
            return change;
        });
        signIn("A", MANAGER);
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static RequestDeskRequest desk(String name, Integer version, String... handlers) {
        return new RequestDeskRequest(name, " 자산 번호를 적어 주세요. ", List.of(handlers), "Y", version);
    }

    @Test
    @DisplayName("창구를 만들고 담당자가 된 사람에게 알린다")
    void opensADesk() {
        assertThat(service.createDesk(desk(" 총무 지원 ", null, "H1", "F1", "F1"))).isEqualTo(9L);

        assertThat(given.rosters.get(9L)).containsExactly("H1", "F1");
        assertThat(log).containsExactly("ADD H1 by A", "ADD F1 by A");
        assertThat(given.told()).containsExactly("DMND_DESK→F1", "DMND_DESK→H1");
        assertThat(given.events).allSatisfy(event -> assertThat(event.linkUrl()).isNull());
    }

    @Test
    @DisplayName("누구도 자기 자신을 새 담당자로 넣지 못한다. 이미 담당자인 사람은 안내글을 고칠 수 있다")
    void nobodyAddsThemselves() {
        assertCode(() -> service.createDesk(desk("새 창구", null, "H1", "A")), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.updateDesk(1L, desk("전산 지원", 5, "H1", "H2", "X", "A")), CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(log).isEmpty();

        given.rosters.get(1L).add("A");
        service.updateDesk(1L, desk("전산 지원", 5, "H1", "H2", "X", "A"));
        assertThat(given.deskRows.get(1L).getDmndCnterExpln()).isEqualTo("자산 번호를 적어 주세요.");
        assertThat(log).isEmpty();
        assertThat(given.events).isEmpty();
        verify(given.desks, never()).touch(any());
    }

    @Test
    @DisplayName("명단을 바꾸면 사람을 먼저 잠그고, 창구의 버전을 올리고, 당사자와 남은 담당자에게 알린다")
    void changesTheRoster() {
        service.updateDesk(1L, desk("전산 지원", 5, "H1", "X", "F1"));

        InOrder order = inOrder(given.users, given.desks);
        order.verify(given.users).findByEsntlIdForUpdate("F1");
        order.verify(given.users).findByEsntlIdForUpdate("H1");
        order.verify(given.users).findByEsntlIdForUpdate("H2");
        order.verify(given.desks).findByIdForUpdate(1L);
        order.verify(given.desks).touch(given.deskRows.get(1L));
        assertThat(given.rosters.get(1L)).containsExactlyInAnyOrder("H1", "X", "F1");
        assertThat(log).containsExactly("REMOVE H2 by A", "ADD F1 by A");
        assertThat(given.told()).containsExactly("DMND_DESK→F1", "DMND_DESK→H1", "DMND_DESK→H2", "DMND_DESK→X");
    }

    @Test
    @DisplayName("처리할 수 없는 사람은 새로 넣지 못하고, 이미 있던 사람은 그대로 둔다")
    void newHandlersMustBeAbleToServe() {
        given.updaters.remove("F1");
        assertCode(() -> service.updateDesk(1L, desk("전산 지원", 5, "H1", "H2", "X", "F1")), CommonErrorCode.INVALID_INPUT_VALUE);
        when(given.users.findByEsntlIdForUpdate("Z")).thenReturn(Optional.empty());
        assertCode(() -> service.createDesk(desk("새 창구", null, "Z")), CommonErrorCode.INVALID_INPUT_VALUE);
        service.updateDesk(1L, desk("전산 지원", 5, "H1", "X"));
        assertThat(given.rosters.get(1L)).containsExactly("H1", "X");
    }

    @Test
    @DisplayName("진행 중인 요청을 맡은 담당자는 뺄 수 없고 이름만 알려 준다")
    void busyHandlersStay() {
        when(given.requests.findBusyAmong(1L, List.of("H1"))).thenReturn(List.of("H1"));

        assertThatThrownBy(() -> service.updateDesk(1L, desk("전산 지원", 5, "H2", "X"))).hasMessageContaining("이름H1")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThat(given.rosters.get(1L)).contains("H1");
    }

    @Test
    @DisplayName("같은 이름은 쓰지 못하고, 옛 화면의 저장은 409, 없는 창구는 404, 권한이 없으면 403 이다")
    void refusesConflictingSaves() {
        when(given.desks.findByDmndCnterNm("시설 관리")).thenReturn(Optional.of(given.deskRows.get(2L)));
        assertCode(() -> service.createDesk(desk("시설 관리", null, "H1")), CommonErrorCode.DUPLICATE_RESOURCE);
        assertCode(() -> service.updateDesk(1L, desk(" 시설 관리 ", 5, "H1", "H2", "X")), CommonErrorCode.DUPLICATE_RESOURCE);
        service.updateDesk(2L, desk("시설 관리", 5, "F1"));
        assertCode(() -> service.updateDesk(1L, desk("전산 지원", 4, "H1")), CommonErrorCode.CONCURRENT_MODIFICATION);
        assertCode(() -> service.updateDesk(1L, desk("전산 지원", null, "H1")), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.updateDesk(7L, desk("없는 창구", 0, "H1")), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertCode(() -> service.getDesk(7L), CommonErrorCode.RESOURCE_NOT_FOUND);

        signIn("A", "DMND_CNTER_READ");
        assertCode(() -> service.createDesk(desk("새 창구", null, "H1")), CommonErrorCode.ACCESS_DENIED);
        assertCode(() -> service.updateDesk(1L, desk("전산 지원", 5, "H1")), CommonErrorCode.ACCESS_DENIED);
        signIn("A", "TASK_DMND_READ");
        assertCode(() -> service.getDesks(PageRequest.of(0, 10)), CommonErrorCode.ACCESS_DENIED);
        assertCode(() -> service.getDesk(1L), CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    @DisplayName("목록과 상세에는 담당자와 건수만 있고, 처리할 수 있는 담당자를 따로 센다")
    void describesDesks() {
        when(given.desks.findForAdmin(any())).thenReturn(new PageImpl<>(List.copyOf(given.deskRows.values())));
        when(given.requests.countOpen(List.of(1L, 2L))).thenReturn(List.of(new WorkRequestRepository.OpenCount(1L, 4)));
        given.updaters.remove("F1");
        when(changes.findTop50ByDmndCnterSnOrderByDmndCnterChgHstrySnDesc(1L)).thenReturn(List.of(RequestDeskChange.of(1L, RequestDeskChange.REMOVE, "F1", null)));

        assertThat(service.getDesks(PageRequest.of(0, 10))).extracting(RequestDeskDto::dmndCnterNm, RequestDeskDto::handlerCount, RequestDeskDto::readyCount, RequestDeskDto::openCount)
                .containsExactly(tuple("전산 지원", 3, 2, 4L), tuple("시설 관리", 1, 0, 0L));
        RequestDeskDetailDto detail = service.getDesk(1L);
        assertThat(detail.handlers()).extracting(RequestDeskDetailDto.Handler::picNm, RequestDeskDetailDto.Handler::ready)
                .containsExactly(tuple("이름H1", true), tuple("이름H2", true), tuple("이름X", false));
        assertThat(detail.changes()).singleElement().extracting(RequestDeskDetailDto.Change::chgTypeCd, RequestDeskDetailDto.Change::picNm, RequestDeskDetailDto.Change::changedByNm)
                .containsExactly("REMOVE", "이름F1", null);
    }
}
