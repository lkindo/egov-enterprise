package nuri.business.service.board.listener;

import java.util.List;

import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.board.BoardRepository;
import nuri.business.domain.board.BoardRevisionRepository;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.constants.Constants;

/**
 * 사용자 삭제 전에 게시글 작성자를 시스템 계정으로 재귀속하고 그 글들의 수정 이력을 지운다.
 *
 * <p>댓글 재귀속은 {@code CommentUserDeletionCleanupListener}(comment 도메인 자체 구독)가
 * 담당한다 — board→comment 교차 도메인 결합 역전(GAP-ARCH-001).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class BoardUserDeletionCleanupListener {

    private final BoardRepository boardRepository;
    private final BoardRevisionRepository revisionRepository;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }

        // 수정 이력은 작성자가 볼 사람이다(ADR-0077). 작성자가 없어지므로 작성자를 옮기기 전에 그 글들의 이력을 지운다. 버전을 먼저 올려
        //   글을 잠근다 — 그러지 않으면 같은 때에 저장 중이던 다른 사람의 수정이 지운 뒤에 이력을 남긴다.
        boardRepository.advanceVersionByUserIdIn(esntlIds);
        int revisions = revisionRepository.deleteByPostAuthorIn(esntlIds);
        int posts = boardRepository.reassignAuthorByUserIdIn(
                esntlIds, Constants.User.SYSTEM_ADMIN_ESNTL_ID);
        log.info("사용자 삭제 게시판 정리: 대상 {}명 — 게시글 재귀속 {}건, 수정 이력 삭제 {}건", esntlIds.size(), posts, revisions);
    }
}
