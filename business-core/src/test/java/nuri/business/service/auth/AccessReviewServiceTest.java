package nuri.business.service.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.IntStream;
import nuri.business.domain.auth.AccessReview;
import nuri.business.domain.auth.AccessReviewDecision;
import nuri.business.domain.auth.AccessReviewRepository;
import nuri.business.domain.auth.AccessReviewStatus;
import nuri.business.domain.auth.AccessReviewTarget;
import nuri.business.domain.auth.AccessReviewTargetRepository;
import nuri.business.domain.auth.AccessReviewTargetRepository.DecisionCount;
import nuri.business.domain.auth.AccessReviewType;
import nuri.business.domain.auth.AuthorizationTerm;
import nuri.business.service.auth.AuthorizationAdministrationService.ReviewedAssignment;
import nuri.business.service.auth.dto.AccessReviewDto.*;
import nuri.business.service.auth.dto.AuthorizationDto.DepartmentChoice;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.PostgresqlSqlDialect;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import org.mockito.invocation.InvocationOnMock;
import org.mockito.stubbing.Answer;
import org.springframework.beans.BeanUtils;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementCreator;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

/** 판정 규칙과 사본에 담는 값. 실제 SQL·잠금·되돌림은 api-server 의 PostgreSQL 통합 시험이 본다. */
@DisplayName("권한·개인정보 조회 정기 점검")
class AccessReviewServiceTest {

    private static final long REVIEW = 7L;
    private static final int VERSION = 3;
    private static final String[] MANAGER = {"ACS_CHCK_READ", "ACS_CHCK_UPDATE", "AUTHRT_READ", "PRIVACY_READ", "PRIVACY_EXPORT"};
    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;

    private final AccessReviewRepository reviews = mock(AccessReviewRepository.class);
    private final AccessReviewTargetRepository targets = mock(AccessReviewTargetRepository.class);
    private final AuthorizationAdministrationService administration = mock(AuthorizationAdministrationService.class);
    private final SensitiveAuditPort audit = mock(SensitiveAuditPort.class);
    private final Database db = new Database();
    private AccessReviewService service;

    @BeforeEach
    void setUp() {
        service = service(24);
        signIn(List.of(), MANAGER);
        when(reviews.saveAndFlush(any())).thenAnswer(call -> {
            AccessReview saved = call.getArgument(0);
            if (saved.getAcsChckSn() == null) identify(saved);
            return saved;
        });
    }

    @AfterEach
    void signOut() {
        SecurityContextHolder.clearContext();
    }

    private AccessReviewService service(int privacyLogMonths) {
        return new AccessReviewService(reviews, targets, administration, audit, mock(JdbcTemplate.class, db), new PostgresqlSqlDialect(), privacyLogMonths);
    }

    private static void signIn(List<String> groups, String... permissions) {
        signInAs("점검자", groups, permissions);
    }

