package nuri.business.service.workrequest;

import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import nuri.business.domain.workrequest.WorkRequest;
import nuri.business.domain.workrequest.WorkRequestRepository;
import nuri.business.domain.workrequest.WorkRequestStatus;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.workrequest.dto.WorkRequestAssignRequest;
import nuri.business.service.workrequest.dto.WorkRequestCreateRequest;
import nuri.business.service.workrequest.dto.WorkRequestDeskDto;
import nuri.business.service.workrequest.dto.WorkRequestDto;
import nuri.business.service.workrequest.dto.WorkRequestDto.Action;
import nuri.business.service.workrequest.dto.WorkRequestReasonRequest;
import nuri.business.service.workrequest.dto.WorkRequestTransferRequest;
import nuri.business.service.workrequest.dto.WorkRequestUpdateRequest;
import nuri.business.service.workrequest.dto.WorkRequestVersionRequest;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.security.core.context.SecurityContextHolder;

import static nuri.business.service.workrequest.WorkRequestFixture.MEMBER;
import static nuri.business.service.workrequest.WorkRequestFixture.assertCode;
import static nuri.business.service.workrequest.WorkRequestFixture.signIn;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("업무 요청")
class WorkRequestServiceTest {

    private final WorkRequestFixture given = new WorkRequestFixture();
    private final AttachmentAssignmentPolicy attachments = mock(AttachmentAssignmentPolicy.class);
    private final WorkRequestService service = new WorkRequestService(given.requests, given.records, given.desks, given.handlers, given.users,
            attachments, given::publish);
    private final WorkRequest request = given.request;

