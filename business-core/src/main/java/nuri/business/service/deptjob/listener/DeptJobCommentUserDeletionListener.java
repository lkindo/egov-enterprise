package nuri.business.service.deptjob.listener;

import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.deptjob.DeptJobCommentRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 계정을 지우기 전에 그 사람이 쓴 업무 댓글의 쓴 사람을 비운다. 담당자를 비우는 처리 다음에 같은 트랜잭션에서 돈다. */
@Component
@RequiredArgsConstructor
public class DeptJobCommentUserDeletionListener {

    private final DeptJobCommentRepository commentRepository;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }
        commentRepository.releaseAuthorByEsntlIdIn(esntlIds,
                SecurityUtil.getCurrentLoginId().orElse("SYSTEM"), ServiceTime.now());
    }
}
