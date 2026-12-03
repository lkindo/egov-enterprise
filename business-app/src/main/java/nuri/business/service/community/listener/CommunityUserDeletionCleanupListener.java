package nuri.business.service.community.listener;

import java.util.List;

import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.community.CommunityUserRepository;
import nuri.business.service.user.event.UserDeletionEvent;

/** 사용자 삭제 전에 커뮤니티 멤버십을 제거한다. */
@Slf4j
@Component
@RequiredArgsConstructor
public class CommunityUserDeletionCleanupListener {

    private final CommunityUserRepository communityUserRepository;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }

        communityUserRepository.deleteByIdUserIdIn(esntlIds);
        // bulk DELETE 는 flushAutomatically=true 로 즉시 SQL 반영되지만 기존 호출 계약을 유지한다.
        communityUserRepository.flush();
        log.info("사용자 삭제 커뮤니티 정리: 대상 {}명 — 멤버십 삭제", esntlIds.size());
    }
}
