package nuri.business.service.addressbook;

import nuri.business.domain.addressbook.AddressBook;
import nuri.business.domain.addressbook.AddressBookRepository;
import nuri.business.domain.addressbook.AddressBookUser;
import nuri.business.domain.addressbook.AddressBookUserRepository;
import nuri.business.service.addressbook.dto.AddressBookDto;
import nuri.business.service.addressbook.dto.AddressBookUserDto;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.exception.BusinessException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
@DisplayName("AddressBookService 테스트")
class AddressBookServiceTest {

    private org.mockito.MockedStatic<nuri.business.security.util.SecurityUtil> __secUtilMock;
    @org.junit.jupiter.api.BeforeEach
    void __openSecUtilMock() { __secUtilMock = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class); }
    @org.junit.jupiter.api.AfterEach
    void __closeSecUtilMock() { if (__secUtilMock != null) __secUtilMock.close(); }

    @Mock
    private AddressBookRepository addressBookRepository;

    @Mock
    private AddressBookUserRepository addressBookUserRepository;

    private AddressBookService addressBookService;

    @BeforeEach
    void setUp() {
        addressBookService = new AddressBookService(
            addressBookRepository,
            addressBookUserRepository
        );
    }

    @Test
    @DisplayName("주소록 목록 조회 성공")
    void getAddressBookList_Success() {
        // Given
        Page<AddressBook> page = new PageImpl<>(List.of(AddressBook.builder().useYn("Y").adbkSn(1L).build()));
        given(addressBookRepository.searchAddressBooks(any(), any(), any(), any(), any(Pageable.class))).willReturn(page);

        // When
        Page<AddressBookDto> result = addressBookService.getAddressBookList("user", null, null, null, Pageable.unpaged());

        // Then
        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("[H3] ADBK_READ_ALL 권한이 있어도 scope 미지정·mine 기본 호출은 본인 wrterId 로 제한한다")
    void getAddressBookList_DefaultAndMineScope_AlwaysScopesToCallerEvenWithReadAll() {
        __secUtilMock.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("ADBK_READ_ALL")).thenReturn(true);
        Page<AddressBook> page = new PageImpl<>(List.of());
        given(addressBookRepository.searchAddressBooks(eq("admin"), isNull(), isNull(), isNull(), any(Pageable.class))).willReturn(page);

        addressBookService.getAddressBookList("admin", null, null, null, Pageable.unpaged());
        addressBookService.getAddressBookList("admin", null, null, null, "mine", Pageable.unpaged());

        verify(addressBookRepository, org.mockito.Mockito.times(2))
                .searchAddressBooks(eq("admin"), isNull(), isNull(), isNull(), any(Pageable.class));
        __secUtilMock.verify(() -> nuri.business.security.util.SecurityUtil.assertPermission("ADBK_READ_ALL"), never());
    }

    @Test
    @DisplayName("[H3] scope=all 은 ADBK_READ_ALL 권한이 있을 때만 전체 활성 주소록을 조회한다")
    void getAddressBookList_AllScopeWithReadAll_ListsAllActive() {
        Page<AddressBook> page = new PageImpl<>(List.of());
        given(addressBookRepository.searchAddressBooks(isNull(), isNull(), isNull(), isNull(), any(Pageable.class))).willReturn(page);

        addressBookService.getAddressBookList("admin", null, null, null, "all", Pageable.unpaged());

        __secUtilMock.verify(() -> nuri.business.security.util.SecurityUtil.assertPermission("ADBK_READ_ALL"));
        verify(addressBookRepository).searchAddressBooks(isNull(), isNull(), isNull(), isNull(), any(Pageable.class));
    }

    @Test
    @DisplayName("[H3] ADBK_READ_ALL 없이 scope=all 을 요청하면 실제 SecurityUtil.assertPermission 이 ACCESS_DENIED 를 던진다")
    void getAddressBookList_AllScopeWithoutReadAll_Denied() {
        // 정적 모킹을 잠시 해제해 실제 SecurityUtil.assertPermission 구현이 권한 부재를 ACCESS_DENIED 로 거부하는지 확인한다.
        __secUtilMock.close();
        __secUtilMock = null;
        org.springframework.security.core.context.SecurityContext previous =
                org.springframework.security.core.context.SecurityContextHolder.getContext();
        try {
            org.springframework.security.core.context.SecurityContext isolated =
                    org.springframework.security.core.context.SecurityContextHolder.createEmptyContext();
            isolated.setAuthentication(
                    new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                            "alice", "N/A", List.of()));
            org.springframework.security.core.context.SecurityContextHolder.setContext(isolated);
            assertThatThrownBy(() -> addressBookService.getAddressBookList("alice", null, null, null, "all", Pageable.unpaged()))
                    .isInstanceOf(BusinessException.class)
                    .extracting("errorCode")
                    .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED);
            verify(addressBookRepository, never()).searchAddressBooks(any(), any(), any(), any(), any(Pageable.class));
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.setContext(previous);
        }
    }

    @Test
    @DisplayName("허용되지 않는 scope 값은 INVALID_INPUT_VALUE 로 거부한다")
    void getAddressBookList_InvalidScope_Throws() {
        assertThatThrownBy(() -> addressBookService.getAddressBookList("alice", null, null, null, "org", Pageable.unpaged()))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        verify(addressBookRepository, never()).searchAddressBooks(any(), any(), any(), any(), any(Pageable.class));
    }

    @Test
    @DisplayName("주소록 상세 조회 성공")
    void getAddressBook_Success() {
        // Given
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(1L).adbkNm("Name").build();
        given(addressBookRepository.findById(1L)).willReturn(Optional.of(entity));
        given(addressBookUserRepository.findByAdbkSn(1L)).willReturn(List.of());

        // When
        AddressBookDto result = addressBookService.getAddressBook(1L);

        // Then
        assertThat(result.getAdbkNm()).isEqualTo("Name");
    }

    @Test
    @DisplayName("[2026-11-14] 저장 실패는 감싸지 않고 그대로 전한다 — 공통 처리기가 무결성 위반(409)·DB 장애(503)를 가를 수 있게")
    void createAddressBook_propagatesStorageFailuresUnwrapped() {
        org.springframework.dao.QueryTimeoutException timeout = new org.springframework.dao.QueryTimeoutException("slow");
        org.mockito.Mockito.when(addressBookRepository.save(any(AddressBook.class))).thenThrow(timeout);
        AddressBookDto dto = AddressBookDto.builder().adbkNm("New").build();

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> addressBookService.createAddressBook("user", dto)).isSameAs(timeout);
    }

    @Test
    @DisplayName("[2026-11-14] 구성원 저장 실패도 그대로 전한다")
    void createAddressBook_memberStorageFailureIsNotRewritten() {
        org.springframework.dao.DataIntegrityViolationException integrity =
                new org.springframework.dao.DataIntegrityViolationException("duplicate");
        org.mockito.Mockito.when(addressBookUserRepository.save(any())).thenThrow(integrity);
        nuri.business.service.addressbook.dto.AddressBookUserDto userDto =
            nuri.business.service.addressbook.dto.AddressBookUserDto.builder().nm("User").build();
        AddressBookDto dto = AddressBookDto.builder().adbkNm("New").adbkMan(List.of(userDto)).build();

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> addressBookService.createAddressBook("user", dto)).isSameAs(integrity);
    }

    @Test
    void rejectMalformedContactsBeforeSavingTheBookOrAnyMembers() {
        for (AddressBookUserDto invalid : List.of(
                AddressBookUserDto.builder().build(),
                AddressBookUserDto.builder().nm("   ").build(),
                AddressBookUserDto.builder().nm("\u00A0").build(),
                AddressBookUserDto.builder().nm("\uFEFF").build(),
                AddressBookUserDto.builder().nm("A").emlAddr("a@\uFEFFb.com").build(),
                AddressBookUserDto.builder().nm("A").emlAddr("missing-domain@").build(),
                AddressBookUserDto.builder().nm("A").emlAddr("a@b").build(),
                AddressBookUserDto.builder().nm("A").mblTelno("010-12").build(),
                AddressBookUserDto.builder().nm("A").homeTelno("ABC").build(),
                AddressBookUserDto.builder().nm("A").ofcTelno("11 22").build(),
                AddressBookUserDto.builder().nm("A").faxNo("12#").build())) {
            AddressBookDto dto = AddressBookDto.builder().adbkNm("팀")
                    .adbkMan(List.of(AddressBookUserDto.builder().nm("B").build(), invalid)).build();
            assertThatThrownBy(() -> addressBookService.createAddressBook("user", dto))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        }
        verify(addressBookRepository, never()).save(any());
        verify(addressBookUserRepository, never()).save(any());
    }

    @Test
    void updateValidatesOnlyChangedContactFieldsAndDoesNotPartiallyApplyAnInvalidList() {
        AddressBook book = AddressBook.builder().useYn("Y").adbkSn(2L).adbkNm("팀").build();
        AddressBookUser contact = AddressBookUser.builder().adbkMbrSn(3L).addressBook(book)
                .nm("A").homeTelno("02-123").emlAddr("legacy").build();
        given(addressBookRepository.findById(2L)).willReturn(Optional.of(book));
        given(addressBookUserRepository.findByAdbkSn(2L)).willReturn(List.of(contact));
        AddressBookUserDto member = AddressBookUserDto.builder().adbkMbrSn(3L).nm("B")
                .homeTelno("02-123").emlAddr("legacy").mblTelno("").build();
        AddressBookDto dto = AddressBookDto.builder().adbkSn(2L).adbkNm("수정")
                .adbkMan(List.of(member, AddressBookUserDto.builder().nm(" ").build())).build();
        prepareEditToken(dto);
        assertThatThrownBy(() -> addressBookService.updateAddressBook("user", dto))
                .isInstanceOf(BusinessException.class);
        assertThat(book.getAdbkNm()).isEqualTo("팀");
        assertThat(contact.getNm()).isEqualTo("A");
        dto.setAdbkMan(List.of(member));
        member.setEmlAddr("another-invalid");
        assertThatThrownBy(() -> addressBookService.updateAddressBook("user", dto))
                .isInstanceOf(BusinessException.class);
        member.setEmlAddr("legacy");
        addressBookService.updateAddressBook("user", dto);
        assertThat(contact.getNm()).isEqualTo("B");
        assertThat(contact.getEmlAddr()).isEqualTo("legacy");
        assertThat(contact.getHomeTelno()).isEqualTo("02-123");
    }

    @Test
    @DisplayName("주소록 등록 성공")
    void createAddressBook_Success() {
        // Given
        AddressBookDto dto = AddressBookDto.builder().adbkNm("New").build();

        // When
        addressBookService.createAddressBook("user", dto);

        // Then
        verify(addressBookRepository).save(any(AddressBook.class));
    }

    @Test
    @DisplayName("주소록 삭제 성공")
    void deleteAddressBook_Success() {
        // Given
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(1L).adbkNm("Name").build();
        given(addressBookRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        given(addressBookRepository.findById(1L)).willReturn(Optional.of(entity));

        // When
        addressBookService.deleteAddressBook(1L, addressBookService.getAddressBook(1L).getEditToken());

        // Then
        assertThat(entity.getUseYn()).isEqualTo("N");
    }

    @Test
    @DisplayName("주소록 등록 성공 - 사용자 포함")
    void createAddressBook_WithUsers_Success() {
        // Given
        nuri.business.service.addressbook.dto.AddressBookUserDto userDto =
            nuri.business.service.addressbook.dto.AddressBookUserDto.builder().userId("EMP_1").nm("User").build();
        AddressBookDto dto = AddressBookDto.builder().adbkNm("New").adbkMan(List.of(userDto)).build();

        // When
        addressBookService.createAddressBook("user", dto);

        // Then
        verify(addressBookRepository).save(any(AddressBook.class));
        org.mockito.ArgumentCaptor<nuri.business.domain.addressbook.AddressBookUser> saved =
                org.mockito.ArgumentCaptor.forClass(nuri.business.domain.addressbook.AddressBookUser.class);
        verify(addressBookUserRepository).save(saved.capture());
        // [DIP B5 F8] 연결된 사용자는 요청에서 받지 않는다 — 화면이 넣던 작성자 ID 가 구성원 키가 되지 않는다.
        assertThat(saved.getValue().getUserId()).isNull();
        assertThat(saved.getValue().getNm()).isEqualTo("User");
    }

    @Test
    @DisplayName("주소록 수정 성공 - 사용자 추가 및 삭제 포함")
    void updateAddressBook_WithUserUpdates_Success() {
        // Given
        Long adbkSn = 1L;
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(adbkSn).adbkNm("Old").build();
        given(addressBookRepository.findById(adbkSn)).willReturn(Optional.of(entity));

        nuri.business.domain.addressbook.AddressBookUser existingUser = 
            nuri.business.domain.addressbook.AddressBookUser.builder().adbkMbrSn(5L).addressBook(AddressBook.builder().useYn("Y").adbkSn(adbkSn).build()).build();
        given(addressBookUserRepository.findByAdbkSn(adbkSn)).willReturn(List.of(existingUser));

        nuri.business.service.addressbook.dto.AddressBookUserDto newUserDto =
            nuri.business.service.addressbook.dto.AddressBookUserDto.builder().nm("New User").build();
        AddressBookDto dto = AddressBookDto.builder().adbkSn(adbkSn).adbkNm("Updated").adbkMan(List.of(newUserDto)).build();

        // When
        prepareEditToken(dto);
        addressBookService.updateAddressBook("user", dto);

        // Then
        assertThat(entity.getAdbkNm()).isEqualTo("Updated");
        verify(addressBookUserRepository).delete(existingUser);
        verify(addressBookUserRepository).save(any(nuri.business.domain.addressbook.AddressBookUser.class));
    }

    @Test
    @DisplayName("주소록 수정 - useYn 을 생략하면 기존 값을 보존한다(목록에서 사라지지 않는다)")
    void updateAddressBook_PreservesUseYnWhenOmitted() {
        /*
         * [2026-08-29] 종전에는 dto.getUseYn() 을 그대로 넘겨 null 로 덮었다.
         * 목록 질의는 AddressBookRepositoryImpl:37,49 에서 useYn.eq("Y") 로만 거르므로
         * 이름만 바꾼 주소록이 조용히 목록에서 사라졌다 — 화면은 '주소록이 수정되었습니다.'
         * 라고 알리고 목록으로 되돌아갔으므로 사용자는 자기가 무엇을 지웠는지 알 수 없었다.
         * 이 엔드포인트를 부르는 프런트 경로는 useYn 을 보내지 않으므로 모든 수정이 그랬다.
         */
        Long adbkSn = 7L;
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(adbkSn).adbkNm("Old").useYn("Y").build();
        given(addressBookRepository.findById(adbkSn)).willReturn(Optional.of(entity));

        // 화면이 실제로 보내는 본문과 같다 — adbkNm·rlsScopeCd 만 있고 useYn 이 없다.
        AddressBookDto dto = AddressBookDto.builder()
                .adbkSn(adbkSn).adbkNm("Renamed").rlsScopeCd("PUB").build();

        prepareEditToken(dto);
        addressBookService.updateAddressBook("user", dto);

        assertThat(entity.getAdbkNm()).isEqualTo("Renamed");
        assertThat(entity.getUseYn())
                .as("useYn 이 null 이 되면 목록 질의(useYn='Y')에서 빠져 주소록이 조용히 사라진다")
                .isEqualTo("Y");
    }

    @Test
    @DisplayName("주소록 수정 - useYn 을 'N' 으로 보내면 삭제 권한 우회를 막기 위해 400 으로 거부하고 활성 상태를 유지한다")
    void updateAddressBook_RejectsUseYnNToPreventDeleteBypass() {
        Long adbkSn = 8L;
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(adbkSn).adbkNm("Old").build();
        given(addressBookRepository.findById(adbkSn)).willReturn(Optional.of(entity));

        AddressBookDto dto = AddressBookDto.builder()
                .adbkSn(adbkSn).adbkNm("Old").rlsScopeCd("PUB").useYn("N").build();

        prepareEditToken(dto);
        assertThatThrownBy(() -> addressBookService.updateAddressBook("user", dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        assertThat(entity.getUseYn()).isEqualTo("Y");
        assertThat(entity.getAdbkNm()).isEqualTo("Old");
    }

    @Test
    @DisplayName("주소록 수정 - ADBK_UPDATE_ALL 만 있고 ADBK_DELETE_ALL 이 없어도 PUT useYn='N' 으로 타인 주소록을 지울 수 없다")
    void updateAddressBook_UpdateOnlyAdminCannotSoftDeleteViaPut() {
        Long adbkSn = 9L;
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(adbkSn).adbkNm("타인 주소록").build();
        entity.setFrstRgtrId("owner");
        given(addressBookRepository.findById(adbkSn)).willReturn(Optional.of(entity));

        AddressBookDto dto = AddressBookDto.builder()
                .adbkSn(adbkSn).adbkNm("삭제 시도").rlsScopeCd("PUB").useYn("N").build();
        prepareEditToken(dto);

        nuri.foundation.security.service.CustomUserDetails updateOnly =
                nuri.foundation.security.service.CustomUserDetails.builder()
                        .userId("editor").esntlId("ESNTL_editor").userNm("편집자").password("test")
                        .groups(List.of("ROLE_USER")).permissions(List.of("ADBK_UPDATE", "ADBK_UPDATE_ALL"))
                        .enabled(true).lockAt("N")
                        .authorizationVersion(nuri.business.security.authorization.PermissionCodes.CATALOG_VERSION)
                        .build();
        __secUtilMock.close();
        __secUtilMock = null;
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                        updateOnly, null, updateOnly.getAuthorities()));
        try {
            assertThatThrownBy(() -> addressBookService.updateAddressBook("editor", dto))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
            assertThat(entity.getUseYn()).isEqualTo("Y");
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
        }
    }

    @Test
    @DisplayName("주소록 수정 - 비소유자 무권한자의 PUT useYn='N' 은 403 ACCESS_DENIED 가 우선한다")
    void updateAddressBook_IntruderPutUseYnNDeniedFirst() {
        Long adbkSn = 10L;
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(adbkSn).adbkNm("타인 주소록").build();
        entity.setFrstRgtrId("owner");
        given(addressBookRepository.findById(adbkSn)).willReturn(Optional.of(entity));

        AddressBookDto dto = AddressBookDto.builder()
                .adbkSn(adbkSn).adbkNm("삭제 시도").rlsScopeCd("PUB").useYn("N").build();
        prepareEditToken(dto);

        nuri.foundation.security.service.CustomUserDetails intruder =
                nuri.foundation.security.service.CustomUserDetails.builder()
                        .userId("intruder").esntlId("ESNTL_intruder").userNm("침입자").password("test")
                        .groups(List.of("ROLE_USER")).permissions(List.of("ADBK_UPDATE"))
                        .enabled(true).lockAt("N")
                        .authorizationVersion(nuri.business.security.authorization.PermissionCodes.CATALOG_VERSION)
                        .build();
        __secUtilMock.close();
        __secUtilMock = null;
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                        intruder, null, intruder.getAuthorities()));
        try {
            assertThatThrownBy(() -> addressBookService.updateAddressBook("intruder", dto))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
            assertThat(entity.getUseYn()).isEqualTo("Y");
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
        }
    }

    @Test
    @DisplayName("주소록 수정 - 기존 구성원의 연락 정보를 실제로 갱신한다")
    void updateAddressBook_UpdatesExistingMemberContact() {
        /*
         * [2026-08-28] 종전에는 같은 userId 를 만나면 아무것도 하지 않고 넘어갔다.
         * 화면이 이메일·연락처를 바꿔 보내도 200 만 돌아오고 값은 그대로였다 —
         * 조용히 성공하는 no-op 이라 사용자는 저장된 줄 안다.
         */
        Long adbkSn = 1L;
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(adbkSn).adbkNm("팀 주소록").build();
        given(addressBookRepository.findById(adbkSn)).willReturn(Optional.of(entity));

        nuri.business.domain.addressbook.AddressBookUser existing =
                nuri.business.domain.addressbook.AddressBookUser.builder()
                        .adbkMbrSn(3L)
                        .nm("옛 이름")
                        .emlAddr("old@example.com")
                        .mblTelno("01011112222")
                        .addressBook(entity)
                        .build();
        given(addressBookUserRepository.findByAdbkSn(adbkSn)).willReturn(List.of(existing));

        nuri.business.service.addressbook.dto.AddressBookUserDto changed =
                nuri.business.service.addressbook.dto.AddressBookUserDto.builder()
                        .adbkMbrSn(3L)
                        .nm("새 이름")
                        .emlAddr("new@example.com")
                        .mblTelno("01033334444")
                        .build();
        AddressBookDto dto = AddressBookDto.builder()
                .adbkSn(adbkSn).adbkNm("팀 주소록").adbkMan(List.of(changed)).build();

        prepareEditToken(dto);
        addressBookService.updateAddressBook("user", dto);

        assertThat(existing.getNm()).isEqualTo("새 이름");
        assertThat(existing.getEmlAddr()).isEqualTo("new@example.com");
        assertThat(existing.getMblTelno()).isEqualTo("01033334444");
        // 유지되는 구성원을 지우거나 다시 만들지 않는다 — adbkMbrSn 이 바뀌면 참조가 끊긴다.
        verify(addressBookUserRepository, never()).delete(existing);
        verify(addressBookUserRepository, never()).save(any(nuri.business.domain.addressbook.AddressBookUser.class));
    }

    @Test
    @DisplayName("[DIP B5 F8] 작성자 ID 를 함께 가진 두 구성원도 번호로 가려 각자 고친다 — 종전에는 서로를 덮었다")
    void updateAddressBook_membersSharingLegacyUserIdAreKeptApart() {
        Long adbkSn = 2L;
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(adbkSn).adbkNm("팀").build();
        given(addressBookRepository.findById(adbkSn)).willReturn(Optional.of(entity));
        nuri.business.domain.addressbook.AddressBookUser first = nuri.business.domain.addressbook.AddressBookUser.builder()
                .adbkMbrSn(11L).userId("AUTHOR").nm("갑").addressBook(entity).build();
        nuri.business.domain.addressbook.AddressBookUser second = nuri.business.domain.addressbook.AddressBookUser.builder()
                .adbkMbrSn(12L).userId("AUTHOR").nm("을").addressBook(entity).build();
        given(addressBookUserRepository.findByAdbkSn(adbkSn)).willReturn(List.of(first, second));

        AddressBookDto dto = AddressBookDto.builder().adbkSn(adbkSn).adbkNm("팀").adbkMan(List.of(
                nuri.business.service.addressbook.dto.AddressBookUserDto.builder().adbkMbrSn(11L).nm("갑2").build(),
                nuri.business.service.addressbook.dto.AddressBookUserDto.builder().adbkMbrSn(12L).nm("을2").build())).build();

        prepareEditToken(dto);
        addressBookService.updateAddressBook("user", dto);

        assertThat(first.getNm()).isEqualTo("갑2");
        assertThat(second.getNm()).isEqualTo("을2");
        verify(addressBookUserRepository, never()).delete(any(nuri.business.domain.addressbook.AddressBookUser.class));
        verify(addressBookUserRepository, never()).save(any(nuri.business.domain.addressbook.AddressBookUser.class));
    }

    @Test
    @DisplayName("[DIP B5 F8] 이 주소록의 구성원이 아니거나 두 번 나온 번호는 400 이고 아무것도 지우지 않는다")
    void updateAddressBook_rejectsForeignOrDuplicateMember() {
        Long adbkSn = 4L;
        AddressBook entity = AddressBook.builder().useYn("Y").adbkSn(adbkSn).adbkNm("팀").build();
        given(addressBookRepository.findById(adbkSn)).willReturn(Optional.of(entity));
        nuri.business.domain.addressbook.AddressBookUser own = nuri.business.domain.addressbook.AddressBookUser.builder()
                .adbkMbrSn(21L).nm("갑").addressBook(entity).build();
        given(addressBookUserRepository.findByAdbkSn(adbkSn)).willReturn(List.of(own));

        AddressBookDto foreign = AddressBookDto.builder().adbkSn(adbkSn).adbkNm("팀").adbkMan(List.of(
                nuri.business.service.addressbook.dto.AddressBookUserDto.builder().adbkMbrSn(999L).nm("남의 구성원").build())).build();
        prepareEditToken(foreign);
        assertThatThrownBy(() -> addressBookService.updateAddressBook("user", foreign))
                .isInstanceOf(BusinessException.class).hasMessageContaining("이 주소록의 구성원이 아닙니다");

        AddressBookDto duplicate = AddressBookDto.builder().adbkSn(adbkSn).adbkNm("팀").adbkMan(List.of(
                nuri.business.service.addressbook.dto.AddressBookUserDto.builder().adbkMbrSn(21L).nm("갑1").build(),
                nuri.business.service.addressbook.dto.AddressBookUserDto.builder().adbkMbrSn(21L).nm("갑2").build())).build();
        prepareEditToken(duplicate);
        assertThatThrownBy(() -> addressBookService.updateAddressBook("user", duplicate))
                .isInstanceOf(BusinessException.class).hasMessageContaining("두 번");

        verify(addressBookUserRepository, never()).delete(any(nuri.business.domain.addressbook.AddressBookUser.class));
        assertThat(own.getNm()).isEqualTo("갑");
    }

    private void prepareEditToken(AddressBookDto request) {
        Optional<AddressBook> current = addressBookRepository.findById(request.getAdbkSn());
        given(addressBookRepository.findByIdForUpdate(request.getAdbkSn()))
                .willReturn(current);
        request.setEditToken(addressBookService.getAddressBook(request.getAdbkSn()).getEditToken());
    }

    @Test
    @DisplayName("사용자 선택 성공")
    void searchUserSelections_Success() {
        // Given
        nuri.business.domain.addressbook.AddressBookUserSearchResult view = mock(nuri.business.domain.addressbook.AddressBookUserSearchResult.class);
        given(view.getEsntlId()).willReturn("EMP_1");
        given(view.getUserNm()).willReturn("Name");
        Page<nuri.business.domain.addressbook.AddressBookUserSearchResult> page = new PageImpl<>(List.of(view));
        given(addressBookRepository.searchAddressBookUserSelections(any(), any(Pageable.class))).willReturn(page);

        // When
        Page<nuri.business.service.addressbook.dto.AddressBookUserSelectionDto> result =
            addressBookService.searchUserSelections("keyword", org.springframework.data.domain.PageRequest.of(0, 10));

        // Then
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).esntlId()).isEqualTo("EMP_1");
        assertThat(result.getContent().get(0).userNm()).isEqualTo("Name");
    }

    @Test
    @DisplayName("🔐 지운 주소록은 번호로 다시 열거나 고치지 못한다")
    void deletedAddressBookIsNotReachable() {
        AddressBook deleted = AddressBook.builder().adbkSn(9L).useYn("N").build();
        org.springframework.test.util.ReflectionTestUtils.setField(deleted, "frstRgtrId", "owner");
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("owner", "OWNER_ESNTL", "ROLE_USER"));
        try {
            given(addressBookRepository.findById(9L)).willReturn(Optional.of(deleted));
            given(addressBookRepository.findByIdForUpdate(9L)).willReturn(Optional.of(deleted));
            nuri.business.service.addressbook.dto.AddressBookDto request = new nuri.business.service.addressbook.dto.AddressBookDto();
            request.setAdbkSn(9L);

            for (org.assertj.core.api.ThrowableAssert.ThrowingCallable call : java.util.List.<org.assertj.core.api.ThrowableAssert.ThrowingCallable>of(
                    () -> addressBookService.getAddressBook(9L),
                    () -> addressBookService.updateAddressBook("owner", request))) {
                org.assertj.core.api.Assertions.assertThatThrownBy(call)
                        .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);
            }
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
        }
    }
}
