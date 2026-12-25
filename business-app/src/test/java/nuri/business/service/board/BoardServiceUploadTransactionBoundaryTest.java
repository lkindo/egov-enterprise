package nuri.business.service.board;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import nuri.business.core.config.BoardIdProperties;
import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardMaster;
import nuri.business.domain.board.BoardMasterRepository;
import nuri.business.domain.board.BoardRecommendationRepository;
import nuri.business.domain.board.BoardRepository;
import nuri.business.domain.user.exception.UserErrorCode;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.board.dto.BoardMapperImpl;
import nuri.business.service.board.dto.BoardSaveRequest;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.FileService;
import nuri.business.service.user.UserService;
import nuri.foundation.core.community.CommunityBoardAccessPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.MockedStatic;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

class BoardServiceUploadTransactionBoundaryTest {

    private final BoardRepository boardRepository = mock(BoardRepository.class);
    private final BoardMasterRepository boardMasterRepository = mock(BoardMasterRepository.class);
    private final UserService userService = mock(UserService.class);
    private final FileService fileService = mock(FileService.class);
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy = mock(AttachmentAssignmentPolicy.class);
    private final ApplicationEventPublisher eventPublisher = mock(ApplicationEventPublisher.class);
    private final BoardViewCountService viewCountService = mock(BoardViewCountService.class);
    private final CommunityBoardAccessPort communityBoardAccess = mock(CommunityBoardAccessPort.class);
    private final BoardRecommendationRepository recommendationRepository = mock(BoardRecommendationRepository.class);
    private final nuri.business.domain.board.BoardRevisionRepository revisionRepository =
            mock(nuri.business.domain.board.BoardRevisionRepository.class);
    private final RecordingTransactionManager txManager = new RecordingTransactionManager();

    private BoardService boardService;
    private MockedStatic<SecurityUtil> securityUtilMock;

    @BeforeEach
    void setUp() {
        securityUtilMock = mockStatic(SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS);
        securityUtilMock.when(() -> SecurityUtil.hasPermission(anyString())).thenReturn(false);
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("user1"));

