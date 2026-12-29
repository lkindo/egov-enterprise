package nuri.business.service.report;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import nuri.business.domain.report.WorkReport;
import nuri.business.domain.report.WorkReportReceiver;
import nuri.business.domain.report.WorkReportReceiverRepository;
import nuri.business.domain.report.WorkReportRepository;
import nuri.business.domain.report.WorkReportTally;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.FileService;
import nuri.business.service.file.dto.FileReadSnapshot;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.report.ReportBoxDetail;
import nuri.foundation.core.report.ReportBoxQuery;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.orm.ObjectRetrievalFailureException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

@DisplayName("보고함의 업무 보고")
class WorkReportBoxSourceTest {

    private static final Long SN = 7L;

    private final WorkReportRepository reports = mock(WorkReportRepository.class);
    private final WorkReportReceiverRepository receivers = mock(WorkReportReceiverRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final AttachmentAssignmentPolicy attachments = mock(AttachmentAssignmentPolicy.class);
    private final FileService files = mock(FileService.class);
    private final ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
    private final WorkReportBoxSource source = new WorkReportBoxSource(reports, receivers, users, attachments, files, events);

    private WorkReport report;
    private WorkReportReceiver kim;
    private WorkReportReceiver lee;

    @BeforeEach
    void setUp() {
        report = WorkReport.builder().rptTtl("주간 보고").rptCn("내용").rptYmd("20261224").userId("writer").build();
        ReflectionTestUtils.setField(report, "rptpSn", SN);
        ReflectionTestUtils.setField(report, "frstRgtrId", "writer");
        kim = receiver(1L, "kim");
        lee = receiver(2L, "lee");
        given(reports.findById(SN)).willReturn(Optional.of(report));
        given(receivers.findByRptpSnOrderByRcvrSnAsc(SN)).willReturn(List.of(kim, lee));
        given(receivers.existsByRptpSn(SN)).willReturn(true);
        List<User> people = Arrays.stream(new String[] {"writer", "kim", "lee"}).map(WorkReportBoxSourceTest::user).toList();
        given(users.findByEsntlIdIn(anyCollection())).willAnswer(call -> people.stream()
                .filter(user -> call.<Collection<String>>getArgument(0).contains(user.getEsntlId())).toList());
        given(users.findByUserIdIn(anyCollection())).willReturn(List.of(people.getFirst()));
        given(users.findEsntlIdByUserId("writer")).willReturn(Optional.of("E_writer"));
        given(users.findByEsntlIdForUpdate("E_writer")).willReturn(Optional.of(people.getFirst()));
        given(users.findActiveEsntlIdsHoldingPermissionAmong(any(), anyCollection()))
                .willAnswer(call -> List.copyOf(call.<Collection<String>>getArgument(1)));
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static User user(String loginId) {
        User user = mock(User.class);
        given(user.getUserId()).willReturn(loginId);
        given(user.getEsntlId()).willReturn("E_" + loginId);
        given(user.getUserNm()).willReturn(loginId + "님");
        given(user.getUserSttsCd()).willReturn("P");
        return user;
    }

    private WorkReportReceiver receiver(Long sn, String loginId) {
        WorkReportReceiver receiver = WorkReportReceiver.of(SN, "E_" + loginId);
        ReflectionTestUtils.setField(receiver, "rcvrSn", sn);
        given(receivers.findByRptpSnAndRcvrId(SN, "E_" + loginId)).willReturn(Optional.of(receiver));
        given(receivers.existsByRptpSnAndRcvrId(SN, "E_" + loginId)).willReturn(true);
        given(receivers.lockMine(SN, "E_" + loginId)).willReturn(Optional.of(receiver));
        return receiver;
    }

    private static void signIn(String loginId, String... more) {
        Set<String> permissions = new java.util.LinkedHashSet<>(List.of("WORK_RPT_READ", "WORK_RPT_UPDATE", "FILE_READ"));
        permissions.addAll(List.of(more));
        signInWith(loginId, permissions.toArray(String[]::new));
    }

    private static void signInWith(String loginId, String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId(loginId).esntlId("E_" + loginId).userNm(loginId)
                .password("test").permissions(List.of(permissions)).enabled(true).lockAt("N")
                .authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private void attach(long bundle, String fileName) {
        ReflectionTestUtils.setField(report, "atchFileSn", bundle);
        given(files.getReadSnapshot(bundle)).willReturn(new FileReadSnapshot(List.of(new FileReadSnapshot.Entry(
                new UUID(0, 1), bundle, 1, "stored", "/files", fileName, "pdf", 10L, null, null))));
    }

    @Test
    @DisplayName("받은 사람은 자기 것과 받는 사람 수만 보고, 처음 열 때 보고를 잠근 상태에서 읽은 때를 적는다")
    void receiverSeesOnlyThemselves() {
        lee.answer("다른 사람의 의견", ServiceTime.now());
        given(receivers.recordFirstRead(eq(1L), any())).willReturn(1);
        signIn("kim", "WORK_RPT_READ_ALL");

        ReportBoxDetail detail = source.open(SN).orElseThrow();

        assertThat(detail.mine()).isFalse();
        assertThat(detail.receiverCount()).isEqualTo(2);
        assertThat(detail.receivers()).singleElement().satisfies(me -> {
            assertThat(me.me()).isTrue();
            assertThat(me.readAt()).isNotNull();
        });
        assertThat(detail.toString()).doesNotContain("다른 사람의 의견", "lee");
        assertThat(detail.answerable()).isTrue();
        var order = inOrder(reports, receivers);
        order.verify(reports).refreshForUpdate(report);
        order.verify(receivers).recordFirstRead(eq(1L), eq(detail.receivers().getFirst().readAt()));
    }

    @Test
    @DisplayName("다른 요청이 먼저 열람을 기록해 갱신 건수가 0이면 DB에 저장된 최초 열람 시각을 다시 읽어 반환한다")
    void receiverSeesExistingDbReadAtWhenConcurrentOpenWonRace() {
        java.time.LocalDateTime existingReadAt = ServiceTime.now().minusMinutes(1);
        WorkReportReceiver alreadyRead = WorkReportReceiver.of(SN, "E_kim");
        ReflectionTestUtils.setField(alreadyRead, "rcvrSn", 1L);
        ReflectionTestUtils.setField(alreadyRead, "inqDt", existingReadAt);
        given(receivers.findByRptpSnAndRcvrId(SN, "E_kim")).willReturn(Optional.of(kim)).willReturn(Optional.of(alreadyRead));
        given(receivers.recordFirstRead(eq(1L), any())).willReturn(0);
        signIn("kim");

        ReportBoxDetail detail = source.open(SN).orElseThrow();

        assertThat(detail.receivers()).singleElement()
                .satisfies(me -> assertThat(me.readAt()).isEqualTo(existingReadAt));
    }

    @Test
    @DisplayName("작성자는 모두를 보고, 여는 것으로 읽음이 되지 않으며, 본문과 의견은 보고를 잠근 한 시점의 것이다")
    void writerSeesEveryone() {
        kim.answer("확인", ServiceTime.now());
        ReflectionTestUtils.setField(lee, "rcvrId", null);
        lee.answer("떠난 사람의 의견", ServiceTime.now());
        signIn("writer");

        ReportBoxDetail detail = source.open(SN).orElseThrow();

        assertThat(detail.mine()).isTrue();
        assertThat(detail.answerable()).isFalse();
        assertThat(detail.receiverCount()).isOne();
        assertThat(detail.receivers()).extracting(ReportBoxDetail.Receiver::userNm).containsExactly("kim님", null);
        verify(receivers, never()).recordFirstRead(any(), any());
        var order = inOrder(reports, receivers);
        order.verify(reports).refreshForUpdate(report);
        order.verify(receivers).findByRptpSnOrderByRcvrSnAsc(SN);
    }

    @Test
    @DisplayName("보낸 목록은 지금의 받는 사람이 모두 읽었을 때만 읽음이다. 받는 사람이 남지 않았으면 읽음이 아니다")
    void sentListIsReadOnlyWhenSomeoneRead() {
        signIn("writer");
        given(reports.findAllById(List.of(SN))).willReturn(List.of(report));
        ReportBoxQuery sent = new ReportBoxQuery(false, false, null);
        for (var expected : Map.of(new WorkReportTally(SN, 2, 0, 2), true, new WorkReportTally(SN, 2, 0, 1), false, new WorkReportTally(SN, 0, 0, 0), false).entrySet()) {
            given(reports.tally(List.of(SN))).willReturn(List.of(expected.getKey()));
            assertThat(source.describe(sent, List.of(SN))).singleElement().satisfies(item -> assertThat(item.read()).isEqualTo(expected.getValue()));
        }
    }

    @Test
    @DisplayName("전체 조회 권한이 있어도 당사자가 아니면 열지도 의견을 남기지도 못하고, 받는 사람 없는 내 기록도 보고함에는 없다")
    void onlyPartiesCanOpen() {
        signIn("park", "WORK_RPT_READ_ALL", "WORK_RPT_UPDATE_ALL");
        assertThat(source.open(SN)).isEmpty();
        assertThat(source.leaveOpinion(SN, "의견", "token")).isFalse();
        assertThat(source.open(99L)).isEmpty();

        given(receivers.existsByRptpSn(SN)).willReturn(false);
        signIn("writer");
        assertThat(source.open(SN)).isEmpty();
    }

    @Test
    @DisplayName("여는 동안 지워진 보고는 없는 보고다")
    void reportRemovedWhileOpening() {
        doThrow(new ObjectRetrievalFailureException(WorkReport.class, SN)).when(reports).refreshForUpdate(report);
        signIn("kim");
        assertThat(source.open(SN)).isEmpty();
        assertThat(source.leaveOpinion(SN, "의견", "token")).isFalse();
    }

    @Test
    @DisplayName("읽은 내용 그대로면 의견을 적고 보고의 버전을 올리며 작성자에게 알린다")
    void savesOpinionAndAdvancesTheVersion() {
        attach(11L, "계획서.pdf");
        signIn("kim");
        ReportBoxDetail opened = source.open(SN).orElseThrow();
        String token = opened.readToken();
        assertThat(opened.attachments()).as("확인값을 만든 첨부 목록을 함께 준다")
                .containsExactly(new ReportBoxDetail.Attachment(1, "계획서.pdf", 10L));

        assertThat(source.leaveOpinion(SN, "확인했습니다.", token)).isTrue();

        assertThat(kim.getOpnnCn()).isEqualTo("확인했습니다.");
        var order = inOrder(attachments, users, reports, receivers);
        order.verify(attachments).lockMastersInOrder(11L);
        order.verify(users).findByEsntlIdForUpdate("E_writer");
        order.verify(reports).refreshForUpdate(report);
        order.verify(receivers).lockMine(SN, "E_kim");
        order.verify(reports).advanceVersion(report);
        verify(events).publishEvent(any(NotificationRequestedEvent.class));
    }

    @Test
    @DisplayName("같은 의견을 다시 저장하면 버전을 올리거나 알리지 않는다")
    void sameOpinionIsNotAChange() {
        kim.answer("확인", ServiceTime.now());
        signIn("kim");
        String token = source.open(SN).orElseThrow().readToken();

        assertThat(source.leaveOpinion(SN, "확인", token)).isTrue();
        verify(reports, never()).advanceVersion(any());
        verify(events, never()).publishEvent(any(Object.class));
    }

    @Test
    @DisplayName("읽은 뒤 본문이나 첨부가 바뀌었으면 저장하지 않는다")
    void refusesOpinionOnChangedContent() {
        signIn("kim");
        String token = source.open(SN).orElseThrow().readToken();
        doAnswer(call -> {
            ReflectionTestUtils.setField(report, "rptCn", "고친 내용");
            return null;
        }).when(reports).refreshForUpdate(report);

        assertThatThrownBy(() -> source.leaveOpinion(SN, "확인", token))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.CONCURRENT_MODIFICATION));
        assertThat(kim.answered()).isFalse();
        verify(reports, never()).advanceVersion(any());
    }

    @Test
    @DisplayName("첨부를 볼 권한이 없으면 의견을 받지 않고, 수정 권한이 없으면 저장을 거절한다")
    void opinionNeedsAttachmentAndUpdatePermission() {
        attach(11L, "계획서.pdf");
        signInWith("kim", "WORK_RPT_READ", "WORK_RPT_UPDATE");
        ReportBoxDetail detail = source.open(SN).orElseThrow();
        assertThat(detail.answerable()).isFalse();
        assertThat(detail.readToken()).isNull();
        assertThat(detail.attachments()).as("볼 수 없는 첨부를 없는 첨부로 말하지 않는다").isNull();
        assertThatThrownBy(() -> source.leaveOpinion(SN, "확인", "a".repeat(64))).isInstanceOf(BusinessException.class);

        signInWith("kim", "WORK_RPT_READ", "FILE_READ");
        assertThatThrownBy(() -> source.leaveOpinion(SN, "확인", "a".repeat(64)))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED));
        assertThat(kim.answered()).isFalse();
    }

    @Test
    @DisplayName("의견 여부 필터를 센티널 값으로 저장소에 전달한다")
    void forwardsAnsweredSentinelToRepository() {
        signIn("kim");
        source.count(new ReportBoxQuery(true, false, true, "%%"));
        source.newest(new ReportBoxQuery(true, false, false, "%%"), 5);
        verify(reports).countReceived("E_kim", false, "Y", "%%");
        verify(reports).findReceivedKeys(eq("E_kim"), eq(false), eq("N"), eq("%%"), any());

        signIn("writer");
        source.count(new ReportBoxQuery(false, false, null, "%%"));
        verify(reports).countSent("writer", "ALL", "%%");
    }
}
