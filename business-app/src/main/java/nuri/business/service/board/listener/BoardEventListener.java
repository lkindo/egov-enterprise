package nuri.business.service.board.listener;

import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardRepository;
import nuri.business.domain.board.exception.BoardErrorCode;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.board.BoardNotificationTopics;
import nuri.business.service.user.NotificationReceivers;
import java.util.List;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.event.PostCommentCountChangedEvent;
import nuri.foundation.core.event.PostCommentedEvent;
import nuri.foundation.core.exception.BusinessException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * 게시글 통계(댓글 수) 반영 리스너. comment 도메인이 같은 트랜잭션에서 {@link PostCommentCountChangedEvent} 를 발행하면 이
 * 리스너가 반영한다. 이벤트는 단건 {@code +1/-1}만 나르고, board 소유 벌크 쿼리가 자기 행에서 원자 누적한다.
 * {@code CommentRepository} 같은 Java 도메인 타입을 주입하거나 comment 테이블을 조회하지 않아 app→app 결합을 만들지 않는다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class BoardEventListener {

    private final BoardRepository boardRepository;
    private final UserRepository userRepository;

    /**
     * 알림은 {@code NotificationService} 를 주입하지 않고 foundation 이벤트로 요청한다 —
     * board→notification 이라는 새 교차 도메인 결합을 만들지 않기 위해서다.
     */
    private final ApplicationEventPublisher eventPublisher;

    // 댓글 상태 전이와 board delta를 같은 트랜잭션에 묶어 commit/rollback과 순서를 함께 보존한다.
    // 이 handler에 @Async를 붙이면 0에서 -1이 +1보다 먼저 실행될 때 최종 count가 1로 어긋난다.
    /**
     * 댓글 수 반영 — 감사 컬럼({@code last_mdfr_id})·{@code version} 을 건드리지 않는 벌크 UPDATE 다. 엔티티 더티체킹 저장이면
     * 수정자가 덮이고 버전이 올라 글을 편집 중인 사용자가 409 를 받는다.
     */
    @EventListener
    @Transactional
    public void handleCommentCountChanged(PostCommentCountChangedEvent event) {
        int affected = boardRepository.adjustCmntCntAtomic(event.bbsId(), event.pstSn(), event.delta());
        if (affected == 0) {
            if (event.delta() > 0) {
                // 존재하지 않거나 논리 삭제된 게시글에는 댓글만 고아로 남겨서는 안 된다.
                throw new BusinessException(BoardErrorCode.ARTICLE_NOT_FOUND);
            }
            // 게시글이 먼저 삭제된 뒤 남은 댓글을 정리하는 경로는 기존 의미를 보존한다.
            log.debug(">>> comment count sync skipped (post not found): pstSn={}", event.pstSn());
            return;
        }
        log.debug(">>> Adjusted comment count for pstSn={}, delta={}", event.pstSn(), event.delta());
    }

    /**
     * 내 글에 댓글이 달리면 글쓴이에게 알린다.
     *
     * <p><b>왜 board 가 이 일을 하는가</b> — 게시글의 작성자는 board 가 소유한 사실이다.
     * comment 가 알아내려면 board 를 조회해야 하고, 그 순간 GAP-ARCH-001 이 역전시킨
     * comment→board 결합이 되살아난다. 그래서 comment 는 "댓글이 달렸다" 만 알리고,
     * 작성자 판정은 글을 가진 쪽이 한다.
     *
     * <p><b>자기 글에 자기가 단 댓글은 알리지 않는다.</b> 자기 행동을 자기에게 통지하면
     * 알림함이 자기 발자국으로 채워져 정작 남이 남긴 반응이 묻힌다.
     *
     * <p>댓글과 알림 의도는 함께 저장한다. 저장 실패는 전파하고 실제 전달은 worker가 재시도한다.
     */
    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void handlePostCommented(PostCommentedEvent event) {
        Board post = boardRepository.findById(event.pstSn())
                .filter(found -> event.bbsId().equals(found.getBbsId()) && !"N".equals(found.getUseYn()))
                .orElse(null);
        if (post == null) {
            return;
        }
        String authorEsntlId = post.getUserId();
        if (!StringUtils.hasText(authorEsntlId) || authorEsntlId.equals(event.commenterEsntlId())) {
            return;
        }
        // 계정 삭제와 같은 esntlId 오름차순으로 사용자 행을 먼저 잠가 교착과 알림 FK 위반을 막는다.
        List<String> userIds = StringUtils.hasText(event.commenterEsntlId())
                ? List.of(authorEsntlId, event.commenterEsntlId())
                : List.of(authorEsntlId);
        NotificationReceivers.LockedUsers locked = new NotificationReceivers(userRepository)
                .lockInOrder(userIds);
        if (locked.find(authorEsntlId).isEmpty()) {
            return;
        }
        String commenter = StringUtils.hasText(event.commenterName()) ? event.commenterName() : "누군가";
        String title = StringUtils.hasText(post.getPstTtl()) ? post.getPstTtl() : "(제목 없음)";
        eventPublisher.publishEvent(new NotificationRequestedEvent(
                event.eventId(),
                BoardNotificationTopics.COMMENT,
                authorEsntlId,
                "새 댓글",
                String.format("%s 님이 '%s' 글에 댓글을 남겼습니다.", commenter, title),
                String.format("/admin/community/boards/detail?bbsId=%s&pstSn=%d", post.getBbsId(), post.getPstSn())));
    }
}