        boardService = new BoardService(
                boardRepository, boardMasterRepository, userService, fileService,
                attachmentAssignmentPolicy, eventPublisher, new SimpleMeterRegistry(),
                viewCountService, new BoardMapperImpl(), new BoardIdProperties(),
                recommendationRepository, revisionRepository, communityBoardAccess, txManager);
    }

    @AfterEach
    void tearDown() {
        securityUtilMock.close();
    }

    @Test
    @DisplayName("createPostWithFiles 는 prepareBoardFiles 를 TX 밖에서 실행하고 Phase 3 실패 시 롤백·보상 정리한다")
    void createPostWithFilesIsolatesPrepareOutsideTxAndCompensatesOnRollback() throws IOException {
        BoardMaster master = BoardMaster.builder().bbsId("BBS_01").fileAtchPsbltyYn("Y").build();
        given(boardMasterRepository.findById("BBS_01")).willReturn(Optional.of(master));
        given(boardMasterRepository.findByIdWithPessimisticLock("BBS_01")).willReturn(Optional.of(master));
        MultipartFile file = mock(MultipartFile.class);
        List<MultipartFile> files = List.of(file);
        FileService.PreparedBoardUpload prepared = mock(FileService.PreparedBoardUpload.class);

        List<Boolean> prepareTxActive = new ArrayList<>();
        given(fileService.prepareBoardFiles(null, files)).willAnswer(inv -> {
            prepareTxActive.add(TransactionSynchronizationManager.isActualTransactionActive());
            return prepared;
        });
        given(fileService.commitPreparedBoardUpload(prepared)).willReturn(701L);
        given(userService.getUserById("user1")).willThrow(new BusinessException(UserErrorCode.USER_NOT_FOUND));

        BoardSaveRequest request = new BoardSaveRequest(
                "BBS_01", "제목", "본문", null, null, null, null, null, null, null, null, null, null);

        assertThatThrownBy(() -> boardService.createPostWithFiles("user1", request, files))
                .isInstanceOf(BusinessException.class);

        assertThat(prepareTxActive).containsExactly(false);
        assertThat(txManager.readOnlyFlags).containsExactly(true, false);
        assertThat(txManager.rollbacks).isEqualTo(1);
        assertThat(txManager.commits).isEqualTo(1);
        verify(fileService).compensatePreparedBoardUpload(eq(prepared), any(RuntimeException.class));
        verify(boardRepository, never()).save(any());
    }

    @Test
    @DisplayName("updatePostWithFiles 는 이력을 남기는 게시판에서 쓰기 단계에 한 번만 고치기 전 내용을 남긴다")
    void updatePostWithFilesKeepsOneRevision() throws IOException {
        BoardMaster master = BoardMaster.builder().bbsId("BBS_01").fileAtchPsbltyYn("Y").build();
        master.changeRevisionHistory("Y");
        given(boardMasterRepository.findById("BBS_01")).willReturn(Optional.of(master));
        Board board = Board.builder().bbsId("BBS_01").pstSn(1L).userId("user1").atchFileSn(88L).pstTtl("옛 제목").pstCn("옛 본문").build();
        ReflectionTestUtils.setField(board, "version", 0);
        given(boardRepository.findById(1L)).willReturn(Optional.of(board));
        List<MultipartFile> files = List.of(mock(MultipartFile.class));
        FileService.PreparedBoardUpload prepared = mock(FileService.PreparedBoardUpload.class);
        given(fileService.prepareBoardFiles(88L, files)).willReturn(prepared);
        given(fileService.commitPreparedBoardUpload(prepared)).willReturn(88L);
        List<Boolean> readOnlyWhenSaved = new ArrayList<>();
        given(revisionRepository.save(any())).willAnswer(call -> {
            readOnlyWhenSaved.add(TransactionSynchronizationManager.isCurrentTransactionReadOnly());
            return call.getArgument(0);
        });

        boardService.updatePostWithFiles("BBS_01", 1L, new BoardSaveRequest(
                "BBS_01", "새 제목", "새 본문", null, null, null, null, null, null, null, null, null, 0), files);

        assertThat(readOnlyWhenSaved).containsExactly(false);
        assertThat(board.getPstTtl()).isEqualTo("새 제목");
    }

    @Test
    @DisplayName("updatePostWithFiles 는 TX 밖 스테이징 뒤 409 충돌 시 메타데이터 커밋 없이 롤백·보상한다")
    void updatePostWithFilesCompensatesPreparedFilesWithoutCommittingOn409Conflict() throws IOException {
        BoardMaster master = BoardMaster.builder().bbsId("BBS_01").fileAtchPsbltyYn("Y").build();
        given(boardMasterRepository.findById("BBS_01")).willReturn(Optional.of(master));

        Board phase1Board = Board.builder().bbsId("BBS_01").pstSn(1L).userId("user1").atchFileSn(88L).build();
        ReflectionTestUtils.setField(phase1Board, "version", 0);
        Board phase3Board = Board.builder().bbsId("BBS_01").pstSn(1L).userId("user1").atchFileSn(88L).build();
        ReflectionTestUtils.setField(phase3Board, "version", 1); // 다른 요청이 먼저 수정함
        given(boardRepository.findById(1L))
                .willReturn(Optional.of(phase1Board))
                .willReturn(Optional.of(phase3Board));

        MultipartFile file = mock(MultipartFile.class);
        List<MultipartFile> files = List.of(file);
        FileService.PreparedBoardUpload prepared = mock(FileService.PreparedBoardUpload.class);
        List<Boolean> prepareTxActive = new ArrayList<>();
        given(fileService.prepareBoardFiles(88L, files)).willAnswer(inv -> {
            prepareTxActive.add(TransactionSynchronizationManager.isActualTransactionActive());
            return prepared;
        });

        BoardSaveRequest request = new BoardSaveRequest(
                "BBS_01", "제목", "본문", null, null, null, null, null, null, null, null, null, 0);

        assertThatThrownBy(() -> boardService.updatePostWithFiles("BBS_01", 1L, request, files))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(prepareTxActive).containsExactly(false);
        assertThat(txManager.readOnlyFlags).containsExactly(true, false);
        assertThat(txManager.rollbacks).isEqualTo(1);
        verify(fileService, never()).commitPreparedBoardUpload(any());
        verify(fileService).compensatePreparedBoardUpload(eq(prepared), any(RuntimeException.class));
    }

    private static final class RecordingTransactionManager extends AbstractPlatformTransactionManager {
        private final List<Boolean> readOnlyFlags = new ArrayList<>();
        private int commits;
        private int rollbacks;

        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {
            readOnlyFlags.add(definition.isReadOnly());
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) {
            commits++;
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) {
            rollbacks++;
        }
    }
}
