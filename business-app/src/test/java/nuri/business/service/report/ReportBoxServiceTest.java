package nuri.business.service.report;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.stream.LongStream;
import nuri.foundation.security.service.CustomUserDetails;
import nuri.business.security.authorization.PermissionCodes;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.report.ReportBoxDetail;
import nuri.foundation.core.report.ReportBoxItem;
import nuri.foundation.core.report.ReportBoxKey;
import nuri.foundation.core.report.ReportBoxKind;
import nuri.foundation.core.report.ReportBoxQuery;
import nuri.foundation.core.report.ReportBoxSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

@DisplayName("보고함")
class ReportBoxServiceTest {

    private static final LocalDateTime AT = LocalDateTime.of(2026, 12, 24, 9, 0);

    @BeforeEach
    void enterTheBox() {
        signIn("WORK_RPT_READ", "WORK_RPT_UPDATE");
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static void signIn(String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId("kim").esntlId("E_kim").userNm("kim").password("test")
                .permissions(List.of(permissions)).enabled(true).lockAt("N").authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    /** 기능 하나가 가진 보고를 흉내 낸다. 순서는 계약대로 새 것부터 내준다. */
    private static final class Source implements ReportBoxSource {
        private final ReportBoxKind kind;
        private final List<ReportBoxKey> keys;
        private boolean readable = true;
        private boolean answers;
        private ReportBoxDetail opened;
        private long inflatedCount;
        private final List<Integer> limits = new ArrayList<>();
        private final List<ReportBoxQuery> queries = new ArrayList<>();
        private final List<Long> gone = new ArrayList<>();

        Source(ReportBoxKind kind, ReportBoxKey... keys) {
            this.kind = kind;
            this.keys = java.util.Arrays.stream(keys).sorted(ReportBoxKey.NEWEST_FIRST).toList();
        }

        @Override public ReportBoxKind kind() { return kind; }
        @Override public boolean readable() { return readable; }
        @Override public long count(ReportBoxQuery query) { queries.add(query); return keys.size() + inflatedCount; }
        @Override public List<ReportBoxKey> newest(ReportBoxQuery query, int limit) { limits.add(limit); return keys.stream().limit(limit).toList(); }
        @Override public List<ReportBoxItem> describe(ReportBoxQuery query, Collection<Long> sns) {
            return sns.stream().filter(sn -> !gone.contains(sn)).sorted()
                    .map(sn -> new ReportBoxItem(kind, sn, kind + "-" + sn, null, AT, "사람", 1, false, false)).toList();
        }
        @Override public Optional<ReportBoxDetail> open(Long sn) { return Optional.ofNullable(opened); }
        @Override public boolean leaveOpinion(Long sn, String opinion, String token) { return answers; }
    }

    private static ReportBoxKey work(long sn, Integer minute) {
        return new ReportBoxKey(ReportBoxKind.WORK, sn, minute == null ? null : AT.plusMinutes(minute));
    }

    private static ReportBoxKey memo(long sn, Integer minute) {
        return new ReportBoxKey(ReportBoxKind.MEMO, sn, minute == null ? null : AT.plusMinutes(minute));
    }

    private static List<String> titles(Page<ReportBoxItem> page) {
        return page.getContent().stream().map(ReportBoxItem::title).toList();
    }

    @Test
    @DisplayName("두 기능의 보고를 등록한 순서로 합치고, 번호가 같아도 섞이지 않으며, 쪽을 넘겨도 빠지거나 겹치지 않는다")
    void mergesPagesInOneOrder() {
        Source works = new Source(ReportBoxKind.WORK, work(7, 5), work(3, 2), work(2, null));
        Source memos = new Source(ReportBoxKind.MEMO, memo(7, 5), memo(6, 3), memo(1, null));
        ReportBoxService service = new ReportBoxService(List.of(memos, works));

        List<String> all = new ArrayList<>();
        for (int page = 0; page < 3; page++) {
            Page<ReportBoxItem> result = service.getReports(true, false, null, PageRequest.of(page, 2));
            assertThat(result.getTotalElements()).isEqualTo(6);
            all.addAll(titles(result));
        }

        assertThat(all).containsExactly("WORK-7", "MEMO-7", "MEMO-6", "WORK-3", "WORK-2", "MEMO-1");
        assertThat(works.limits).as("앞에서부터 그 쪽의 끝까지만 받는다").containsExactly(2, 4, 6);
    }

    @Test
    @DisplayName("있는 것보다 뒤의 쪽은 번호를 읽지 않고 빈 목록과 전체 건수를 준다")
    void pagesPastTheEndAreEmpty() {
        Source works = new Source(ReportBoxKind.WORK, work(1, 1));
        Page<ReportBoxItem> page = new ReportBoxService(List.of(works)).getReports(true, false, null, PageRequest.of(Integer.MAX_VALUE / 100, 100));

        assertThat(page.getContent()).isEmpty();
        assertThat(page.getTotalElements()).isOne();
        assertThat(works.limits).isEmpty();
    }

    @Test
    @DisplayName("앞에서부터 1만 건을 넘는 쪽은 번호를 읽기 전에 거절한다")
    void refusesTooDeepPages() {
        Source works = new Source(ReportBoxKind.WORK, LongStream.rangeClosed(1, 3).mapToObj(sn -> work(sn, 1)).toArray(ReportBoxKey[]::new));
        works.inflatedCount = 50_000;
        ReportBoxService service = new ReportBoxService(List.of(works));

        assertThat(service.getReports(true, false, null, PageRequest.of(99, 100)).getTotalElements()).isEqualTo(50_003);
        works.limits.clear();
        assertThatThrownBy(() -> service.getReports(true, false, null, PageRequest.of(100, 100)))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE));
        assertThat(works.limits).isEmpty();
    }