    @BeforeEach
    void signInAsRequester() {
        signIn("R", MEMBER);
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static WorkRequestCreateRequest ask(long desk, Long file) {
        return new WorkRequestCreateRequest(desk, " 전등이 나갔습니다 ", "3층 회의실입니다.", "20270105", file);
    }

    private static WorkRequestUpdateRequest edit(int version, Long file) {
        return new WorkRequestUpdateRequest(version, "제목 고침", "내용 고침", "", file);
    }

    private static WorkRequestAssignRequest to(String picId) {
        return new WorkRequestAssignRequest(3, picId);
    }

    private static WorkRequestReasonRequest because(String reason) {
        return new WorkRequestReasonRequest(3, reason);
    }

    private static WorkRequestTransferRequest move(long desk) {
        return new WorkRequestTransferRequest(3, desk, "시설 쪽 일입니다.");
    }

    // ---- 요청

    @Test
    @DisplayName("요청자는 로그인한 사람이고, 첨부 → 사용자 → 창구 순으로 잠근 뒤 처리할 수 있는 담당자에게만 알린다")
    void asksAsTheSignedInUser() {
        ArgumentCaptor<WorkRequest> saved = ArgumentCaptor.forClass(WorkRequest.class);

        assertThat(service.createRequest(ask(1, 7L))).isEqualTo(9L);

        InOrder order = inOrder(attachments, given.users, given.desks, given.requests);
        order.verify(attachments).lockMastersInOrder(null, 7L);
        order.verify(given.users).findByEsntlIdForUpdate("H1");
        order.verify(given.users).findByEsntlIdForUpdate("R");
        order.verify(attachments).assertLockedUnused(7L);
        order.verify(given.desks).findByIdForUpdate(1L);
        order.verify(given.requests).save(saved.capture());
        assertThat(saved.getValue()).extracting(WorkRequest::getDmndUserId, WorkRequest::getDmndTtl, WorkRequest::getHopeYmd, WorkRequest::status, WorkRequest::getAtchFileSn)
                .containsExactly("R", "전등이 나갔습니다", "20270105", WorkRequestStatus.WAIT, 7L);
        assertThat(given.told()).as("수정 권한이 없는 담당자는 처리하지 못한다").containsExactly("DMND_ARRIVED→H1", "DMND_ARRIVED→H2");
    }

    @Test
    @DisplayName("알림에는 창구 이름까지만 싣고 제목·이름·사유는 싣지 않는다")
    void notificationsCarryNoContent() {
        signIn("H1", MEMBER);
        service.assignRequest(1L, to("H2"));
        service.transferRequest(1L, move(2));
        given.request.assign("F1", ServiceTime.now());
        signIn("F1", MEMBER);
        service.completeRequest(1L, because("전등을 갈았습니다."));

        assertThat(given.events).hasSizeGreaterThan(4).allSatisfy(event ->
                assertThat(event.title() + event.content()).doesNotContain(WorkRequestFixture.TITLE, "이름", "시설 쪽 일입니다.", "전등"));
    }

    @Test
    @DisplayName("사용 안 함인 창구와 처리할 담당자가 없는 창구에는 요청할 수 없다")
    void refusesDesksNobodyCanServe() {
        given.deskRows.put(2L, WorkRequestFixture.desk(2, "시설 관리", false));
        assertCode(() -> service.createRequest(ask(2, null)), CommonErrorCode.RESOURCE_IN_USE);

        given.updaters.removeAll(List.of("H1", "H2"));
        assertCode(() -> service.createRequest(ask(1, null)), CommonErrorCode.RESOURCE_IN_USE);
        assertCode(() -> service.createRequest(ask(3, null)), CommonErrorCode.RESOURCE_NOT_FOUND);
        verify(given.requests, never()).save(any());
    }

    @Test
    @DisplayName("기다리는 사이 계정이 지워졌으면 요청을 만들지 않는다")
    void refusesDeletedAccounts() {
        when(given.users.findByEsntlIdForUpdate("R")).thenReturn(Optional.empty());

        assertCode(() -> service.createRequest(ask(1, null)), CommonErrorCode.UNAUTHORIZED);
        assertCode(() -> service.cancelRequest(1L, new WorkRequestVersionRequest(3)), CommonErrorCode.UNAUTHORIZED);
    }

    // ---- 고치기와 취소

    @Test
    @DisplayName("아무도 맡지 않았으면 넘어온 뒤에도 고치고 취소할 수 있고, 바꾼 첨부는 놓아준다")
    void requesterChangesAnUntouchedRequest() {
        request.edit(request.getDmndTtl(), request.getDmndCn(), null, 7L);
        request.transfer(2L);

        service.updateRequest(1L, edit(3, 8L));

        verify(attachments).assertLockedUnused(8L);
        verify(attachments).releaseIfUnreferenced(7L);
        assertThat(request).extracting(WorkRequest::getDmndTtl, WorkRequest::getHopeYmd, WorkRequest::getAtchFileSn).containsExactly("제목 고침", null, 8L);
        service.cancelRequest(1L, new WorkRequestVersionRequest(3));
        assertThat(request.status()).isEqualTo(WorkRequestStatus.RTRCN);
        assertThat(given.written).extracting(record -> record.getPrcsSeCd()).containsExactly("EDIT", "RTRCN");
    }

    @Test
    @DisplayName("바뀐 것이 없으면 기록도 남기지 않고, 그대로 둔 첨부는 다시 잠그지 않는다")
    void savingWithoutChangesLeavesNoRecord() {
        request.edit(WorkRequestFixture.TITLE, request.getDmndCn(), null, 7L);

        service.updateRequest(1L, new WorkRequestUpdateRequest(3, WorkRequestFixture.TITLE, request.getDmndCn(), null, 7L));

        assertThat(given.written).isEmpty();
        verify(attachments, never()).lockMastersInOrder(any(Long[].class));
        verify(attachments, never()).assertAssignable(any());
    }

    @Test
    @DisplayName("한 번이라도 맡은 요청은 접수 대기로 돌아와도 고치거나 취소하지 못한다")
    void contentIsFixedOnceSomeoneTookIt() {
        given.taken();
        assertCode(() -> service.updateRequest(1L, edit(3, null)), CommonErrorCode.RESOURCE_IN_USE);
        request.release();
        assertCode(() -> service.updateRequest(1L, edit(3, null)), CommonErrorCode.RESOURCE_IN_USE);
        assertCode(() -> service.cancelRequest(1L, new WorkRequestVersionRequest(3)), CommonErrorCode.RESOURCE_IN_USE);
        request.assign("H1", ServiceTime.now());
        request.transfer(2L);
        assertCode(() -> service.cancelRequest(1L, new WorkRequestVersionRequest(3)), CommonErrorCode.RESOURCE_IN_USE);
        assertThat(request.getDmndTtl()).isEqualTo(WorkRequestFixture.TITLE);
    }

    // ---- 처리

    @Test
    @DisplayName("맡으면 진행 중이 되고, 담당자를 바꾸면 맡던 사람에게 주소 없이 알린다")
    void handlersTakeAndPassTheRequest() {
        signIn("H1", MEMBER);
        service.assignRequest(1L, to("H1"));
        assertThat(request).extracting(WorkRequest::status, WorkRequest::getPicId, row -> row.getRcptDt() != null).containsExactly(WorkRequestStatus.DOING, "H1", true);
        assertThat(given.told()).as("스스로 맡은 일은 자기에게 알리지 않는다").containsExactly("DMND_RESULT→R");

        var first = request.getRcptDt();
        given.events.clear();
        signIn("H2", MEMBER);
        service.assignRequest(1L, to("H2"));
        assertThat(request).extracting(WorkRequest::getPicId, WorkRequest::getRcptDt).containsExactly("H2", first);
        assertThat(given.told()).containsExactly("DMND_DESK→H1", "DMND_RESULT→R");
        assertThat(given.eventTo("H1").linkUrl()).isNull();
        assertThat(given.eventTo("R").linkUrl()).isEqualTo("/requests/1");
    }

    @Test
    @DisplayName("지금 창구의 처리할 수 있는 담당자에게만 맡긴다")
    void assignsOnlyToReadyHandlers() {
        signIn("H1", MEMBER);
        assertCode(() -> service.assignRequest(1L, to("X")), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.assignRequest(1L, to("F1")), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.assignRequest(1L, to("R")), CommonErrorCode.INVALID_INPUT_VALUE);
        given.taken();
        assertCode(() -> service.assignRequest(1L, to("H1")), CommonErrorCode.RESOURCE_IN_USE);
        assertThat(given.written).isEmpty();
    }

    @Test
    @DisplayName("넘기면 담당자를 비우고 새 창구가 접수를 기다리며, 앞 창구의 담당자는 더 볼 수 없다")
    void transfersToAnotherDesk() {
        given.taken();
        signIn("H2", MEMBER);
        service.transferRequest(1L, move(2));

        assertThat(request).extracting(WorkRequest::getDmndCnterSn, WorkRequest::status, WorkRequest::getPicId).containsExactly(2L, WorkRequestStatus.WAIT, null);
        assertThat(given.written).singleElement().extracting(record -> record.getDmndCnterSn(), record -> record.getPrcsCn()).containsExactly(2L, "시설 쪽 일입니다.");
        assertThat(given.told()).containsExactly("DMND_ARRIVED→F1", "DMND_DESK→H1", "DMND_RESULT→R");
        assertThat(given.eventTo("H1").linkUrl()).isNull();
        assertCode(() -> service.getRequest(1L), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertCode(() -> service.rejectRequest(1L, because("x")), CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("번호가 큰 창구에서 작은 창구로 넘겨도 창구는 번호 순으로 잠근다")
    void locksDesksInOrder() {
        request.transfer(2L);
        signIn("F1", MEMBER);
        service.transferRequest(1L, move(1));

        InOrder order = inOrder(given.desks);
        order.verify(given.desks).findByIdForUpdate(1L);
        order.verify(given.desks).findByIdForUpdate(2L);
    }

    @Test
    @DisplayName("기다리는 사이 담당자가 모두 바뀌었어도 처리할 사람이 있으면 받고, 잠그지 못한 새 담당자에게는 알리지 않는다")
    void acceptsWhenTheWholeRosterChangedWhileWaiting() {
        given.completed(ServiceTime.now());
        given.replaceRosterOnceLocked(1L, "F1");
        assertThat(service.createRequest(ask(1, null))).isEqualTo(9L);
        assertThat(given.told()).isEmpty();

        given.replaceRosterOnceLocked(1L, "H1", "H2");
        given.rosters.put(1L, List.of("F1"));
        request.reopen(false);
        request.assign("F1", ServiceTime.now());
        request.complete(ServiceTime.now());
        service.reopenRequest(1L, because("다시"));
        assertThat(request).extracting(WorkRequest::status, WorkRequest::getPicId).containsExactly(WorkRequestStatus.WAIT, null);
        assertThat(given.told()).isEmpty();
    }

    @Test
    @DisplayName("받지 않는 창구나 지금 창구로는 넘기지 못한다")
    void refusesToTransferNowhere() {
        signIn("H1", MEMBER);
        assertCode(() -> service.transferRequest(1L, move(1)), CommonErrorCode.INVALID_INPUT_VALUE);
        given.rosters.get(2L).clear();
        assertCode(() -> service.transferRequest(1L, move(2)), CommonErrorCode.RESOURCE_IN_USE);
        assertThat(request.getDmndCnterSn()).isEqualTo(1L);
    }

    @Test
    @DisplayName("반려는 맡기 전에도 되고 완료는 맡은 뒤에만 된다. 끝난 요청은 다시 처리하지 못한다")
    void closesTheRequest() {
        signIn("H2", MEMBER);
        assertCode(() -> service.completeRequest(1L, because("고쳤습니다.")), CommonErrorCode.RESOURCE_IN_USE);
        given.taken();
        service.completeRequest(1L, because("고쳤습니다."));
        assertThat(request).extracting(WorkRequest::status, row -> row.getCmptnDt() != null, WorkRequest::getPicId).containsExactly(WorkRequestStatus.DONE, true, "H1");
        assertThat(given.told()).as("다른 담당자가 끝냈으면 맡던 사람도 안다").containsExactly("DMND_RESULT→H1", "DMND_RESULT→R");
        assertCode(() -> service.rejectRequest(1L, because("x")), CommonErrorCode.RESOURCE_IN_USE);
        assertCode(() -> service.assignRequest(1L, to("H2")), CommonErrorCode.RESOURCE_IN_USE);

        WorkRequestFixture other = new WorkRequestFixture();
        new WorkRequestService(other.requests, other.records, other.desks, other.handlers, other.users, attachments, other::publish)
                .rejectRequest(1L, because("전산 일이 아닙니다."));
        assertThat(other.request.status()).isEqualTo(WorkRequestStatus.RJCT);
        assertThat(other.told()).containsExactly("DMND_RESULT→R");
    }

    // ---- 다시 열기

    @Test
    @DisplayName("맡던 사람이 처리할 수 있으면 진행 중으로, 다른 담당자만 있으면 접수 대기로 다시 연다")
    void reopens() {
        given.completed(ServiceTime.now());
        service.reopenRequest(1L, because("다시 꺼집니다."));
        assertThat(request).extracting(WorkRequest::status, WorkRequest::getPicId, WorkRequest::getCmptnDt).containsExactly(WorkRequestStatus.DOING, "H1", null);
        assertThat(given.told()).containsExactly("DMND_RESULT→H1");

        given.events.clear();
        request.complete(ServiceTime.now());
        given.updaters.remove("H1");
        service.reopenRequest(1L, because("또 꺼집니다."));
        assertThat(request).extracting(WorkRequest::status, WorkRequest::getPicId).containsExactly(WorkRequestStatus.WAIT, null);
        assertThat(given.told()).containsExactly("DMND_ARRIVED→H2");
        assertCode(() -> service.cancelRequest(1L, new WorkRequestVersionRequest(3)), CommonErrorCode.RESOURCE_IN_USE);
    }

    @Test
    @DisplayName("처리할 사람이 아무도 없으면 완료로 두고 거절한다. 사용 안 함인 창구의 요청은 다시 연다")
    void staysDoneWhenNobodyCanTakeIt() {
        given.completed(ServiceTime.now());
        given.updaters.removeAll(List.of("H1", "H2"));
        assertCode(() -> service.reopenRequest(1L, because("다시")), CommonErrorCode.RESOURCE_IN_USE);
        assertThat(request.status()).isEqualTo(WorkRequestStatus.DONE);

        given.updaters.add("H1");
        given.deskRows.put(1L, WorkRequestFixture.desk(1, "전산 지원", false));
        service.reopenRequest(1L, because("다시"));
        assertThat(request.status()).isEqualTo(WorkRequestStatus.DOING);
    }

    @Test
    @DisplayName("완료한 날부터 7일째까지 다시 열고 8일째부터는 못 연다")
    void reopensWithinSevenDays() {
        LocalDate today = ServiceTime.now().toLocalDate();
        given.completed(today.minusDays(8).atTime(23, 59));
        assertCode(() -> service.reopenRequest(1L, because("다시")), CommonErrorCode.RESOURCE_IN_USE);
        assertThat(service.getRequest(1L).actions()).doesNotContain(Action.REOPEN);

        request.complete(today.minusDays(7).atStartOfDay());
        assertThat(service.getRequest(1L).actions()).contains(Action.REOPEN);
        service.reopenRequest(1L, because("다시"));
        assertThat(request.status()).isEqualTo(WorkRequestStatus.DOING);
        assertCode(() -> service.reopenRequest(1L, because("다시")), CommonErrorCode.RESOURCE_IN_USE);
    }

    // ---- 누가 무엇을 볼 수 있나

    @ParameterizedTest(name = "{0} ({1})")
    @DisplayName("요청자·지금 창구의 담당자·전체 조회 권한자만 보고, 할 수 있는 일은 자격대로 싣는다")
    @CsvSource(delimiter = '|', value = {
            "R  | TASK_DMND_READ TASK_DMND_UPDATE | EDIT CANCEL TALK",
            "R  | TASK_DMND_READ | -",
            "H1 | TASK_DMND_READ TASK_DMND_UPDATE | ASSIGN TRANSFER REJECT TALK",
            "H1 | TASK_DMND_READ | -",
            "Z  | TASK_DMND_READ TASK_DMND_UPDATE TASK_DMND_READ_ALL | -",
            "Z  | TASK_DMND_READ TASK_DMND_UPDATE DMND_CNTER_READ DMND_CNTER_UPDATE FILE_READ_ALL | 404",
            "F1 | TASK_DMND_READ TASK_DMND_UPDATE | 404",
            "Z  | TASK_DMND_READ_ALL | 404",
            "H1 | TASK_DMND_UPDATE | 404",
            "R  | TASK_DMND_UPDATE | 404"})
    void visibleOnlyToThoseWithStanding(String who, String permissions, String expected) {
        request.edit(request.getDmndTtl(), request.getDmndCn(), null, 7L);
        signIn(who, permissions.split(" "));

        if (expected.equals("404")) {
            assertCode(() -> service.getRequest(1L), CommonErrorCode.RESOURCE_NOT_FOUND);
            return;
        }
        WorkRequestDto detail = service.getRequest(1L);
        assertThat(detail.actions()).extracting(Enum::name).containsExactlyElementsOf(expected.equals("-") ? List.of() : List.of(expected.split(" ")));
        assertThat(detail.atchFileSn()).as("전체 조회 권한만으로는 첨부 번호를 싣지 않는다").isEqualTo(who.equals("Z") ? null : 7L);
        assertThat(detail.attached()).isTrue();
        assertThat(detail.candidates()).hasSize(detail.actions().contains(Action.ASSIGN) ? 2 : 0);
    }

    @ParameterizedTest(name = "{0} ({1})")
    @DisplayName("쓰기는 조회·수정 권한이 모두 있고 자격이 맞아야 한다. 아니면 버전을 견주기 전에 404 다")
    @CsvSource({"Z, true, true", "F1, true, true", "R, true, false", "R, false, true", "H1, true, false", "H1, false, true"})
    void writesNeedBothPermissionsAndStanding(String who, boolean reads, boolean writes) {
        signIn(who, reads ? "TASK_DMND_READ" : "NONE", writes ? "TASK_DMND_UPDATE" : "NONE", "TASK_DMND_READ_ALL");
        for (Runnable write : List.<Runnable>of(() -> service.updateRequest(1L, edit(99, null)), () -> service.cancelRequest(1L, new WorkRequestVersionRequest(99)),
                () -> service.assignRequest(1L, new WorkRequestAssignRequest(99, "H1")), () -> service.transferRequest(1L, new WorkRequestTransferRequest(99, 2L, "x")),
                () -> service.rejectRequest(1L, new WorkRequestReasonRequest(99, "x")), () -> service.completeRequest(1L, new WorkRequestReasonRequest(99, "x")),
                () -> service.reopenRequest(1L, new WorkRequestReasonRequest(99, "x")))) {
            assertCode(write::run, CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }

    @Test
    @DisplayName("요청자는 처리하지 못하고 담당자는 고치거나 다시 열지 못한다")
    void rolesDoNotMix() {
        assertCode(() -> service.assignRequest(1L, to("H1")), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertCode(() -> service.rejectRequest(1L, because("x")), CommonErrorCode.RESOURCE_NOT_FOUND);
        signIn("H1", MEMBER);
        assertCode(() -> service.updateRequest(1L, edit(3, null)), CommonErrorCode.RESOURCE_NOT_FOUND);
        given.completed(ServiceTime.now());
        assertCode(() -> service.reopenRequest(1L, because("x")), CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("읽은 버전과 다르면 409 이고, 기다리는 사이 담당자에서 빠졌으면 버전과 상관없이 404 다")
    void judgesAgainAfterWaiting() {
        signIn("H1", MEMBER);
        assertCode(() -> service.assignRequest(1L, new WorkRequestAssignRequest(2, "H1")), CommonErrorCode.CONCURRENT_MODIFICATION);

        when(given.desks.findByIdForUpdate(1L)).thenAnswer(call -> {
            given.rosters.get(1L).remove("H1");
            return Optional.of(given.deskRows.get(1L));
        });
        assertCode(() -> service.assignRequest(1L, new WorkRequestAssignRequest(2, "H1")), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(request.status()).isEqualTo(WorkRequestStatus.WAIT);
    }

    @Test
    @DisplayName("기다리는 사이 창구가 바뀌었으면 요청자의 저장도 409 다")
    void notesThatTheDeskMoved() {
        when(given.requests.findReference(1L)).thenReturn(Optional.of(new WorkRequestRepository.Reference(1L, 1L, "R", null, null)));
        request.transfer(2L);

        assertCode(() -> service.cancelRequest(1L, new WorkRequestVersionRequest(3)), CommonErrorCode.CONCURRENT_MODIFICATION);
    }

    @Test
    @DisplayName("요청자의 계정이 지워진 요청도 담당자가 마무리한다")
    void finishesRequestsWithoutARequester() {
        given.taken();
        org.springframework.test.util.ReflectionTestUtils.setField(request, "dmndUserId", null);
        signIn("H1", MEMBER);

        assertThat(service.getRequest(1L).mine()).isFalse();
        service.completeRequest(1L, because("고쳤습니다."));
        assertThat(given.events).isEmpty();
    }

    // ---- 목록

    @Test
    @DisplayName("요청할 수 있는 창구와 내 접수함의 창구만 싣는다")
    void listsDesksThatMatterToMe() {
        given.deskRows.put(2L, WorkRequestFixture.desk(2, "시설 관리", false));
        assertThat(service.getDesks()).extracting(WorkRequestDeskDto::dmndCnterSn, WorkRequestDeskDto::accepting, WorkRequestDeskDto::inInbox)
                .containsExactly(tuple(1L, true, false));
        signIn("F1", MEMBER);
        assertThat(service.getDesks()).extracting(WorkRequestDeskDto::dmndCnterSn, WorkRequestDeskDto::accepting, WorkRequestDeskDto::inInbox)
                .containsExactly(tuple(1L, true, false), tuple(2L, false, true));
        signIn("Z", "TASK_DMND_READ", "TASK_DMND_READ_ALL");
        assertThat(service.getDesks()).allMatch(WorkRequestDeskDto::inInbox).hasSize(2);
    }

    @Test
    @DisplayName("접수함은 내가 담당하는 창구로 좁히고, 끝나지 않은 것은 오래된 순으로 읽는다")
    void inboxIsLimitedToMyDesks() {
        when(given.handlers.findDeskSns("H1")).thenReturn(List.of(1L));
        when(given.requests.findInbox(anyCollection(), anyCollection(), any())).thenReturn(Page.empty());
        signIn("H1", MEMBER);
        PageRequest page = PageRequest.of(0, 20);

        assertThat(service.getInbox(2L, WorkRequestFilter.OPEN, page)).isEmpty();
        verify(given.requests, never()).findInbox(anyCollection(), anyCollection(), any());
        service.getInbox(null, WorkRequestFilter.OPEN, page);
        service.getInbox(1L, WorkRequestFilter.ALL, page);

        ArgumentCaptor<Pageable> pages = ArgumentCaptor.forClass(Pageable.class);
        verify(given.requests).findInbox(eq(java.util.Set.of(1L)), eq(List.of("WAIT", "DOING")), pages.capture());
        assertThat(pages.getValue().getSort().getOrderFor("taskDmndSn").isAscending()).isTrue();
        verify(given.requests).findInbox(eq(java.util.Set.of(1L)), eq(WorkRequestFilter.ALL.statuses()), pages.capture());
        assertThat(pages.getValue().getSort().getOrderFor("taskDmndSn").isDescending()).isTrue();
    }

    @Test
    @DisplayName("맡길 후보에는 이름과 나인지를 싣고 지금 맡은 사람과 처리할 수 없는 사람은 뺀다")
    void candidatesExcludeTheCurrentHandler() {
        given.taken();
        signIn("H2", MEMBER);

        assertThat(service.getRequest(1L).candidates()).extracting(WorkRequestDto.Handler::picId, WorkRequestDto.Handler::picNm, WorkRequestDto.Handler::me)
                .containsExactly(tuple("H2", "이름H2", true));
    }
}
