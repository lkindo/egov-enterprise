package nuri.api.schema;

import nuri.business.service.survey.OnlinePollService;
import nuri.business.service.survey.dto.OnlinePollArticleDto;
import nuri.business.service.survey.dto.OnlinePollManageDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Tag("schema-validation")
@SpringBootTest
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class OnlinePollItemIntegrityIntegrationTest {
    @Autowired private OnlinePollService service;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager manager;
    private long poll;
    private long first;
    private long second;

    @BeforeEach
    void prepare() {
        poll = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_onln_poll_manage (poll_nm, poll_bgng_ymd, poll_end_ymd, poll_dsuse_yn)
                VALUES ('항목 무결성', '20000101', '29991231', 'N')
                """, "poll_sn");
        first = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_onln_poll_artcl(poll_sn, poll_artcl_nm) VALUES (?, '첫째')", "poll_artcl_sn", poll);
        second = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_onln_poll_artcl(poll_sn, poll_artcl_nm) VALUES (?, '둘째')", "poll_artcl_sn", poll);
        authenticate();
    }

    @AfterEach
    void cleanup() {
        SecurityContextHolder.clearContext();
        jdbc.update("DELETE FROM tb_onln_poll_rslt WHERE poll_sn=?", poll);
        jdbc.update("DELETE FROM tb_onln_poll_artcl WHERE poll_sn=?", poll);
        jdbc.update("DELETE FROM tb_onln_poll_manage WHERE poll_sn=? OR poll_nm LIKE ?", poll, listPrefix() + "%");
    }

    /** 상태 조건은 화면의 판정(poll-status.ts)과 같은 투표를 고른다. 비었거나 손상된 날짜는 어느 상태에도 넣지 않는다. */
    @Test
    void statusConditionsFollowThePeriodAndNeverMatchBrokenDates() {
        LocalDate today = LocalDate.now(ServiceTime.clock());
        String now = today.format(DateTimeFormatter.BASIC_ISO_DATE);
        String yesterday = today.minusDays(1).format(DateTimeFormatter.BASIC_ISO_DATE);
        String tomorrow = today.plusDays(1).format(DateTimeFormatter.BASIC_ISO_DATE);
        listed("기간 안", yesterday, tomorrow, "N");
        listed("오늘 하루", now, now, null);
        listed("내일부터", tomorrow, tomorrow, "N");
        listed("어제까지", yesterday, yesterday, "N");
        listed("중지", yesterday, tomorrow, "Y");
        listed("잘린 시작일", "2026-05-", tomorrow, "N");
        listed("없는 종료일", yesterday, "29990231", "N");
        listed("빈 종료일", yesterday, null, "N");
        listed("100%_a\\b!", now, now, "N");
        listed("100XX_a\\b!", now, now, "N");
        listed("100%Xa\\b!", now, now, "N");

        assertThat(names("", "ACTIVE")).containsExactlyInAnyOrder("기간 안", "오늘 하루", "100%_a\\b!", "100XX_a\\b!", "100%Xa\\b!");
        assertThat(names("", "SCHEDULED")).containsExactly("내일부터");
        assertThat(names("", "CLOSED")).containsExactly("어제까지");
        assertThat(names("", "SUSPENDED")).containsExactly("중지");
        assertThat(names("100%_A\\B!", "ACTIVE")).as("패턴 문자는 글자로, 영문은 대소문자 없이 찾는다").containsExactly("100%_a\\b!");
    }

    /** 이름 앞에 투표 번호를 붙여 이 시험이 만든 투표만 찾게 한다. */
    private void listed(String name, String begin, String end, String suspended) {
        jdbc.update("INSERT INTO tb_onln_poll_manage (poll_nm, poll_bgng_ymd, poll_end_ymd, poll_dsuse_yn) VALUES (?, ?, ?, ?)",
                listPrefix() + name, begin, end, suspended);
    }

    private List<String> names(String keyword, String status) {
        return service.getPollList(listPrefix() + keyword, null, status, PageRequest.of(0, 50)).getContent().stream()
                .map(found -> found.getPollNm().substring(listPrefix().length())).toList();
    }

    private String listPrefix() {
        return "목록-" + poll + "-";
    }

    @Test
    void reorderedItemsPreserveVotesAndVotedTextCannotBeReplaced() {
        service.vote(poll, first, "poll-voter", 0);
        service.updatePoll(update("첫째"));
        assertThat(jdbc.queryForObject("SELECT poll_artcl_sn FROM tb_onln_poll_rslt WHERE poll_sn=?", Long.class, poll)).isEqualTo(first);
        assertThat(jdbc.queryForObject("SELECT poll_artcl_nm FROM tb_onln_poll_artcl WHERE poll_artcl_sn=?", String.class, first)).isEqualTo("첫째");

        assertThatThrownBy(() -> service.updatePoll(update("다른 의미")))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThat(jdbc.queryForObject("SELECT poll_artcl_nm FROM tb_onln_poll_artcl WHERE poll_artcl_sn=?", String.class, first)).isEqualTo("첫째");
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void votingAndEditingSerializeOnThePollBeforeCheckingResults(boolean voteFirst) throws Exception {
        var applied = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var firstPid = new AtomicInteger();
        String application = "poll-contender-" + poll;
        try (var executor = Executors.newFixedThreadPool(2)) {
            var leading = executor.submit(() -> transaction("poll-leading-" + poll, () -> {
                firstPid.set(VendorTestSql.sessionId(jdbc));
                String result = act(voteFirst);
                applied.countDown();
                try {
                    assertThat(release.await(20, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(interrupted);
                }
                return result;
            }));
            java.util.concurrent.Future<String> following;
            try {
                boolean ready = applied.await(15, TimeUnit.SECONDS);
                if (!ready && leading.isDone()) leading.get();
                assertThat(ready).isTrue();
                following = executor.submit(() -> {
                    try {
                        return transaction(application, () -> act(!voteFirst));
                    } catch (BusinessException rejected) {
                        assertThat(rejected.getErrorCode()).isEqualTo(voteFirst
                                ? CommonErrorCode.RESOURCE_IN_USE : CommonErrorCode.CONCURRENT_MODIFICATION);
                        return "protected";
                    }
                });
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                boolean waiting;
                do {
                    waiting = VendorTestSql.waitsOn(jdbc, application, firstPid.get(), "tb_onln_poll_manage");
                    if (!waiting && following.isDone()) following.get();
                    if (!waiting) Thread.sleep(20);
                } while (!waiting && System.nanoTime() < deadline);
                assertThat(waiting).as("vote and edit acquire the same poll row before item/result reads").isTrue();
            } finally {
                release.countDown();
            }
            assertThat(leading.get(15, TimeUnit.SECONDS)).isEqualTo(voteFirst ? "voted" : "updated");
            assertThat(following.get(15, TimeUnit.SECONDS)).isEqualTo("protected");
        }
        assertThat(jdbc.queryForObject("SELECT poll_artcl_nm FROM tb_onln_poll_artcl WHERE poll_artcl_sn=?", String.class, first))
                .isEqualTo(voteFirst ? "첫째" : "바뀐 첫째");
        assertThat(jdbc.queryForList("SELECT poll_artcl_sn FROM tb_onln_poll_rslt WHERE poll_sn=?", Long.class, poll))
                .isEqualTo(voteFirst ? List.of(first) : List.of());
    }

    @Test
    void concurrentVotersShareThePollLockAndDoNotWaitForEachOther() throws Exception {
        var voted = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        try (var executor = Executors.newFixedThreadPool(2)) {
            // 투표자 키(frst_rgtr_id)는 감사 컬럼이 인증 사용자로 채운다 — 같은 사용자로 인증하면 두 번째 INSERT 가
            // 유일 제약에서 첫 트랜잭션을 기다려, 부모 잠금과 무관하게 막힌다. 투표자마다 따로 인증한다.
            var holding = executor.submit(() -> transaction("poll-voter-a-" + poll, () -> {
                authenticate("poll-voter-a");
                service.vote(poll, first, "poll-voter-a", 0);
                voted.countDown();
                try {
                    assertThat(release.await(20, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(interrupted);
                }
                return "a";
            }));
            try {
                boolean ready = voted.await(15, TimeUnit.SECONDS);
                if (!ready && holding.isDone()) holding.get();
                assertThat(ready).isTrue();
                // The first vote's transaction is still open; an exclusive parent lock would block here.
                var other = executor.submit(() -> transaction("poll-voter-b-" + poll, () -> {
                    authenticate("poll-voter-b");
                    service.vote(poll, second, "poll-voter-b", 0);
                    return "b";
                }));
                assertThat(other.get(10, TimeUnit.SECONDS)).isEqualTo("b");
            } finally {
                release.countDown();
            }
            assertThat(holding.get(15, TimeUnit.SECONDS)).isEqualTo("a");
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_onln_poll_rslt WHERE poll_sn=?", Long.class, poll)).isEqualTo(2L);
    }

    private String act(boolean vote) {
        if (vote) {
            service.vote(poll, first, "poll-voter", 0);
            return "voted";
        }
        service.updatePoll(update("바뀐 첫째"));
        return "updated";
    }

    @Test
    void deletionWaitsForTheEditingParentBeforeTakingAnyChildLocks() throws Exception {
        var editPrepared = new CountDownLatch(1);
        var releaseEdit = new CountDownLatch(1);
        var editorPid = new AtomicInteger();
        String application = "poll-deleting-" + poll;
        try (var executor = Executors.newFixedThreadPool(2)) {
            var editing = executor.submit(() -> transaction("poll-editing-" + poll, () -> {
                editorPid.set(VendorTestSql.sessionId(jdbc));
                service.updatePoll(update("바뀐 첫째"));
                // The parent is locked, but the child UPDATE has not flushed yet.
                editPrepared.countDown();
                try {
                    assertThat(releaseEdit.await(20, TimeUnit.SECONDS)).isTrue();
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(interrupted);
                }
                return "updated";
            }));
            java.util.concurrent.Future<String> deleting;
            try {
                boolean ready = editPrepared.await(15, TimeUnit.SECONDS);
                if (!ready && editing.isDone()) editing.get();
                assertThat(ready).isTrue();
                // 잠금을 얻은 뒤의 버전과 대조하므로 앞선 수정이 커밋하며 올릴 버전을 보낸다.
                Integer afterEdit = jdbc.queryForObject("SELECT version + 1 FROM tb_onln_poll_manage WHERE poll_sn=?", Integer.class, poll);
                deleting = executor.submit(() -> transaction(application, () -> {
                    service.deletePoll(poll, afterEdit);
                    return "deleted";
                }));
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                boolean waiting;
                do {
                    waiting = VendorTestSql.waitsOn(jdbc, application, editorPid.get(), "tb_onln_poll_manage");
                    if (!waiting && deleting.isDone()) deleting.get();
                    if (!waiting) Thread.sleep(20);
                } while (!waiting && System.nanoTime() < deadline);
                assertThat(waiting).as("delete waits on the editing parent").isTrue();
                // Waiting only at the final parent DELETE is too late: child locks would deadlock
                // the editor's eventual flush. A separate connection must still lock both children.
                assertThat(jdbc.queryForList(VendorTestSql.rowLock("""
                        SELECT poll_artcl_sn FROM tb_onln_poll_artcl WHERE poll_sn=?
                        ORDER BY poll_artcl_sn FOR UPDATE SKIP LOCKED
                        """), Long.class, poll)).containsExactly(first, second);
            } finally {
                releaseEdit.countDown();
            }
            assertThat(editing.get(15, TimeUnit.SECONDS)).isEqualTo("updated");
            assertThat(deleting.get(15, TimeUnit.SECONDS)).isEqualTo("deleted");
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_onln_poll_manage WHERE poll_sn=?", Long.class, poll)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_onln_poll_artcl WHERE poll_sn=?", Long.class, poll)).isZero();
        service.deletePoll(poll, 0);
    }

    private OnlinePollManageDto update(String firstName) {
        Integer currentVersion = jdbc.queryForObject(
                "SELECT version FROM tb_onln_poll_manage WHERE poll_sn=?", Integer.class, poll);
        return OnlinePollManageDto.builder().pollSn(poll).pollNm("항목 무결성")
                .pollBgngYmd("20000101").pollEndYmd("29991231").pollDsuseYn("N")
                .version(currentVersion)
                .pollArticles(List.of(OnlinePollArticleDto.builder().pollArtclSn(second).pollArtclNm("둘째").build(),
                        OnlinePollArticleDto.builder().pollArtclSn(first).pollArtclNm(firstName).build())).build();
    }

    private String transaction(String application, Supplier<String> action) {
        authenticate();
        try {
            return new TransactionTemplate(manager).execute(status -> {
                VendorTestSql.nameSession(jdbc, application);
                return action.get();
            });
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private void authenticate() {
        authenticate("poll-editor");
    }

    private void authenticate(String userId) {
        var principal = CustomUserDetails.builder().userId(userId).esntlId(userId + "-id")
                .enabled(true).lockAt("N").groups(List.of()).permissions(List.of("POLL_READ", "POLL_READ_ALL", "POLL_UPDATE", "POLL_DELETE"))
                .authorizationVersion("poll-integrity").build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }
}
