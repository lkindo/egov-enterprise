package nuri.business.service.memoreport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import nuri.business.domain.memoreport.MemoReport;
import nuri.business.domain.memoreport.MemoReportParties;
import nuri.business.domain.memoreport.MemoReportRepository;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.service.memoreport.dto.MemoReportDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.report.ReportBoxDetail;
import nuri.foundation.core.report.ReportBoxQuery;
import nuri.foundation.core.user.UserDisplayNameLookup;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

@DisplayName("보고함의 메모 보고")
class MemoReportBoxSourceTest {

    private static final Long SN = 9L;
    private static final String TOKEN = "a".repeat(64);
    private static final LocalDateTime READ_AT = LocalDateTime.of(2026, 12, 24, 10, 0);

    private final MemoReportRepository reports = mock(MemoReportRepository.class);
    private final MemoReportService service = mock(MemoReportService.class);
    private final UserDisplayNameLookup names = mock(UserDisplayNameLookup.class);
    private final MemoReportBoxSource source = new MemoReportBoxSource(reports, service, names);

    @BeforeEach
    void setUp() {
        given(reports.findParties(SN)).willReturn(Optional.of(new MemoReportParties("E_writer", "E_boss")));
        given(service.getMemoReport(SN)).willReturn(memo(true));
        given(names.findDisplayNames(any())).willReturn(Map.of("E_writer", "김작성", "E_boss", "박팀장"));
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static MemoReportDto memo(boolean instructable) {
        return MemoReportDto.builder().memoRptSn(SN).rptTtl("현황 보고").rptCn("내용").memoRptYmd("20261224").wrterNm("김작성")
                .rptrNm("박팀장").rptrInqDt(READ_AT).atchFileSn(3L).instructable(instructable)
                .instructionReadToken(instructable ? TOKEN : null).build();
    }

    private static void signIn(String loginId, String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId(loginId).esntlId("E_" + loginId).userNm(loginId)
                .password("test").permissions(List.of(permissions)).enabled(true).lockAt("N")
                .authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @Test
    @DisplayName("받은 사람은 메모 보고의 상세가 판정한 대로 지시를 남길 수 있고 그 확인값을 받는다")
    void recipientOpens() {
        signIn("boss", "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT");
        assertThat(source.open(SN).orElseThrow()).satisfies(readOnly -> {
            assertThat(readOnly.answerable()).isFalse();
            assertThat(readOnly.readToken()).isNull();
        });
        signIn("boss", "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT", "WORK_RPT_UPDATE");

        ReportBoxDetail detail = source.open(SN).orElseThrow();

        assertThat(detail.mine()).isFalse();
        assertThat(detail.answerable()).isTrue();
        assertThat(detail.readToken()).isEqualTo(TOKEN);
        assertThat(detail.atchFileSn()).isEqualTo(3L);
        assertThat(detail.receivers()).singleElement().satisfies(me -> {
            assertThat(me.me()).isTrue();
            assertThat(me.readAt()).isEqualTo(READ_AT);
        });

        given(service.getMemoReport(SN)).willReturn(memo(false));
        assertThat(source.open(SN).orElseThrow()).satisfies(closed -> {
            assertThat(closed.answerable()).isFalse();
            assertThat(closed.readToken()).isNull();
        });
    }

    @Test
    @DisplayName("작성자에게는 받은 사람의 열람과 지시를 보이고, 지시를 남길 수 있다고 하지 않는다")
    void authorOpens() {
        signIn("writer", "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT");

        ReportBoxDetail detail = source.open(SN).orElseThrow();

        assertThat(detail.mine()).isTrue();
        assertThat(detail.answerable()).isFalse();
        assertThat(detail.readToken()).isNull();
        assertThat(detail.receivers()).singleElement().satisfies(receiver -> assertThat(receiver.me()).isFalse());
    }

    @Test
    @DisplayName("전체 조회 권한이 있어도 당사자가 아니면 메모 보고의 상세를 부르지 않는다")
    void outsiderIsRefused() {
        signIn("auditor", "MEMO_RPT_READ", "MEMO_RPT_READ_ALL", "MEMO_RPT_INSTRUCT");

        assertThat(source.open(SN)).isEmpty();
        assertThat(source.leaveOpinion(SN, "지시", TOKEN)).isFalse();
        verify(service, never()).getMemoReport(anyLong());
        verify(service, never()).updateDrctMatter(any(), any(), any());
    }

    @Test
    @DisplayName("지시는 받은 사람만 남기고, 메모 보고의 지시 권한을 여기서 먼저 본다")
    void instructionNeedsItsOwnPermission() {
        signIn("boss", "MEMO_RPT_READ", "WORK_RPT_UPDATE");
        assertThatThrownBy(() -> source.leaveOpinion(SN, "지시", TOKEN)).isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.ACCESS_DENIED);

        signIn("writer", "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT");
        assertThat(source.leaveOpinion(SN, "지시", TOKEN)).isFalse();
        verify(service, never()).updateDrctMatter(any(), any(), any());

        signIn("boss", "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT");
        assertThat(source.leaveOpinion(SN, "지시", TOKEN)).isTrue();
        verify(service).updateDrctMatter(SN, "지시", TOKEN);
    }

    @Test
    @DisplayName("메모 보고를 조회할 권한이 없으면 보고함이 이 원천을 부르지 않게 한다")
    void readableFollowsMemoPermission() {
        signIn("boss", "WORK_RPT_READ");
        assertThat(source.readable()).isFalse();
        signIn("boss", "MEMO_RPT_READ");
        assertThat(source.readable()).isTrue();
    }

    @Test
    @DisplayName("받은 목록은 보낸 사람을, 보낸 목록은 받는 사람을 보이고 상세를 열지 않는다")
    void describesTheOtherSide() {
        signIn("boss", "MEMO_RPT_READ");
        MemoReport unread = MemoReport.builder().memoRptSn(SN).rptTtl("현황 보고").memoRptYmd("20261224").userId("E_writer").rptrId("E_boss").build();
        given(reports.findAllById(Set.of(SN))).willReturn(List.of(unread));

        assertThat(source.describe(new ReportBoxQuery(true, false, null), Set.of(SN))).singleElement().satisfies(item -> {
            assertThat(item.personNm()).isEqualTo("김작성");
            assertThat(item.read()).isFalse();
            assertThat(item.answered()).isFalse();
        });

        unread.updateInqireDt(READ_AT);
        unread.updateDrctMatter("진행하세요", READ_AT);
        assertThat(source.describe(new ReportBoxQuery(false, false, null), Set.of(SN))).singleElement().satisfies(item -> {
            assertThat(item.personNm()).isEqualTo("박팀장");
            assertThat(item.read()).isTrue();
            assertThat(item.answered()).isTrue();
        });
        verify(service, never()).getMemoReport(anyLong());
    }

    @Test
    @DisplayName("지시 여부 필터를 센티널 값으로 저장소에 전달한다")
    void forwardsAnsweredSentinelToRepository() {
        signIn("boss", "MEMO_RPT_READ");
        source.count(new ReportBoxQuery(true, true, true, "%%"));
        source.newest(new ReportBoxQuery(false, false, false, "%%"), 5);
        verify(reports).countReceived("E_boss", true, "Y", "%%");
        verify(reports).findSentKeys(eq("E_boss"), eq("N"), eq("%%"), any());
    }
}
