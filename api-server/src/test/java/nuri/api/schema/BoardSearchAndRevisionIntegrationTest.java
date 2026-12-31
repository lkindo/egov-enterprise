package nuri.api.schema;

import jakarta.persistence.EntityManager;
import nuri.business.domain.board.BoardBodyMatch;
import nuri.business.domain.board.BoardRepositoryImpl;
import nuri.business.service.board.BoardService;
import nuri.business.service.board.dto.BoardDto;
import nuri.business.service.board.dto.BoardRevisionDto;
import nuri.business.service.board.dto.BoardSaveRequest;
import nuri.business.service.board.dto.BoardPostListFilter;
import nuri.business.service.board.dto.BoardSearchHit;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.constants.Constants;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.ObjectProvider;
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

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 글 본문 검색(V2_182, ADR-0076)과 수정 이력(V2_183, ADR-0077)을 실제 PostgreSQL 에서 본다. 태그를 걷은 본문은 DB 함수가 만드는 생성
 * 열이라 H2 에는 없다 — 무엇이 찾아지고 무엇이 찾아지지 않는지는 여기서만 증명된다. 글은 서비스로 저장해 편집기 정제를 함께 지난다.
 */
@Tag("schema-validation")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
@DisplayName("글 본문 검색과 수정 이력(PostgreSQL)")
class BoardSearchAndRevisionIntegrationTest {

    @Autowired private BoardService boards;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ApplicationEventPublisher events;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private EntityManager entityManager;
    @Autowired private ObjectProvider<VendorSqlDialect> vendorSql;

    private String suffix;
    private String bbsId;
    private String author;
    private String operator;
    private String otherOperator;

