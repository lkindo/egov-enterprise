package nuri.business.service.addressbook.listener;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import java.lang.reflect.Method;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.jpa.repository.Modifying;

import nuri.business.domain.addressbook.AddressBook;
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
    void locksAddressBooksThenDestroysContactsBeforeTheirAddressBooks() {
        List<String> esntlIds = List.of("user-1", "user-2");
        when(addressBookRepository.lockByWrterIdIn(esntlIds)).thenReturn(List.of(org.mockito.Mockito.mock(AddressBook.class)));

        listener.onUserDeletion(new UserDeletionEvent(esntlIds));

        // 주소록 행 잠금이 먼저다(수정과 같은 순서). 구성원 표가 주소록 표를 NO ACTION 으로 참조하므로 구성원이 주소록보다 먼저다.
        InOrder order = inOrder(addressBookRepository, addressBookUserRepository);
        order.verify(addressBookRepository).lockByWrterIdIn(esntlIds);
        order.verify(addressBookUserRepository).deleteByAddressBookWriterIn(esntlIds);
        order.verify(addressBookRepository).deleteByWrterIdIn(esntlIds);
        order.verifyNoMoreInteractions();
    }

    @Test
    void skipsDeletesWhenTheUsersHaveNoAddressBooks() {
        List<String> esntlIds = List.of("user-1");
        when(addressBookRepository.lockByWrterIdIn(esntlIds)).thenReturn(List.of());

        listener.onUserDeletion(new UserDeletionEvent(esntlIds));

        verifyNoInteractions(addressBookUserRepository);
        verifyNoMoreInteractions(addressBookRepository);
    }

    @Test
    void skipsRepositoriesWhenTargetIsEmpty() {
        listener.onUserDeletion(new UserDeletionEvent(List.of()));

        verifyNoInteractions(addressBookRepository, addressBookUserRepository);
    }

    @Test
    void repositoryBulkDeleteDeclaresFlushAutomatically() throws Exception {
        Method method = AddressBookRepository.class.getMethod("deleteByWrterIdIn", List.class);
        Modifying modifying = method.getAnnotation(Modifying.class);

        assertThat(modifying).isNotNull();
        assertThat(modifying.flushAutomatically()).isTrue();
    }
}
