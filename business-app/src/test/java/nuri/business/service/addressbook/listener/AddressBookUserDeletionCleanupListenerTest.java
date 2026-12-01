package nuri.business.service.addressbook.listener;

import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.verifyNoInteractions;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import nuri.business.domain.addressbook.AddressBookRepository;
import nuri.business.domain.addressbook.AddressBookUserRepository;
import nuri.business.service.user.event.UserDeletionEvent;

@ExtendWith(MockitoExtension.class)
class AddressBookUserDeletionCleanupListenerTest {

    @Mock
    private AddressBookRepository addressBookRepository;

    @Mock
    private AddressBookUserRepository addressBookUserRepository;

    @InjectMocks
    private AddressBookUserDeletionCleanupListener listener;

    @Test
    void destroysContactsBeforeTheirAddressBooks() {
        List<String> esntlIds = List.of("user-1", "user-2");

        listener.onUserDeletion(new UserDeletionEvent(esntlIds));

        // 구성원 표가 주소록 표를 NO ACTION 으로 참조하므로 구성원이 먼저다.
        InOrder order = inOrder(addressBookUserRepository, addressBookRepository);
        order.verify(addressBookUserRepository).deleteByAddressBookWriterIn(esntlIds);
        order.verify(addressBookRepository).deleteByWrterIdIn(esntlIds);
        order.verifyNoMoreInteractions();
    }

    @Test
    void skipsRepositoriesWhenTargetIsEmpty() {
        listener.onUserDeletion(new UserDeletionEvent(List.of()));

        verifyNoInteractions(addressBookRepository, addressBookUserRepository);
    }
}
