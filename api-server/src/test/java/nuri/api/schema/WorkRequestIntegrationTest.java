package nuri.api.schema;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.AttachmentReferenceResolver;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.business.service.workrequest.RequestDeskService;
import nuri.business.service.workrequest.WorkRequestFilter;
import nuri.business.service.workrequest.WorkRequestRecordService;
import nuri.business.service.workrequest.WorkRequestService;
import nuri.business.service.workrequest.dto.RequestDeskDetailDto;
import nuri.business.service.workrequest.dto.RequestDeskDto;
import nuri.business.service.workrequest.dto.RequestDeskRequest;
import nuri.business.service.workrequest.dto.WorkRequestAssignRequest;
import nuri.business.service.workrequest.dto.WorkRequestCreateRequest;
import nuri.business.service.workrequest.dto.WorkRequestDeskDto;
import nuri.business.service.workrequest.dto.WorkRequestDto;
import nuri.business.service.workrequest.dto.WorkRequestReasonRequest;
import nuri.business.service.workrequest.dto.WorkRequestRecordDto;
import nuri.business.service.workrequest.dto.WorkRequestSummaryDto;
import nuri.business.service.workrequest.dto.WorkRequestTalkRequest;
import nuri.business.service.workrequest.dto.WorkRequestTransferRequest;
import nuri.business.service.workrequest.dto.WorkRequestUpdateRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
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
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.context.SecurityContextImpl;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

/**
 * 업무 요청을 실제 PostgreSQL 에서 돌린다.
 *
 * <p>겹친 저장이 잠금 순서대로 갈리는지, 열람 판정과 자료를 같은 시점으로 읽는지, 계정 삭제와 서로 기다리다 멈추지 않는지, 첨부 판정의
 * SQL 이 창구 명단을 따르는지는 저장소를 대신하는 단위 시험이 보지 못한다.</p>
 */