    @Test
    @DisplayName("조회 권한이 없는 기능의 보고는 세지도 읽지도 열지도 않는다")
    void skipsUnreadableSources() {
        Source works = new Source(ReportBoxKind.WORK, work(1, 1));
        Source memos = new Source(ReportBoxKind.MEMO, memo(1, 2));
        memos.readable = false;
        ReportBoxService service = new ReportBoxService(List.of(works, memos));

        assertThat(titles(service.getReports(true, false, null, PageRequest.of(0, 10)))).containsExactly("WORK-1");
        assertThat(memos.queries).isEmpty();
        assertNotFound(() -> service.openReport(ReportBoxKind.MEMO, 1L));
        assertNotFound(() -> service.leaveOpinion(ReportBoxKind.MEMO, 1L, "의견", "token"));
    }

    @Test
    @DisplayName("메모 보고의 지시라도 업무 보고의 조회와 수정 권한이 모두 있어야 보고함에서 남긴다")
    void opinionNeedsBothBoxPermissions() {
        Source memos = new Source(ReportBoxKind.MEMO, memo(1, 1));
        memos.answers = true;
        ReportBoxService service = new ReportBoxService(List.of(memos));

        for (String only : List.of("WORK_RPT_READ", "WORK_RPT_UPDATE")) {
            signIn(only, "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT");
            assertThatThrownBy(() -> service.leaveOpinion(ReportBoxKind.MEMO, 1L, "지시", "token"))
                    .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED));
        }
        signIn("WORK_RPT_READ", "WORK_RPT_UPDATE");
        service.leaveOpinion(ReportBoxKind.MEMO, 1L, "지시", "token");
    }

    @Test
    @DisplayName("보고함의 의견 권한이 없으면 어느 종류를 열어도 의견을 남길 수 없다고 하고 확인값을 주지 않는다")
    void readOnlyVisitorsGetNoReadToken() {
        for (ReportBoxKind kind : ReportBoxKind.values()) {
            Source source = new Source(kind);
            source.opened = new ReportBoxDetail(kind, 1L, "제목", "20261224", "내용", AT, "김작성", false, 1,
                    List.of(new ReportBoxDetail.Receiver("박팀장", true, AT, null, null)), 3L,
                    List.of(new ReportBoxDetail.Attachment(0, "첨부.pdf", 10L)), true, "token");
            ReportBoxService service = new ReportBoxService(List.of(source));

            signIn("WORK_RPT_READ", "WORK_RPT_UPDATE");
            assertThat(service.openReport(kind, 1L)).isEqualTo(source.opened);

            signIn("WORK_RPT_READ", "MEMO_RPT_READ", "MEMO_RPT_INSTRUCT");
            assertThat(service.openReport(kind, 1L)).satisfies(detail -> {
                assertThat(detail.answerable()).isFalse();
                assertThat(detail.readToken()).isNull();
            }).usingRecursiveComparison().ignoringFields("answerable", "readToken").isEqualTo(source.opened);
        }
    }

    @Test
    @DisplayName("메모 보고 기능을 뺀 구성과 볼 수 없는 보고는 없는 보고와 같은 404 다")
    void missingFeatureAndForeignReportLookTheSame() {
        ReportBoxService service = new ReportBoxService(List.of(new Source(ReportBoxKind.WORK)));

        assertNotFound(() -> service.openReport(ReportBoxKind.MEMO, 1L));
        assertNotFound(() -> service.openReport(ReportBoxKind.WORK, 1L));
        assertNotFound(() -> service.leaveOpinion(ReportBoxKind.WORK, 1L, "의견", "token"));
    }

    @Test
    @DisplayName("검색어의 와일드카드를 글자로 다루고, 읽지 않은 것만 보기는 받은 보고에만 건다")
    void buildsTheQuery() {
        Source works = new Source(ReportBoxKind.WORK);
        ReportBoxService service = new ReportBoxService(List.of(works));

        service.getReports(true, true, " 100%_A! ", PageRequest.of(0, 10));
        service.getReports(false, true, "  ", PageRequest.of(0, 10));

        assertThat(works.queries).containsExactly(new ReportBoxQuery(true, true, null, "%100!%!_a!!%"), new ReportBoxQuery(false, false, null, "%%"));
    }

    @Test
    @DisplayName("종류와 의견·지시 여부 필터를 원천 선택과 조회 조건에 반영한다")
    void filtersByKindAndAnswered() {
        Source works = new Source(ReportBoxKind.WORK, work(1, 1));
        Source memos = new Source(ReportBoxKind.MEMO, memo(2, 2));
        ReportBoxService service = new ReportBoxService(List.of(works, memos));

        assertThat(titles(service.getReports(true, false, ReportBoxKind.WORK, true, null, PageRequest.of(0, 10))))
                .containsExactly("WORK-1");
        assertThat(works.queries).containsExactly(new ReportBoxQuery(true, false, true, "%%"));
        assertThat(memos.queries).isEmpty();

        memos.readable = false;
        assertThat(service.getReports(true, false, ReportBoxKind.MEMO, false, null, PageRequest.of(0, 10)).getTotalElements()).isZero();
        assertThat(memos.queries).isEmpty();
    }

    @Test
    @DisplayName("번호를 받은 뒤 지워진 보고는 빠진다")
    void dropsReportsRemovedInBetween() {
        Source works = new Source(ReportBoxKind.WORK, work(1, 1), work(2, 2));
        works.gone.add(2L);

        assertThat(titles(new ReportBoxService(List.of(works)).getReports(true, false, null, PageRequest.of(0, 10)))).containsExactly("WORK-1");
    }

    private static void assertNotFound(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOfSatisfying(BusinessException.class, e -> {
            assertThat(e.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);
            assertThat(e).hasMessage("없거나 볼 수 없는 보고입니다.");
        });
    }
}
