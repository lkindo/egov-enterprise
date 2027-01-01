package nuri.business.service.promotion.banner;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.domain.promotion.banner.Banner;
import nuri.business.domain.promotion.banner.BannerRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.promotion.banner.dto.BannerDto;
import nuri.business.service.promotion.banner.dto.BannerMapperImpl;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;
import java.util.Optional;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verifyNoInteractions;

@ExtendWith(MockitoExtension.class)
@DisplayName("BannerService 단위 테스트")
class BannerServiceTest {

    private BannerService bannerService;

    @Mock
    private BannerRepository bannerRepository;

    @Mock
    private AttachmentAssignmentPolicy attachmentAssignmentPolicy;

    @BeforeEach
    void setUp() {
        SecurityContextHolder.clearContext();
        // MapStruct 가 생성한 실제 매퍼 구현체를 주입하여 실 매핑 동작을 검증한다.
        bannerService = new BannerService(
                bannerRepository,
                new BannerMapperImpl(),
                attachmentAssignmentPolicy);
    }

    @AfterEach
    void clearAuthentication() {
        SecurityContextHolder.clearContext();
    }

    /** 서비스가 저장소에 넘기는 첫 쪽 — 정렬 순서, 같으면 일련번호(고유키). 정렬이 빠지면 아래 목록 시험이 붉다. */
    private static final Pageable ORDERED_FIRST_PAGE =
            PageRequest.of(0, 10, Sort.by(Sort.Order.asc("sortOrdr"), Sort.Order.asc("bnrSn")));

