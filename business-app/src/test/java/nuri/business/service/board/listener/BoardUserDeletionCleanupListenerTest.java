package nuri.business.service.board.listener;

import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.verifyNoInteractions;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import nuri.business.domain.board.BoardRepository;
import nuri.business.domain.board.BoardRevisionRepository;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.constants.Constants;

/**
 * 댓글 재귀속 검증은 {@code CommentUserDeletionCleanupListenerTest} 로 이관됐다
 * (board→comment 결합 역전, GAP-ARCH-001).
 */
@ExtendWith(MockitoExtension.class)
class BoardUserDeletionCleanupListenerTest {

    @Mock
    private BoardRepository boardRepository;

    @Mock
    private BoardRevisionRepository revisionRepository;

    @InjectMocks
    private BoardUserDeletionCleanupListener listener;

    @Test
    void reassignsBoardOwners() {
        List<String> esntlIds = List.of("user-1", "user-2");

        listener.onUserDeletion(new UserDeletionEvent(esntlIds));

        // 작성자를 옮긴 뒤에 지우면 그 사람들의 글을 찾지 못해 이력이 시스템 계정의 글에 남는다.
        InOrder order = inOrder(revisionRepository, boardRepository);
        order.verify(boardRepository).advanceVersionByUserIdIn(esntlIds);
        order.verify(revisionRepository).deleteByPostAuthorIn(esntlIds);
        order.verify(boardRepository).reassignAuthorByUserIdIn(esntlIds, Constants.User.SYSTEM_ADMIN_ESNTL_ID);
    }

    @Test
    void skipsRepositoryWhenTargetIsEmpty() {
        listener.onUserDeletion(new UserDeletionEvent(List.of()));

        verifyNoInteractions(boardRepository, revisionRepository);
    }
}
