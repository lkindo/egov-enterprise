package nuri.business.service.auth.sso.listener;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.auth.sso.UserExternalIdentityRepository;
import nuri.business.service.user.event.UserDeletionEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 지우는 사용자가 이은 통합로그인을 함께 지운다. 남기면 사용자 행을 지울 수 없고, 같은 사람이 새 계정에 이을 수도 없다. */
@Component
@RequiredArgsConstructor
public class ExternalIdentityUserDeletionListener {

    private final UserExternalIdentityRepository identities;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        identities.deleteByAccounts(event.esntlIds());
    }
}
