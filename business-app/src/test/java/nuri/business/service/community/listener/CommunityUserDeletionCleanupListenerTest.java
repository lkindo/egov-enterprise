package nuri.business.service.community.listener;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.verifyNoInteractions;

import java.lang.reflect.Method;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import nuri.business.domain.community.CommunityUserRepository;
import nuri.business.service.user.event.UserDeletionEvent;

@ExtendWith(MockitoExtension.class)
class CommunityUserDeletionCleanupListenerTest {

    @Mock
    private CommunityUserRepository communityUserRepository;

    @InjectMocks
    private CommunityUserDeletionCleanupListener listener;

    @Test
    void deletesCommunityMemberships() {
        List<String> esntlIds = List.of("user-1", "user-2");

        listener.onUserDeletion(new UserDeletionEvent(esntlIds));

        var ordered = inOrder(communityUserRepository);
        ordered.verify(communityUserRepository).deleteByIdUserIdIn(esntlIds);
        ordered.verify(communityUserRepository).flush();
    }

    @Test
    void skipsRepositoryWhenTargetIsEmpty() {
        listener.onUserDeletion(new UserDeletionEvent(List.of()));

        verifyNoInteractions(communityUserRepository);
    }

    @Test
    void repositoryBulkDeleteDeclaresModifyingFlushAndQueryWithoutClear() throws Exception {
        Method method = CommunityUserRepository.class.getMethod("deleteByIdUserIdIn", List.class);
        Modifying modifying = method.getAnnotation(Modifying.class);
        Query query = method.getAnnotation(Query.class);

        assertThat(modifying).isNotNull();
        assertThat(modifying.flushAutomatically()).isTrue();
        assertThat(modifying.clearAutomatically()).isFalse();
        assertThat(query).isNotNull();
        assertThat(query.value().trim().toUpperCase()).startsWith("DELETE ");
    }
}
