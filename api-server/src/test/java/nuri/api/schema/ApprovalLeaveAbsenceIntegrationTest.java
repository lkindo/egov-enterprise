package nuri.api.schema;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import nuri.business.domain.informalsanction.ApprovalStageKind;
import nuri.business.domain.user.repository.UserListFilter;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.service.code.CommonCodeService;
import nuri.business.service.code.dto.CommonCodeDto;
import nuri.business.service.group.GroupManageService;
import nuri.business.service.informalsanction.ApprovalTemporaryDraftService;
import nuri.business.service.informalsanction.InformalSanctionService;
import nuri.business.service.informalsanction.dto.ApprovalFormDto;
import nuri.business.service.informalsanction.dto.ApprovalFormValueRequest;
import nuri.business.service.informalsanction.dto.ApprovalStageRequest;
import nuri.business.service.informalsanction.dto.ApprovalTemporaryDraftRequest;
import nuri.business.service.informalsanction.dto.InformalSanctionDto;
import nuri.business.service.informalsanction.event.SanctionEventListener;
import nuri.business.service.system.user.UserAbsencePeriodService;
import nuri.business.service.user.dto.AbsentTodayDto;
import nuri.business.service.user.dto.UserSearchDto;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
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
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.BDDMockito.given;

/**
 * 입력 양식으로 올린 휴가가 부재로 이어지는 것을 실제 PostgreSQL 에서 돌린다.
 *
 * <p>승인과 같은 트랜잭션에서 더하는 부재 기간, 두 표를 함께 보는 부재 판정의 질의, 차수마다 남는 양식의 값은 저장소를 대신하는 단위
 * 시험이 보지 못한다.</p>
 */
