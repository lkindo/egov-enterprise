package nuri.business.service.board;

import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardMaster;
import nuri.business.domain.board.BoardRevision;
import nuri.business.domain.board.BoardRevisionRepository;
import nuri.business.domain.board.BoardRevisionRow;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.board.dto.BoardRevisionDto;
import nuri.foundation.constants.Constants;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import org.mockito.MockedStatic;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.stream.LongStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.CALLS_REAL_METHODS;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

@DisplayName("글의 수정 이력(ADR-0077) — 남기는 조건과 볼 수 있는 사람")
class BoardRevisionTest {

    private static final String AUTHOR = "ESNTL_AUTHOR";
    private static final String OPERATOR = "ESNTL_OPERATOR";
    private static final String TODAY = "20261225";

    private final BoardRevisionRepository repository = mock(BoardRevisionRepository.class);
    private final BoardRevisionSupport revisions = new BoardRevisionSupport(repository);
    private MockedStatic<SecurityUtil> security;

    @BeforeEach
    void setUp() {
        security = mockStatic(SecurityUtil.class, CALLS_REAL_METHODS);
        security.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("login"));
        actAs(AUTHOR);
    }

    @AfterEach
    void tearDown() {
        security.close();
    }

    private void actAs(String esntlId) {
        security.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of(esntlId));
    }

    private static BoardMaster board(boolean keeps) {
        BoardMaster master = BoardMaster.builder().bbsId("BBS_01").build();
        master.changeRevisionHistory(keeps ? "Y" : "N");
        return master;
    }

    private static Board post(String userId, String secretYn) {
        return Board.builder().pstSn(7L).bbsId("BBS_01").userId(userId).pstTtl("옛 제목").pstCn("<p>옛 본문</p>").scrtYn(secretYn).useYn("Y").build();
    }

    private static BoardRevision revision(long sn, String editor) {
        BoardRevision revision = BoardRevision.before(post(AUTHOR, "N"), editor, "login", LocalDateTime.of(2026, 12, 25, 14, 3));
        ReflectionTestUtils.setField(revision, "pstRvsnSn", sn);
        return revision;
    }

    @Test
    @DisplayName("켜진 게시판에서 고치기 직전의 제목과 본문, 고친 사람을 남긴다")
    void recordsTheContentBeforeTheEdit() {
        actAs(OPERATOR);
        security.when(() -> SecurityUtil.hasPermission("BOARD_READ")).thenReturn(true);

        revisions.recordBefore(board(true), post(AUTHOR, "N"), "새 제목", "<p>새 본문</p>", "N", TODAY);

        ArgumentCaptor<BoardRevision> saved = ArgumentCaptor.forClass(BoardRevision.class);
        verify(repository).save(saved.capture());
        assertThat(saved.getValue().getPstSn()).isEqualTo(7L);
        assertThat(saved.getValue().getPstTtl()).isEqualTo("옛 제목");
        assertThat(saved.getValue().getPstCn()).isEqualTo("<p>옛 본문</p>");
        assertThat(saved.getValue().getChgUserIdntfr()).as("작성자가 아니라 고친 사람이다").isEqualTo(OPERATOR);
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', value = {
            "예약 글을 조회 대행 권한 없이        | 20261226 |          | true  | false | false",
            "종료된 글을 조회 대행 권한 없이      | 20261201 | 20261224 | true  | false | false",
            "게시 중인 글을 조회 대행 권한 없이   | 20261201 | 20261225 | true  | false | true",
            "예약 글을 조회 대행 권한으로         | 20261226 |          | true  | true  | true",
            "게시 중인 글을 조회 권한 없이        | 20261201 | 20261225 | false | false | false",
            "게시 중인 글을 조회 대행 권한만으로  | 20261201 | 20261225 | false | true  | false",
    })
    @DisplayName("🔐 볼 수 없는 채로 고친 사람은 고친 사람으로 적지 않는다 — 이력으로 이전 내용을 받아 가지 못한다")
    void editorWhoCouldNotReadIsNotNamed(String name, String from, String to, boolean read, boolean readAll, boolean named) {
        actAs(OPERATOR);
        security.when(() -> SecurityUtil.hasPermission("BOARD_READ")).thenReturn(read);
        security.when(() -> SecurityUtil.hasPermission("BOARD_READ_ALL")).thenReturn(readAll);
        Board post = Board.builder().pstSn(7L).bbsId("BBS_01").userId(AUTHOR).pstTtl("옛 제목").pstCn("<p>옛 본문</p>").scrtYn("N").useYn("Y")
                .pstBgngYmd(from).pstEndYmd(to).build();

        revisions.recordBefore(board(true), post, "새 제목", "<p>새 본문</p>", "N", TODAY);

        ArgumentCaptor<BoardRevision> saved = ArgumentCaptor.forClass(BoardRevision.class);
        verify(repository).save(saved.capture());
        assertThat(saved.getValue().getChgUserIdntfr()).isEqualTo(named ? OPERATOR : null);
        assertThat(saved.getValue().getPstTtl()).as("작성자는 되찾는다").isEqualTo("옛 제목");
    }

    @ParameterizedTest
    @CsvSource({ OPERATOR + "," + AUTHOR, Constants.User.SYSTEM_ADMIN_ESNTL_ID + "," + Constants.User.SYSTEM_ADMIN_ESNTL_ID })
    @DisplayName("🔐 사용 여부가 빈 옛 글은 상세로 열 수 없으므로, 고친 사람을 적지 않는다 — 탈퇴한 사람의 글을 넘겨받은 시스템 계정도 같다")
    void editorOfAPostWithoutUseFlagIsNotNamed(String editor, String owner) {
        actAs(editor);
        security.when(() -> SecurityUtil.hasPermission("BOARD_READ")).thenReturn(true);
        Board post = post(owner, "N");
        ReflectionTestUtils.setField(post, "useYn", null);

        revisions.recordBefore(board(true), post, "새 제목", "<p>새 본문</p>", "N", TODAY);

        ArgumentCaptor<BoardRevision> saved = ArgumentCaptor.forClass(BoardRevision.class);
        verify(repository).save(saved.capture());
        assertThat(saved.getValue().getChgUserIdntfr()).isNull();
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', value = {
            "꺼진 게시판               | false | N | N | 새 제목 | <p>새 본문</p>",
            "제목과 본문이 그대로       | true  | N | N | 옛 제목 | <p>옛 본문</p>",
            "비밀글을 공개로 바꾸는 저장 | true  | Y | N | 새 제목 | <p>새 본문</p>",
            "공개 글을 비밀글로 바꿈    | true  | N | Y | 새 제목 | <p>새 본문</p>",
    })
    @DisplayName("남기지 않는 저장")
    void skips(String name, boolean keeps, String before, String after, String title, String content) {
        revisions.recordBefore(board(keeps), post(AUTHOR, before), title, content, after, TODAY);

        verifyNoInteractions(repository);
    }

    @ParameterizedTest
    @CsvSource({ "새 제목,<p>옛 본문</p>", "옛 제목,<p>새 본문</p>" })
    @DisplayName("제목이나 본문 하나만 달라져도 남긴다")
    void recordsWhenEitherChanges(String title, String content) {
        revisions.recordBefore(board(true), post(AUTHOR, "N"), title, content, "N", TODAY);

        verify(repository).save(any(BoardRevision.class));
    }

    @Test
    @DisplayName("글마다 최근 30개만 두고 가장 오래된 것부터 지운다")
    void keepsTheNewestThirty() {
        given(repository.findIdsNewestFirst(7L)).willReturn(LongStream.rangeClosed(1, 32).map(i -> 33 - i).boxed().toList());

        revisions.recordBefore(board(true), post(AUTHOR, "N"), "새 제목", "x", "N", TODAY);

        verify(repository).deleteByIds(List.of(2L, 1L));
    }

    @Test
    @DisplayName("30개까지는 지우지 않는다")
    void keepsExactlyThirty() {
        given(repository.findIdsNewestFirst(7L)).willReturn(LongStream.rangeClosed(1, 30).boxed().toList());

        revisions.recordBefore(board(true), post(AUTHOR, "N"), "새 제목", "x", "N", TODAY);

        verify(repository, never()).deleteByIds(any());
    }

    @Test
    @DisplayName("🔐 작성자는 모두 보고 지울 수 있다")
    void authorSeesEverything() {
        given(repository.findAllRows(7L)).willReturn(List.of(new BoardRevisionRow(3L, "옛 제목", "홍길동", LocalDateTime.MIN)));

        assertThat(revisions.list(post(AUTHOR, "N"))).extracting(BoardRevisionDto::pstRvsnSn, BoardRevisionDto::deletable)
                .containsExactly(org.assertj.core.groups.Tuple.tuple(3L, true));
    }

    @Test
    @DisplayName("🔐 남의 글을 고칠 수 있는 운영자는 자기가 고친 것만 보고 지우지 못한다")
    void operatorSeesOnlyOwnEdits() {
        actAs(OPERATOR);
        given(repository.findRowsEditedBy(7L, OPERATOR)).willReturn(List.of(new BoardRevisionRow(4L, "옛 제목", null, LocalDateTime.MIN)));
        given(repository.findByPstRvsnSnAndPstSn(4L, 7L)).willReturn(Optional.of(revision(4L, OPERATOR)));
        given(repository.findByPstRvsnSnAndPstSn(3L, 7L)).willReturn(Optional.of(revision(3L, AUTHOR)));

        assertThat(revisions.list(post(AUTHOR, "N"))).extracting(BoardRevisionDto::deletable).containsExactly(false);
        verify(repository, never()).findAllRows(any());
        assertThat(revisions.get(post(AUTHOR, "N"), 4L).pstTtl()).isEqualTo("옛 제목");
        assertNotFound(() -> revisions.get(post(AUTHOR, "N"), 3L));
        assertNotFound(() -> revisions.delete(post(AUTHOR, "N"), 3L));
        assertThatThrownBy(() -> revisions.delete(post(AUTHOR, "N"), 4L)).isInstanceOf(BusinessException.class)
                .extracting(error -> ((BusinessException) error).getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED);
        verify(repository, never()).deleteByIds(any());
    }

    @Test
    @DisplayName("🔐 삭제된 계정의 글을 넘겨받은 시스템 계정은 작성자로 치지 않는다")
    void systemAccountIsNotAnAuthor() {
        String system = Constants.User.SYSTEM_ADMIN_ESNTL_ID;
        actAs(system);
        given(repository.findByPstRvsnSnAndPstSn(3L, 7L)).willReturn(Optional.of(revision(3L, AUTHOR)));

        assertThat(revisions.list(post(system, "N"))).isEmpty();
        verify(repository, never()).findAllRows(any());
        assertNotFound(() -> revisions.get(post(system, "N"), 3L));
    }

    @Test
    @DisplayName("다른 글의 이력 번호는 없는 이력이다")
    void revisionOfAnotherPostIsNotFound() {
        given(repository.findByPstRvsnSnAndPstSn(9L, 7L)).willReturn(Optional.empty());

        assertNotFound(() -> revisions.get(post(AUTHOR, "N"), 9L));
        assertNotFound(() -> revisions.delete(post(AUTHOR, "N"), 9L));
    }

    @Test
    @DisplayName("이전 본문도 조회 때 정제한다")
    void sanitizesOldContent() {
        BoardRevision unsafe = revision(3L, AUTHOR);
        ReflectionTestUtils.setField(unsafe, "pstCn", "<p>본문</p><script>alert(1)</script>");
        given(repository.findByPstRvsnSnAndPstSn(3L, 7L)).willReturn(Optional.of(unsafe));

        assertThat(revisions.get(post(AUTHOR, "N"), 3L).pstCn()).isEqualTo("<p>본문</p>");
    }

    private static void assertNotFound(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call).isInstanceOf(BusinessException.class)
                .extracting(error -> ((BusinessException) error).getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);
    }
}
