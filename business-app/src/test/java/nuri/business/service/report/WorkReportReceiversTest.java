package nuri.business.service.report;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.IntStream;
import nuri.business.domain.report.WorkReport;
import nuri.business.domain.report.WorkReportReceiver;
import nuri.business.domain.report.WorkReportReceiverRepository;
import nuri.business.domain.report.WorkReportRepository;
import nuri.business.domain.report.WorkReportTally;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.report.dto.WorkReportDto;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

@DisplayName("받는 사람이 있는 업무 보고")
class WorkReportReceiversTest {

    private static final Long SN = 7L;

    private final WorkReportRepository reports = mock(WorkReportRepository.class);
    private final WorkReportReceiverRepository receivers = mock(WorkReportReceiverRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final AttachmentAssignmentPolicy attachments = mock(AttachmentAssignmentPolicy.class);
    private final ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
    private final WorkReportService service = new WorkReportService(reports, users, attachments, receivers, events);

    @BeforeEach
    void setUp() {
        signIn("writer", "WORK_RPT_READ", "WORK_RPT_CREATE", "WORK_RPT_UPDATE", "WORK_RPT_DELETE");
        given(users.findEsntlIdByUserId("writer")).willReturn(Optional.of("E_writer"));
        for (String id : List.of("writer", "kim", "lee")) {
            user(id, "P");
        }
        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq("WORK_RPT_READ"), anyCollection()))
                .willAnswer(call -> List.copyOf(call.<Collection<String>>getArgument(1)));
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static void signIn(String loginId, String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId(loginId).esntlId("E_" + loginId).userNm(loginId)
                .password("test").permissions(List.of(permissions)).enabled(true).lockAt("N")
                .authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private void user(String loginId, String status) {
        User user = mock(User.class);
        given(user.getEsntlId()).willReturn("E_" + loginId);
        given(user.getUserNm()).willReturn(loginId);
        given(user.getUserSttsCd()).willReturn(status);
        given(users.findByEsntlIdForUpdate("E_" + loginId)).willReturn(Optional.of(user));
    }

    private WorkReport saved(String registrant, Long attachment, WorkReportReceiver... rows) {
        WorkReport report = WorkReport.builder().rptTtl("주간 보고").rptCn("내용").rptYmd("20261224").userId(registrant).atchFileSn(attachment).build();
        ReflectionTestUtils.setField(report, "rptpSn", SN);
        ReflectionTestUtils.setField(report, "version", 3);
        ReflectionTestUtils.setField(report, "frstRgtrId", registrant);
        given(reports.findById(SN)).willReturn(Optional.of(report));
        given(receivers.findByRptpSnOrderByRcvrSnAsc(SN)).willReturn(Arrays.asList(rows));
        given(receivers.existsByRptpSn(SN)).willReturn(rows.length > 0);
        given(receivers.findAnswererIds(SN)).willReturn(Arrays.stream(rows).filter(WorkReportReceiver::answered).map(WorkReportReceiver::getRcvrId).toList());
        long opinions = Arrays.stream(rows).filter(WorkReportReceiver::answered).count();
        long people = Arrays.stream(rows).filter(row -> row.getRcvrId() != null).count();
        given(reports.tally(anyCollection())).willReturn(rows.length == 0 ? List.of() : List.of(new WorkReportTally(SN, people, opinions, 0)));
        return report;
    }

    private static WorkReportReceiver to(String loginId) {
        return WorkReportReceiver.of(SN, "E_" + loginId);
    }

    private static WorkReportReceiver answeredBy(String loginId) {
        WorkReportReceiver receiver = to(loginId);
        receiver.answer("확인했습니다.", ServiceTime.now());
        return receiver;
    }

    private static WorkReportReceiver departed(WorkReportReceiver receiver) {
        ReflectionTestUtils.setField(receiver, "rcvrId", null);
        return receiver;
    }

    private static WorkReportDto edit(List<String> receiverIds, Long attachment) {
        return WorkReportDto.builder().rptpSn(SN).rptTtl("고친 보고").rptCn("내용").rptYmd("20261224").version(3).receiverIds(receiverIds).atchFileSn(attachment).build();
    }

    private static void assertRefused(CommonErrorCode code, org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(code));
    }

    private List<NotificationRequestedEvent> notices() {
        ArgumentCaptor<Object> captor = ArgumentCaptor.forClass(Object.class);
        verify(events, org.mockito.Mockito.atLeast(0)).publishEvent(captor.capture());
        List<NotificationRequestedEvent> sent = captor.getAllValues().stream().map(NotificationRequestedEvent.class::cast).toList();
        java.util.Map<String, String> kinds = java.util.Map.of("업무 보고가 도착했습니다", "RPT_ARRIVED",
                "업무 보고에 의견이 달렸습니다", "RPT_OPINION", "업무 보고의 의견이 바뀌었습니다", "RPT_OPINION",
                "의견이 달린 업무 보고가 삭제되었습니다", "RPT_REMOVED");
        assertThat(sent).allSatisfy(notice -> assertThat(notice.topic().code()).as(notice.title()).isEqualTo(kinds.get(notice.title())));
        return sent;
    }