    private static void signInAs(String name, List<String> groups, String... permissions) {
        var principal = CustomUserDetails.builder().userId("reviewer").esntlId("R_1").userNm(name).groups(groups).permissions(List.of(permissions))
                .enabled(true).lockAt("N").build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static AccessReview identify(AccessReview review) {
        ReflectionTestUtils.setField(review, "acsChckSn", REVIEW);
        ReflectionTestUtils.setField(review, "version", VERSION);
        return review;
    }

    private AccessReview existing(AccessReviewType type) {
        AccessReview review = identify(AccessReview.start(type, "연말 점검", "범위", "20261101", "20261130", "시작한 사람(starter)", LocalDateTime.of(2026, 12, 1, 9, 0)));
        ReflectionTestUtils.setField(review, "frstRgtrId", "starter");
        review.copied(2);
        when(reviews.findById(REVIEW)).thenReturn(Optional.of(review));
        when(reviews.findByIdForUpdate(REVIEW)).thenReturn(Optional.of(review));
        return review;
    }

    private static AccessReviewTarget row(long id, String esntlId, String login, String group, Long history) {
        AccessReviewTarget row = BeanUtils.instantiateClass(AccessReviewTarget.class);
        Map<String, Object> values = new HashMap<>(Map.of("acsChckTrgtSn", id, "acsChckSn", REVIEW, "userId", login, "userNm", "이름 " + login, "onslfYn", "N", "chgYn", "N"));
        values.put("scrtyDcsnTrgtId", esntlId);
        values.put("authrtCd", group);
        values.put("authrtChgHstrySn", history);
        values.forEach((field, value) -> ReflectionTestUtils.setField(row, field, value));
        return row;
    }

    private void selecting(AccessReviewTarget... rows) {
        when(targets.findSelected(eq(REVIEW), anyCollection())).thenReturn(List.of(rows));
        when(targets.findAllByAcsChckSnOrderByAcsChckTrgtSn(REVIEW)).thenReturn(List.of(rows));
    }

    private static BusinessException refused(CommonErrorCode code, Runnable action) {
        BusinessException refused = catchThrowableOfType(BusinessException.class, action::run);
        assertThat(refused).isNotNull();
        assertThat(refused.getErrorCode()).isEqualTo(code);
        return refused;
    }

    private static DecideAccessReview decide(AccessReviewDecision decision, String reason, Long... ids) {
        return new DecideAccessReview(VERSION, List.of(ids), decision, reason);
    }

    @Test
    @DisplayName("점검을 바꾸는 일은 조회와 변경 권한이 모두 있어야 한다")
    void changingNeedsBothPermissions() {
        existing(AccessReviewType.AUTHRT);
        List<Runnable> changes = List.of(() -> service.scope(),
                () -> service.startAuthorizationReview(new StartAuthorizationReview("점검", List.of("G_A"), null)),
                () -> service.startPrivacyReview(new StartPrivacyReview("점검", "20261101", "20261130")),
                () -> service.decide(REVIEW, decide(AccessReviewDecision.KEEP, null, 1L)),
                () -> service.recordAction(REVIEW, 1L, new RecordAccessReviewAction(VERSION, "확인함")),
                () -> service.complete(REVIEW, new CompleteAccessReview(VERSION, "이상 없음")),
                () -> service.cancel(REVIEW, new CancelAccessReview(VERSION, "잘못 시작함")));
        for (String only : List.of("ACS_CHCK_READ", "ACS_CHCK_UPDATE")) {
            signIn(List.of(), only);
            for (Runnable change : changes) refused(CommonErrorCode.ACCESS_DENIED, change);
        }
        signIn(List.of(), "ACS_CHCK_UPDATE", "PRIVACY_READ");
        for (Runnable read : List.<Runnable>of(() -> service.reviews(null, null, 0, 20), service::lastCompletions, () -> service.review(REVIEW),
                () -> service.targets(REVIEW, false, null, null, 0, 20), () -> service.evidence(REVIEW))) {
            refused(CommonErrorCode.ACCESS_DENIED, read);
        }
        assertThat(db.writes).isEmpty();
        verifyNoInteractions(audit, targets);
    }

    @Test
    @DisplayName("시작할 때 고를 그룹에는 민감한 관리 권한이 들었는지를 함께 싣는다")
    void scopeMarksSensitiveGroups() {
        AccessReviewScope scope = service.scope();
        assertThat(scope.groups()).containsExactly(new AccessReviewGroupChoice("G_A", "가 그룹", 3, false), new AccessReviewGroupChoice("G_B", "나 그룹", 1, true));
        assertThat(scope.departments()).containsExactly(new DepartmentChoice("D_1", "총무과"));
        assertThat(db.sensitiveAsked).containsExactlyInAnyOrderElementsOf(AuthorizationAdministrationService.sensitiveAdministrationPermissions()).isNotEmpty();
    }

    @Test
    @DisplayName("개인정보 조회 점검은 그 기록을 볼 수 있는 사람에게만 있다")
    void privacyReviewsAreHiddenWithoutTheLogPermission() {
        when(reviews.search(any(), any(), any())).thenReturn(new PageImpl<>(List.of()));
        when(reviews.findLastCompletions(any())).thenReturn(List.of());
        existing(AccessReviewType.PRIVACY);
        for (Runnable restrict : List.<Runnable>of(() -> signIn(List.of(), "ACS_CHCK_READ"), () -> signIn(List.of("ROLE_SYSTEM"), MANAGER))) {
            restrict.run();
            var empty = service.reviews(AccessReviewType.PRIVACY, null, 2, 500);
            assertThat(empty.getContent()).isEmpty();
            assertThat(empty.getPageable()).isEqualTo(PageRequest.of(2, 100));
            assertThat(service.lastCompletions()).extracting(AccessReviewLastCompletion::type).containsExactly(AccessReviewType.AUTHRT);
            refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> service.review(REVIEW));
            refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> service.targets(REVIEW, false, null, null, 0, 20));
            refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> service.evidence(REVIEW));
        }
        verify(reviews, never()).search(any(), any(), any());
        signIn(List.of("ROLE_SYSTEM"), MANAGER);
        refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> service.cancel(REVIEW, new CancelAccessReview(VERSION, "잘못 시작함")));
        refused(CommonErrorCode.ACCESS_DENIED, () -> service.startPrivacyReview(new StartPrivacyReview("점검", "20261101", "20261130")));
        signIn(List.of(), "ACS_CHCK_READ", "ACS_CHCK_UPDATE");
        refused(CommonErrorCode.ACCESS_DENIED, () -> service.startPrivacyReview(new StartPrivacyReview("점검", "20261101", "20261130")));
        when(reviews.findById(REVIEW)).thenReturn(Optional.empty());
        signIn(List.of(), MANAGER);
        refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> service.review(REVIEW));
    }

    @Test
    @DisplayName("목록은 최근 것부터 보이고 판정마다의 줄 수를 그 점검에 붙인다")
    void listsReviewsWithTheirCounts() {
        AccessReview review = existing(AccessReviewType.AUTHRT);
        when(reviews.search(any(), any(), any())).thenReturn(new PageImpl<>(List.of(review)));
        when(targets.countDecisions(List.of(REVIEW))).thenReturn(List.of(new DecisionCount(REVIEW, null, 11, 1, 0), new DecisionCount(REVIEW, AccessReviewDecision.KEEP, 12, 2, 0),
                new DecisionCount(REVIEW, AccessReviewDecision.REVOKE, 13, 0, 0), new DecisionCount(REVIEW, AccessReviewDecision.GONE, 14, 0, 0),
                new DecisionCount(REVIEW, AccessReviewDecision.CLEAR, 15, 0, 0), new DecisionCount(REVIEW, AccessReviewDecision.CHECK, 16, 4, 5)));
        AccessReviewCounts counts = new AccessReviewCounts(11, 12, 13, 14, 15, 16, 5, 7);
        AccessReviewSummary summary = new AccessReviewSummary(REVIEW, "연말 점검", AccessReviewType.AUTHRT, AccessReviewStatus.DOING, "범위", 2,
                LocalDateTime.of(2026, 12, 1, 9, 0), null, null, "시작한 사람(starter)", counts);

        assertThat(service.reviews(null, null, 1, 0)).containsExactly(summary);
        assertThat(service.review(REVIEW)).isEqualTo(new AccessReviewDetail(summary, null, null, null, VERSION));
        service.reviews(AccessReviewType.PRIVACY, AccessReviewStatus.DONE, 0, 20);

        ArgumentCaptor<Collection<AccessReviewType>> types = captor();
        ArgumentCaptor<Collection<AccessReviewStatus>> statuses = captor();
        ArgumentCaptor<Pageable> pages = ArgumentCaptor.forClass(Pageable.class);
        verify(reviews, org.mockito.Mockito.times(2)).search(types.capture(), statuses.capture(), pages.capture());
        assertThat(types.getAllValues()).extracting(Set::copyOf).containsExactly(Set.of(AccessReviewType.values()), Set.of(AccessReviewType.PRIVACY));
        assertThat(statuses.getAllValues()).extracting(Set::copyOf).containsExactly(Set.of(AccessReviewStatus.values()), Set.of(AccessReviewStatus.DONE));
        assertThat(pages.getAllValues()).containsExactly(PageRequest.of(1, 1, Sort.by(Sort.Direction.DESC, "acsChckSn")), PageRequest.of(0, 20, Sort.by(Sort.Direction.DESC, "acsChckSn")));

        LocalDateTime completed = LocalDateTime.of(2026, 9, 30, 18, 0);
        when(reviews.findLastCompletions(any())).thenReturn(List.of(new AccessReviewRepository.LastCompletion(AccessReviewType.PRIVACY, completed)));
        assertThat(service.lastCompletions()).containsExactlyInAnyOrder(new AccessReviewLastCompletion(AccessReviewType.AUTHRT, null),
                new AccessReviewLastCompletion(AccessReviewType.PRIVACY, completed));
    }

    @SuppressWarnings("unchecked")
    private static <T> ArgumentCaptor<Collection<T>> captor() {
        return ArgumentCaptor.forClass(Collection.class);
    }

    @Test
    @DisplayName("줄 검색은 글자 그대로 찾고 사본의 값을 그대로 돌려준다")
    void searchesTargetsLiterally() {
        existing(AccessReviewType.AUTHRT);
        AccessReviewTarget row = row(1, "U_1", "login1", "G_A", 5L);
        LocalDateTime lastLogin = LocalDateTime.of(2026, 11, 3, 8, 0), decided = LocalDateTime.of(2026, 12, 2, 10, 0);
        Map.of("ognzNm", "총무과", "userSttsCd", "P", "lastLgnDt", lastLogin, "authrtNm", "가 그룹", "authrtEndYmd", "20270101", "inqNocs", 1, "dwnldCnt", 2, "etcNocs", 3, "ovtmInqNocs", 4)
                .forEach((field, value) -> ReflectionTestUtils.setField(row, field, value));
        row.decide(AccessReviewDecision.KEEP, "계속 씀", true, true, "reviewer", decided);
        row.recordAction("조치함");
        when(targets.search(anyLong(), any(Boolean.class), any(), any(), any())).thenReturn(new PageImpl<>(List.of(row)));

        assertThat(service.targets(REVIEW, true, AccessReviewDecision.KEEP, " A%b_C! ", 0, 500)).containsExactly(new AccessReviewTargetRow(1L, "login1", "이름 login1", "총무과", "P",
                lastLogin, "G_A", "가 그룹", "20270101", 1, 2, 3, 4, AccessReviewDecision.KEEP, "계속 씀", decided, "reviewer", true, true, "조치함"));
        verify(targets).search(REVIEW, true, AccessReviewDecision.KEEP, "%a!%b!_c!!%", PageRequest.of(0, 100, Sort.by("acsChckTrgtSn")));
        service.targets(REVIEW, false, null, "  ", 1, 20);
        verify(targets).search(REVIEW, false, null, null, PageRequest.of(1, 20, Sort.by("acsChckTrgtSn")));
    }

    @Test
    @DisplayName("권한 점검은 고른 그룹과 부서의 배정을 담고 무엇을 점검하는지 글로 남긴다")
    void startsAnAuthorizationReview() {
        db.assignments = AccessReviewService.MAX_TARGETS;
        db.copied = 3;
        AccessReviewDetail started = service.startAuthorizationReview(new StartAuthorizationReview("  연말 점검  ", List.of("G_B", "G_A"), "D_1"));

        AccessReviewSummary summary = started.summary();
        assertThat(summary).extracting(AccessReviewSummary::id, AccessReviewSummary::name, AccessReviewSummary::type, AccessReviewSummary::status, AccessReviewSummary::scope,
                        AccessReviewSummary::targets, AccessReviewSummary::manager)
                .containsExactly(REVIEW, "연말 점검", AccessReviewType.AUTHRT, AccessReviewStatus.DOING, "가 그룹(G_A), 나 그룹(G_B) · 총무과", 3, "점검자(reviewer)");
        assertThat(summary.startedAt().getNano()).isZero();
        assertThat(db.countArguments).containsExactly(AuthorizationTerm.today(), "G_A", "G_B", "D_1");
        assertThat(db.writes).singleElement().satisfies(write -> {
            assertThat(write.sql()).contains("INSERT INTO tb_acs_chck_trgt", "m.authrt_cd IN (?,?)", "u.ognz_id=?");
            assertThat(write.values()).containsExactly(REVIEW, "reviewer", summary.startedAt(), "reviewer", summary.startedAt(), AuthorizationTerm.today(), "G_A", "G_B", "D_1");
        });
        verify(audit).recordMutation("ACCESS_REVIEW_START", "7");

        assertThat(service.startAuthorizationReview(new StartAuthorizationReview("점검", List.of("G_A"), " ")).summary().scope()).isEqualTo("가 그룹(G_A) · 모든 부서");
        assertThat(db.countArguments).containsExactly(AuthorizationTerm.today(), "G_A");
        assertThat(db.writes.getLast().sql()).doesNotContain("u.ognz_id=?");
    }

    @Test
    @DisplayName("담을 것이 없거나 너무 많거나 고른 것이 없으면 시작하지 않는다")
    void refusesReviewsThatCannotBeCopied() {
        db.copied = 1;
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.startAuthorizationReview(new StartAuthorizationReview("점검", List.of("G_A", "G_X"), null)))).hasMessageContaining("그룹");
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.startAuthorizationReview(new StartAuthorizationReview("점검", List.of("G_A"), "D_9")))).hasMessageContaining("부서");
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.startAuthorizationReview(new StartAuthorizationReview("   ", List.of("G_A"), null)));
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.startAuthorizationReview(new StartAuthorizationReview("가".repeat(101), List.of("G_A"), null)));
        db.assignments = AccessReviewService.MAX_TARGETS + 1L;
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.startAuthorizationReview(new StartAuthorizationReview("점검", List.of("G_A"), null)))).hasMessageContaining("5001건");
        assertThat(db.writes).isEmpty();
        verify(reviews, never()).saveAndFlush(any());

        db.assignments = 1;
        db.copied = 0;
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.startAuthorizationReview(new StartAuthorizationReview("점검", List.of("G_A"), null)))).hasMessageContaining("배정이 없습니다");
        db.copied = AccessReviewService.MAX_TARGETS + 1;
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.startAuthorizationReview(new StartAuthorizationReview("점검", List.of("G_A"), null)));
        verifyNoInteractions(audit);
    }

    @Test
    @DisplayName("고른 그룹이 많으면 이름을 다 적지 않고 나머지 수를 적고, 긴 이름에도 로그인 ID 는 남긴다")
    void shortensLongDescriptions() {
        db.copied = 1;
        db.groups.clear();
        IntStream.range(0, 100).forEach(index -> db.groups.add(new Object[]{"G_%03d".formatted(index), "가".repeat(93), 1L}));
        signInAs("나".repeat(100), List.of(), MANAGER);
        AccessReviewSummary summary = service.startAuthorizationReview(new StartAuthorizationReview("점검", db.groups.stream().map(group -> (String) group[0]).toList(), null)).summary();
        // 한 그룹이 100자, 구분까지 102자다. 3,600자를 넘기 전까지 35개가 들어간다.
        assertThat(summary.scope()).contains("(G_034)").doesNotContain("(G_035)").endsWith(" 외 65개 · 모든 부서").hasSizeLessThan(4000);
        assertThat(summary.manager()).hasSize(100).endsWith("(reviewer)");
    }

    @Test
    @DisplayName("개인정보 조회 점검은 끝난 날까지, 석 달까지, 보관하는 기록만 고를 수 있다")
    void limitsThePrivacyPeriod() {
        LocalDate today = ServiceTime.now().toLocalDate();
        refusedPeriod(today.minusDays(1), today.minusDays(2), "첫날이");
        refusedPeriod(today.minusDays(3), today, "끝나지 않은");
        LocalDate start = today.minusMonths(6);
        refusedPeriod(start, start.plusMonths(3), "3개월까지");
        refusedPeriod(today.minusMonths(24), today.minusMonths(24).plusDays(3), "24개월 동안");
        assertThat(db.writes).isEmpty();
        assertThat(privacyScope(service, start, start.plusMonths(3).minusDays(1))).isEqualTo(start + " ~ " + start.plusMonths(3).minusDays(1));
        assertThat(privacyScope(service, today.minusMonths(24).plusDays(1), today.minusMonths(24).plusDays(3))).isNotBlank();
        assertThat(privacyScope(service, today.minusDays(1), today.minusDays(1))).isNotBlank();
        // 열두 달보다 짧은 설정은 지우지 않는 설정이라 앞선 기간도 남아 있다.
        assertThat(privacyScope(service(11), today.minusMonths(30), today.minusMonths(30))).isNotBlank();
        AccessReviewService shortest = service(12);
        assertThatThrownBy(() -> privacyScope(shortest, today.minusMonths(12), today.minusMonths(12))).hasMessageContaining("12개월 동안");
    }

    private void refusedPeriod(LocalDate from, LocalDate to, String message) {
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> privacyScope(service, from, to))).hasMessageContaining(message);
    }

    private static String privacyScope(AccessReviewService service, LocalDate from, LocalDate to) {
        return service.startPrivacyReview(new StartPrivacyReview("점검", from.format(YMD), to.format(YMD))).summary().scope();
    }

    @Test
    @DisplayName("조회 기록을 사람마다 화면 조회·내려받기·업무 시간 밖으로 나눠 센다")
    void countsInquiriesByPerson() {
        LocalDateTime monday = LocalDateTime.of(2026, 11, 2, 10, 0), saturday = LocalDateTime.of(2026, 11, 7, 10, 0), lastLogin = LocalDateTime.of(2026, 11, 30, 9, 0);
        db.inquiries = List.of(new Object[]{"login1", monday, "N"}, new Object[]{"login1", saturday, "N"}, new Object[]{"login1", monday, "Y"},
                new Object[]{"login1", monday, null}, new Object[]{"gone", saturday, "Y"}, new Object[]{null, monday, "N"});
        db.people = List.<Object[]>of(new Object[]{"login1", "U_1", "이름1", "총무과", "P", lastLogin});
        LocalDate to = ServiceTime.now().toLocalDate().minusDays(1), from = to.minusDays(9);
        AccessReviewDetail started = service.startPrivacyReview(new StartPrivacyReview("조회 점검", from.format(YMD), to.format(YMD)));

        assertThat(started.summary().type()).isEqualTo(AccessReviewType.PRIVACY);
        assertThat(started.summary().targets()).isEqualTo(3);
        LocalDateTime at = started.summary().startedAt();
        assertThat(db.batch).extracting(values -> Arrays.asList(values)).containsExactly(
                Arrays.asList(REVIEW, null, "-", null, null, null, null, 1, 0, 0, 0, "reviewer", at, "reviewer", at),
                Arrays.asList(REVIEW, null, "gone", null, null, null, null, 0, 1, 1, 0, "reviewer", at, "reviewer", at),
                Arrays.asList(REVIEW, "U_1", "login1", "이름1", "총무과", "P", Timestamp.valueOf(lastLogin), 2, 1, 1, 1, "reviewer", at, "reviewer", at));
        assertThat(db.period).containsExactly(from.atStartOfDay(), to.plusDays(1).atStartOfDay());
        assertThat(db.fetchSize).isPositive();
        verify(audit).recordMutation("ACCESS_REVIEW_START", "7");
    }

    @Test
    @DisplayName("사람이 많으면 나눠 찾고, 한 점검에 담을 수를 넘으면 시작하지 않는다")
    void looksUpPeopleInChunks() {
        LocalDateTime at = LocalDateTime.of(2026, 11, 2, 10, 0);
        LocalDate day = ServiceTime.now().toLocalDate().minusDays(1);
        db.inquiries = IntStream.range(0, 501).mapToObj(index -> new Object[]{"login%04d".formatted(index), at, "N"}).toList();
        assertThat(service.startPrivacyReview(new StartPrivacyReview("점검", day.format(YMD), day.format(YMD))).summary().targets()).isEqualTo(501);
        assertThat(db.lookups).containsExactly(500, 1);
        db.inquiries = IntStream.range(0, AccessReviewService.MAX_TARGETS + 1).mapToObj(index -> new Object[]{"login%04d".formatted(index), at, "N"}).toList();
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.startPrivacyReview(new StartPrivacyReview("점검", day.format(YMD), day.format(YMD))))).hasMessageContaining("기간을 줄여");
    }

    @ParameterizedTest
    @CsvSource({"2026-11-02T07:00,false", "2026-11-02T06:59,true", "2026-11-02T19:59,false", "2026-11-02T20:00,true", "2026-11-07T12:00,true", "2026-11-08T12:00,true", "2026-11-06T12:00,false"})
    @DisplayName("업무 시간 밖은 토·일요일과 평일 20시부터 다음 날 7시까지다")
    void workingHours(LocalDateTime at, boolean outside) {
        assertThat(AccessReviewDao.outOfHours(at)).isEqualTo(outside);
    }

    @Test
    @DisplayName("회수는 권한 잠금을 먼저 얻고 실제 배정을 거두며, 이미 없던 배정은 따로 적는다")
    void revokesBeforeWritingTheDecision() {
        AccessReview review = existing(AccessReviewType.AUTHRT);
        AccessReviewTarget held = row(1, "U_1", "login1", "G_A", 5L), gone = row(2, "R_1", "reviewer", "G_B", null);
        selecting(held, gone);
        List<ReviewedAssignment> assignments = List.of(new ReviewedAssignment("U_1", "G_A", 5), new ReviewedAssignment("R_1", "G_B", 0));
        when(administration.revokeReviewed(REVIEW, assignments, "더 쓰지 않음")).thenReturn(Set.of(assignments.get(1)));

        assertThat(service.decide(REVIEW, decide(AccessReviewDecision.REVOKE, " 더 쓰지 않음 ", 1L, 2L)).summary().id()).isEqualTo(REVIEW);

        assertThat(List.of(held, gone)).extracting(AccessReviewTarget::getJgmtCd, AccessReviewTarget::getJgmtCn, AccessReviewTarget::getOnslfYn, AccessReviewTarget::getJgmtUserId)
                .containsExactly(tuple(AccessReviewDecision.REVOKE, "더 쓰지 않음", "N", "reviewer"), tuple(AccessReviewDecision.GONE, "더 쓰지 않음", "Y", "reviewer"));
        assertThat(held.getJgmtDt().getNano()).isZero();
        var order = inOrder(administration, reviews, targets, audit);
        order.verify(administration).lockAndAuthorize("AUTHRT_ASSIGN");
        order.verify(reviews).findByIdForUpdate(REVIEW);
        order.verify(administration).revokeReviewed(REVIEW, assignments, "더 쓰지 않음");
        order.verify(reviews).touch(review);
        order.verify(targets).flush();
        order.verify(audit).recordMutation("ACCESS_REVIEW_REVOKE", "7");
        verify(administration, never()).changedAssignments(any());

        signIn(List.of(), "ACS_CHCK_READ", "ACS_CHCK_UPDATE");
        refused(CommonErrorCode.ACCESS_DENIED, () -> service.decide(REVIEW, decide(AccessReviewDecision.REVOKE, "더 쓰지 않음", 1L)));
    }

    @Test
    @DisplayName("유지는 배정을 바꾸지 않고, 시작한 뒤 달라진 배정이었음을 남긴다")
    void keepsWithoutTouchingAssignments() {
        existing(AccessReviewType.AUTHRT);
        AccessReviewTarget same = row(1, "U_1", "login1", "G_A", 5L), changed = row(2, "U_2", "login2", "G_A", 6L);
        selecting(same, changed);
        when(administration.changedAssignments(any())).thenReturn(Set.of(new ReviewedAssignment("U_2", "G_A", 6)));
        service.decide(REVIEW, decide(AccessReviewDecision.KEEP, null, 2L, 1L));
        assertThat(List.of(same, changed)).extracting(AccessReviewTarget::getJgmtCd, AccessReviewTarget::getJgmtCn, AccessReviewTarget::getChgYn)
                .containsExactly(tuple(AccessReviewDecision.KEEP, null, "N"), tuple(AccessReviewDecision.KEEP, null, "Y"));
        verify(administration, never()).lockAndAuthorize(any());
        verify(administration, never()).revokeReviewed(anyLong(), any(), any());
        verify(audit).recordMutation("ACCESS_REVIEW_KEEP", "7");

        // 이미 판정한 줄을 바꿀 때는 사유를 적는다.
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.decide(REVIEW, decide(AccessReviewDecision.KEEP, " ", 1L, 2L)));
        service.decide(REVIEW, decide(AccessReviewDecision.KEEP, "다시 확인", 1L, 2L));
        assertThat(same.getJgmtCn()).isEqualTo("다시 확인");
    }

    @Test
    @DisplayName("고를 수 없는 판정, 다른 점검의 줄, 이미 거둔 줄, 짧은 사유는 받지 않는다")
    void refusesInvalidDecisions() {
        existing(AccessReviewType.PRIVACY);
        AccessReviewTarget row = row(1, "U_1", "login1", null, null);
        selecting(row);
        for (AccessReviewDecision other : List.of(AccessReviewDecision.KEEP, AccessReviewDecision.REVOKE, AccessReviewDecision.GONE)) {
            refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.decide(REVIEW, decide(other, "사유 적음", 1L)));
        }
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.decide(REVIEW, decide(AccessReviewDecision.CLEAR, null, 1L, 2L)))).hasMessageContaining("없는 줄");
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.decide(REVIEW, decide(AccessReviewDecision.CHECK, null, 1L)));
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.decide(REVIEW, decide(AccessReviewDecision.CLEAR, "짧", 1L)));
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.decide(REVIEW, decide(AccessReviewDecision.CHECK, "가".repeat(201), 1L)));
        assertThat(row.getJgmtCd()).isNull();
        service.decide(REVIEW, decide(AccessReviewDecision.CHECK, "가".repeat(200), 1L));
        service.decide(REVIEW, decide(AccessReviewDecision.CLEAR, "확인", 1L));
        assertThat(row.getJgmtCd()).isEqualTo(AccessReviewDecision.CLEAR);
        verifyNoInteractionsWithAssignments();
        row.decide(AccessReviewDecision.REVOKE, "거둠", false, false, "reviewer", LocalDateTime.now());
        refused(CommonErrorCode.RESOURCE_IN_USE, () -> service.decide(REVIEW, decide(AccessReviewDecision.CLEAR, "되돌림", 1L)));
    }

    private void verifyNoInteractionsWithAssignments() {
        verify(administration, never()).revokeReviewed(anyLong(), any(), any());
        verify(administration, never()).changedAssignments(any());
    }

    @Test
    @DisplayName("화면이 읽은 뒤 바뀐 점검과 끝난 점검은 고치지 못한다")
    void refusesStaleAndFinishedReviews() {
        AccessReview review = existing(AccessReviewType.PRIVACY);
        selecting(row(1, "U_1", "login1", null, null));
        refused(CommonErrorCode.CONCURRENT_MODIFICATION, () -> service.decide(REVIEW, new DecideAccessReview(VERSION - 1, List.of(1L), AccessReviewDecision.CLEAR, null)));
        refused(CommonErrorCode.CONCURRENT_MODIFICATION, () -> service.recordAction(REVIEW, 1L, new RecordAccessReviewAction(VERSION - 1, "확인함")));
        refused(CommonErrorCode.CONCURRENT_MODIFICATION, () -> service.complete(REVIEW, new CompleteAccessReview(VERSION - 1, "이상 없음")));
        refused(CommonErrorCode.CONCURRENT_MODIFICATION, () -> service.cancel(REVIEW, new CancelAccessReview(VERSION - 1, "잘못 시작함")));
        review.cancel("잘못 시작함", LocalDateTime.now());
        refused(CommonErrorCode.RESOURCE_IN_USE, () -> service.decide(REVIEW, decide(AccessReviewDecision.CLEAR, null, 1L)));
        verifyNoInteractions(audit);
    }

    @Test
    @DisplayName("조치는 확인 필요로 둔 줄에만 적는다")
    void recordsActionsOnlyOnCheckedRows() {
        AccessReview review = existing(AccessReviewType.PRIVACY);
        AccessReviewTarget row = row(1, "U_1", "login1", null, null);
        selecting(row);
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.recordAction(REVIEW, 1L, new RecordAccessReviewAction(VERSION, "확인함")));
        row.decide(AccessReviewDecision.CHECK, "야간 조회", false, false, "reviewer", LocalDateTime.now());
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.recordAction(REVIEW, 1L, new RecordAccessReviewAction(VERSION, " 확 ")));
        verify(targets, never()).flush();
        assertThat(service.recordAction(REVIEW, 1L, new RecordAccessReviewAction(VERSION, " 당직이었음 ")).summary().id()).isEqualTo(REVIEW);
        assertThat(row.getActnCn()).isEqualTo("당직이었음");
        verify(reviews).touch(review);
        verify(targets).flush();
        when(targets.findSelected(eq(REVIEW), anyCollection())).thenReturn(List.of());
        refused(CommonErrorCode.RESOURCE_NOT_FOUND, () -> service.recordAction(REVIEW, 9L, new RecordAccessReviewAction(VERSION, "확인함")));
    }

    @Test
    @DisplayName("모든 줄을 마쳐야 완료하고, 완료한 내용의 확인값을 감사 원장에도 남긴다")
    void completesAndSeals() {
        AccessReview review = existing(AccessReviewType.PRIVACY);
        AccessReviewTarget first = row(1, "U_1", "login1", null, null), second = row(2, "U_2", "login2", null, null);
        selecting(first, second);
        first.decide(AccessReviewDecision.CHECK, "야간 조회", false, false, "reviewer", LocalDateTime.of(2026, 12, 2, 10, 0));
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.complete(REVIEW, new CompleteAccessReview(VERSION, "이상 없음")))).hasMessageContaining("2건");
        assertThat(refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.evidence(REVIEW))).hasMessageContaining("완료한 점검만");
        first.recordAction("당직이었음");
        second.decide(AccessReviewDecision.CLEAR, null, false, false, "reviewer", LocalDateTime.of(2026, 12, 2, 10, 0));
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.complete(REVIEW, new CompleteAccessReview(VERSION, "이")));

        AccessReviewDetail done = service.complete(REVIEW, new CompleteAccessReview(VERSION, " 이상 없음 "));
        assertThat(done.summary().status()).isEqualTo(AccessReviewStatus.DONE);
        assertThat(done.opinion()).isEqualTo("이상 없음");
        assertThat(done.summary().manager()).isEqualTo("점검자(reviewer)");
        assertThat(done.summary().completedAt().getNano()).isZero();
        assertThat(done.hash()).hasSize(64).isEqualTo(AccessReviewSeal.of(review, List.of(first, second)));
        verify(reviews).saveAndFlush(review);
        verify(audit).recordReferencedMutation("ACCESS_REVIEW_COMPLETE", "7", done.hash());

        AccessReviewEvidence evidence = service.evidence(REVIEW);
        assertThat(evidence.review()).isEqualTo(done);
        assertThat(evidence.startedBy()).isEqualTo("starter");
        assertThat(evidence.intact()).isTrue();
        assertThat(evidence.targets()).extracting(AccessReviewTargetRow::id).containsExactly(1L, 2L);
        ReflectionTestUtils.setField(second, "userNm", "고친 이름");
        assertThat(service.evidence(REVIEW).intact()).isFalse();
        signIn(List.of(), "ACS_CHCK_READ", "PRIVACY_READ");
        refused(CommonErrorCode.ACCESS_DENIED, () -> service.evidence(REVIEW));
    }

    @Test
    @DisplayName("권한 점검의 증적에는 개인정보 반출 권한이 필요 없다")
    void authorizationEvidenceNeedsNoPrivacyExport() {
        AccessReview review = existing(AccessReviewType.AUTHRT);
        selecting();
        review.complete("이상 없음", "점검자(reviewer)", LocalDateTime.of(2026, 12, 3, 9, 0));
        review.seal(AccessReviewSeal.of(review, List.of()));
        signIn(List.of(), "ACS_CHCK_READ");
        assertThat(service.evidence(REVIEW).intact()).isTrue();
    }

    @Test
    @DisplayName("취소는 사유와 때를 남긴다")
    void cancelsWithAReason() {
        AccessReview review = existing(AccessReviewType.AUTHRT);
        refused(CommonErrorCode.INVALID_INPUT_VALUE, () -> service.cancel(REVIEW, new CancelAccessReview(VERSION, " ")));
        AccessReviewDetail cancelled = service.cancel(REVIEW, new CancelAccessReview(VERSION, " 잘못 시작함 "));
        assertThat(cancelled.summary().status()).isEqualTo(AccessReviewStatus.RTRCN);
        assertThat(cancelled.cancelReason()).isEqualTo("잘못 시작함");
        assertThat(cancelled.summary().cancelledAt()).isNotNull();
        verify(reviews).saveAndFlush(review);
        verify(audit).recordMutation("ACCESS_REVIEW_CANCEL", "7");
    }

    @Test
    @DisplayName("확인값은 이웃한 두 값의 경계를 옮기거나 빈 값을 바꾼 것도 드러낸다")
    void sealCoversValueBoundaries() {
        AccessReview review = existing(AccessReviewType.AUTHRT);
        AccessReviewTarget row = row(1, "U_1", "ab", "c", 1L);
        ReflectionTestUtils.setField(row, "userNm", "cd");
        String sealed = AccessReviewSeal.of(review, List.of(row));
        assertThat(AccessReviewSeal.of(review, List.of(row))).isEqualTo(sealed);
        assertThat(AccessReviewSeal.of(review, List.of())).isNotEqualTo(sealed);
        ReflectionTestUtils.setField(row, "userId", "abc");
        ReflectionTestUtils.setField(row, "userNm", "d");
        assertThat(AccessReviewSeal.of(review, List.of(row))).isNotEqualTo(sealed);
        ReflectionTestUtils.setField(row, "userId", "ab");
        ReflectionTestUtils.setField(row, "userNm", "cd");
        ReflectionTestUtils.setField(row, "ognzNm", "");
        assertThat(AccessReviewSeal.of(review, List.of(row))).isNotEqualTo(sealed);
    }

    private record Write(String sql, List<Object> values) {
    }

    /** 정해 둔 답을 주고 쓴 값을 적어 두는 JDBC. 모르는 호출은 바로 실패한다. */
    private static final class Database implements Answer<Object> {
        private final List<Object[]> groups = new ArrayList<>(List.of(new Object[]{"G_A", "가 그룹", 3L}, new Object[]{"G_B", "나 그룹", 1L}));
        private final List<Write> writes = new ArrayList<>();
        private final List<Integer> lookups = new ArrayList<>();
        private List<Object> sensitiveAsked;
        private List<Object> countArguments;
        private List<Object> period = List.of();
        private List<Object[]> inquiries = List.of();
        private List<Object[]> people = List.of();
        private List<Object[]> batch;
        private long assignments = 1;
        private int copied;
        private int fetchSize;

        @Override
        @SuppressWarnings("unchecked")
        public Object answer(InvocationOnMock call) throws Throwable {
            Object[] arguments = call.getArguments();
            String method = call.getMethod().getName();
            if (method.equals("query") && arguments[0] instanceof PreparedStatementCreator creator) {
                readPeriod(creator);
                return each(inquiries, (RowCallbackHandler) arguments[1]);
            }
            String sql = (String) arguments[0];
            switch (method) {
                case "query" -> {
                    if (arguments[1] instanceof RowCallbackHandler handler) {
                        lookups.add(arguments.length - 2);
                        return each(people, handler);
                    }
                    List<Object[]> rows = sql.contains("GROUP BY a.authrt_cd") ? groups : List.<Object[]>of(new Object[]{"D_1", "총무과"});
                    List<Object> mapped = new ArrayList<>();
                    for (Object[] row : rows) mapped.add(((RowMapper<Object>) arguments[1]).mapRow(resultSet(row), mapped.size()));
                    return mapped;
                }
                case "queryForList" -> {
                    sensitiveAsked = List.of(arguments).subList(2, arguments.length);
                    return List.of("G_B");
                }
                case "queryForObject" -> {
                    countArguments = List.of(arguments).subList(2, arguments.length);
                    return assignments;
                }
                case "update" -> {
                    writes.add(new Write(sql, List.of(arguments).subList(1, arguments.length)));
                    return copied;
                }
                case "batchUpdate" -> {
                    batch = (List<Object[]>) arguments[1];
                    return new int[batch.size()];
                }
                default -> throw new AssertionError("모르는 JDBC 호출: " + method);
            }
        }

        private void readPeriod(PreparedStatementCreator creator) throws Exception {
            Connection connection = mock(Connection.class);
            PreparedStatement statement = mock(PreparedStatement.class);
            when(connection.prepareStatement(any())).thenReturn(statement);
            assertThat(creator.createPreparedStatement(connection)).isSameAs(statement);
            ArgumentCaptor<Object> values = ArgumentCaptor.forClass(Object.class);
            verify(statement).setObject(eq(1), values.capture());
            verify(statement).setObject(eq(2), values.capture());
            period = values.getAllValues();
            ArgumentCaptor<Integer> size = ArgumentCaptor.forClass(Integer.class);
            verify(statement).setFetchSize(size.capture());
            fetchSize = size.getValue();
        }

        private static Object each(List<Object[]> rows, RowCallbackHandler handler) throws Exception {
            for (Object[] row : rows) handler.processRow(resultSet(row));
            return null;
        }

        private static ResultSet resultSet(Object[] row) {
            return mock(ResultSet.class, call -> {
                Object value = row[(Integer) call.getArgument(0) - 1];
                return call.getMethod().getName().equals("getLong") ? ((Number) value).longValue() : value;
            });
        }
    }
}