    @BeforeEach
    void seed() {
        suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 10).toUpperCase();
        bbsId = "BBSSRC_" + suffix;
        author = seedUser("BSA");
        operator = seedUser("BSO");
        otherOperator = seedUser("BSX");
        jdbc.update("INSERT INTO tb_bbs_master (bbs_id, bbs_ttl, bbs_type_cd, bbs_atrb_cd, atch_psblty_file_qty,"
                + " file_atch_psblty_yn, use_yn, hstry_mng_yn) VALUES (?, '본문 검색 검증', 'BBST01', 'BBSA02', 0, 'N', 'Y', 'Y')", bbsId);
        actAs(author);
    }

    @AfterEach
    void clean() {
        SecurityContextHolder.clearContext();
        jdbc.update("DELETE FROM tb_bbs_item WHERE bbs_id = ?", bbsId);
        jdbc.update("DELETE FROM tb_bbs_master WHERE bbs_id = ?", bbsId);
        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?, ?)", author, operator, otherOperator);
    }

    private String seedUser(String prefix) {
        String id = prefix + suffix;
        jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_user_info(esntl_id,user_id,user_nm,pswd,user_stts_cd,lck_yn,sbscrb_ymd) "
                + "VALUES(?,?,?,'!authentication-disabled!','P','N',to_char(CURRENT_DATE,'YYYYMMDD'))"), id, "L" + id, prefix + " 이름");
        return id;
    }

    private void actAs(String esntlId, String... permissions) {
        var principal = CustomUserDetails.builder().userId("L" + esntlId).esntlId(esntlId).enabled(true).lockAt("N")
                .groups(List.of()).permissions(List.of(permissions)).authorizationVersion("board-search-fixture").build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private Long write(String title, String html) {
        return write(title, html, null, null, "N");
    }

    private Long write(String title, String html, String from, String to, String secretYn) {
        return boards.createPost(author, new BoardSaveRequest(
                bbsId, title, html, from, to, null, null, null, null, secretYn, "Y", null, null));
    }

    @Test
    void periodIncludesLastMicrosecondButNotNextMidnight() {
        var midnight = LocalDate.of(2028, 3, 1).atStartOfDay();
        Long last = write("마지막", "본문");
        Long first = write("다음 날", "본문");
        jdbc.update("UPDATE tb_bbs_item SET crt_dt = ? WHERE pst_sn = ?", midnight.minusNanos(1_000), last);
        jdbc.update("UPDATE tb_bbs_item SET crt_dt = ? WHERE pst_sn = ?", midnight, first);

        var posts = boards.getBoardPosts(bbsId, "0", "", null, null, "2028-02-29", null, null,
                null, PageRequest.of(0, 1), BoardPostListFilter.NONE);
        assertThat(posts.getTotalElements()).isOne();
        assertThat(posts.getContent().getFirst().pstSn()).isEqualTo(last);
    }

    private List<BoardSearchHit> search(String keyword) {
        return boards.searchAcrossBoards(keyword, BoardService.GLOBAL_SEARCH_MAX_RESULTS).stream()
                .filter(hit -> bbsId.equals(hit.post().bbsId())).toList();
    }

    private List<String> titles(String keyword) {
        return search(keyword).stream().map(hit -> hit.post().pstTtl()).toList();
    }

    @ParameterizedTest(name = "{0} → {1}")
    @CsvSource(textBlock = """
            남은 연차는 사내 규정,  true
            연차는,                true
            첫 줄 둘째 줄,         true
            a&b 상사,              true
            VPN 접속,              true
            둘째 칸,               true
            기획실 배치도,         false
            100% 완료,             true
            1000 완료,             false
            strong,                false
            secret-link,           false
            nbsp,                  false
            첫 줄둘째,             false
            """)
    @DisplayName("편집기로 쓴 본문은 읽는 글자로 찾고, 태그 이름과 링크 주소·그림 설명으로는 찾지 않는다")
    void findsWhatTheReaderSees(String keyword, boolean found) {
        write("검색 " + suffix, "<p>남은 <strong>연</strong>차는 <a href=\"https://example.com/secret-link\">사내 규정</a>을&nbsp;보세요</p>"
                + "<p>첫 줄<br>둘째 줄</p><p>A&amp;B 상사 vpn 접속 100% 완료</p>"
                + "<table><tbody><tr><td>첫 칸</td><td>둘째 칸</td></tr></tbody></table>"
                + "<figure><img src=\"/api/v1/files/1/0\" alt=\"사진\"><figcaption>기획실 배치도</figcaption></figure>");

        assertThat(titles(keyword)).isEqualTo(found ? List.of("검색 " + suffix) : List.of());
    }

    @Test
    @DisplayName("따옴표 안의 > 는 태그의 끝이 아니다 — 그림의 설명이 본문에 남지 않는다")
    void quotedAngleBracketsDoNotEndTheTag() {
        assertThat(jdbc.queryForObject("SELECT fn_bbs_pst_srch_cn(?)", String.class,
                "<p title='1 > 0'>앞<b class=\"a>b\">가</b>운데</p><img src=\"/x\" alt=\"1 > 0 그림 설명\"><p>뒤 5 &gt; 3</p>"
                        + "<figure><figcaption title=\"a>b\">파일.png</figcaption></figure>"))
                .isEqualTo("앞가운데 뒤 5 > 3");
    }

    @Test
    @DisplayName("제목이 없는 옛 글도 본문으로 찾는다")
    void findsUntitledPostsByBody() {
        String word = "무제" + suffix;
        Long post = write("제목", "<p>" + word + "</p>");
        jdbc.update("UPDATE tb_bbs_item SET pst_ttl = NULL WHERE pst_sn = ?", post);

        assertThat(search(word)).singleElement().satisfies(hit -> assertThat(hit.excerpt()).contains(word));
    }

    @Test
    @DisplayName("제목이 맞는 글이 먼저이고, 본문만 맞는 글은 뒤에 발췌와 함께 나오며 같은 글은 한 번만 나온다")
    void titleMatchesComeFirstAndCarryNoExcerpt() {
        String keyword = "정산" + suffix;
        write("본문에만 있는 글", "<p>" + "앞".repeat(80) + keyword + "뒤".repeat(80) + "</p>");
        write(keyword + " 안내", "<p>" + keyword + " 절차</p>");

        List<BoardSearchHit> hits = search(keyword.toLowerCase());

        assertThat(hits).extracting(hit -> hit.post().pstTtl()).containsExactly(keyword + " 안내", "본문에만 있는 글");
        assertThat(hits.get(0).excerpt()).isNull();
        assertThat(hits.get(1).excerpt()).startsWith("…").contains(keyword).endsWith("…").hasSizeLessThan(130);
        assertThat(hits.get(1).post().bbsTtl()).isEqualTo("본문 검색 검증");
    }

    @Test
    @DisplayName("🔐 본문으로는 누구에게나 지금 게시 중인 공개 글만 찾는다 — 작성자의 비밀글도, 조회 대행 권한도 넓히지 않는다")
    void bodyStageFindsOnlyPublicPostsInTheirPostingPeriod() {
        String word = "본문말" + suffix;
        String html = "<p>" + word + "</p>";
        LocalDate today = LocalDate.now(ServiceTime.clock());
        jdbc.update("UPDATE tb_bbs_master SET rsvt_pstg_psblty_yn = 'Y', prvt_pst_plcy_cd = 'OPTIONAL' WHERE bbs_id = ?", bbsId);
        write("공개", html);
        write("비밀", html, null, null, "Y");
        write("예약", html, ymd(today.plusDays(2)), null, "N");
        Long expired = write("종료", html);
        jdbc.update("UPDATE tb_bbs_item SET pst_bgng_ymd = ?, pst_end_ymd = ? WHERE pst_sn = ?",
                ymd(today.minusDays(9)), ymd(today.minusDays(1)), expired);
        Long removed = write("지움", html);
        jdbc.update("UPDATE tb_bbs_item SET use_yn = 'N' WHERE pst_sn = ?", removed);

        assertThat(titles(word)).as("작성자").containsExactly("공개");
        assertThat(titles("비밀")).as("제목은 지금처럼 자기 비밀글도 찾는다").containsExactly("비밀");
        actAs(operator, "BOARD_READ_ALL");
        assertThat(titles(word)).as("조회 대행 권한").containsExactly("공개");

        jdbc.update("UPDATE tb_bbs_master SET use_yn = 'N' WHERE bbs_id = ?", bbsId);
        assertThat(titles(word)).as("사용 안 함 게시판").isEmpty();
        // 커뮤니티를 뺀 구성에는 그 표와 외래키가 없다. 그래도 커뮤니티에 딸린 게시판의 표시는 남으므로 같은 조건을 본다.
        boolean communities = Boolean.TRUE.equals(jdbc.queryForObject("SELECT to_regclass('tb_cmnty_info') IS NOT NULL", Boolean.class));
        Long community = !communities ? Long.valueOf(1L)
                : jdbc.queryForObject("INSERT INTO tb_cmnty_info (cmnty_nm, use_yn) VALUES ('검색 제외', 'Y') RETURNING cmnty_sn", Long.class);
        jdbc.update("UPDATE tb_bbs_master SET use_yn = 'Y', cmnty_sn = ? WHERE bbs_id = ?", community, bbsId);
        assertThat(titles(word)).as("커뮤니티 게시판").isEmpty();
        jdbc.update("UPDATE tb_bbs_master SET cmnty_sn = NULL WHERE bbs_id = ?", bbsId);
        if (communities) {
            jdbc.update("DELETE FROM tb_cmnty_info WHERE cmnty_sn = ?", community);
        }
        assertThat(titles(word)).as("되돌리면 다시 찾는다").containsExactly("공개");
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', quoteCharacter = '"', value = {
            "그대로 두면 발췌와 함께 나온다            | UPDATE tb_bbs_item SET inq_cnt = 1 WHERE pst_sn = ?                       | 1",
            "비밀글로 바꾸며 본문도 고침              | UPDATE tb_bbs_item SET scrt_yn = 'Y', pst_cn = '<p>새 비밀 %s</p>' WHERE pst_sn = ? | 0",
            "공개인 채로 그 말을 지움                 | UPDATE tb_bbs_item SET pst_cn = '<p>다른 말</p>' WHERE pst_sn = ?          | 0",
            "글을 내림                                | UPDATE tb_bbs_item SET use_yn = 'N' WHERE pst_sn = ?                     | 0",
    })
    @DisplayName("🔐 글을 고른 뒤 발췌를 읽기 전에 바뀐 글은 새 본문을 보이지 않고 결과에서 빠진다")
    void excerptIsReadUnderTheSameConditions(String name, String change, int expected) {
        String word = "사이" + suffix;
        Long post = write("공개 글", "<p>" + word + " 원래 본문</p>");
        AtomicInteger queries = new AtomicInteger();
        EntityManager changedBetween = (EntityManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] { EntityManager.class },
                (proxy, method, args) -> {
                    if (method.getName().equals("createQuery") && queries.incrementAndGet() == 2) {
                        jdbc.update(change.formatted(word), post);
                    }
                    try {
                        return method.invoke(entityManager, args);
                    } catch (InvocationTargetException failure) {
                        throw failure.getCause();
                    }
                });

        List<BoardBodyMatch> found = new BoardRepositoryImpl(changedBetween, vendorSql)
                .findBodyMatches(word, ymd(LocalDate.now(ServiceTime.clock())), 20);

        assertThat(queries).as("고르는 질의와 발췌를 읽는 질의").hasValue(2);
        assertThat(found).hasSize(expected).allSatisfy(match -> assertThat(match.text()).isEqualTo(word + " 원래 본문"));
    }

    @Test
    @DisplayName("게시판 목록의 본문 검색도 보이는 글자로 찾되 볼 수 있는 범위는 그대로다")
    void boardListContentSearchUsesTheSameText() {
        jdbc.update("UPDATE tb_bbs_master SET prvt_pst_plcy_cd = 'OPTIONAL' WHERE bbs_id = ?", bbsId);
        write("공개", "<p>예<strong>산</strong> 편성</p>");
        write("비밀", "<p>예<strong>산</strong> 편성</p>", null, null, "Y");

        assertThat(listed("예산 편성")).as("작성자는 자기 비밀글도 찾는다").containsExactlyInAnyOrder("공개", "비밀");
        assertThat(listed("strong")).isEmpty();
        actAs(operator);
        assertThat(listed("예산 편성")).containsExactly("공개");
    }

    private List<String> listed(String keyword) {
        return boards.getBoardPosts(bbsId, "1", keyword, null, null, null, null, null, null, PageRequest.of(0, 10), nuri.business.service.board.dto.BoardPostListFilter.NONE)
                .getContent().stream().map(BoardDto::pstTtl).toList();
    }

    @Test
    @DisplayName("🔐 고칠 때마다 고치기 전 내용이 남고, 작성자는 모두·고친 운영자는 자기 것만 본다")
    void revisionsAreKeptAndShownToTheAuthorAndTheEditor() {
        Long post = write("첫 제목", "<p>첫 본문</p>");
        edit(post, "둘째 제목", "<p>둘째 본문</p>", "N");
        actAs(operator, "BOARD_READ", "BOARD_UPDATE_ALL");
        edit(post, "셋째 제목", "<p>셋째 본문</p>", "N");

        assertThat(boards.getPostRevisions(bbsId, post)).as("운영자는 자기가 고친 것만").singleElement().satisfies(row -> {
            assertThat(row.pstTtl()).isEqualTo("둘째 제목");
            assertThat(row.editorName()).isEqualTo("BSO 이름");
            assertThat(row.deletable()).isFalse();
        });
        actAs(otherOperator, "BOARD_UPDATE_ALL");
        assertThat(boards.getPostRevisions(bbsId, post)).as("고치지 않은 운영자").isEmpty();

        actAs(author);
        List<BoardRevisionDto> rows = boards.getPostRevisions(bbsId, post);
        assertThat(rows).extracting(BoardRevisionDto::pstTtl).containsExactly("둘째 제목", "첫 제목");
        Long byOperator = rows.get(0).pstRvsnSn();
        Long byAuthor = rows.get(1).pstRvsnSn();
        assertThat(boards.getPostRevision(bbsId, post, byAuthor).pstCn()).isEqualTo("<p>첫 본문</p>");

        actAs(operator, "BOARD_READ", "BOARD_UPDATE_ALL");
        assertCode(() -> boards.getPostRevision(bbsId, post, byAuthor), CommonErrorCode.RESOURCE_NOT_FOUND);
        assertCode(() -> boards.deletePostRevision(bbsId, post, byOperator), CommonErrorCode.ACCESS_DENIED);
        actAs(operator);
        assertCode(() -> boards.getPostRevisions(bbsId, post), CommonErrorCode.ACCESS_DENIED);

        actAs(author);
        boards.deletePostRevision(bbsId, post, byAuthor);
        assertThat(boards.getPostRevisions(bbsId, post)).extracting(BoardRevisionDto::pstRvsnSn).containsExactly(byOperator);
        boards.deletePost(bbsId, post, author);
        assertThat(count(post)).as("글을 지우면 이력도 지운다").isZero();
    }

    @Test
    @DisplayName("비밀글이 걸친 저장·바뀐 것이 없는 저장·거부된 저장은 남기지 않고, 끄면 그때부터 남기지 않는다")
    void whatIsNotKept() {
        jdbc.update("UPDATE tb_bbs_master SET prvt_pst_plcy_cd = 'OPTIONAL' WHERE bbs_id = ?", bbsId);
        Long post = write("제목", "<p>본문</p>");
        edit(post, "제목", "<p>본문</p>", "N");
        assertThatThrownBy(() -> boards.updatePost(bbsId, post, request("늦은 제목", "<p>x</p>", "N", -1)))
                .isInstanceOf(BusinessException.class);
        edit(post, "비밀로", "<p>비밀 본문</p>", "Y");
        edit(post, "공개로", "<p>공개 본문</p>", "N");
        assertThat(count(post)).isZero();

        edit(post, "또 고침", "<p>공개 본문</p>", "N");
        assertThat(count(post)).isEqualTo(1);
        jdbc.update("UPDATE tb_bbs_master SET hstry_mng_yn = 'N' WHERE bbs_id = ?", bbsId);
        edit(post, "끈 뒤", "<p>공개 본문</p>", "N");
        assertThat(count(post)).as("남은 이력은 그대로다").isEqualTo(1);
    }

    @Test
    @DisplayName("글마다 최근 30개만 남는다")
    void keepsThirty() {
        Long post = write("0", "<p>본문</p>");
        for (int i = 1; i <= 33; i++) {
            edit(post, String.valueOf(i), "<p>본문</p>", "N");
        }

        assertThat(boards.getPostRevisions(bbsId, post)).hasSize(30).first().extracting(BoardRevisionDto::pstTtl).isEqualTo("32");
        assertThat(boards.getPostRevisions(bbsId, post)).last().extracting(BoardRevisionDto::pstTtl).isEqualTo("3");
    }

    @Test
    @DisplayName("🔐 작성자 계정을 지우면 그 글의 이력도 지운다 — 고친 사람의 계정만 지우면 남는다")
    void deletingTheAuthorAccountRemovesTheRevisions() {
        Long post = write("첫 제목", "<p>첫 본문</p>");
        actAs(operator, "BOARD_READ", "BOARD_UPDATE_ALL");
        edit(post, "둘째 제목", "<p>둘째 본문</p>", "N");
        TransactionTemplate tx = new TransactionTemplate(transactionManager);

        tx.executeWithoutResult(status -> events.publishEvent(new UserDeletionEvent(List.of(operator))));
        assertThat(count(post)).isEqualTo(1);
        tx.executeWithoutResult(status -> events.publishEvent(new UserDeletionEvent(List.of(author))));
        assertThat(count(post)).isZero();
    }

    @Test
    @DisplayName("🔐 계정을 지우는 사이에 저장하던 남의 수정은 거부되고, 그 수정이 남기려던 이력도 남지 않는다")
    void anEditInFlightCannotLeaveARevisionBehindTheAccountDeletion() {
        Long post = write("첫 제목", "<p>첫 본문</p>");
        actAs(operator, "BOARD_READ", "BOARD_UPDATE_ALL");
        TransactionTemplate editing = new TransactionTemplate(transactionManager);
        TransactionTemplate deleting = new TransactionTemplate(transactionManager);
        deleting.setPropagationBehavior(TransactionTemplate.PROPAGATION_REQUIRES_NEW);

        assertThatThrownBy(() -> editing.executeWithoutResult(status -> {
            edit(post, "둘째 제목", "<p>둘째 본문</p>", "N");
            assertThat(count(post)).as("이력은 이미 넣었고 글은 아직 쓰지 않았다").isEqualTo(1);
            deleting.executeWithoutResult(inner -> events.publishEvent(new UserDeletionEvent(List.of(author))));
        })).isInstanceOf(org.springframework.dao.OptimisticLockingFailureException.class);

        assertThat(count(post)).isZero();
        assertThat(jdbc.queryForObject("SELECT pst_ttl FROM tb_bbs_item WHERE pst_sn = ?", String.class, post)).isEqualTo("첫 제목");
    }

    @Test
    @DisplayName("🔐 볼 수 없는 예약 글을 고친 운영자는 덮어쓴 내용을 이력으로 받지 못하고, 작성자는 되찾는다")
    void blindEditDoesNotRevealTheOldContent() {
        jdbc.update("UPDATE tb_bbs_master SET rsvt_pstg_psblty_yn = 'Y' WHERE bbs_id = ?", bbsId);
        Long post = write("예약 제목", "<p>예약 본문</p>", ymd(LocalDate.now(ServiceTime.clock()).plusDays(2)), null, "N");
        actAs(operator, "BOARD_READ", "BOARD_UPDATE_ALL");
        edit(post, "덮어쓴 제목", "<p>x</p>", "N");
        assertThat(boards.getPostRevisions(bbsId, post)).isEmpty();

        actAs(author);
        List<BoardRevisionDto> rows = boards.getPostRevisions(bbsId, post);
        assertThat(rows).singleElement().satisfies(row -> {
            assertThat(row.pstTtl()).isEqualTo("예약 제목");
            assertThat(row.editorName()).isNull();
        });
        actAs(operator, "BOARD_READ", "BOARD_UPDATE_ALL");
        assertCode(() -> boards.getPostRevision(bbsId, post, rows.get(0).pstRvsnSn()), CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("버전이 비어 있는 옛 글은 작성자 계정을 지워도 비어 있는 채로 남아 계속 고칠 수 없다")
    void accountDeletionKeepsUnversionedPostsLocked() {
        Long post = write("옛 글", "<p>본문</p>");
        String clearVersion = "UPDATE tb_bbs_item SET version = NULL WHERE pst_sn = ?";
        // 제약 도입 전의 옛 글은 격리 PostgreSQL 트랜잭션 안에서만 재현하고 DDL 까지 되돌린다.
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            status.setRollbackOnly();
            jdbc.execute("ALTER TABLE tb_bbs_item ALTER COLUMN version DROP NOT NULL");
            jdbc.update(clearVersion, post);
            events.publishEvent(new UserDeletionEvent(List.of(author)));

            assertThat(jdbc.queryForObject("SELECT user_id FROM tb_bbs_item WHERE pst_sn = ?", String.class, post))
                    .isEqualTo(Constants.User.SYSTEM_ADMIN_ESNTL_ID);
            assertThat(jdbc.queryForObject("SELECT version FROM tb_bbs_item WHERE pst_sn = ?", Integer.class, post)).isNull();
            actAs(operator, "BOARD_READ", "BOARD_UPDATE_ALL");
            assertCode(() -> edit(post, "고침", "<p>본문</p>", "N"), CommonErrorCode.INVALID_STATE);
        });
        assertThatThrownBy(() -> jdbc.update(clearVersion, post))
                .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
    }

    @Test
    @DisplayName("기존 NULL 글이 남아 검증이 멈추면 작성자 삭제도 버전 갱신에서 막힌다")
    void stagedCheckStopsAccountDeletionOnAnInvalidPost() {
        Long post = write("옛 글", "<p>본문</p>");
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            status.setRollbackOnly();
            jdbc.execute("ALTER TABLE tb_bbs_item ALTER COLUMN version DROP NOT NULL");
            jdbc.update("UPDATE tb_bbs_item SET version = NULL WHERE pst_sn = ?", post);
            jdbc.execute("ALTER TABLE tb_bbs_item ADD CONSTRAINT ck_tb_bbs_item_version_nn CHECK (version IS NOT NULL) NOT VALID");
            assertThatThrownBy(() -> events.publishEvent(new UserDeletionEvent(List.of(author))))
                    .rootCause().isInstanceOfSatisfying(java.sql.SQLException.class, error -> {
                        assertThat(error.getSQLState()).isEqualTo("23514");
                        assertThat(error.getMessage()).contains("ck_tb_bbs_item_version_nn");
                    });
        });
        assertThat(jdbc.queryForObject("SELECT user_id FROM tb_bbs_item WHERE pst_sn = ?", String.class, post)).isEqualTo(author);
    }

    private void edit(Long post, String title, String html, String secretYn) {
        Integer version = jdbc.queryForObject("SELECT version FROM tb_bbs_item WHERE pst_sn = ?", Integer.class, post);
        boards.updatePost(bbsId, post, request(title, html, secretYn, version));
    }

    private BoardSaveRequest request(String title, String html, String secretYn, Integer version) {
        return new BoardSaveRequest(bbsId, title, html, null, null, null, null, null, null, secretYn, "Y", null, version);
    }

    private long count(Long post) {
        return jdbc.queryForObject("SELECT count(*) FROM tb_bbs_item_rvsn WHERE pst_sn = ?", Long.class, post);
    }

    private static String ymd(LocalDate date) {
        return date.format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    private static void assertCode(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, CommonErrorCode code) {
        assertThatThrownBy(call).isInstanceOfSatisfying(BusinessException.class,
                failure -> assertThat(failure.getErrorCode()).isEqualTo(code));
    }
}
