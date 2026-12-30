package nuri.api.schema;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import nuri.business.domain.auth.AccessReviewDecision;
import nuri.business.domain.auth.AccessReviewStatus;
import nuri.business.domain.auth.AccessReviewType;
import nuri.business.service.auth.AccessReviewRetentionScheduler;
import nuri.business.service.auth.AccessReviewService;
import nuri.business.service.auth.AuthorizationAdministrationService;
import nuri.business.service.auth.dto.AccessReviewDto.*;
import nuri.business.service.auth.dto.AuthorizationDto.ChangeGroupMembers;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.DistributedSchedulerLock;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

/**
 * 정기 점검을 실제 PostgreSQL 에서 돌린다. 판정과 실제 회수가 함께 저장되거나 함께 되돌아가는지, 시작한 뒤 바뀐 배정을 거두지 않는지, 사본과
 * 확인값이 원본의 변화와 표의 변조를 어떻게 드러내는지는 저장소를 대신하는 단위 시험이 보지 못한다.
 */
@Tag("schema-validation")
@DisplayName("정기 점검")
@SpringBootTest(properties = {"nuri.durable-work.enabled=false", "nuri.log.retention.privacy-months=24"})
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class AccessReviewIntegrationTest {

    private static final String[] REVIEWER = {"ACS_CHCK_READ", "ACS_CHCK_UPDATE", "AUTHRT_READ", "AUTHRT_ASSIGN", "AUTHRT_GRANT"};
    private static final String[] PRIVACY = {"ACS_CHCK_READ", "ACS_CHCK_UPDATE", "PRIVACY_READ", "PRIVACY_EXPORT"};

    @Autowired private AccessReviewService service;
    @Autowired private AuthorizationAdministrationService administration;
    @Autowired private nuri.business.domain.auth.AccessReviewRepository reviews;
    @Autowired private nuri.business.domain.auth.AccessReviewTargetRepository targets;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private SensitiveAuditPort audit;
    @Autowired private JdbcTemplate jdbc;

    private String fixture;
    private String group;
    private String other;
    private String reviewer;
    private String first;
    private String second;

    /** 시험 그룹 둘. first 는 두 그룹에, second 는 첫 그룹에 있고 점검하는 사람은 권한을 관리할 수 있다. */
    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "AR" + UUID.randomUUID().toString().replace("-", "").substring(0, 10).toUpperCase();
        group = fixture + "G1";
        other = fixture + "G2";
        reviewer = person("M");
        first = person("A");
        second = person("B");
        for (String code : List.of(group, other)) {
            jdbc.update("INSERT INTO tb_authrt_info(authrt_cd, authrt_nm, crt_dt, mdfcn_dt) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)", code, "그룹 " + code);
        }
        assign(reviewer, "ROLE_ADMIN");
        signIn(reviewer, List.of(), REVIEWER);
        administration.changeGroupMembers(group, new ChangeGroupMembers(List.of(first, second), List.of(), null, "시험 배정", true));
        administration.changeGroupMembers(other, new ChangeGroupMembers(List.of(first), List.of(), null, "시험 배정", true));
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        String mine = "(SELECT acs_chck_sn FROM tb_acs_chck_info WHERE chck_nm LIKE '" + fixture + "%')";
        jdbc.update("DELETE FROM tb_acs_chck_trgt WHERE acs_chck_sn IN " + mine);
        jdbc.update("DELETE FROM tb_acs_chck_info WHERE chck_nm LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_authrt_info WHERE authrt_cd LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id LIKE ?", fixture + "%");
    }

    @Test
    @DisplayName("회수로 판정하면 실제 배정을 함께 거두고, 이미 없는 배정은 이미 회수됨으로 남는다")
    void revokingRemovesTheAssignment() {
        AccessReviewDetail review = startAuthorization(group, other);
        assertThat(rows(review)).extracting(AccessReviewTargetRow::loginId, AccessReviewTargetRow::groupCode).containsExactlyInAnyOrder(
                tuple(login(first), group), tuple(login(first), other), tuple(login(second), group));
        administration.changeGroupMembers(other, new ChangeGroupMembers(List.of(), List.of(first), null, "점검 밖에서 회수", true));
        int cycle = sessionCycle(first);

        AccessReviewDetail decided = service.decide(id(review), new DecideAccessReview(review.version(), idsOf(review, first), AccessReviewDecision.REVOKE, "인사 이동"));

        assertThat(decided.version()).isGreaterThan(review.version());
        assertThat(decided.summary().counts()).extracting(AccessReviewCounts::revoke, AccessReviewCounts::gone, AccessReviewCounts::undecided).containsExactly(1L, 1L, 1L);
        assertThat(groupsOf(first)).isEmpty();
        assertThat(groupsOf(second)).containsExactly(group);
        assertThat(sessionCycle(first)).isGreaterThan(cycle);
        assertThat(jdbc.queryForObject("SELECT chg_rsn FROM tb_authrt_chg_hstry WHERE scrty_dcsn_trgt_id = ? AND chg_type_cd = 'REMOVE' AND authrt_cd = ?",
                String.class, first, group)).isEqualTo("정기 점검 " + id(review) + ": 인사 이동");
        assertCode(() -> service.decide(id(review), new DecideAccessReview(decided.version(), idsOf(review, first), AccessReviewDecision.KEEP, "되돌림")),
                CommonErrorCode.RESOURCE_IN_USE);
    }

    @Test
    @DisplayName("한 사람의 여러 그룹을 함께 거둬도 세션은 한 번만 끊고, 이력은 그룹마다 남긴다")
    void revokingSeveralGroupsEndsTheSessionOnce() {
        AccessReviewDetail review = startAuthorization(group, other);
        int cycle = sessionCycle(first);

        service.decide(id(review), new DecideAccessReview(review.version(), idsOf(review, first), AccessReviewDecision.REVOKE, "인사 이동"));

        assertThat(groupsOf(first)).isEmpty();
        assertThat(sessionCycle(first)).isEqualTo(cycle + 1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_authrt_chg_hstry WHERE scrty_dcsn_trgt_id = ? AND chg_type_cd = 'REMOVE'", Integer.class, first)).isEqualTo(2);
    }

    @Test
    @DisplayName("끝난 배정의 정리와 회수가 한 요청에 겹쳐도 세션은 한 번만 끊는다")
    void revokingWhileCleaningUpEndsTheSessionOnce() {
        AccessReviewDetail review = startAuthorization(group);
        jdbc.update("UPDATE tb_authrt_user_map SET authrt_end_ymd = '20260101' WHERE scrty_dcsn_trgt_id = ? AND authrt_cd = ?", first, other);
        int cycle = sessionCycle(first);

        service.decide(id(review), new DecideAccessReview(review.version(), idsOf(review, first), AccessReviewDecision.REVOKE, "인사 이동"));

        assertThat(groupsOf(first)).isEmpty();
        assertThat(sessionCycle(first)).isEqualTo(cycle + 1);
    }

    @Test
    @DisplayName("시작한 뒤 다시 배정한 사람이 있으면 아무도 거두지 않고, 유지로 판정하면 바뀐 사실이 남는다")
    void reassignedMembersAreNotRevoked() {
        AccessReviewDetail review = startAuthorization(group);
        administration.changeGroupMembers(group, new ChangeGroupMembers(List.of(), List.of(first), null, "잠시 회수", true));
        administration.changeGroupMembers(group, new ChangeGroupMembers(List.of(first), List.of(), null, "새 업무로 다시 배정", true));

        assertThatThrownBy(() -> service.decide(id(review), new DecideAccessReview(review.version(), allIds(review), AccessReviewDecision.REVOKE, "모두 회수")))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION).hasMessageContaining(login(first));
        assertThat(groupsOf(first)).containsExactly(group, other);
        assertThat(groupsOf(second)).as("한 줄이라도 거둘 수 없으면 모두 저장하지 않는다").containsExactly(group);
        assertThat(service.review(id(review)).summary().counts().undecided()).isEqualTo(2);

        AccessReviewDetail kept = service.decide(id(review), new DecideAccessReview(review.version(), allIds(review), AccessReviewDecision.KEEP, null));
        assertThat(rows(kept)).extracting(AccessReviewTargetRow::loginId, AccessReviewTargetRow::changed)
                .containsExactlyInAnyOrder(tuple(login(first), true), tuple(login(second), false));
    }

    @Test
    @DisplayName("마지막 권한관리자를 거두는 판정은 저장되지 않는다")
    void theLastManagerCannotBeRevoked() {
        List<String> managers = jdbc.queryForList("SELECT scrty_dcsn_trgt_id FROM tb_authrt_user_map WHERE authrt_cd = 'ROLE_ADMIN'", String.class);
        AccessReviewDetail review = startAuthorization("ROLE_ADMIN");
        assertThat(rows(review)).hasSize(managers.size());

        assertCode(() -> service.decide(id(review), new DecideAccessReview(review.version(), allIds(review), AccessReviewDecision.REVOKE, "모두 회수")),
                CommonErrorCode.INVALID_INPUT_VALUE);

        assertThat(jdbc.queryForList("SELECT scrty_dcsn_trgt_id FROM tb_authrt_user_map WHERE authrt_cd = 'ROLE_ADMIN'", String.class))
                .containsExactlyInAnyOrderElementsOf(managers);
        assertThat(service.review(id(review)).summary().counts().undecided()).isEqualTo(managers.size());
    }

    @Test
    @DisplayName("회수에는 권한 배정 권한이 있어야 하고, 점검 권한만으로는 유지만 판정한다")
    void revokingNeedsTheAssignmentPermission() {
        AccessReviewDetail review = startAuthorization(group);
        signIn(second, List.of(), "ACS_CHCK_READ", "ACS_CHCK_UPDATE");
        assertCode(() -> service.decide(id(review), new DecideAccessReview(review.version(), allIds(review), AccessReviewDecision.REVOKE, "회수")),
                CommonErrorCode.ACCESS_DENIED);

        AccessReviewDetail kept = service.decide(id(review), new DecideAccessReview(review.version(), allIds(review), AccessReviewDecision.KEEP, null));
        assertThat(rows(kept)).extracting(AccessReviewTargetRow::loginId, AccessReviewTargetRow::self)
                .as("자기 줄을 판정한 것이 드러난다").containsExactlyInAnyOrder(tuple(login(first), false), tuple(login(second), true));

        signIn(reviewer, List.of(), REVIEWER);
        assertCode(() -> service.decide(id(review), new DecideAccessReview(kept.version(), idsOf(review, second), AccessReviewDecision.KEEP, null)),
                CommonErrorCode.INVALID_INPUT_VALUE);
        AccessReviewDetail again = service.decide(id(review), new DecideAccessReview(kept.version(), idsOf(review, second), AccessReviewDecision.KEEP, "다른 사람이 다시 확인"));
        assertThat(again.summary().counts().self()).as("다른 사람이 다시 판정해도 지워지지 않는다").isEqualTo(1);
    }

    @Test
    @DisplayName("완료한 점검은 바꿀 수 없고, 표를 직접 고치면 증적의 확인값이 어긋난다")
    void completedReviewsAreSealed() {
        AccessReviewDetail review = startAuthorization(group);
        assertCode(() -> service.complete(id(review), new CompleteAccessReview(review.version(), "이상 없음")), CommonErrorCode.INVALID_INPUT_VALUE);
        AccessReviewDetail kept = service.decide(id(review), new DecideAccessReview(review.version(), allIds(review), AccessReviewDecision.KEEP, null));
        assertCode(() -> service.complete(id(review), new CompleteAccessReview(review.version(), "옛 화면")), CommonErrorCode.CONCURRENT_MODIFICATION);

        AccessReviewDetail done = service.complete(id(review), new CompleteAccessReview(kept.version(), "모두 맞게 쓰고 있습니다."));

        assertThat(done.summary().status()).isEqualTo(AccessReviewStatus.DONE);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_sys_adt_log WHERE job_nm = 'ACCESS_REVIEW_COMPLETE' AND adt_cn LIKE ?", Long.class, "%" + done.hash() + "%"))
                .as("같은 확인값이 감사 원장에 남는다").isOne();
        assertCode(() -> service.decide(id(review), new DecideAccessReview(done.version(), allIds(review), AccessReviewDecision.KEEP, "다시")), CommonErrorCode.RESOURCE_IN_USE);
        assertCode(() -> service.cancel(id(review), new CancelAccessReview(done.version(), "취소")), CommonErrorCode.RESOURCE_IN_USE);
        assertThat(service.evidence(id(review)).intact()).isTrue();
        assertThat(service.lastCompletions()).filteredOn(entry -> entry.type() == AccessReviewType.AUTHRT)
                .singleElement().satisfies(entry -> assertThat(entry.completedAt()).isEqualTo(done.summary().completedAt()));

        jdbc.update("UPDATE tb_acs_chck_trgt SET jgmt_user_id = 'nobody' WHERE acs_chck_sn = ? AND user_id = ?", id(review), login(first));
        assertThat(service.evidence(id(review)).intact()).isFalse();
    }

    @Test
    @DisplayName("사본은 사람이 지워진 뒤에도 남는다")
    void copiesSurviveTheAccount() {
        AccessReviewDetail review = startAuthorization(group);
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", first);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", first);

        assertThat(rows(review)).extracting(AccessReviewTargetRow::userName).contains("시험 A");
        AccessReviewDetail revoked = service.decide(id(review), new DecideAccessReview(review.version(), idsOf(review, first), AccessReviewDecision.REVOKE, "퇴직"));
        assertThat(revoked.summary().counts().gone()).isEqualTo(1);
    }

    @Test
    @DisplayName("개인정보 조회를 사람마다 조회·내려받기·업무 시간 밖으로 나눠 세고, 지워진 계정과 구분 전 기록도 빠뜨리지 않는다")
    void countsPrivacyReadsByPerson() {
        // 평일·주말과 업무 시작·종료 경계 시각(06:59, 07:00, 19:59, 20:00, 금요일, 토요일, 일요일). 다른 시험 기록과 섞이지 않게 먼 과거를 쓴다.
        LocalDate monday = LocalDate.of(2025, 1, 6);
        String gone = fixture.toLowerCase() + "x";
        read(login(first), monday.atTime(6, 59), null, "UserApiController#getUser");
        read(login(first), monday.atTime(7, 0), "N", "UserApiController#getUser");
        read(login(first), monday.atTime(19, 59), "Y", "LoginLogApiController#exportLoginLogs");
        read(login(first), monday.atTime(20, 0), "N", "UserApiController#getUser");
        read(login(first), monday.plusDays(4).atTime(12, 0), "N", "UserApiController#getUser");
        read(login(first), monday.plusDays(5).atTime(11, 0), "N", "UserApiController#getUser");
        read(login(first), monday.plusDays(6).atTime(12, 0), "N", "UserApiController#getUser");
        read(login(second), monday.atTime(10, 0), "Y", "AuditJournalApiController#exportAuditJournal");
        read(gone, monday.atTime(10, 0), "Y", null);
        read(gone, monday.minusDays(1).atTime(23, 59), "Y", null);
        String nullLoginId = read(null, monday.atTime(10, 0), "N", "UserApiController#getUser");
        try {
            AccessReviewService within = withoutRetentionLimit();
            signIn(reviewer, List.of("ROLE_ADMIN"), PRIVACY);

            AccessReviewDetail review = within.startPrivacyReview(new StartPrivacyReview(fixture + " 조회", ymd(monday), ymd(monday.plusDays(6))));

            assertThat(rows(review)).filteredOn(row -> row.loginId().equals("-") || row.loginId().startsWith(fixture.toLowerCase()))
                    .extracting(AccessReviewTargetRow::loginId, AccessReviewTargetRow::userName, AccessReviewTargetRow::views,
                            AccessReviewTargetRow::downloads, AccessReviewTargetRow::unclassified, AccessReviewTargetRow::outOfHours)
                    .containsExactlyInAnyOrder(
                            tuple(login(first), "시험 A", 5, 1, 1, 4),
                            tuple(gone, null, 0, 1, 0, 0),
                            tuple("-", null, 1, 0, 0, 0));

            List<Long> mine = idsOf(review, first);
            AccessReviewDetail checked = service.decide(id(review), new DecideAccessReview(review.version(), allIds(review), AccessReviewDecision.CLEAR, null));
            AccessReviewDetail flagged = service.decide(id(review), new DecideAccessReview(checked.version(), mine, AccessReviewDecision.CHECK, "늦은 시각의 조회가 많음"));
            assertCode(() -> service.complete(id(review), new CompleteAccessReview(flagged.version(), "확인")), CommonErrorCode.INVALID_INPUT_VALUE);
            AccessReviewDetail acted = service.recordAction(id(review), mine.getFirst(), new RecordAccessReviewAction(flagged.version(), "본인에게 물어 야간 장애 대응임을 확인"));
            AccessReviewDetail cleared = service.decide(id(review), new DecideAccessReview(acted.version(), mine, AccessReviewDecision.CLEAR, "소명을 받음"));
            AccessReviewDetail doubted = service.decide(id(review), new DecideAccessReview(cleared.version(), mine, AccessReviewDecision.CHECK, "내려받은 까닭도 물어야 함"));
            assertCode(() -> service.complete(id(review), new CompleteAccessReview(doubted.version(), "확인")), CommonErrorCode.INVALID_INPUT_VALUE);
            AccessReviewDetail answered = service.recordAction(id(review), mine.getFirst(), new RecordAccessReviewAction(doubted.version(), "점검용 명단이었음을 확인"));
            assertThat(service.complete(id(review), new CompleteAccessReview(answered.version(), "확인할 것 1건, 정상")).summary().status()).isEqualTo(AccessReviewStatus.DONE);
            assertThat(service.evidence(id(review)).intact()).isTrue();
        } finally {
            AuditLedgerFixtures.delete(jdbc, "DELETE FROM tb_privacy_log WHERE dmnd_id = ?", nullLoginId);
        }
    }

    @Test
    @DisplayName("개인정보 조회 점검은 그 기록을 볼 수 없는 사람과 시스템 운영 그룹에게 없는 점검이다")
    void privacyReviewsFollowThePrivacyLogBoundary() {
        signIn(reviewer, List.of("ROLE_ADMIN"), PRIVACY);
        String yesterday = ymd(ServiceTime.now().toLocalDate().minusDays(1));
        AccessReviewDetail review = service.startPrivacyReview(new StartPrivacyReview(fixture + " 조회", yesterday, yesterday));

        for (var denied : List.of(authentication(reviewer, List.of("ROLE_ADMIN"), REVIEWER), authentication(reviewer, List.of("ROLE_ADMIN", "ROLE_SYSTEM"), PRIVACY))) {
            SecurityContextHolder.getContext().setAuthentication(denied);
            assertCode(() -> service.review(id(review)), CommonErrorCode.RESOURCE_NOT_FOUND);
            assertCode(() -> service.targets(id(review), false, null, null, 0, 20), CommonErrorCode.RESOURCE_NOT_FOUND);
            assertCode(() -> service.cancel(id(review), new CancelAccessReview(review.version(), "취소")), CommonErrorCode.RESOURCE_NOT_FOUND);
            assertCode(() -> service.evidence(id(review)), CommonErrorCode.RESOURCE_NOT_FOUND);
            assertCode(() -> service.startPrivacyReview(new StartPrivacyReview(fixture + " 거절", yesterday, yesterday)), CommonErrorCode.ACCESS_DENIED);
            assertThat(service.reviews(null, null, 0, 100).getContent()).extracting(AccessReviewSummary::type).doesNotContain(AccessReviewType.PRIVACY);
            assertThat(service.reviews(AccessReviewType.PRIVACY, null, 0, 20).getTotalElements()).isZero();
            assertThat(service.lastCompletions()).extracting(AccessReviewLastCompletion::type).containsExactly(AccessReviewType.AUTHRT);
        }
    }

    @Test
    @DisplayName("기간은 어제까지, 석 달까지, 보관하는 동안까지만 고를 수 있다")
    void limitsThePrivacyPeriod() {
        signIn(reviewer, List.of("ROLE_ADMIN"), PRIVACY);
        LocalDate today = ServiceTime.now().toLocalDate();
        for (var period : List.of(List.of(today, today), List.of(today.minusDays(1), today.minusDays(2)),
                List.of(today.minusMonths(3).minusDays(1), today.minusDays(1)), List.of(today.minusYears(5), today.minusYears(5)))) {
            assertCode(() -> service.startPrivacyReview(new StartPrivacyReview(fixture + " 기간", ymd(period.getFirst()), ymd(period.getLast()))),
                    CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }

    @Test
    @DisplayName("오래된 점검은 줄까지 지우고, 버려진 점검은 취소하며, 짧게 정한 보존기간으로는 지우지 않는다")
    void cleansOldAndAbandonedReviews() {
        long old = finishedReview();
        long recent = finishedReview();
        long abandoned = id(startAuthorization(group));
        long open = id(startAuthorization(group));
        jdbc.update("UPDATE tb_acs_chck_info SET chck_cmptn_dt = ? WHERE acs_chck_sn = ?", ServiceTime.now().minusMonths(36).minusDays(1), old);
        jdbc.update("UPDATE tb_acs_chck_info SET chck_cmptn_dt = ? WHERE acs_chck_sn = ?", ServiceTime.now().minusMonths(36).plusDays(1), recent);
        jdbc.update("UPDATE tb_acs_chck_info SET chck_bgng_dt = ? WHERE acs_chck_sn = ?", ServiceTime.now().minusDays(181), abandoned);
        SecurityContextHolder.clearContext();

        scheduler(35).clean();
        assertThat(remaining()).contains(old, recent, abandoned, open);
        assertThat(statusOf(abandoned)).isEqualTo("RTRCN");
        assertThat(statusOf(open)).isEqualTo("DOING");

        scheduler(36).clean();
        assertThat(remaining()).contains(recent, abandoned, open).doesNotContain(old);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_acs_chck_trgt WHERE acs_chck_sn = ?", Long.class, old)).isZero();
    }

    private AccessReviewRetentionScheduler scheduler(int months) {
        return new AccessReviewRetentionScheduler(reviews, targets, transactionManager, DistributedSchedulerLock.inJvmOnly(), months);
    }

    private long finishedReview() {
        AccessReviewDetail review = startAuthorization(group);
        AccessReviewDetail kept = service.decide(id(review), new DecideAccessReview(review.version(), allIds(review), AccessReviewDecision.KEEP, null));
        return id(service.complete(id(review), new CompleteAccessReview(kept.version(), "이상 없음")));
    }

    private List<Long> remaining() {
        return jdbc.queryForList("SELECT acs_chck_sn FROM tb_acs_chck_info WHERE chck_nm LIKE ?", Long.class, fixture + "%");
    }

    private String statusOf(long id) {
        return jdbc.queryForObject("SELECT chck_stts_cd FROM tb_acs_chck_info WHERE acs_chck_sn = ?", String.class, id);
    }

    /** 보존기간을 두지 않은 점검 서비스. 먼 과거의 기록으로 세는 규칙을 본다. */
    private AccessReviewService withoutRetentionLimit() {
        AccessReviewService target = org.springframework.test.util.AopTestUtils.getTargetObject(service);
        int months = (int) ReflectionTestUtils.getField(target, "privacyLogMonths");
        ReflectionTestUtils.setField(target, "privacyLogMonths", 0);
        restore = () -> ReflectionTestUtils.setField(target, "privacyLogMonths", months);
        return service;
    }

    private Runnable restore = () -> { };

    @AfterEach
    void restoreRetentionLimit() {
        restore.run();
    }

    private String read(String login, LocalDateTime at, String downloaded, String operation) {
        String dmndId = UUID.randomUUID().toString().replace("-", "").substring(0, 20);
        jdbc.update("INSERT INTO tb_privacy_log(dmnd_id, inq_dt, srvc_nm, inq_info, dmnd_user_id, dwnld_yn, crt_dt, mdfcn_dt) VALUES (?, ?, ?, '시험', ?, ?, ?, ?)",
                dmndId, at, operation, login, downloaded, at, at);
        return dmndId;
    }

    private AccessReviewDetail startAuthorization(String... groups) {
        return service.startAuthorizationReview(new StartAuthorizationReview(fixture + " 권한", Arrays.asList(groups), null));
    }

    private List<AccessReviewTargetRow> rows(AccessReviewDetail review) {
        return service.targets(id(review), false, null, null, 0, 100).getContent();
    }

    private List<Long> allIds(AccessReviewDetail review) {
        return rows(review).stream().map(AccessReviewTargetRow::id).toList();
    }

    private List<Long> idsOf(AccessReviewDetail review, String person) {
        return rows(review).stream().filter(row -> row.loginId().equals(login(person))).map(AccessReviewTargetRow::id).toList();
    }

    private static long id(AccessReviewDetail review) {
        return review.summary().id();
    }

    private static String login(String person) {
        return person.toLowerCase();
    }

    private static String ymd(LocalDate date) {
        return date.format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    private List<String> groupsOf(String person) {
        return jdbc.queryForList("SELECT authrt_cd FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ? ORDER BY authrt_cd", String.class, person);
    }

    private int sessionCycle(String person) {
        return jdbc.queryForObject("SELECT ssn_cycl FROM tb_user_info WHERE esntl_id = ?", Integer.class, person);
    }

    private String person(String role) {
        String id = fixture + role;
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', ?, 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), id, id.toLowerCase(), "시험 " + role);
        return id;
    }

    private void assign(String person, String code) {
        jdbc.update("INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt)"
                + " VALUES (?, ?, 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)", person, code);
    }

    private static void assertCode(ThrowingCallable work, CommonErrorCode code) {
        assertThatThrownBy(work).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", code);
    }

    private static UsernamePasswordAuthenticationToken authentication(String person, List<String> groups, String... permissions) {
        var principal = CustomUserDetails.builder().userId(person.toLowerCase()).esntlId(person).userNm("점검자").enabled(true)
                .groups(groups).permissions(List.of(permissions)).build();
        return new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities());
    }

    private static void signIn(String person, List<String> groups, String... permissions) {
        SecurityContextHolder.getContext().setAuthentication(authentication(person, groups, permissions));
    }
}