@Tag("schema-validation")
@DisplayName("입력 양식으로 올린 휴가와 부재 기간")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class ApprovalLeaveAbsenceIntegrationTest {

    private static final String[] USER = {"APPROVAL_READ", "APPROVAL_CREATE", "APPROVAL_APPROVE", "APPROVAL_CANCEL"};

    @Autowired private InformalSanctionService approvals;
    @Autowired private ApprovalTemporaryDraftService drafts;
    @Autowired private UserAbsencePeriodService periods;
    @Autowired private UserRepository users;
    @Autowired private GroupManageService groups;
    @Autowired private ApplicationEventPublisher publisher;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;
    @MockitoBean private CommonCodeService codes;
    @MockitoBean private SanctionEventListener finalNotifications;

    private String fixture;
    private String applicant;
    private String approver;
    private LocalDate today;

    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "LV" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        applicant = fixture + "A";
        approver = fixture + "B";
        today = ServiceTime.now().toLocalDate();
        given(codes.getCodesByGroup("COM075")).willReturn(List.of(new CommonCodeDto("COM075", "LV", "검토", null, "Y")));
        List.of("A", "B").forEach(this::insertUser);
    }

    /** ROLE_USER 를 가진 계정을 만든다. 내부 번호는 이 시험의 접두사에 {@code suffix} 를 붙인 값이다. */
    private String insertUser(String suffix) {
        String id = fixture + suffix;
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', '시험 계정', 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), id, id.toLowerCase());
        jdbc.update("INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt)"
                + " VALUES (?, 'ROLE_USER', 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)", id);
        return id;
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        String own = "(SELECT ifml_atrz_sn FROM tb_ifml_atrz_info WHERE aplcnt_id = ?)";
        for (String table : List.of("tb_ifml_atrz_rfpr", "tb_ifml_atrz_prcs_hstry", "tb_ifml_atrz_dtl", "tb_ifml_atrz_hstry")) {
            jdbc.update("DELETE FROM " + table + " WHERE ifml_atrz_sn IN " + own, applicant);
        }
        jdbc.update("DELETE FROM tb_ifml_atrz_info WHERE aplcnt_id = ?", applicant);
        jdbc.update("DELETE FROM tb_ifml_atrz_tmpr_strg WHERE aplcnt_id = ?", applicant);
        jdbc.update("DELETE FROM tb_user_absn_prd WHERE user_id LIKE ?", fixture + "%");
        if (VendorTestSql.tableExists(jdbc, "tb_user_noti")) {
            jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id LIKE ?", fixture + "%");
        }
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_authrt_group_info WHERE group_id LIKE ?", fixture + "%");
    }

    @Test
    @DisplayName("최종 승인된 휴가는 그 기간에만 부재로 보이고, 신청자가 거두면 승인 기록은 남은 채 부재만 사라진다")
    void approvedLeaveShowsAsAbsence() {
        Long current = approveLeave("ANNUAL", today, today.plusDays(2), "3");
        assertThat(absent()).isTrue();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_absn WHERE user_id = ?", Integer.class, applicant))
                .as("관리자가 적는 부재 행은 만들지 않는다").isZero();

        signIn(applicant, USER);
        assertThat(approvals.getInformalSanction(current, applicant).isCanEndAbsence()).isTrue();
        approvals.endAbsence(current);

        assertThat(absent()).isFalse();
        assertThat(approvals.getInformalSanction(current, applicant)).satisfies(document -> {
            assertThat(document.getAprvYn()).isEqualTo("C");
            assertThat(document.isCanEndAbsence()).isFalse();
        });
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_absn_prd WHERE user_id = ? AND rtrcn_dt IS NOT NULL", Integer.class, applicant)).isOne();
        refused(() -> approvals.endAbsence(current), CommonErrorCode.INVALID_STATE);
        signIn(approver, USER);
        refused(() -> approvals.endAbsence(current), CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("반차, 앞으로의 휴가, 지난 휴가는 오늘의 부재로 보이지 않는다")
    void onlyFullDaysOfTodayCount() {
        approveLeave("HALF_AM", today, today, "0.5");
        approveLeave("ANNUAL", today.plusDays(1), today.plusDays(2), "2");
        approveLeave("SICK", today.minusDays(3), today.minusDays(1), "3");

        assertThat(absent()).isFalse();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_absn_prd WHERE user_id = ?", Integer.class, applicant)).as("반차는 더하지 않는다").isEqualTo(2);
    }

    @Test
    @DisplayName("부재 기간 끝내기는 오늘에 걸친 것을 모두 거두고 앞으로의 휴가는 남긴다")
    void endingTodayKeepsLaterLeave() {
        approveLeave("ANNUAL", today.minusDays(1), today, "2");
        approveLeave("SICK", today, today.plusDays(1), "2");
        approveLeave("ANNUAL", today.plusDays(5), today.plusDays(6), "2");

        signIn(approver, "ABSENCE_READ", "ABSENCE_UPDATE");
        assertThat(periods.absentToday(List.of(applicant, approver))).isEqualTo(new AbsentTodayDto(ymd(today), List.of(applicant)));
        refused(() -> periods.endToday(applicant, ymd(today.minusDays(1))), CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(absent()).as("어제 읽은 화면으로는 끝내지 못한다").isTrue();
        periods.endToday(applicant, ymd(today));

        assertThat(absent()).isFalse();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_absn_prd WHERE user_id = ? AND rtrcn_dt IS NULL", Integer.class, applicant)).isOne();
    }

    @Test
    @DisplayName("값을 보지 않은 승인은 거절되고 아무것도 바뀌지 않는다")
    void approvalNeedsTheSeenForm() {
        Long sn = submitLeave("ANNUAL", today, today, "1");
        signIn(approver, USER);
        Integer version = approvals.getInformalSanction(sn, approver).getVersion();

        refused(() -> approvals.confirmInformalSanction(sn, "C", null, version), CommonErrorCode.INVALID_INPUT_VALUE);
        refused(() -> approvals.confirmInformalSanction(sn, "C", null, version, null, "LEAVE"), CommonErrorCode.INVALID_INPUT_VALUE);
        Long other = submitLeave("ANNUAL", today, today.plusDays(1), "1");
        signIn(approver, USER);
        String otherToken = approvals.getInformalSanction(other, approver).getForm().confirmToken();
        refused(() -> approvals.confirmInformalSanction(sn, "C", null, version, null, otherToken), CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(approvals.getPendingApprovalList(approver, PageRequest.of(0, 10)).getContent()).as("목록만 읽어서는 승인할 수 없다").hasSize(2)
                .allSatisfy(row -> assertThat(row.getForm()).isEqualTo(new ApprovalFormDto(null, "휴가 신청", List.of(), null)));
        assertThat(approvals.getInformalSanction(sn, approver).getAprvYn()).isEqualTo("A");
        assertThat(absent()).isFalse();

        approvals.confirmInformalSanction(sn, "R", "날짜를 확인해 주세요.", version);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_absn_prd WHERE user_id = ?", Integer.class, applicant)).isZero();
    }

    @Test
    @DisplayName("차수마다 그때 올린 값이 남고, 양식을 말하지 않은 재상신은 거절한다")
    void everyRevisionKeepsItsOwnValues() {
        Long sn = submitLeave("ANNUAL", today, today, "1");
        signIn(approver, USER);
        approvals.confirmInformalSanction(sn, "R", "다시 올려 주세요.", approvals.getInformalSanction(sn, approver).getVersion());

        signIn(applicant, USER);
        Integer version = approvals.getInformalSanction(sn, applicant).getVersion();
        refused(() -> approvals.resubmitInformalSanction(sn, document("말하지 않음", null), version, line()), CommonErrorCode.INVALID_INPUT_VALUE);
        approvals.resubmitInformalSanction(sn, document("글로 바꿈", ""), version, line());

        InformalSanctionDto detail = approvals.getInformalSanction(sn, applicant);
        assertThat(detail.getForm()).isNull();
        assertThat(detail.getHistory()).hasSize(2);
        assertThat(detail.getHistory().get(1).form().items()).extracting(ApprovalFormDto.Item::text)
                .containsExactly("연차", iso(today), iso(today), "1일");
        assertThat(approvals.getInformalSanctionList(applicant, PageRequest.of(0, 10)).getContent()).singleElement()
                .satisfies(row -> assertThat(row.getForm()).as("글로 바꾼 차수에는 앞 차수의 양식이 남지 않는다").isNull());
    }

    @Test
    @DisplayName("임시저장은 덜 채운 값을 그대로 돌려준다")
    void draftRoundTrip() {
        signIn(applicant, USER);
        ApprovalTemporaryDraftRequest request = new ApprovalTemporaryDraftRequest();
        request.setFormSeCd("LEAVE");
        request.setFormValues(values("leaveType", "ANNUAL", "days", "하루쯤"));

        Long sn = drafts.createTemporaryDraft(applicant, request).temporaryDraftSn();

        assertThat(drafts.getTemporaryDraft(applicant, sn).form()).satisfies(form -> {
            assertThat(form.code()).isEqualTo("LEAVE");
            assertThat(form.items()).extracting(ApprovalFormDto.Item::key, ApprovalFormDto.Item::value)
                    .containsExactly(org.assertj.core.groups.Tuple.tuple("leaveType", "ANNUAL"), org.assertj.core.groups.Tuple.tuple("days", "하루쯤"));
        });
    }

    @Test
    @DisplayName("계정을 삭제하면 부재 기간도 지워지고, 그 뒤의 승인은 부재 없이 끝난다")
    void deletedApplicantHasNoPeriod() {
        approveLeave("ANNUAL", today, today, "1");
        Long waiting = submitLeave("ANNUAL", today.plusDays(1), today.plusDays(1), "1");

        new TransactionTemplate(transactionManager).executeWithoutResult(status -> publisher.publishEvent(new UserDeletionEvent(List.of(applicant))));
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", applicant);
        assertThat(jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", applicant)).isOne();

        signIn(approver, USER);
        approve(waiting);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_absn_prd WHERE user_id = ?", Integer.class, applicant)).isZero();
    }

    @Test
    @DisplayName("부재 기간 끝내기는 계정 삭제가 잡은 사용자 행을 기다리고, 그 사이 기간을 붙잡지 않는다")
    void endingWaitsForAccountDeletion() throws Exception {
        approveLeave("ANNUAL", today, today.plusDays(1), "2");
        approveLeave("SICK", today, today, "1");

        RuntimeException outcome = whileOtherTransactionHolds(() -> users.lockForDeletion(applicant),
                () -> publisher.publishEvent(new UserDeletionEvent(List.of(applicant))), () -> {
                    signIn(approver, "ABSENCE_UPDATE");
                    periods.endToday(applicant, ymd(today));
                });

        assertThat(outcome).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_STATE);
    }

    @Test
    @DisplayName("분류 그룹 삭제는 그룹에 든 사람을 번호 순으로 잠가 마지막 승인과 서로 기다리지 않는다")
    void groupDeletionLocksUsersInOrder() throws Exception {
        String group = fixture + "G";
        jdbc.update("INSERT INTO tb_authrt_group_info(group_id, group_nm, group_crt_dt) VALUES (?, '시험 그룹', CURRENT_TIMESTAMP)", group);
        // 뒷번호의 행을 먼저 고쳐, 순서를 정하지 않은 갱신이 뒷번호부터 만나게 한다.
        jdbc.update("UPDATE tb_user_info SET group_id = ? WHERE esntl_id = ?", group, approver);
        jdbc.update("UPDATE tb_user_info SET group_id = ? WHERE esntl_id = ?", group, applicant);

        RuntimeException outcome = whileOtherTransactionHolds(() -> users.findByEsntlIdForUpdate(applicant),
                () -> users.findByEsntlIdForUpdate(approver), () -> {
                    signIn(approver, "CLASS_GRP_DELETE");
                    groups.deleteGroups(new String[] {group});
                });

        assertThat(outcome).isNull();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_info WHERE group_id = ?", Integer.class, group)).isZero();
    }

    @Test
    @DisplayName("비양식 최종 승인은 참조자 행 삭제를 esntlId 순으로 기다린 뒤 FK 위반 없이 커밋한다")
    void nonFormFinalApprovalWaitsForReferenceDeletionWithoutFkError() throws Exception {
        String reference = insertUser("0"); // '0' < 'A'(applicant) 이므로 참조자 ID가 신청자보다 앞선다.
        signIn(applicant, USER);
        Long sn = approvals.registerInformalSanction(
                InformalSanctionDto.builder().aplcntId(applicant).taskSeCd("LV").reqYmd(ymd(today))
                        .docTtl("비양식 참조 결재").docCn("본문").build(),
                line(), List.of(reference));
        signIn(approver, USER);
        InformalSanctionDto seen = approvals.getInformalSanction(sn, approver);

        RuntimeException outcome = whileOtherTransactionHolds(() -> users.lockForDeletion(reference),
                () -> {
                    jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", reference);
                    publisher.publishEvent(new UserDeletionEvent(List.of(reference)));
                    jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", reference);
                }, () -> {
                    signIn(approver, USER);
                    approvals.confirmInformalSanction(sn, "C", null, seen.getVersion());
                });

        assertThat(outcome).isNull();
        assertThat(jdbc.queryForObject("SELECT aprv_yn FROM tb_ifml_atrz_info WHERE ifml_atrz_sn = ?", String.class, sn))
                .isEqualTo("C");
        if (VendorTestSql.tableExists(jdbc, "tb_user_noti")) {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_noti WHERE rcvr_id = ?", Integer.class, reference))
                    .isZero();
        }
    }

    @Test
    @DisplayName("참조자를 지정한 상신은 결재자와 참조자를 esntlId 오름차순으로 함께 잠가 다중 계정 삭제와 교착하지 않는다")
    void submissionLocksApproverAndReferenceTogetherInAscendingOrder() throws Exception {
        String reference = insertUser("0"); // '0' < 'B'(approver) 이므로 삭제는 참조자부터 잠근다.

        RuntimeException outcome = whileOtherTransactionHolds(() -> users.lockForDeletion(reference),
                () -> {
                    users.lockForDeletion(approver);
                    jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", reference);
                    publisher.publishEvent(new UserDeletionEvent(List.of(reference)));
                    jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", reference);
                }, () -> {
                    signIn(applicant, USER);
                    approvals.registerInformalSanction(
                            InformalSanctionDto.builder().aplcntId(applicant).taskSeCd("LV").reqYmd(ymd(today))
                                    .docTtl("참조 지정 결재").docCn("본문").build(),
                            line(), List.of(reference));
                });

        assertThat(outcome).isNull();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_ifml_atrz_rfpr r JOIN tb_ifml_atrz_info i"
                + " ON i.ifml_atrz_sn = r.ifml_atrz_sn WHERE i.aplcnt_id = ? AND r.user_id = ?", Integer.class, applicant, reference))
                .as("상신은 커밋되고 참조 기록은 남는다").isOne();
        if (VendorTestSql.tableExists(jdbc, "tb_user_noti")) {
            assertThat(jdbc.queryForList("SELECT rcvr_id FROM tb_user_noti WHERE rcvr_id LIKE ?", String.class, fixture + "%"))
                    .as("남은 결재자만 알림을 받는다").containsExactly(approver);
        }
    }

    @Test
    @DisplayName("반려 처리는 다른 현직 결재자와 신청자를 esntlId 오름차순으로 잠가 다중 계정 삭제와 교착하지 않는다")
    void rejectionLocksActivePeersAndApplicantInAscendingOrder() throws Exception {
        String otherApprover = insertUser("0"); // '0' < 'A'(applicant) 이므로 다른 결재자 ID가 신청자보다 앞선다.
        signIn(applicant, USER);
        // 'otherApprover' 는 ROLE_USER 배정으로 APPROVAL_APPROVE 권한을 갖고 결재선 검증을 통과한다.
        Long sn = approvals.registerInformalSanction(
                InformalSanctionDto.builder().aplcntId(applicant).taskSeCd("LV").reqYmd(ymd(today))
                        .docTtl("병렬 반려 결재").docCn("본문").build(),
                List.of(new ApprovalStageRequest(ApprovalStageKind.AGREEMENT, List.of(otherApprover, approver))));
        signIn(approver, USER);
        InformalSanctionDto seen = approvals.getInformalSanction(sn, approver);

        RuntimeException outcome = whileOtherTransactionHolds(
                () -> users.lockForDeletion(otherApprover),
                () -> users.lockForDeletion(applicant),
                () -> {
                    signIn(approver, USER);
                    approvals.confirmInformalSanction(sn, "R", "반려", seen.getVersion());
                });

        assertThat(outcome).isNull();
        assertThat(jdbc.queryForObject("SELECT aprv_yn FROM tb_ifml_atrz_info WHERE ifml_atrz_sn = ?", String.class, sn))
                .isEqualTo("R");
    }

    /** 한 트랜잭션이 {@code hold} 로 사용자 행을 잡은 동안 {@code waiter} 가 기다리는 것을 확인한 뒤 {@code finish} 를 하고 커밋한다. */
    private RuntimeException whileOtherTransactionHolds(Runnable hold, Runnable finish, Runnable waiter) throws Exception {
        AtomicInteger holder = new AtomicInteger();
        var held = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<RuntimeException> holding = executor.submit(() -> outcomeOf(() -> {
                var transaction = new TransactionTemplate(transactionManager);
                transaction.setTimeout(25);
                transaction.executeWithoutResult(status -> {
                    holder.set(VendorTestSql.sessionId(jdbc));
                    hold.run();
                    held.countDown();
                    await(resume);
                    finish.run();
                });
            }));
            assertThat(held.await(15, TimeUnit.SECONDS)).as("먼저 잡는 트랜잭션이 행을 잡는다").isTrue();
            Future<RuntimeException> waiting = executor.submit(() -> outcomeOf(waiter));
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (!VendorTestSql.waitsOn(jdbc, "%", holder.get(), "tb_user_info")) {
                if (waiting.isDone()) {
                    throw new AssertionError("사용자 행을 기다리지 않고 끝났다", waiting.get());
                }
                assertThat(System.nanoTime()).as("사용자 행을 기다리는 세션이 보이지 않는다").isLessThan(deadline);
                Thread.sleep(20);
            }
            resume.countDown();
            assertThat(holding.get(20, TimeUnit.SECONDS)).as("먼저 잡은 트랜잭션은 커밋한다").isNull();
            return waiting.get(20, TimeUnit.SECONDS);
        } finally {
            resume.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS)).as("행을 지우기 전에 두 작업이 끝난다").isTrue();
        }
    }

    private static RuntimeException outcomeOf(Runnable work) {
        try {
            work.run();
            return null;
        } catch (RuntimeException failure) {
            return failure;
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(20, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }

    private Long approveLeave(String type, LocalDate from, LocalDate to, String days) {
        Long sn = submitLeave(type, from, to, days);
        signIn(approver, USER);
        approve(sn);
        return sn;
    }

    private void approve(Long sn) {
        InformalSanctionDto seen = approvals.getInformalSanction(sn, approver);
        approvals.confirmInformalSanction(sn, "C", null, seen.getVersion(), null, seen.getForm().confirmToken());
    }

    private Long submitLeave(String type, LocalDate from, LocalDate to, String days) {
        signIn(applicant, USER);
        InformalSanctionDto document = document("휴가 신청", "LEAVE");
        document.setFormValues(values("leaveType", type, "startYmd", ymd(from), "endYmd", ymd(to), "days", days));
        return approvals.registerInformalSanction(document, line());
    }

    private InformalSanctionDto document(String title, String formSeCd) {
        return InformalSanctionDto.builder().aplcntId(applicant).taskSeCd("LV").reqYmd(ymd(today)).docTtl(title).docCn("내용")
                .formSeCd(formSeCd).build();
    }

    private List<ApprovalStageRequest> line() {
        return List.of(new ApprovalStageRequest(ApprovalStageKind.APPROVAL, List.of(approver)));
    }

    /** 사용자 검색의 표시와 사용자 관리의 '부재만' 조건이 같은 답을 내는지 함께 본다. */
    private boolean absent() {
        boolean shown = users.findProfilesByEsntlIds(List.of(applicant)).stream().map(UserSearchDto::absent).findFirst().orElse(false);
        boolean listed = users.getPagedUserList(applicant, new UserListFilter(null, null, null, true), PageRequest.of(0, 5)).getTotalElements() == 1;
        assertThat(listed).isEqualTo(shown);
        return shown;
    }

    private static List<ApprovalFormValueRequest> values(String... pairs) {
        return java.util.stream.IntStream.range(0, pairs.length / 2)
                .mapToObj(i -> new ApprovalFormValueRequest(pairs[i * 2], pairs[i * 2 + 1])).toList();
    }

    private static String ymd(LocalDate date) {
        return date.format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    private static String iso(LocalDate date) {
        return date.toString();
    }

    private static void refused(ThrowingCallable call, CommonErrorCode expected) {
        assertThatThrownBy(call).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", expected);
    }

    private static void signIn(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId).userNm("시험 계정").password("test")
                .enabled(true).lockAt("N").permissions(List.of(permissions)).authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