    @Test
    @DisplayName("쓸 때 정한 사람에게 한 번씩 보내고, 자기 자신과 겹친 사람은 뺀다")
    void sendsOnceToEachChosenPerson() {
        given(reports.save(any(WorkReport.class))).willAnswer(call -> {
            ReflectionTestUtils.setField(call.<Object>getArgument(0), "rptpSn", SN);
            return call.getArgument(0);
        });

        service.createWorkReport(WorkReportDto.builder().rptTtl("주간 보고").receiverIds(List.of("E_lee", "E_writer", "E_kim", "E_lee")).build());

        ArgumentCaptor<List<WorkReportReceiver>> rows = ArgumentCaptor.captor();
        verify(receivers).saveAll(rows.capture());
        assertThat(rows.getValue()).extracting(WorkReportReceiver::getRcvrId).containsExactly("E_lee", "E_kim");
        assertThat(notices()).extracting(NotificationRequestedEvent::receiverEsntlId).containsExactly("E_lee", "E_kim");
        assertThat(notices()).allSatisfy(event -> assertThat(event.linkUrl()).isEqualTo("/reports"));
    }

    @Test
    @DisplayName("고를 수 없는 사람이 있으면 누가 왜 아닌지 가리지 않고 한 문구로 거절한다")
    void refusesUnselectablePeopleWithOneMessage() {
        user("stopped", "D");
        given(users.findByEsntlIdForUpdate("E_ghost")).willReturn(Optional.empty());
        user("outsider", "P");
        given(users.findActiveEsntlIdsHoldingPermissionAmong(eq("WORK_RPT_READ"), anyCollection())).willReturn(List.of("E_kim"));

        List<String> messages = List.of("E_stopped", "E_ghost", "E_outsider").stream().map(id -> org.assertj.core.api.Assertions
                .catchThrowableOfType(BusinessException.class, () -> service.createWorkReport(
                        WorkReportDto.builder().rptTtl("주간 보고").receiverIds(List.of("E_kim", id)).build())).getMessage()).distinct().toList();

        assertThat(messages).hasSize(1).first().asString().doesNotContain("stopped", "outsider");
        verify(reports, never()).save(any());
    }

