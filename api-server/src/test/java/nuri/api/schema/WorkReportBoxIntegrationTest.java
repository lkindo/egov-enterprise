package nuri.api.schema;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.AttachmentReferenceResolver;
import nuri.business.service.report.ReportBoxService;
import nuri.business.service.report.WorkReportService;
import nuri.business.service.report.dto.WorkReportDto;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.report.ReportBoxDetail;
import nuri.foundation.core.report.ReportBoxItem;
import nuri.foundation.core.report.ReportBoxKind;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 받는 사람이 있는 업무 보고와 보고함을 실제 PostgreSQL 에서 돌린다.
 *
 * <p>보고함의 질의(정렬의 빈 등록 시각, 받는 사람이 여럿인 보고의 건수), 의견과 삭제가 겹칠 때의 버전, 계정 삭제 뒤에 남는 의견, 첨부
 * 판정의 SQL 은 저장소를 대신하는 단위 시험이 보지 못한다.</p>
 */
@Tag("schema-validation")
@DisplayName("업무 보고의 받는 사람과 보고함")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class WorkReportBoxIntegrationTest {

    private static final String[] USER = {"WORK_RPT_READ", "WORK_RPT_CREATE", "WORK_RPT_UPDATE", "WORK_RPT_DELETE", "FILE_READ"};
    private static final String[] MANAGER = {"WORK_RPT_READ", "WORK_RPT_READ_ALL", "WORK_RPT_DELETE", "WORK_RPT_DELETE_ALL", "FILE_READ"};

    @Autowired private WorkReportService reports;
    @Autowired private ReportBoxService box;
    @Autowired private AttachmentReferenceResolver attachments;
    @Autowired private AttachmentAssignmentPolicy assignments;
    @Autowired private ApplicationEventPublisher publisher;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private String fixture;
    private String writer;
    private String first;
    private String second;
    private String manager;

    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "WR" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        writer = fixture + "W";
        first = fixture + "A";
        second = fixture + "B";
        manager = fixture + "M";
        List.of(writer, first, second, manager).forEach(id -> {
            jdbc.update(VendorTestSql.sql(jdbc, """
                    INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                    VALUES (?, ?, 'test-only-unusable', '시험 계정', 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                    """), id, id.toLowerCase());
            jdbc.update("INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt)"
                    + " VALUES (?, 'ROLE_USER', 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)", id);
        });
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        jdbc.update("DELETE FROM tb_rpt_info WHERE rpt_ttl LIKE ?", fixture + "%");
        // 알림 기능이 있는 구성이면 보고 도착·의견 알림이 이 사용자들의 행으로 남는다.
        if (VendorTestSql.tableExists(jdbc, "tb_user_noti")) {
            jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id LIKE ?", fixture + "%");
        }
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_file_master WHERE frst_rgtr_id LIKE ?", fixture.toLowerCase() + "%");
    }

    @Test
    @DisplayName("보고 하나는 받는 사람이 여럿이어도 한 줄이고, 등록 시각이 없는 보고는 맨 뒤에 오며, 개인 기록은 섞이지 않는다")
    void listsEachReportOnce() {
        Long both = send("둘에게", first, second);
        Long older = send("시각 없음", first);
        jdbc.update("UPDATE tb_rpt_info SET crt_dt = NULL WHERE rptp_sn = ?", older);
        Long newest = send("하나에게", first);
        send("내 기록");

        signIn(writer, USER);
        var sent = box.getReports(false, false, null, PageRequest.of(0, 10));
        assertThat(sent.getTotalElements()).isEqualTo(3);
        assertThat(sent.getContent()).extracting(ReportBoxItem::reportSn).containsExactly(newest, both, older);
        assertThat(sent.getContent().get(1).receiverCount()).isEqualTo(2);

        signIn(first, USER);
        assertThat(box.getReports(true, true, "하나_", PageRequest.of(0, 10)).getContent()).as("밑줄은 글자다").isEmpty();
        assertThat(box.getReports(true, true, null, PageRequest.of(0, 10)).getTotalElements()).isEqualTo(3);
        ReportBoxDetail opened = box.openReport(ReportBoxKind.WORK, both);
        assertThat(box.getReports(true, true, null, PageRequest.of(0, 10)).getContent()).extracting(ReportBoxItem::reportSn).containsExactly(newest, older);

        // 의견 여부 필터(Y/N)가 받은 보고와 보낸 보고(exists / not exists) 모두 PostgreSQL에서 정확히 동작한다.
        box.leaveOpinion(ReportBoxKind.WORK, both, "확인했습니다.", opened.readToken());
        assertThat(box.getReports(true, false, ReportBoxKind.WORK, true, null, PageRequest.of(0, 10)).getContent())
                .extracting(ReportBoxItem::reportSn).containsExactly(both);
        assertThat(box.getReports(true, false, ReportBoxKind.WORK, false, null, PageRequest.of(0, 10)).getContent())
                .extracting(ReportBoxItem::reportSn).containsExactly(newest, older);
        signIn(writer, USER);
        assertThat(box.getReports(false, false, ReportBoxKind.WORK, true, null, PageRequest.of(0, 10)).getContent())
                .extracting(ReportBoxItem::reportSn).containsExactly(both);
        assertThat(box.getReports(false, false, ReportBoxKind.WORK, false, null, PageRequest.of(0, 10)).getContent())
                .extracting(ReportBoxItem::reportSn).containsExactly(newest, older);

        signIn(manager, MANAGER);
        assertThat(box.getReports(true, false, null, PageRequest.of(0, 10)).getTotalElements()).as("전체 조회 권한은 보고함을 넓히지 않는다").isZero();
        assertThatThrownBy(() -> box.openReport(ReportBoxKind.WORK, both)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("의견을 기다린 삭제는 앞서 읽은 버전이라 거절되고 의견이 남는다")
    void deletionLosesToAConcurrentOpinion() throws Exception {
        Long sn = send("겹침", first);
        signIn(first, USER);
        String token = box.openReport(ReportBoxKind.WORK, sn).readToken();
        Integer seen = version(sn);
        assertThat(seen).as("여는 것으로 버전이 오르지 않는다").isZero();

        RuntimeException outcome = whileFirstIsSaving(() -> {
            signIn(first, USER);
            box.leaveOpinion(ReportBoxKind.WORK, sn, "확인했습니다.", token);
        }, () -> {
            signIn(manager, MANAGER);
            reports.deleteWorkReport(sn, seen);
        });

        assertThat(outcome).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(jdbc.queryForObject("SELECT opnn_cn FROM tb_rpt_rcvr WHERE rptp_sn = ?", String.class, sn)).isEqualTo("확인했습니다.");
        assertThat(version(sn)).isEqualTo(seen + 1);
        assertThat(jdbc.queryForObject("SELECT last_mdfr_id FROM tb_rpt_info WHERE rptp_sn = ?", String.class, sn))
                .as("의견은 보고의 수정자를 바꾸지 않는다").isEqualTo(writer.toLowerCase());
    }

    @Test
    @DisplayName("고치는 저장이 기다리는 사이 받은 사람의 계정이 지워지면 지금의 받는 사람과 달라 거절한다")
    void updateSeesReceiversRemovedWhileWaiting() throws Exception {
        Long sn = send("떠남", first, second);

        RuntimeException outcome = whileFirstIsSaving(() -> {
            signIn(first, USER);
            box.openReport(ReportBoxKind.WORK, sn);
            publisher.publishEvent(new UserDeletionEvent(List.of(second)));
        }, () -> {
            signIn(writer, USER);
            reports.updateWorkReport(WorkReportDto.builder().rptpSn(sn).rptTtl(fixture + "고침").version(0).receiverIds(List.of(first, second)).build());
        });

        assertThat(outcome).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(version(sn)).as("고치지 않았다").isZero();
    }

    @ParameterizedTest(name = "작성자 본인이 여는가: {0}")
    @ValueSource(booleans = {false, true})
    @DisplayName("작성자가 고치는 저장을 기다린 열람은 새 내용을 주고, 받은 사람이면 그 내용을 읽은 것으로 적는다")
    void openingWaitsForTheWriter(boolean byWriter) throws Exception {
        Long sn = send("고침", first);
        ReportBoxDetail[] opened = new ReportBoxDetail[1];

        RuntimeException outcome = whileFirstIsSaving(() -> {
            signIn(writer, USER);
            reports.updateWorkReport(WorkReportDto.builder().rptpSn(sn).rptTtl(fixture + "고침").rptCn("새 내용").version(0).receiverIds(List.of(first)).build());
        }, () -> {
            signIn(byWriter ? writer : first, USER);
            opened[0] = box.openReport(ReportBoxKind.WORK, sn);
        });

        assertThat(outcome).isNull();
        assertThat(opened[0].content()).isEqualTo("새 내용");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_rpt_rcvr WHERE rptp_sn = ? AND inq_dt IS NOT NULL", Long.class, sn))
                .isEqualTo(byWriter ? 0L : 1L);
    }

    @Test
    @DisplayName("받은 사람의 계정을 모두 지워도 의견은 남고, 보고는 여전히 보낸 보고라 고칠 수 없다")
    void opinionsOutliveAccounts() {
        Long sn = send("계정", first, second);
        signIn(first, USER);
        box.leaveOpinion(ReportBoxKind.WORK, sn, "먼저 남긴 의견", box.openReport(ReportBoxKind.WORK, sn).readToken());

        new TransactionTemplate(transactionManager).executeWithoutResult(status ->
                publisher.publishEvent(new UserDeletionEvent(List.of(first, second))));
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id IN (?, ?)", first, second);
        assertThat(jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?)", first, second)).isEqualTo(2);

        signIn(writer, USER);
        ReportBoxDetail detail = box.openReport(ReportBoxKind.WORK, sn);
        assertThat(detail.receiverCount()).isZero();
        assertThat(detail.receivers()).singleElement().satisfies(receiver -> {
            assertThat(receiver.userNm()).isNull();
            assertThat(receiver.opinion()).isEqualTo("먼저 남긴 의견");
        });
        assertThat(box.getReports(false, false, fixture, PageRequest.of(0, 10)).getTotalElements()).isOne();
        assertThatThrownBy(() -> reports.updateWorkReport(WorkReportDto.builder().rptpSn(sn).rptTtl(fixture + "고침").version(version(sn)).receiverIds(List.of()).build()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
    }

    @Test
    @DisplayName("받은 사람은 첨부를 열되 지우지 못하고, 보낸 뒤에는 묶음에 파일을 더하거나 다른 업무의 묶음으로 보낼 수 없다")
    void attachmentsFollowTheReport() {
        Long bundle = bundle();
        signIn(writer, USER);
        assertThat(attachments.frozen(bundle)).isFalse();
        assertThat(attachments.exclusive(bundle)).isFalse();
        assignments.assertAssignable(bundle);
        Long sn = reports.createWorkReport(WorkReportDto.builder().rptTtl(fixture + "첨부").atchFileSn(bundle).receiverIds(List.of(first)).build());
        assertThat(sn).isPositive();
        assertThat(attachments.frozen(bundle)).as("의견이 없어도 묶음은 보고를 고치는 절차로만 바꾼다").isTrue();

        assertThatThrownBy(() -> assignments.assertAssignable(bundle)).as("보낸 보고의 첨부는 원 업로더라도 다른 업무에 붙이지 못한다")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        signIn(first, USER);
        var mine = attachments.resolve(bundle, first.toLowerCase(), first);
        assertThat(mine.personalReaderGrant()).isTrue();
        assertThat(mine.ownerGrant() || mine.personalOwnerGrant()).isFalse();
        signIn(second, USER);
        assertThat(attachments.resolve(bundle, second.toLowerCase(), second).personalReaderGrant()).isFalse();

        signIn(writer, USER);
        assertThatThrownBy(() -> reports.createWorkReport(WorkReportDto.builder().rptTtl(fixture + "또").atchFileSn(bundle).receiverIds(List.of(second)).build()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @ParameterizedTest(name = "보고가 먼저 잠그는가: {0}")
    @ValueSource(booleans = {true, false})
    @DisplayName("같은 묶음을 보고로 보내는 저장과 다른 업무에 붙이는 저장이 겹치면 먼저 잠근 쪽만 된다")
    void sendingAndAttachingTheSameBundleExcludeEachOther(boolean sendingFirst) throws Exception {
        Long bundle = bundle();
        Runnable sending = () -> {
            signIn(writer, USER);
            reports.createWorkReport(WorkReportDto.builder().rptTtl(fixture + "보냄").atchFileSn(bundle).receiverIds(List.of(first)).build());
        };
        // 받는 사람이 없는 기록은 다른 업무처럼 묶음을 함께 쓸 수 있다. 서비스가 하는 잠금에 기대지 않게 행을 직접 넣는다.
        Runnable attaching = () -> {
            signIn(writer, USER);
            new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                assignments.lockAssignable(null, bundle);
                jdbc.update("INSERT INTO tb_rpt_info(rpt_ttl, user_id, atch_file_sn) VALUES (?, ?, ?)", fixture + "붙임", writer.toLowerCase(), bundle);
            });
        };

        RuntimeException outcome = whileFirstIsSaving("tb_file_master", sendingFirst ? sending : attaching, sendingFirst ? attaching : sending);

        assertThat(outcome).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_rpt_info WHERE atch_file_sn = ?", Long.class, bundle)).isOne();
    }

    private Long bundle() {
        Long bundle = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_file_master (use_yn) VALUES ('Y')", "atch_file_sn");
        jdbc.update("UPDATE tb_file_master SET frst_rgtr_id = ? WHERE atch_file_sn = ?", writer.toLowerCase(), bundle);
        return bundle;
    }

    private Long send(String title, String... receivers) {
        signIn(writer, USER);
        return reports.createWorkReport(WorkReportDto.builder().rptTtl(fixture + title).rptCn("내용").rptYmd("20261224").receiverIds(List.of(receivers)).build());
    }

    private Integer version(Long sn) {
        return jdbc.queryForObject("SELECT version FROM tb_rpt_info WHERE rptp_sn = ?", Integer.class, sn);
    }

    private RuntimeException whileFirstIsSaving(Runnable first, Runnable second) throws Exception {
        return whileFirstIsSaving("tb_rpt_info", first, second);
    }

    /** 앞 작업이 행을 쥔 채 멈춘 동안 뒤 작업을 시작해, 그 표의 행을 기다리는 것을 확인한 뒤 앞 작업을 커밋한다. 뒤 작업의 예외를 돌려준다. */
    private RuntimeException whileFirstIsSaving(String table, Runnable first, Runnable second) throws Exception {
        CountDownLatch saved = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holder = new AtomicInteger();
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<RuntimeException> holding = executor.submit(() -> outcomeOf(() -> new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                holder.set(VendorTestSql.sessionId(jdbc));
                first.run();
                saved.countDown();
                await(release);
            })));
            await(saved);
            Future<RuntimeException> waiting = executor.submit(() -> outcomeOf(second));
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
            while (!VendorTestSql.waitsOn(jdbc, "%", holder.get(), table)) {
                if (waiting.isDone()) {
                    throw new AssertionError(table + " 행을 기다리지 않고 끝났다", waiting.get());
                }
                assertThat(System.nanoTime()).as(table + " 행을 기다리는 세션이 보이지 않는다").isLessThan(deadline);
                Thread.sleep(20);
            }
            release.countDown();
            assertThat(holding.get(20, TimeUnit.SECONDS)).as("먼저 시작한 저장은 커밋한다").isNull();
            return waiting.get(20, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(30, TimeUnit.SECONDS)).as("행을 지우기 전에 두 작업이 끝난다").isTrue();
        }
    }

    private static RuntimeException outcomeOf(Runnable work) {
        try {
            work.run();
            return null;
        } catch (RuntimeException outcome) {
            return outcome;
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

    private static void signIn(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId).enabled(true)
                .permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
