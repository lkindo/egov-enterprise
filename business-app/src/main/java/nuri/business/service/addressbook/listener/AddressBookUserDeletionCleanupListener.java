package nuri.business.service.addressbook.listener;

import java.util.List;

import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.addressbook.AddressBookRepository;
import nuri.business.domain.addressbook.AddressBookUserRepository;
import nuri.business.service.user.event.UserDeletionEvent;

/**
 * 사용자 삭제 전에 그 사람이 만든 주소록과 구성원을 파기한다. 게시글·댓글은 공개 콘텐츠라 시스템 계정으로 재귀속하지만,
 * 주소록은 본인만 쓰는 제3자 연락처(성명·이메일·전화·팩스)라 작성자가 사라지면 보존할 목적이 없다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AddressBookUserDeletionCleanupListener {

    private final AddressBookRepository addressBookRepository;
    private final AddressBookUserRepository addressBookUserRepository;

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void onUserDeletion(UserDeletionEvent event) {
        List<String> esntlIds = event.esntlIds();
        if (esntlIds == null || esntlIds.isEmpty()) {
            return;
        }

        // 주소록 행을 먼저 잠근다 — 수정과 같은 순서라 교착이 없고, 그사이 수정이 더한 구성원도 아래에서 함께 지운다.
        if (addressBookRepository.lockByWrterIdIn(esntlIds).isEmpty()) {
            return;
        }
        int contacts = addressBookUserRepository.deleteByAddressBookWriterIn(esntlIds);
        int addressBooks = addressBookRepository.deleteByWrterIdIn(esntlIds);
        log.info("사용자 삭제 주소록 정리: 대상 {}명 — 주소록 {}건·구성원 {}건 파기", esntlIds.size(), addressBooks, contacts);
    }
}