    @Test
    @DisplayName("받는 사람은 스무 명까지다")
    void limitsReceivers() {
        List<String> many = IntStream.rangeClosed(1, 21).mapToObj(i -> "E_" + i).toList();
        assertRefused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.createWorkReport(WorkReportDto.builder().rptTtl("보고").receiverIds(many).build()));
    }

    @Test
    @DisplayName("보내는 보고의 첨부는 잠근 뒤 다른 업무가 쓰지 않는지 보고, 받는 사람이 없으면 보지 않는다")
    void sentReportOwnsItsAttachment() {
        doThrow(new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE)).when(attachments).assertLockedUnused(11L);
        assertRefused(CommonErrorCode.INVALID_INPUT_VALUE,
                () -> service.createWorkReport(WorkReportDto.builder().rptTtl("보고").atchFileSn(11L).receiverIds(List.of("E_kim")).build()));
        verify(reports, never()).save(any());
        var order = inOrder(attachments);
        order.verify(attachments).lockMastersInOrder(null, 11L);
        order.verify(attachments).assertLockedUnused(11L);

        service.createWorkReport(WorkReportDto.builder().rptTtl("기록").atchFileSn(11L).build());
        verify(reports).save(any());
    }

    @Test
    @DisplayName("받는 사람이 있는 보고는 화면이 본 받는 사람을 함께 보내야 고친다")
    void requiresTheReceiversTheScreenSaw() {
        WorkReport report = saved("writer", null, to("kim"), to("lee"));

        for (List<String> seen : Arrays.asList(null, List.<String>of(), List.of("E_kim"), List.of("E_kim", "E_lee", "E_park"))) {
            assertRefused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.updateWorkReport(edit(seen, null)));
        }
        assertThat(report.getRptTtl()).isEqualTo("주간 보고");

        service.updateWorkReport(edit(List.of("E_lee", "E_kim"), null));
        assertThat(report.getRptTtl()).isEqualTo("고친 보고");
        verify(receivers).forgetReads(eq(SN), eq("writer"), any());

        saved("writer", null, departed(to("kim")));
        assertRefused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.updateWorkReport(edit(null, null)));
        service.updateWorkReport(edit(List.of(), null));
    }

    @Test
    @DisplayName("받는 사람의 행은 보고를 잠근 뒤에 처음 읽는다 — 앞서 읽으면 그 사이 지워진 계정이 받는 사람으로 남아 보인다")
    void readsReceiversOnlyUnderTheLock() {
        WorkReport report = saved("writer", null, to("kim"));
        service.updateWorkReport(edit(List.of("E_kim"), null));

        var order = inOrder(reports, receivers);
        order.verify(receivers).existsByRptpSn(SN);
        order.verify(reports).refreshForUpdate(report);
        order.verify(receivers).findByRptpSnOrderByRcvrSnAsc(SN);
        verify(receivers).findByRptpSnOrderByRcvrSnAsc(SN);
    }

    @Test
    @DisplayName("개인 기록에 받는 사람을 나중에 붙이지 못한다")
    void neverOpensAnOldRecord() {
        saved("writer", null);
        assertRefused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.updateWorkReport(edit(List.of("E_kim"), null)));
    }

    @Test
    @DisplayName("전체 수정 권한이 있어도 남이 보낸 보고는 고치지 못하고, 받은 사람의 계정이 모두 지워져도 같다")
    void onlyTheWriterChangesASentReport() {
        signIn("admin", "WORK_RPT_UPDATE", "WORK_RPT_UPDATE_ALL");
        saved("writer", null, to("kim"));
        assertRefused(CommonErrorCode.ACCESS_DENIED, () -> service.updateWorkReport(edit(List.of("E_kim"), null)));

        saved("writer", null, departed(to("kim")));
        assertRefused(CommonErrorCode.ACCESS_DENIED, () -> service.updateWorkReport(edit(List.of(), null)));

        saved("writer", null);
        service.updateWorkReport(edit(null, null));
    }

    @Test
    @DisplayName("의견이 달리면 작성자도 고치거나 지우지 못한다. 의견을 남긴 사람의 계정이 지워져도 같다")
    void opinionsFreezeTheReport() {
        for (WorkReportReceiver row : List.of(answeredBy("kim"), departed(answeredBy("kim")))) {
            saved("writer", null, row);
            List<String> seen = row.getRcvrId() == null ? List.of() : List.of("E_kim");
            assertRefused(CommonErrorCode.RESOURCE_IN_USE, () -> service.updateWorkReport(edit(seen, null)));
            assertRefused(CommonErrorCode.RESOURCE_IN_USE, () -> service.deleteWorkReport(SN, 3));
        }
        verify(reports, never()).delete(any());
    }

    @Test
    @DisplayName("전체 삭제 권한자는 의견이 달린 보고를 지우고 작성자와 의견을 남긴 사람에게만 알린다")
    void administratorRemovesAnsweredReport() {
        signIn("admin", "WORK_RPT_DELETE", "WORK_RPT_DELETE_ALL");
        WorkReport report = saved("writer", null, answeredBy("kim"), to("lee"));

        service.deleteWorkReport(SN, 3);

        verify(reports).delete(report);
        assertThat(notices()).extracting(NotificationRequestedEvent::receiverEsntlId).containsExactlyInAnyOrder("E_writer", "E_kim");
    }

    @Test
    @DisplayName("의견이 달리기 전에 읽은 버전으로는 전체 삭제 권한자도 지우지 못한다")
    void staleVersionCannotRemoveAFreshOpinion() {
        signIn("admin", "WORK_RPT_DELETE", "WORK_RPT_DELETE_ALL");
        saved("writer", null, answeredBy("kim"));

        assertRefused(CommonErrorCode.CONCURRENT_MODIFICATION, () -> service.deleteWorkReport(SN, 2));
        verify(reports, never()).delete(any());
    }

    @Test
    @DisplayName("받는 사람의 이름과 의견이 있는지는 작성자에게만 보이고 전체 조회 권한자에게는 수만 보인다")
    void onlyTheWriterSeesNames() {
        saved("writer", null, answeredBy("kim"), departed(to("lee")));
        User kim = users.findByEsntlIdForUpdate("E_kim").orElseThrow();
        given(users.findByEsntlIdIn(anyList())).willReturn(List.of(kim));
        given(users.findByUserIdIn(any())).willReturn(List.of());

        WorkReportDto mine = service.getWorkReport(SN);
        assertThat(mine.getReceivers()).singleElement().satisfies(receiver -> assertThat(receiver.userNm()).isEqualTo("kim"));
        assertThat(mine.getReceiverCount()).isEqualTo(1);
        assertThat(mine.getAnswered()).isTrue();
        assertThat(mine.getEditable()).isFalse();

        signIn("admin", "WORK_RPT_READ", "WORK_RPT_READ_ALL", "WORK_RPT_UPDATE", "WORK_RPT_UPDATE_ALL");
        WorkReportDto seen = service.getWorkReport(SN);
        assertThat(seen.getReceivers()).isNull();
        assertThat(seen.getAnswered()).isNull();
        assertThat(seen.getReceiverCount()).isEqualTo(1);
        assertThat(seen.getEditable()).isFalse();
    }
}
