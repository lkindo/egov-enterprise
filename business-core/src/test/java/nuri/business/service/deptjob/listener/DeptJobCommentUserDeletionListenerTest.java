package nuri.business.service.deptjob.listener;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import java.lang.reflect.Method;
import java.util.List;
import nuri.business.domain.deptjob.DeptJobCommentRepository;
import nuri.business.service.user.event.UserDeletionEvent;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.context.event.EventListener;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@DisplayName("사용자 삭제 — 업무 댓글의 쓴 사람 비우기")
class DeptJobCommentUserDeletionListenerTest {

    private final DeptJobCommentRepository comments = mock(DeptJobCommentRepository.class);
    private final DeptJobCommentUserDeletionListener listener = new DeptJobCommentUserDeletionListener(comments);

    @Test
    @DisplayName("삭제할 계정이 쓴 댓글을 비우고, 대상이 없으면 아무것도 하지 않는다")
    void releasesAuthors() {
        listener.onUserDeletion(new UserDeletionEvent(List.of()));
        listener.onUserDeletion(new UserDeletionEvent(null));
        verifyNoInteractions(comments);

        listener.onUserDeletion(new UserDeletionEvent(List.of("USR_A", "USR_B")));
        verify(comments).releaseAuthorByEsntlIdIn(eq(List.of("USR_A", "USR_B")), eq("SYSTEM"), any());
    }

    @Test
    @DisplayName("삭제 트랜잭션 안에서 동기로 돌아야 외래키보다 먼저 비운다")
    void runsInsideTheDeletionTransaction() throws Exception {
        Method method = DeptJobCommentUserDeletionListener.class.getMethod("onUserDeletion", UserDeletionEvent.class);

        assertThat(method.isAnnotationPresent(EventListener.class)).isTrue();
        assertThat(method.getAnnotation(Transactional.class).propagation()).isEqualTo(Propagation.MANDATORY);
        assertThat(method.isAnnotationPresent(org.springframework.scheduling.annotation.Async.class)).isFalse();
    }
}