@Tag("schema-validation")
@DisplayName("업무 요청의 동시성과 열람")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class WorkRequestIntegrationTest {

    private static final String[] MEMBER = {"TASK_DMND_READ", "TASK_DMND_CREATE", "TASK_DMND_UPDATE", "FILE_READ"};
    private static final String[] MANAGER = {"DMND_CNTER_READ", "DMND_CNTER_CREATE", "DMND_CNTER_UPDATE"};
    private static final PageRequest PAGE = PageRequest.of(0, 20);

    @Autowired private WorkRequestService requests;
    @Autowired private WorkRequestRecordService records;
    @Autowired private RequestDeskService desks;
    @Autowired private UserRepository users;
    @Autowired private AttachmentReferenceResolver attachments;
    @Autowired private AttachmentAssignmentPolicy assignments;
    @Autowired private ApplicationEventPublisher publisher;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    private String fixture;
    private String asker;
    private String first;
    private String second;
    private String builder;
    private String manager;
    private Long computers;
    private Long building;
    private Long sn;

    /** 전산 창구에는 first·second 가, 시설 창구에는 builder 가 있고 asker 가 전산 창구에 요청 하나를 했다. */
    @BeforeEach
    void createOnlyOwnFixtures() {
        fixture = "WQ" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        asker = person("R");
        first = person("A");
        second = person("B");
        builder = person("C");
        manager = person("M");
        signIn(manager, MANAGER);
        computers = desks.createDesk(desk("전산", null, first, second));
        building = desks.createDesk(desk("시설", null, builder));
        signIn(asker, MEMBER);
        sn = requests.createRequest(ask(computers, "노트북", null));
    }

    @AfterEach
    void removeOnlyOwnFixtures() {
        SecurityContextHolder.clearContext();
        String mine = "(SELECT dmnd_cnter_sn FROM tb_dmnd_cnter_info WHERE dmnd_cnter_nm LIKE '" + fixture + "%')";
        jdbc.update("DELETE FROM tb_task_dmnd_prcs_hstry WHERE dmnd_cnter_sn IN " + mine);
        jdbc.update("DELETE FROM tb_task_dmnd_info WHERE dmnd_cnter_sn IN " + mine);
        jdbc.update("DELETE FROM tb_dmnd_cnter_chg_hstry WHERE dmnd_cnter_sn IN " + mine);
        jdbc.update("DELETE FROM tb_dmnd_cnter_pic WHERE dmnd_cnter_sn IN " + mine);
        jdbc.update("DELETE FROM tb_dmnd_cnter_info WHERE dmnd_cnter_nm LIKE ?", fixture + "%");
        if (VendorTestSql.tableExists(jdbc, "tb_user_noti")) {
            jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id LIKE ?", fixture + "%");
        }
        jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id LIKE ?", fixture + "%");
        jdbc.update("DELETE FROM tb_file_master WHERE frst_rgtr_id LIKE ?", fixture.toLowerCase() + "%");
    }

    @Test
    @DisplayName("두 담당자가 동시에 맡으면 한 사람만 되고 다른 사람은 409 다")
    void onlyOneHandlerTakesTheRequest() throws Exception {
        RuntimeException outcome = whileFirstIsSaving("tb_user_info", () -> assign(first, first, 0), () -> assign(second, second, 0));

        assertCode(outcome, CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(state()).containsExactly("DOING", first, computers, 1);
    }

    @ParameterizedTest(name = "요청자가 쓰는가: {0}")
    @ValueSource(booleans = {true, false})
    @DisplayName("넘기는 동안 쓰던 말은 저장되지 않는다. 요청자는 409, 앞 창구의 담당자는 404 다")
    void wordsDoNotFollowTheRequestToAnotherDesk(boolean byAsker) throws Exception {
        RuntimeException outcome = whileFirstIsSaving("tb_user_info", () -> transfer(first, building, 0),
                () -> talk(byAsker ? asker : second, computers, "전산 담당자에게만 하는 말"));

        assertCode(outcome, byAsker ? CommonErrorCode.CONCURRENT_MODIFICATION : CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(state()).containsExactly("WAIT", null, building, 1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_task_dmnd_prcs_hstry WHERE task_dmnd_sn = ? AND prcs_se_cd = 'TALK'", Long.class, sn)).isZero();
    }

    @Test
    @DisplayName("담당자를 빼는 저장과 맡기는 저장이 겹쳐도 명단에 없는 사람이 맡은 요청은 생기지 않는다")
    void rosterChangesAndAssignmentsExcludeEachOther() throws Exception {
        assertCode(whileFirstIsSaving("tb_user_info", () -> {
            signIn(manager, MANAGER);
            desks.updateDesk(computers, desk("전산", 0, first));
        }, () -> assign(first, second, 0)), CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(state()).containsExactly("WAIT", null, computers, 0);

        assertCode(whileFirstIsSaving("tb_user_info", () -> assign(first, first, 0), () -> {
            signIn(manager, MANAGER);
            desks.updateDesk(computers, desk("전산", deskVersion(computers), builder));
        }), CommonErrorCode.RESOURCE_IN_USE);
        assertThat(jdbc.queryForList("SELECT pic_id FROM tb_dmnd_cnter_pic WHERE dmnd_cnter_sn = ?", String.class, computers)).containsExactly(first);
    }

    @Test
    @DisplayName("완료한 사람을 창구에서 빼는 동안 다시 열면 남은 담당자의 접수 대기가 된다")
    void reopeningSeesTheRosterAfterWaiting() throws Exception {
        assign(first, first, 0);
        signIn(first, MEMBER);
        requests.completeRequest(sn, new WorkRequestReasonRequest(1, "고쳤습니다."));

        assertThat(whileFirstIsSaving("tb_user_info", () -> {
            signIn(manager, MANAGER);
            desks.updateDesk(computers, desk("전산", 0, second));
        }, () -> {
            signIn(asker, MEMBER);
            requests.reopenRequest(sn, new WorkRequestReasonRequest(2, "다시 꺼집니다."));
        })).isNull();
        assertThat(state()).containsExactly("WAIT", null, computers, 3);
    }

    @Test
    @DisplayName("창구를 사용 안 함으로 바꾸는 저장을 기다린 새 요청은 거절된다")
    void closedDesksTakeNoNewRequests() throws Exception {
        assertCode(whileFirstIsSaving("tb_user_info", () -> {
            signIn(manager, MANAGER);
            desks.updateDesk(computers, new RequestDeskRequest(fixture + "전산", null, List.of(first, second), "N", 0));
        }, () -> {
            signIn(asker, MEMBER);
            requests.createRequest(ask(computers, "늦은 요청", null));
        }), CommonErrorCode.RESOURCE_IN_USE);

        assign(first, first, 0);
        assertThat(state()).as("이미 받은 요청은 끝까지 처리한다").containsExactly("DOING", first, computers, 1);
        signIn(asker, MEMBER);
        assertThat(ownDesks()).extracting(WorkRequestDeskDto::dmndCnterSn).containsExactly(building);
    }

    @Test
    @DisplayName("기다리는 사이 담당자가 모두 바뀐 창구도 처리할 사람이 있으면 새 요청을 받는다")
    void aDeskWithANewRosterStillAccepts() throws Exception {
        assertThat(whileFirstIsSaving("tb_user_info", () -> {
            signIn(manager, MANAGER);
            // 끝나지 않은 요청을 맡은 사람이 없어 모두 뺄 수 있다.
            desks.updateDesk(computers, desk("전산", 0, builder));
        }, () -> {
            signIn(asker, MEMBER);
            requests.createRequest(ask(computers, "교체 중 요청", null));
        })).isNull();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_task_dmnd_info WHERE dmnd_cnter_sn = ?", Long.class, computers)).isEqualTo(2);
    }

    @Test
    @DisplayName("잠근 사람이 겹치지 않는 저장도 창구 행에서 기다려, 그 사이 닫힌 창구에는 요청하지 못한다")
    void savesSharingNoPersonStillWaitForTheDesk() throws Exception {
        assertCode(whileFirstIsSaving("tb_dmnd_cnter_info",
                () -> jdbc.update("UPDATE tb_dmnd_cnter_info SET use_yn = 'N' WHERE dmnd_cnter_sn = ?", computers), () -> {
            signIn(asker, MEMBER);
            requests.createRequest(ask(computers, "늦은 요청", null));
        }), CommonErrorCode.RESOURCE_IN_USE);
    }

    @Test
    @DisplayName("명단만 바꿔도 창구의 버전이 올라 옛 화면의 저장이 뺀 담당자를 되살리지 못한다")
    void staleScreensCannotRestoreARemovedHandler() {
        signIn(manager, MANAGER);
        desks.updateDesk(computers, desk("전산", 0, first));
        assertThat(deskVersion(computers)).isPositive();
        assertThatThrownBy(() -> desks.updateDesk(computers, desk("전산", 0, first, second)))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        RequestDeskDetailDto detail = desks.getDesk(computers);
        assertThat(detail.handlers()).extracting(RequestDeskDetailDto.Handler::picId, RequestDeskDetailDto.Handler::ready).containsExactly(tuple(first, true));
        assertThat(detail.changes()).extracting(RequestDeskDetailDto.Change::chgTypeCd).containsExactly("REMOVE", "ADD", "ADD");
        assertThat(desks.getDesks(PageRequest.of(0, 1000)).getContent()).filteredOn(row -> row.dmndCnterSn().equals(computers))
                .extracting(RequestDeskDto::handlerCount, RequestDeskDto::readyCount, RequestDeskDto::openCount).containsExactly(tuple(1, 1, 1L));
        assertThatThrownBy(() -> desks.createDesk(desk("전산", null, first))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.DUPLICATE_RESOURCE);
        assertThatThrownBy(() -> jdbc.update("INSERT INTO tb_dmnd_cnter_info(dmnd_cnter_nm, crt_dt, mdfcn_dt) SELECT dmnd_cnter_nm, crt_dt, mdfcn_dt"
                + " FROM tb_dmnd_cnter_info WHERE dmnd_cnter_sn = ?", computers)).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    @DisplayName("앞 창구 담당자의 열람 판정과 조회 사이에 요청이 넘어가도 새 창구의 대화는 읽지 못한다")
    void readsJudgementAndRecordsAtOnePointInTime() throws Exception {
        List<WorkRequestRecordDto> seen = readingWhile(() -> records.getRecords(sn, PAGE).getContent());
        assertThat(seen).extracting(WorkRequestRecordDto::prcsSeCd).containsExactly("RQST");
        signIn(second, MEMBER);
        assertThatThrownBy(() -> records.getRecords(sn, PAGE)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

        signIn(builder, MEMBER);
        assertThat(records.getRecords(sn, PAGE).getContent()).extracting(WorkRequestRecordDto::prcsSeCd, WorkRequestRecordDto::prcsCn, WorkRequestRecordDto::fromRequester)
                .containsExactly(tuple("TALK", "시설 담당자에게만 하는 말", true), tuple("TRANSFER", "시설 쪽 일입니다.", false), tuple("RQST", null, true));
    }

    @Test
    @DisplayName("상세도 한 시점의 자료로 읽는다")
    void readsTheDetailAtOnePointInTime() throws Exception {
        WorkRequestDto seen = readingWhile(() -> requests.getRequest(sn));
        assertThat(seen).extracting(WorkRequestDto::dmndCnterSn, WorkRequestDto::version, WorkRequestDto::dmndSttsCd).containsExactly(computers, 0, "WAIT");
        assertThat(seen.candidates()).extracting(WorkRequestDto.Handler::picId).containsExactlyInAnyOrder(first, second);
    }

    /** second 가 판정에 들어가 로그인한 사람을 묻는 순간, 다른 세션에서 요청을 시설 창구로 넘기고 요청자가 새 말을 남기게 한다. */
    private <T> T readingWhile(java.util.function.Supplier<T> read) throws Exception {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        AtomicBoolean moved = new AtomicBoolean();
        Authentication reader = authentication(second, MEMBER);
        try {
            SecurityContextHolder.setContext(new SecurityContextImpl(reader) {
                @Override
                public Authentication getAuthentication() {
                    if (moved.compareAndSet(false, true)) {
                        try {
                            executor.submit(() -> {
                                transfer(first, building, 0);
                                talk(asker, building, "시설 담당자에게만 하는 말");
                            }).get(20, TimeUnit.SECONDS);
                        } catch (Exception failure) {
                            throw new IllegalStateException(failure);
                        }
                    }
                    return super.getAuthentication();
                }
            });
            T seen = read.get();
            assertThat(moved).as("판정하는 사이에 요청이 넘어갔다").isTrue();
            return seen;
        } finally {
            SecurityContextHolder.clearContext();
            executor.shutdownNow();
        }
    }

    @Test
    @DisplayName("말을 쓴 사람의 계정을 지우는 저장과 겹치면 말은 남지 않고 서로 기다리다 멈추지 않는다")
    void talkingWhileTheAccountIsDeleted() throws Exception {
        assertCode(whileFirstIsSaving("tb_user_info", () -> delete(second), () -> talk(second, computers, "늦은 말")), CommonErrorCode.UNAUTHORIZED);

        assertThat(whileFirstIsSaving("tb_user_info", () -> talk(first, computers, "먼저 남긴 말"), () -> delete(first)))
                .as("먼저 남긴 말을 기다린 뒤 지운다").isNull();
        signIn(asker, MEMBER);
        assertThat(records.getRecords(sn, PAGE).getContent().getFirst()).extracting(WorkRequestRecordDto::prcsCn, WorkRequestRecordDto::actorNm)
                .containsExactly("먼저 남긴 말", null);
    }

    @Test
    @DisplayName("계정을 지우면 명단에서 빠지고 맡던 요청은 접수를 기다리며, 요청과 기록은 이름만 비우고 남는다")
    void requestsOutliveAccounts() {
        assign(first, first, 0);
        signIn(asker, MEMBER);
        Long done = requests.createRequest(ask(computers, "완료한 요청", null));
        signIn(first, MEMBER);
        requests.assignRequest(done, new WorkRequestAssignRequest(0, first));
        requests.completeRequest(done, new WorkRequestReasonRequest(1, "끝냈습니다."));
        Integer before = deskVersion(computers);

        inTransaction(() -> delete(first));

        assertThat(state()).containsExactly("WAIT", null, computers, 2);
        assertThat(deskVersion(computers)).isGreaterThan(before);
        signIn(second, MEMBER);
        assertThat(records.getRecords(sn, PAGE).getContent()).extracting(WorkRequestRecordDto::prcsSeCd, WorkRequestRecordDto::actorNm, WorkRequestRecordDto::handlerNm)
                .containsExactly(tuple("RELEASE", null, null), tuple("ASSIGN", null, null), tuple("RQST", "시험 R", null));
        assertThat(requests.getRequest(done)).extracting(WorkRequestDto::dmndSttsCd, WorkRequestDto::handlerNm, WorkRequestDto::version).containsExactly("DONE", null, 3);
        assertThatThrownBy(() -> requests.assignRequest(sn, new WorkRequestAssignRequest(1, second))).as("계정 삭제 전에 연 화면의 저장")
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        inTransaction(() -> delete(asker));
        signIn(second, MEMBER);
        assertThat(requests.getRequest(sn)).extracting(WorkRequestDto::requesterNm, WorkRequestDto::requesterDeptNm, WorkRequestDto::dmndTtl)
                .containsExactly(null, null, fixture + "노트북");
        requests.assignRequest(sn, new WorkRequestAssignRequest(3, second));
        assertThat(state()).containsExactly("DOING", second, computers, 4);
        if (VendorTestSql.tableExists(jdbc, "tb_user_noti")) {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_noti WHERE rcvr_id = ? AND noti_se_cd = 'DMND_DESK' AND crt_dt > ("
                    + "SELECT max(crt_dt) FROM tb_dmnd_cnter_info WHERE dmnd_cnter_sn = ?)", Long.class, second, building))
                    .as("계정 삭제로 바뀐 명단은 알리지 않는다").isZero();
        }
    }

    @Test
    @DisplayName("내 요청은 최근 순, 접수함은 오래된 순이고 창구와 상태로 거른다")
    void listsRequests() {
        signIn(asker, MEMBER);
        Long later = requests.createRequest(ask(computers, "모니터", null));
        Long elsewhere = requests.createRequest(ask(building, "전등", null));
        assign(first, first, 0);

        signIn(asker, MEMBER);
        assertThat(requests.getMine(WorkRequestFilter.ALL, PAGE).getContent()).extracting(WorkRequestSummaryDto::taskDmndSn).containsExactly(elsewhere, later, sn);
        var waiting = requests.getMine(WorkRequestFilter.WAIT, PageRequest.of(0, 1));
        assertThat(waiting.getTotalElements()).isEqualTo(2);
        assertThat(waiting.getContent()).extracting(WorkRequestSummaryDto::taskDmndSn).containsExactly(elsewhere);
        signIn(first, MEMBER);
        assertThat(requests.getInbox(null, WorkRequestFilter.OPEN, PAGE).getContent()).extracting(WorkRequestSummaryDto::taskDmndSn, WorkRequestSummaryDto::handling,
                WorkRequestSummaryDto::requesterNm).containsExactly(tuple(sn, true, "시험 R"), tuple(later, false, "시험 R"));
        assertThat(requests.getInbox(building, WorkRequestFilter.OPEN, PAGE)).as("담당하지 않는 창구").isEmpty();
        assertThat(requests.getInbox(computers, WorkRequestFilter.CLOSED, PAGE)).isEmpty();
        signIn(manager, "TASK_DMND_READ", "TASK_DMND_READ_ALL");
        assertThat(requests.getInbox(building, WorkRequestFilter.OPEN, PAGE).getContent()).extracting(WorkRequestSummaryDto::taskDmndSn).containsExactly(elsewhere);
        signIn(asker, MEMBER);
        assertThat(requests.getInbox(null, WorkRequestFilter.ALL, PAGE)).as("담당자가 아니면 비어 있다").isEmpty();
    }

    @Test
    @DisplayName("첨부는 요청자와 지금 창구의 담당자만 열고, 다른 업무에 붙이거나 파일을 더할 수 없다")
    void attachmentsFollowTheDesk() {
        Long bundle = bundle();
        signIn(asker, MEMBER);
        assertThat(attachments.frozen(bundle) || attachments.exclusive(bundle)).isFalse();
        Long withFile = requests.createRequest(ask(computers, "첨부", bundle));
        assertThat(attachments.frozen(bundle)).as("보낸 뒤에는 파일을 더하지 못한다").isTrue();
        assertThatThrownBy(() -> assignments.assertAssignable(bundle)).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> requests.createRequest(ask(building, "또", bundle))).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        assertThat(grants(bundle, asker, MEMBER)).containsExactly(true, false, true);
        assertThat(grants(bundle, first, MEMBER)).containsExactly(false, true, true);
        assertThat(grants(bundle, first, "FILE_READ")).as("조회 권한이 없으면 담당자도 열지 못한다").containsExactly(false, true, false);
        assertThat(grants(bundle, builder, MEMBER)).containsExactly(false, false, false);
        assertThat(grants(bundle, manager, "FILE_READ", "FILE_READ_ALL", "TASK_DMND_READ", "TASK_DMND_READ_ALL")).as("파일 관리자와 전체 조회 권한자").containsExactly(false, false, false);

        signIn(first, MEMBER);
        requests.transferRequest(withFile, new WorkRequestTransferRequest(0, building, "시설 쪽 일입니다."));
        assertThat(grants(bundle, first, MEMBER)).as("넘기면 바로 닫힌다").containsExactly(false, false, false);
        assertThat(grants(bundle, builder, MEMBER)).containsExactly(false, true, true);

        Long other = bundle();
        signIn(asker, MEMBER);
        requests.updateRequest(withFile, new WorkRequestUpdateRequest(1, fixture + "첨부", "바꿈", null, other));
        assertThat(attachments.referenced(bundle)).as("바꾼 묶음은 놓아준다").isFalse();
        assertThat(attachments.exclusive(other)).isTrue();
    }

    @Test
    @DisplayName("같은 묶음으로 동시에 요청하면 하나만 된다")
    void oneBundleBelongsToOneRequest() throws Exception {
        Long bundle = bundle();
        assertCode(whileFirstIsSaving("tb_file_master", () -> {
            signIn(asker, MEMBER);
            requests.createRequest(ask(computers, "하나", bundle));
        }, () -> {
            signIn(asker, MEMBER);
            requests.createRequest(ask(building, "둘", bundle));
        }), CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_task_dmnd_info WHERE atch_file_sn = ?", Long.class, bundle)).isOne();
    }

    // ---- 도우미

    private String person(String role) {
        String id = fixture + role;
        jdbc.update(VendorTestSql.sql(jdbc, """
                INSERT INTO tb_user_info(esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn, sbscrb_ymd)
                VALUES (?, ?, 'test-only-unusable', ?, 'P', 'N', to_char(CURRENT_DATE, 'YYYYMMDD'))
                """), id, id.toLowerCase(), "시험 " + role);
        jdbc.update("INSERT INTO tb_authrt_user_map(scrty_dcsn_trgt_id, authrt_cd, mbr_type_cd, crt_dt, mdfcn_dt)"
                + " VALUES (?, 'ROLE_USER', 'USR03', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)", id);
        return id;
    }

    private RequestDeskRequest desk(String name, Integer version, String... handlers) {
        return new RequestDeskRequest(fixture + name, "자산 번호를 적어 주세요.", List.of(handlers), "Y", version);
    }

    private WorkRequestCreateRequest ask(Long desk, String title, Long file) {
        return new WorkRequestCreateRequest(desk, fixture + title, "내용", null, file);
    }

    private void assign(String actor, String to, int version) {
        signIn(actor, MEMBER);
        requests.assignRequest(sn, new WorkRequestAssignRequest(version, to));
    }

    private void transfer(String actor, Long to, int version) {
        signIn(actor, MEMBER);
        requests.transferRequest(sn, new WorkRequestTransferRequest(version, to, "시설 쪽 일입니다."));
    }

    private void talk(String actor, Long desk, String words) {
        signIn(actor, MEMBER);
        records.talk(sn, new WorkRequestTalkRequest(desk, words));
    }

    /** 계정 삭제가 하는 순서대로 사람을 먼저 잠그고, 기능들이 정리한 뒤 행을 지운다. */
    private void delete(String esntlId) {
        inTransaction(() -> {
            users.lockForDeletion(esntlId);
            jdbc.update("DELETE FROM tb_authrt_user_map WHERE scrty_dcsn_trgt_id = ?", esntlId);
            publisher.publishEvent(new UserDeletionEvent(List.of(esntlId)));
            assertThat(jdbc.update("DELETE FROM tb_user_info WHERE esntl_id = ?", esntlId)).isOne();
        });
    }

    private void inTransaction(Runnable work) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
    }

    private List<Object> state() {
        return jdbc.queryForObject("SELECT dmnd_stts_cd, pic_id, dmnd_cnter_sn, version FROM tb_task_dmnd_info WHERE task_dmnd_sn = ?",
                (row, index) -> java.util.Arrays.asList(row.getString(1), row.getString(2), row.getLong(3), row.getInt(4)), sn);
    }

    private Integer deskVersion(Long desk) {
        return jdbc.queryForObject("SELECT version FROM tb_dmnd_cnter_info WHERE dmnd_cnter_sn = ?", Integer.class, desk);
    }

    private List<WorkRequestDeskDto> ownDesks() {
        return requests.getDesks().stream().filter(desk -> desk.dmndCnterNm().startsWith(fixture)).toList();
    }

    private Long bundle() {
        Long bundle = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_file_master (use_yn) VALUES ('Y')", "atch_file_sn");
        jdbc.update("UPDATE tb_file_master SET frst_rgtr_id = ? WHERE atch_file_sn = ?", asker.toLowerCase(), bundle);
        return bundle;
    }

    /** 소유자인가, 열람 전용 당사자인가, 본문을 읽을 권한까지 있는가. */
    private List<Boolean> grants(Long bundle, String who, String... permissions) {
        signIn(who, permissions);
        var grants = attachments.resolve(bundle, who.toLowerCase(), who);
        assertThat(grants.personalReference()).isTrue();
        assertThat(grants.sharedGrant()).isFalse();
        return List.of(grants.personalOwnerGrant(), grants.personalReaderGrant(), !grants.bodyReadDenied());
    }

    private static void assertCode(RuntimeException outcome, CommonErrorCode code) {
        assertThat(outcome).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", code);
    }

    /** 앞 작업이 행을 쥔 채 멈춘 동안 뒤 작업을 시작해, 그 표의 행을 기다리는 것을 확인한 뒤 앞 작업을 커밋한다. 뒤 작업의 예외를 돌려준다. */
    private RuntimeException whileFirstIsSaving(String table, Runnable first, Runnable second) throws Exception {
        CountDownLatch saved = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger holder = new AtomicInteger();
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<RuntimeException> holding = executor.submit(() -> outcomeOf(() -> inTransaction(() -> {
                holder.set(VendorTestSql.sessionId(jdbc));
                first.run();
                saved.countDown();
                await(release);
            })));
            if (!saved.await(15, TimeUnit.SECONDS)) {
                release.countDown();
                throw new AssertionError("먼저 시작한 저장이 끝나지 않았다", holding.get(20, TimeUnit.SECONDS));
            }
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

    private static Authentication authentication(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId(esntlId.toLowerCase()).esntlId(esntlId).enabled(true)
                .permissions(List.of(permissions)).build();
        return new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities());
    }

    private static void signIn(String esntlId, String... permissions) {
        SecurityContextHolder.getContext().setAuthentication(authentication(esntlId, permissions));
    }
}