    @Test
    @DisplayName("배너 목록 조회 - 키워드 없음")
    void getBannerList_NoKeyword() {
        // given
        Pageable pageable = PageRequest.of(0, 10);
        Banner banner = Banner.builder().bnrSn(1L).bnrNm("Test Banner").build();
        Page<Banner> page = new PageImpl<>(List.of(banner));

        given(bannerRepository.findAll(ORDERED_FIRST_PAGE)).willReturn(page);

        // when
        Page<BannerDto> result = bannerService.getBannerList(null, pageable);

        // then
        assertThat(result).isNotNull();
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getBnrSn()).isEqualTo(1L);
    }

    @Test
    @DisplayName("배너 목록 조회 - 키워드 있음")
    void getBannerList_WithKeyword() {
        String keyword = " Test_100% ";
        Pageable pageable = PageRequest.of(0, 10);
        Banner banner = Banner.builder().bnrSn(1L).bnrNm("Test Banner").build();
        Page<Banner> page = new PageImpl<>(List.of(banner));

        given(bannerRepository.searchBanners("%test!_100!%%", "Y", ORDERED_FIRST_PAGE)).willReturn(page);

        Page<BannerDto> result = bannerService.getBannerList(keyword, "y", pageable);

        assertThat(result).isNotNull();
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getBnrNm()).isEqualTo("Test Banner");
        verify(bannerRepository).searchBanners("%test!_100!%%", "Y", ORDERED_FIRST_PAGE);
    }

    @Test
    @DisplayName("배너 목록 조회 - 허용되지 않은 rfltYn 값은 400으로 거부한다")
    void getBannerList_RejectsInvalidRfltYn() {
        assertThatThrownBy(() -> bannerService.getBannerList(null, "X", PageRequest.of(0, 10)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verifyNoInteractions(bannerRepository);
    }

    @Test
    @DisplayName("배너 상세 조회 - 성공")
    void getBanner_Success() {
        // given
        Banner banner = Banner.builder().bnrSn(1L).bnrNm("Test Banner").build();
        given(bannerRepository.findById(1L)).willReturn(Optional.of(banner));

        // when
        BannerDto result = bannerService.getBanner(1L);

        // then
        assertThat(result).isNotNull();
        assertThat(result.getBnrSn()).isEqualTo(1L);
        assertThat(result.getBnrNm()).isEqualTo("Test Banner");
    }

    @Test
    @DisplayName("배너 상세 조회 - 실패 (존재하지 않음)")
    void getBanner_Fail_NotFound() {
        // given
        given(bannerRepository.findById(99L)).willReturn(Optional.empty());

        // when & then
        assertThrows(BusinessException.class, () -> bannerService.getBanner(99L));
    }

    @Test
    @DisplayName("배너 생성 - 성공")
    void insertBanner() {
        authenticate("BANNER_CREATE");
        // given
        BannerDto dto = BannerDto.builder()
                .bnrNm("New Banner")
                .linkUrl("http://example.com")
                .sortOrdr(1L)
                .rfltYn("Y")
                .atchFileSn(101L)
                .build();

        Banner saved = Banner.builder().bnrSn(1L).bnrNm("New Banner").build();
        given(bannerRepository.save(any(Banner.class))).willReturn(saved);

        // when
        Long result = bannerService.insertBanner(dto);

        // then
        org.mockito.ArgumentCaptor<Banner> savedBanner = org.mockito.ArgumentCaptor.forClass(Banner.class);
        verify(bannerRepository, times(1)).save(savedBanner.capture());
        assertThat(savedBanner.getValue().getAtchFileSn()).isEqualTo(101L);
        verify(attachmentAssignmentPolicy).assertAssignable(101L);
        assertThat(result).isEqualTo(1L);
    }

    @Test
    @DisplayName("배너 생성 - 첨부 할당 거부 시 저장하지 않는다")
    void insertBanner_deniedAttachmentDoesNotSave() {
        authenticate("BANNER_CREATE");
        BannerDto dto = BannerDto.builder()
                .bnrNm("New Banner")
                .atchFileSn(101L)
                .build();
        org.mockito.Mockito.doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(attachmentAssignmentPolicy).assertAssignable(101L);

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> bannerService.insertBanner(dto))
                .isInstanceOf(BusinessException.class);

        verify(attachmentAssignmentPolicy).assertAssignable(101L);
        org.mockito.Mockito.verifyNoInteractions(bannerRepository);
    }

    @Test
    @DisplayName("배너 수정 - 성공")
    void updateBanner() {
        authenticate("BANNER_UPDATE");
        // given
        Banner existingBanner = Banner.builder()
                .bnrSn(1L)
                .bnrNm("Old Banner")
                .sortOrdr(1L)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(existingBanner, "version", 0);
        given(bannerRepository.findById(1L)).willReturn(Optional.of(existingBanner));

        BannerDto updateDto = BannerDto.builder()
                .bnrSn(1L)
                .bnrNm("Updated Banner")
                .linkUrl("http://updated.com")
                .sortOrdr(2L)
                .rfltYn("N")
                .version(0)
                .build();

        // when
        bannerService.updateBanner(updateDto);

        // then
        assertThat(existingBanner.getBnrNm()).isEqualTo("Updated Banner");
        assertThat(existingBanner.getLinkUrl()).isEqualTo("http://updated.com");
        assertThat(existingBanner.getSortOrdr()).isEqualTo(2L);
        assertThat(existingBanner.getRfltYn()).isEqualTo("N");
    }

    @Test
    @DisplayName("배너 수정 - 새 첨부 할당 거부 시 기존 엔티티를 변경하지 않는다")
    void updateBanner_deniedAttachmentDoesNotMutate() {
        authenticate("BANNER_UPDATE");
        Banner existing = Banner.builder()
                .bnrSn(1L)
                .bnrNm("Old Banner")
                .linkUrl("https://old.example")
                .atchFileSn(100L)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        BannerDto request = BannerDto.builder()
                .bnrSn(1L)
                .bnrNm("New Banner")
                .linkUrl("https://new.example")
                .atchFileSn(101L)
                .version(0)
                .build();
        given(bannerRepository.findById(1L)).willReturn(Optional.of(existing));
        org.mockito.Mockito.doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(attachmentAssignmentPolicy).assertAssignable(101L);

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> bannerService.updateBanner(request))
                .isInstanceOf(BusinessException.class);

        verify(attachmentAssignmentPolicy).assertAssignable(101L);
        assertThat(existing.getBnrNm()).isEqualTo("Old Banner");
        assertThat(existing.getLinkUrl()).isEqualTo("https://old.example");
        assertThat(existing.getAtchFileSn()).isEqualTo(100L);
    }

    @Test
    @DisplayName("배너 수정 - 동일 첨부 또는 null 보존은 재할당 검증을 하지 않는다")
    void updateBanner_sameOrOmittedAttachmentSkipsAssignmentCheck() {
        authenticate("BANNER_UPDATE");
        Banner existing = Banner.builder()
                .bnrSn(1L)
                .bnrNm("Old Banner")
                .atchFileSn(100L)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(bannerRepository.findById(1L)).willReturn(Optional.of(existing));

        bannerService.updateBanner(BannerDto.builder()
                .bnrSn(1L).bnrNm("Same").atchFileSn(100L).version(0).build());
        bannerService.updateBanner(BannerDto.builder()
                .bnrSn(1L).bnrNm("Omitted").atchFileSn(null).version(0).build());

        org.mockito.Mockito.verifyNoInteractions(attachmentAssignmentPolicy);
        assertThat(existing.getAtchFileSn()).isEqualTo(100L);
    }

    @Test
    @DisplayName("배너 수정 — 첨부를 교체하면 flush 뒤 이전 미참조 첨부를 수거한다")
    void updateBanner_flushesAndReleasesPreviousAttachmentWhenReplaced() {
        authenticate("BANNER_UPDATE");
        Banner existing = Banner.builder()
                .bnrSn(1L)
                .bnrNm("Old Banner")
                .atchFileSn(100L)
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(bannerRepository.findById(1L)).willReturn(Optional.of(existing));

        bannerService.updateBanner(BannerDto.builder()
                .bnrSn(1L).bnrNm("New Banner").atchFileSn(202L).version(0).build());

        assertThat(existing.getAtchFileSn()).isEqualTo(202L);
        org.mockito.InOrder inOrder = org.mockito.Mockito.inOrder(attachmentAssignmentPolicy, bannerRepository);
        inOrder.verify(attachmentAssignmentPolicy).assertAssignable(202L);
        inOrder.verify(bannerRepository).flush();
        inOrder.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(100L);
    }

    @Test
    @DisplayName("배너 수정 - 실패 (존재하지 않음)")
    void updateBanner_Fail_NotFound() {
        authenticate("BANNER_UPDATE");
        // given
        BannerDto updateDto = BannerDto.builder().bnrSn(99L).build();
        given(bannerRepository.findById(99L)).willReturn(Optional.empty());

        // when & then
        assertThatThrownBy(() -> bannerService.updateBanner(updateDto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("배너 삭제 - 성공")
    void deleteBanner() {
        authenticate("BANNER_DELETE");
        // given
        Long bnrSn = 1L;
        Banner existing = Banner.builder().bnrSn(bnrSn).bnrNm("Delete me").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(bannerRepository.findById(bnrSn)).willReturn(Optional.of(existing));

        // when
        bannerService.deleteBanner(bnrSn, 0);

        // then
        verify(bannerRepository, times(1)).delete(existing);
    }

    @Test
    @DisplayName("배너 삭제 — 첨부파일이 있으면 물리 삭제 및 flush 뒤 미참조 첨부를 수거한다")
    void deleteBanner_flushesAndReleasesAttachmentWhenPresent() {
        authenticate("BANNER_DELETE");
        Banner existing = Banner.builder().bnrSn(2L).bnrNm("With image").atchFileSn(601L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(bannerRepository.findById(2L)).willReturn(Optional.of(existing));

        bannerService.deleteBanner(2L, 0);

        org.mockito.InOrder inOrder = org.mockito.Mockito.inOrder(bannerRepository, attachmentAssignmentPolicy);
        inOrder.verify(bannerRepository).delete(existing);
        inOrder.verify(bannerRepository).flush();
        inOrder.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(601L);
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.NullSource
    @org.junit.jupiter.params.provider.ValueSource(ints = 1)
    @DisplayName("배너 삭제 - 화면이 읽은 버전이 없거나(400) 낡았으면(409) 지우지 않는다")
    void deleteBanner_rejectsMissingOrStaleVersion(Integer read) {
        authenticate("BANNER_DELETE");
        Banner existing = Banner.builder().bnrSn(1L).bnrNm("Keep me").atchFileSn(601L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(bannerRepository.findById(1L)).willReturn(Optional.of(existing));

        assertThatThrownBy(() -> bannerService.deleteBanner(1L, read))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", read == null
                        ? CommonErrorCode.INVALID_INPUT_VALUE : CommonErrorCode.CONCURRENT_MODIFICATION);
        verify(bannerRepository, org.mockito.Mockito.never()).delete(org.mockito.ArgumentMatchers.any());
        verify(attachmentAssignmentPolicy, org.mockito.Mockito.never()).releaseIfUnreferenced(any());
    }

    @Test
    @DisplayName("[2026-10-18] 배너 삭제 - 없는 배너는 404 다(종전 deleteById 는 조용히 200 이었다)")
    void deleteBanner_Fail_NotFound() {
        authenticate("BANNER_DELETE");
        given(bannerRepository.findById(99L)).willReturn(Optional.empty());

        assertThatThrownBy(() -> bannerService.deleteBanner(99L, 0))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        verify(bannerRepository, org.mockito.Mockito.never()).delete(org.mockito.ArgumentMatchers.any());
    }

    @Test
    @DisplayName("[2026-10-18] 배너 수정 - 읽은 버전이 다르면 409 이고 덮어쓰지 않는다, 버전이 없으면 400 이다")
    void updateBanner_rejectsStaleOrMissingVersion() {
        authenticate("BANNER_UPDATE");
        Banner existing = Banner.builder().bnrSn(1L).bnrNm("Current").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 5);
        given(bannerRepository.findById(1L)).willReturn(Optional.of(existing));

        assertThatThrownBy(() -> bannerService.updateBanner(BannerDto.builder().bnrSn(1L).bnrNm("Stale").version(4).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThatThrownBy(() -> bannerService.updateBanner(BannerDto.builder().bnrSn(1L).bnrNm("No version").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(existing.getBnrNm()).isEqualTo("Current");
        verifyNoInteractions(attachmentAssignmentPolicy);
    }

    @Test
    @DisplayName("반영된(Reflected) 배너 목록 조회")
    void getReflectedBanners() {
        // given
        Banner banner1 = Banner.builder().bnrSn(1L).bnrNm("Reflected 1").rfltYn("Y").sortOrdr(1L).build();
        Banner banner2 = Banner.builder().bnrSn(2L).bnrNm("Reflected 2").rfltYn("Y").sortOrdr(2L).build();

        given(bannerRepository.findByRfltYnOrderBySortOrdrAscBnrSnAsc("Y")).willReturn(List.of(banner1, banner2));

        // when
        List<BannerDto> result = bannerService.getReflectedBanners();

        // then
        assertThat(result).isNotNull();
        assertThat(result).hasSize(2);
        assertThat(result.get(0).getBnrSn()).isEqualTo(1L);
        assertThat(result.get(1).getBnrSn()).isEqualTo(2L);
    }

    @ParameterizedTest(name = "{0} denies {1} before accessing business dependencies")
    @MethodSource("deniedWrites")
    void writesRequireTheirExactPermission(String operation, String identity) {
        authenticateDeniedIdentity(identity, operation);
        BannerDto request = BannerDto.builder().bnrSn(1L).bnrNm("Changed").atchFileSn(101L).build();

        assertDenied(() -> {
            switch (operation) {
                case "CREATE" -> bannerService.insertBanner(request);
                case "UPDATE" -> bannerService.updateBanner(request);
                case "DELETE" -> bannerService.deleteBanner(1L, 0);
                default -> throw new IllegalArgumentException(operation);
            }
        });

        verifyNoInteractions(bannerRepository, attachmentAssignmentPolicy);
    }

    @Test
    void foreignCreatorIsManageableOnlyWithTheExactUpdateOrDeleteGrant() {
        Banner existing = Banner.builder().bnrSn(1L).bnrNm("Original").build();
        existing.setFrstRgtrId("foreign-creator");
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        BannerDto request = BannerDto.builder().bnrSn(1L).bnrNm("Changed").version(0).build();

        authenticate();
        assertDenied(() -> bannerService.updateBanner(request));
        assertDenied(() -> bannerService.deleteBanner(1L, 0));
        verifyNoInteractions(bannerRepository, attachmentAssignmentPolicy);
        assertThat(existing.getBnrNm()).isEqualTo("Original");

        authenticate("BANNER_UPDATE");
        given(bannerRepository.findById(1L)).willReturn(Optional.of(existing));
        bannerService.updateBanner(request);
        assertThat(existing.getBnrNm()).isEqualTo("Changed");
        assertThat(existing.getFrstRgtrId()).isEqualTo("foreign-creator");

        authenticate("BANNER_DELETE");
        bannerService.deleteBanner(existing.getBnrSn(), 0);
        verify(bannerRepository).delete(existing);
    }

    private static Stream<Arguments> deniedWrites() {
        return Stream.of("CREATE", "UPDATE", "DELETE").flatMap(operation ->
                Stream.of("NO_AUTHENTICATION", "ANONYMOUS", "NO_PERMISSION", "WRONG_OPERATION", "ROLE_ONLY")
                        .map(identity -> Arguments.of(operation, identity)));
    }

    private static void authenticateDeniedIdentity(String identity, String operation) {
        switch (identity) {
            case "NO_AUTHENTICATION" -> SecurityContextHolder.clearContext();
            case "ANONYMOUS" -> {
                var user = principal("BANNER_" + operation);
                SecurityContextHolder.getContext().setAuthentication(
                        new AnonymousAuthenticationToken("fixture", user, user.getAuthorities()));
            }
            case "NO_PERMISSION" -> authenticate();
            case "WRONG_OPERATION" -> authenticate("CREATE".equals(operation) ? "BANNER_DELETE" : "BANNER_CREATE");
            case "ROLE_ONLY" -> {
                var user = CustomUserDetails.builder().userId("operator").esntlId("ESNTL_operator").enabled(true)
                        .groups(List.of("ROLE_ADMIN", "ROLE_SYSTEM")).roleName("ADMIN").authorCode("ROLE_ADMIN").build();
                SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(user, null,
                        List.of(new SimpleGrantedAuthority("ROLE_ADMIN"), new SimpleGrantedAuthority("ROLE_SYSTEM"))));
            }
            default -> throw new IllegalArgumentException(identity);
        }
    }

    private static CustomUserDetails principal(String... permissions) {
        return CustomUserDetails.builder().userId("operator").esntlId("ESNTL_operator").enabled(true)
                .permissions(List.of(permissions)).authorizationVersion("fixture").build();
    }

    private static void authenticate(String... permissions) {
        var user = principal(permissions);
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(user, null, user.getAuthorities()));
    }

    private static void assertDenied(org.assertj.core.api.ThrowableAssert.ThrowingCallable action) {
        assertThatThrownBy(action).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    void insertBanner_rejectsUnsafeLinks() {
        authenticate("BANNER_CREATE");
        for (String link : java.util.List.of("javascript:alert(1)", "data:text/html,x", "//attacker.test")) {
            BannerDto dto = BannerDto.builder().bnrNm("배너").linkUrl(link).sortOrdr(1L).rfltYn("Y").build();
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> bannerService.insertBanner(dto))
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        }
        org.mockito.Mockito.verify(bannerRepository, org.mockito.Mockito.never()).save(any(Banner.class));
    }

    @Test
    void updateBanner_keepsAnUnchangedLegacyLinkButRejectsANewUnsafeOne() {
        authenticate("BANNER_UPDATE");
        Banner entity = Banner.builder().bnrSn(1L).bnrNm("배너").linkUrl("legacy-path").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(bannerRepository.findById(1L)).willReturn(java.util.Optional.of(entity));

        bannerService.updateBanner(BannerDto.builder().bnrSn(1L).bnrNm("새 이름").linkUrl("legacy-path").version(0).build());

        org.assertj.core.api.Assertions.assertThat(entity.getBnrNm()).isEqualTo("새 이름");
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> bannerService.updateBanner(
                        BannerDto.builder().bnrSn(1L).bnrNm("새 이름").linkUrl("javascript:alert(1)").version(0).build()))
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("배너 목록 조회 — 빈 문자열 키워드는 전체 조회로 분기한다")
    void getBannerList_emptyKeywordUsesFindAll() {
        Pageable pageable = PageRequest.of(0, 10);
        Banner banner = Banner.builder().bnrSn(1L).bnrNm("Banner").build();
        given(bannerRepository.findAll(ORDERED_FIRST_PAGE)).willReturn(new PageImpl<>(List.of(banner)));

        Page<BannerDto> result = bannerService.getBannerList("", pageable);

        assertThat(result.getContent()).hasSize(1);
        verify(bannerRepository).findAll(ORDERED_FIRST_PAGE);
        verify(bannerRepository, org.mockito.Mockito.never()).searchBanners(any(), any(), any());
    }

    @Test
    @DisplayName("배너 수정·삭제 — 이전 첨부가 null 일 때 새 첨부 추가·첨부 없는 삭제는 flush 나 release 를 호출하지 않는다")
    void updateAndDeleteBanner_whenPreviousAttachmentWasNullSkipsRelease() {
        authenticate("BANNER_UPDATE");
        Banner existing = Banner.builder().bnrSn(5L).bnrNm("Old").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(bannerRepository.findById(5L)).willReturn(Optional.of(existing));

        bannerService.updateBanner(BannerDto.builder()
                .bnrSn(5L).bnrNm("Attached").atchFileSn(202L).version(0).build());

        assertThat(existing.getAtchFileSn()).isEqualTo(202L);
        verify(attachmentAssignmentPolicy).assertAssignable(202L);
        verify(bannerRepository, org.mockito.Mockito.never()).flush();
        verify(attachmentAssignmentPolicy, org.mockito.Mockito.never()).releaseIfUnreferenced(any());

        authenticate("BANNER_DELETE");
        Banner noAttachment = Banner.builder().bnrSn(6L).bnrNm("NoFile").build();
        org.springframework.test.util.ReflectionTestUtils.setField(noAttachment, "version", 0);
        given(bannerRepository.findById(6L)).willReturn(Optional.of(noAttachment));
        bannerService.deleteBanner(6L, 0);
        verify(bannerRepository).delete(noAttachment);
        verify(bannerRepository, org.mockito.Mockito.never()).flush();
        verify(attachmentAssignmentPolicy, org.mockito.Mockito.never()).releaseIfUnreferenced(any());
    }
}
