package nuri.business.service.event;

import nuri.business.domain.event.EventInfo;
import nuri.business.domain.event.EventInfoRepository;
import nuri.business.domain.event.ExternalHr;
import nuri.business.domain.event.ExternalHrId;
import nuri.business.domain.event.ExternalHrRepository;
import nuri.business.service.event.dto.ExternalHrDto;
import nuri.business.service.event.dto.ExternalHrListItemDto;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;
import java.util.Optional;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

@ExtendWith(MockitoExtension.class)
@DisplayName("ExternalHrService (외부 인력 관리) 테스트")
class ExternalHrServiceTest {

    @Mock
    private ExternalHrRepository externalHrRepository;

    @Mock
    private EventInfoRepository eventInfoRepository;

    @Mock
    private SensitiveAuditPort sensitiveAuditPort;

    @InjectMocks
    private ExternalHrService externalHrService;

    /** 컨트롤러가 넘기는 첫 쪽(등록일 내림). */
    private static final Pageable PAGEABLE = PageRequest.of(0, 10, Sort.by(Sort.Direction.DESC, "crtDt"));
    /** 서비스가 저장소에 넘기는 첫 쪽 — 받은 정렬 뒤에 복합키 두 열이 붙는다. 빠지면 등록일이 같은 행의 순서가 정해지지 않는다. */
    private static final Pageable ORDERED = PageRequest.of(0, 10, Sort.by(
            Sort.Order.desc("crtDt"), Sort.Order.desc("evntSn"), Sort.Order.desc("otsdHrId")));

    @org.junit.jupiter.api.BeforeEach
    void stubParentEventExists() {
        org.mockito.Mockito.lenient().when(eventInfoRepository.existsById(any())).thenReturn(true);
    }

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    private static void authenticateAs(String loginId, String role) {
        CustomUserDetails principal = nuri.business.support.AuthorizationTestPrincipal.principal(loginId, "ESNTL_" + loginId, role);
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(new UsernamePasswordAuthenticationToken(
                principal, null, principal.getAuthorities()));
        SecurityContextHolder.setContext(context);
    }

    @Test
    void listResolvesOnlyDistinctVisibleEventsWithReadPermission() {
        authenticateAs("admin_actor", "ADMIN");
        var first = ExternalHr.builder().evntSn(5001L).otsdHrId("A").build();
        var second = ExternalHr.builder().evntSn(5001L).otsdHrId("B").build();
        var missing = ExternalHr.builder().evntSn(7L).otsdHrId("C").build();
        given(externalHrRepository.findAll(ORDERED))
                .willReturn(new PageImpl<>(List.of(first, second, missing), PAGEABLE, 3));
        given(eventInfoRepository.findAllById(List.of(5001L, 7L)))
                .willReturn(List.of(EventInfo.builder().evntSn(5001L).evntNm("워크숍").build()));

        var result = externalHrService.getExternalHrList(null, null, PAGEABLE);

        assertThat(result.getContent()).extracting(ExternalHrListItemDto::evntNm).containsExactly("워크숍", "워크숍", null);
        verify(eventInfoRepository).findAllById(any());
    }

    @Test
    @DisplayName("외부 인력 전체 조회 - 페이징 및 민감 필드 마스킹")
    void getExternalHrList_Success() {
        // Given
        ExternalHr entity = ExternalHr.builder()
                .evntSn(1L)
                .otsdHrId("HR1")
                .otsdHrNm("Name")
                .brdtYmd("19900101")
                .areaNo("010")
                .mdTelno("1234")
                .endTelno("5678")
                .emlAddr("hong@example.com")
                .build();
        given(externalHrRepository.findAll(ORDERED)).willReturn(new PageImpl<>(List.of(entity), PAGEABLE, 1));

        // When
        var result = externalHrService.getExternalHrList(null, null, PAGEABLE);

        // Then
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getTotalElements()).isEqualTo(1);
        ExternalHrListItemDto item = result.getContent().get(0);
        assertThat(item.evntSn()).isEqualTo(1L);
        assertThat(item.evntNm()).isNull();
        verify(eventInfoRepository, never()).findAllById(any());
        assertThat(item.otsdHrNm()).isEqualTo("Name");
        assertThat(item.brdtYmd()).isEqualTo("1990****");
        assertThat(item.mdTelno()).isEqualTo("****");
        assertThat(item.emlAddr()).isEqualTo("ho***@example.com");
    }

    @Test
    @DisplayName("이름으로 외부 인력 검색 - 페이징")
    void getExternalHrList_SearchByName() {
        // Given
        ExternalHr entity = ExternalHr.builder().evntSn(1L).otsdHrId("HR1").otsdHrNm("Tester").build();
        given(externalHrRepository.findByOtsdHrNmContainingIgnoreCase("Test", ORDERED))
                .willReturn(new PageImpl<>(List.of(entity), PAGEABLE, 1));

        // When
        var result = externalHrService.getExternalHrList(null, "Test", PAGEABLE);

        // Then
        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("행사 번호 및 행사+성명 복합 필터로 외부 인력 검색 - 페이징")
    void getExternalHrList_SearchByEventAndName() {
        ExternalHr entity = ExternalHr.builder().evntSn(5L).otsdHrId("HR5").otsdHrNm("Tester").build();
        given(externalHrRepository.findByEvntSn(5L, ORDERED))
                .willReturn(new PageImpl<>(List.of(entity), PAGEABLE, 1));
        given(externalHrRepository.findByEvntSnAndOtsdHrNmContainingIgnoreCase(5L, "Test", ORDERED))
                .willReturn(new PageImpl<>(List.of(entity), PAGEABLE, 1));

        assertThat(externalHrService.getExternalHrList(5L, null, PAGEABLE).getContent()).hasSize(1);
        assertThat(externalHrService.getExternalHrList(5L, "Test", PAGEABLE).getContent()).hasSize(1);
        verify(externalHrRepository).findByEvntSn(5L, ORDERED);
        verify(externalHrRepository).findByEvntSnAndOtsdHrNmContainingIgnoreCase(5L, "Test", ORDERED);
    }

    @Test
    @DisplayName("외부 인력 이름 검색어의 앞뒤 공백을 제거하고 공백만 있으면 전체 조건으로 조회한다")
    void getExternalHrList_TrimsSearchName() {
        ExternalHr entity = ExternalHr.builder().evntSn(5L).otsdHrId("HR5").otsdHrNm("Tester").build();
        given(externalHrRepository.findByOtsdHrNmContainingIgnoreCase("Test", ORDERED))
                .willReturn(new PageImpl<>(List.of(entity), PAGEABLE, 1));
        given(externalHrRepository.findByEvntSnAndOtsdHrNmContainingIgnoreCase(5L, "Test", ORDERED))
                .willReturn(new PageImpl<>(List.of(entity), PAGEABLE, 1));
        given(externalHrRepository.findAll(ORDERED))
                .willReturn(new PageImpl<>(List.of(entity), PAGEABLE, 1));

        assertThat(externalHrService.getExternalHrList(null, "  Test  ", PAGEABLE).getContent()).hasSize(1);
        assertThat(externalHrService.getExternalHrList(5L, "  Test  ", PAGEABLE).getContent()).hasSize(1);
        assertThat(externalHrService.getExternalHrList(null, "   ", PAGEABLE).getContent()).hasSize(1);
        verify(externalHrRepository).findByOtsdHrNmContainingIgnoreCase("Test", ORDERED);
        verify(externalHrRepository).findByEvntSnAndOtsdHrNmContainingIgnoreCase(5L, "Test", ORDERED);
        verify(externalHrRepository).findAll(ORDERED);
    }

    @Test
    @DisplayName("외부 인력 단건 상세 조회 - 관리자 원문 반환")
    void getExternalHr_SuccessForAdmin() {
        authenticateAs("admin_actor", "ADMIN");
        ExternalHr entity = ExternalHr.builder()
                .evntSn(1L)
                .otsdHrId("HR1")
                .otsdHrNm("홍길동")
                .brdtYmd("19900101")
                .mdTelno("1234")
                .emlAddr("hong@example.com")
                .build();
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR1"))).willReturn(Optional.of(entity));

        ExternalHrDto result = externalHrService.getExternalHr(1L, "HR1");

        assertThat(result.getBrdtYmd()).isEqualTo("19900101");
        assertThat(result.getMdTelno()).isEqualTo("1234");
        assertThat(result.getEmlAddr()).isEqualTo("hong@example.com");
        verify(sensitiveAuditPort).recordMutation("EXTERNAL_HR_READ", "EXTERNAL_HR:1:HR1");
    }

    @Test
    @DisplayName("다른 행사에서 같은 외부인사 ID 를 조회해도 감사 대상 좌표가 충돌하지 않는다")
    void getExternalHr_DistinguishesSameIdAcrossEventsInAuditTarget() {
        authenticateAs("admin_actor", "ADMIN");
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR001")))
                .willReturn(Optional.of(ExternalHr.builder().evntSn(1L).otsdHrId("HR001").otsdHrNm("행사1").build()));
        given(externalHrRepository.findById(new ExternalHrId(2L, "HR001")))
                .willReturn(Optional.of(ExternalHr.builder().evntSn(2L).otsdHrId("HR001").otsdHrNm("행사2").build()));

        externalHrService.getExternalHr(1L, "HR001");
        externalHrService.getExternalHr(2L, "HR001");

        verify(sensitiveAuditPort).recordMutation("EXTERNAL_HR_READ", "EXTERNAL_HR:1:HR001");
        verify(sensitiveAuditPort).recordMutation("EXTERNAL_HR_READ", "EXTERNAL_HR:2:HR001");
    }

    @Test
    @DisplayName("일반 사용자는 외부 인력 단건 상세를 조회할 수 없다")
    void getExternalHr_RejectsNonAdmin() {
        authenticateAs("ordinary_user", "USER");

        assertThatThrownBy(() -> externalHrService.getExternalHr(1L, "HR1"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verify(externalHrRepository, never()).findById(any());
    }

    @Test
    @DisplayName("존재하지 않는 외부 인력 단건 상세는 RESOURCE_NOT_FOUND")
    void getExternalHr_NotFound() {
        authenticateAs("admin_actor", "ADMIN");
        given(externalHrRepository.findById(new ExternalHrId(9L, "NONE"))).willReturn(Optional.empty());

        assertThatThrownBy(() -> externalHrService.getExternalHr(9L, "NONE"))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("관리자 등록은 요청의 감사자를 무시하고 인증 loginId를 저장한다")
    void createExternalHr_UsesAuthenticatedActorForAuditFields() {
        // Given
        authenticateAs("admin_actor", "ADMIN");
        ExternalHrDto dto = ExternalHrDto.builder()
                .evntSn(2L)
                .otsdHrId("HR2")
                .otsdHrNm("New")
                .frstRgtrId("forged_creator")
                .lastMdfrId("forged_modifier")
                .build();
        given(externalHrRepository.save(any(ExternalHr.class)))
                .willAnswer(invocation -> invocation.getArgument(0));

        // When
        ExternalHrDto result = externalHrService.createExternalHr(dto);

        // Then
        ArgumentCaptor<ExternalHr> captor = ArgumentCaptor.forClass(ExternalHr.class);
        verify(externalHrRepository).save(captor.capture());
        assertThat(captor.getValue().getFrstRgtrId()).isEqualTo("admin_actor");
        assertThat(captor.getValue().getLastMdfrId()).isEqualTo("admin_actor");
        assertThat(result.getOtsdHrId()).isEqualTo("HR2");
        assertThat(result.getEvntSn()).isEqualTo(2L);
        assertThat(result.getFrstRgtrId()).isEqualTo("admin_actor");
        assertThat(result.getLastMdfrId()).isEqualTo("admin_actor");
        verify(sensitiveAuditPort).recordMutation("EXTERNAL_HR_CREATE", "EXTERNAL_HR:2:HR2");
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({ "이메일,메일주소,02,123,4567", "이메일,a@.kr,02,123,4567", "이메일,a@b..kr,02,123,4567",
            "이메일,a@b.kr.,02,123,4567", "전화번호,a@b.kr,02,12a,4567", "전화번호,a@b.kr,0 2,123,4567" })
    @DisplayName("[2026-11-14] 값이 있으면 이메일 형식과 전화번호 숫자를 서버도 본다 — 등록·수정 모두 400 이고 저장하지 않는다")
    void contactFormatsAreCheckedWhenPresent(String expected, String email, String area, String middle, String end) {
        authenticateAs("admin_actor", "ADMIN");
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(2L).otsdHrId("HR2").emlAddr(email)
                .areaNo(area).mdTelno(middle).endTelno(end).build();
        assertThatThrownBy(() -> externalHrService.createExternalHr(dto))
                .isInstanceOf(BusinessException.class).hasMessageContaining(expected);
        assertThatThrownBy(() -> externalHrService.updateExternalHr(2L, "HR2", dto))
                .isInstanceOf(BusinessException.class).hasMessageContaining(expected);
        verify(externalHrRepository, never()).save(any());
        verify(externalHrRepository, never()).findById(any());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({
            "1990****,hong@example.com",
            "19901340,hong@example.com",
            "19900101,ho***@example.com"
    })
    @DisplayName("마스킹된 값('*')이나 잘못된 생년월일은 등록·수정 모두 400 으로 거부한다")
    void maskedOrInvalidBirthDateAndEmailAreRejectedOnWrite(String birth, String email) {
        authenticateAs("admin_actor", "ADMIN");
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(2L).otsdHrId("HR2").brdtYmd(birth).emlAddr(email).build();

        assertThatThrownBy(() -> externalHrService.createExternalHr(dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> externalHrService.updateExternalHr(2L, "HR2", dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verify(externalHrRepository, never()).save(any());
        verify(externalHrRepository, never()).findById(any());
    }

    @Test
    @DisplayName("[2026-11-14] 연락처를 비운 등록은 그대로 받는다 — 필수 여부는 강제하지 않는다")
    void blankContactsAreStillAccepted() {
        authenticateAs("admin_actor", "ADMIN");
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(2L).otsdHrId("HR2").emlAddr("").areaNo(" ").build();
        given(externalHrRepository.save(any(ExternalHr.class))).willAnswer(invocation -> invocation.getArgument(0));
        assertThat(externalHrService.createExternalHr(dto).getOtsdHrId()).isEqualTo("HR2");
    }

    @Test
    @DisplayName("같은 행사와 외부인사 ID의 중복 등록은 기존 행을 덮어쓰지 않고 거부한다")
    void createExternalHr_RejectsDuplicateCompositeId() {
        authenticateAs("admin_actor", "ADMIN");
        ExternalHrDto dto = ExternalHrDto.builder()
                .evntSn(2L)
                .otsdHrId("HR2")
                .otsdHrNm("Overwrite attempt")
                .build();
        given(externalHrRepository.existsById(new ExternalHrId(2L, "HR2"))).willReturn(true);

        assertThatThrownBy(() -> externalHrService.createExternalHr(dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.DUPLICATE_RESOURCE);
        verify(externalHrRepository, never()).save(any());
    }

    @Test
    @DisplayName("일반 사용자는 관리자 URL을 우회해도 서비스에서 등록할 수 없다")
    void createExternalHr_RejectsNonAdmin() {
        authenticateAs("ordinary_user", "USER");
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(2L).otsdHrId("HR2").build();

        assertThatThrownBy(() -> externalHrService.createExternalHr(dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verify(externalHrRepository, never()).save(any());
    }

    @Test
    @DisplayName("SYSTEM 역할도 관리자와 같은 등록 경계를 통과한다")
    void createExternalHr_AllowsSystemRole() {
        authenticateAs("system_actor", "SYSTEM");
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(3L).otsdHrId("HR3").build();
        given(externalHrRepository.save(any(ExternalHr.class)))
                .willAnswer(invocation -> invocation.getArgument(0));

        ExternalHrDto result = externalHrService.createExternalHr(dto);

        assertThat(result.getFrstRgtrId()).isEqualTo("system_actor");
        assertThat(result.getLastMdfrId()).isEqualTo("system_actor");
    }

    @Test
    @DisplayName("인증 주체가 없으면 외부인사 등록을 fail-closed 한다")
    void createExternalHr_RejectsMissingAuthentication() {
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(2L).otsdHrId("HR2").build();

        assertThatThrownBy(() -> externalHrService.createExternalHr(dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verify(externalHrRepository, never()).save(any());
    }

    @Test
    @DisplayName("ADMIN 권한만 있고 신뢰할 loginId가 없으면 감사자를 대체하지 않고 거부한다")
    void createExternalHr_RejectsAdminWithoutTrustedLoginId() {
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(new UsernamePasswordAuthenticationToken(
                "string-principal", null, List.of(new SimpleGrantedAuthority("ROLE_ADMIN"))));
        SecurityContextHolder.setContext(context);
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(2L).otsdHrId("HR2").build();

        assertThatThrownBy(() -> externalHrService.createExternalHr(dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verify(externalHrRepository, never()).save(any());
    }

    // 수정·삭제 경로 — 종전에는 등록만 되고 고칠 수 없었다.
    // [2026-09-06 병합] 등록(#568)과 같은 관리자 경계·fail-closed 감사자 해석을 수정·삭제에도 적용한다.
    @Test
    @DisplayName("외부 인력 수정 — 식별자는 두고 정보만 갱신하며, 수정자는 요청값이 아니라 인증 주체다")
    void updateExternalHr_Success() {
        authenticateAs("admin_actor", "ADMIN");
        ExternalHr entity = ExternalHr.builder().evntSn(1L).otsdHrId("HR1").otsdHrNm("Old").emlAddr("old@example.com").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR1"))).willReturn(Optional.of(entity));
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(99L).otsdHrId("IGNORED").otsdHrNm("New")
                .ogdpInstNm("기관").emlAddr("new@example.com").lastMdfrId("forged_modifier").version(0).build();

        ExternalHrDto result = externalHrService.updateExternalHr(1L, "HR1", dto);

        assertThat(result.getEvntSn()).isEqualTo(1L);
        assertThat(result.getOtsdHrId()).isEqualTo("HR1");
        assertThat(result.getOtsdHrNm()).isEqualTo("New");
        assertThat(result.getOgdpInstNm()).isEqualTo("기관");
        assertThat(result.getEmlAddr()).isEqualTo("new@example.com");
        assertThat(entity.getLastMdfrId()).isEqualTo("admin_actor");
        assertThat(result.getLastMdfrId()).isEqualTo("admin_actor");
        assertThat(result.getVersion()).isZero();

        org.mockito.InOrder inOrder = org.mockito.Mockito.inOrder(externalHrRepository, sensitiveAuditPort);
        inOrder.verify(externalHrRepository).flush();
        inOrder.verify(sensitiveAuditPort).recordMutation("EXTERNAL_HR_UPDATE", "EXTERNAL_HR:1:HR1");
    }

    @Test
    @DisplayName("외부 인력 수정 — 버전 누락은 400, 낡은 버전은 409 로 거부한다")
    void updateExternalHr_RejectsMissingOrStaleVersion() {
        authenticateAs("admin_actor", "ADMIN");
        ExternalHr entity = ExternalHr.builder().evntSn(1L).otsdHrId("HR1").otsdHrNm("Old").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 3);
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR1"))).willReturn(Optional.of(entity));

        assertThatThrownBy(() -> externalHrService.updateExternalHr(1L, "HR1",
                ExternalHrDto.builder().otsdHrNm("NoVersion").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        assertThatThrownBy(() -> externalHrService.updateExternalHr(1L, "HR1",
                ExternalHrDto.builder().otsdHrNm("Stale").version(2).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(entity.getOtsdHrNm()).isEqualTo("Old");
    }

    @Test
    @DisplayName("외부 인력 삭제")
    void deleteExternalHr_Success() {
        authenticateAs("admin_actor", "ADMIN");
        ExternalHr entity = ExternalHr.builder().evntSn(1L).otsdHrId("HR1").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR1"))).willReturn(Optional.of(entity));

        externalHrService.deleteExternalHr(1L, "HR1", 0);

        verify(externalHrRepository).delete(entity);
        verify(sensitiveAuditPort).recordMutation("EXTERNAL_HR_DELETE", "EXTERNAL_HR:1:HR1");
    }

    private static void authenticateWithPermissions(String loginId, String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId(loginId).esntlId("ESNTL_" + loginId)
                .enabled(true).permissions(List.of(permissions)).build();
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(new UsernamePasswordAuthenticationToken(
                principal, null, principal.getAuthorities()));
        SecurityContextHolder.setContext(context);
    }

    private static ExternalHr registeredBy(String registrant) {
        ExternalHr entity = ExternalHr.builder().evntSn(1L).otsdHrId("HR1").otsdHrNm("Old").frstRgtrId(registrant).build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        return entity;
    }

    @Test
    @DisplayName("등록자는 대행 권한 없이 자기가 등록한 외부인사를 수정·삭제한다")
    void registrantUpdatesAndDeletesOwnRowWithoutAllPermission() {
        authenticateWithPermissions("registrar", "EXT_HR_UPDATE", "EXT_HR_DELETE");
        ExternalHr own = registeredBy("registrar");
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR1"))).willReturn(Optional.of(own));

        externalHrService.updateExternalHr(1L, "HR1", ExternalHrDto.builder().otsdHrNm("New").version(0).build());
        assertThat(own.getOtsdHrNm()).isEqualTo("New");
        assertThat(own.getLastMdfrId()).isEqualTo("registrar");

        externalHrService.deleteExternalHr(1L, "HR1", 0);
        verify(externalHrRepository).delete(own);
    }

    @Test
    @DisplayName("대행 권한 보유자는 남이 등록한 외부인사를 수정·삭제한다")
    void allPermissionHolderHandlesRowsOfOthers() {
        authenticateWithPermissions("deputy", "EXT_HR_UPDATE", "EXT_HR_UPDATE_ALL", "EXT_HR_DELETE", "EXT_HR_DELETE_ALL");
        ExternalHr foreign = registeredBy("other-registrar");
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR1"))).willReturn(Optional.of(foreign));

        externalHrService.updateExternalHr(1L, "HR1", ExternalHrDto.builder().otsdHrNm("New").version(0).build());
        assertThat(foreign.getOtsdHrNm()).isEqualTo("New");
        // 대행으로 고쳐도 등록자는 그대로다.
        assertThat(foreign.getFrstRgtrId()).isEqualTo("other-registrar");

        externalHrService.deleteExternalHr(1L, "HR1", 0);
        verify(externalHrRepository).delete(foreign);
    }

    static Stream<Arguments> writesOnRowsOfOthers() {
        return Stream.of(
                Arguments.of("UPDATE", "other-registrar", null),
                // 다른 동작의 대행 권한은 이 동작을 열지 않는다.
                Arguments.of("UPDATE", "other-registrar", "EXT_HR_DELETE_ALL"),
                // 등록자가 비어 있는 행은 누구의 것도 아니다 — 대행 권한 보유자만 다룬다.
                Arguments.of("UPDATE", null, null),
                Arguments.of("DELETE", "other-registrar", null),
                Arguments.of("DELETE", "other-registrar", "EXT_HR_UPDATE_ALL"),
                Arguments.of("DELETE", null, null));
    }

    @ParameterizedTest
    @MethodSource("writesOnRowsOfOthers")
    @DisplayName("🔒 남이 등록한 외부인사는 수정·삭제 권한만으로 고치거나 지울 수 없다 — 등록자이거나 그 동작의 대행 권한(EXT_HR_*_ALL)이 있어야 한다")
    void rowsOfOthersNeedTheMatchingAllPermission(String operation, String registrant, String unrelatedPermission) {
        if (unrelatedPermission == null) {
            authenticateWithPermissions("registrar", "EXT_HR_" + operation);
        } else {
            authenticateWithPermissions("registrar", "EXT_HR_" + operation, unrelatedPermission);
        }
        ExternalHr foreign = registeredBy(registrant);
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR1"))).willReturn(Optional.of(foreign));
        Runnable write = operation.equals("UPDATE")
                ? () -> externalHrService.updateExternalHr(1L, "HR1", ExternalHrDto.builder().otsdHrNm("New").version(0).build())
                : () -> externalHrService.deleteExternalHr(1L, "HR1", null);

        assertThatThrownBy(write::run).isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);

        assertThat(foreign.getOtsdHrNm()).isEqualTo("Old");
        verify(externalHrRepository, never()).delete(any(ExternalHr.class));
        verify(externalHrRepository, never()).flush();
        // 거부된 요청은 민감정보 변경 감사에 성공한 변경으로 남지 않는다.
        org.mockito.Mockito.verifyNoInteractions(sensitiveAuditPort);
    }

    @Test
    @DisplayName("일반 사용자는 관리자 URL을 우회해도 서비스에서 수정·삭제할 수 없다")
    void updateOrDelete_RejectsNonAdmin() {
        authenticateAs("ordinary_user", "USER");
        ExternalHrDto dto = ExternalHrDto.builder().otsdHrNm("New").build();

        assertThatThrownBy(() -> externalHrService.updateExternalHr(1L, "HR1", dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThatThrownBy(() -> externalHrService.deleteExternalHr(1L, "HR1", null))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verify(externalHrRepository, never()).findById(any(ExternalHrId.class));
        verify(externalHrRepository, never()).delete(any(ExternalHr.class));
    }

    @Test
    @DisplayName("인증 주체가 없으면 외부인사 수정을 fail-closed 한다")
    void updateExternalHr_RejectsMissingAuthentication() {
        assertThatThrownBy(() -> externalHrService.updateExternalHr(1L, "HR1", ExternalHrDto.builder().build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verify(externalHrRepository, never()).findById(any(ExternalHrId.class));
    }

    @Test
    @DisplayName("없는 외부 인력의 수정·삭제는 RESOURCE_NOT_FOUND — 조용히 성공하지 않는다")
    void updateOrDelete_NotFound() {
        authenticateAs("admin_actor", "ADMIN");
        given(externalHrRepository.findById(any(ExternalHrId.class))).willReturn(Optional.empty());

        assertThatThrownBy(() -> externalHrService.updateExternalHr(9L, "NONE", ExternalHrDto.builder().build()))
                .isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> externalHrService.deleteExternalHr(9L, "NONE", 0))
                .isInstanceOf(BusinessException.class);
        verify(externalHrRepository, never()).delete(any(ExternalHr.class));
    }

    @Test
    @DisplayName("존재하지 않는 행사(evntSn) 에 외부인사를 등록하면 DB FK 409 대신 404 RESOURCE_NOT_FOUND 로 거절한다")
    void createExternalHr_whenEventNotFound_throwsResourceNotFound() {
        authenticateAs("admin_actor", "ADMIN");
        given(eventInfoRepository.existsById(999L)).willReturn(false);
        ExternalHrDto dto = ExternalHrDto.builder().evntSn(999L).otsdHrId("HR999").otsdHrNm("Test").build();

        assertThatThrownBy(() -> externalHrService.createExternalHr(dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        verify(externalHrRepository, never()).existsById(any());
        verify(externalHrRepository, never()).save(any());
    }

    @Test
    @DisplayName("JVM 기본 시간대가 UTC 여도 ExternalHr 생성 시각은 Asia/Seoul 기준을 사용한다")
    void utcJvmStillUsesAsiaSeoulForExternalHrTimestamps() {
        java.util.TimeZone previous = java.util.TimeZone.getDefault();
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"));
        java.time.LocalDateTime expectedKst = java.time.LocalDateTime.of(2026, 11, 22, 1, 0);
        try (org.mockito.MockedStatic<nuri.foundation.core.util.ServiceTime> serviceTime =
                     org.mockito.Mockito.mockStatic(nuri.foundation.core.util.ServiceTime.class)) {
            serviceTime.when(nuri.foundation.core.util.ServiceTime::now).thenReturn(expectedKst);

            ExternalHr hr = ExternalHr.builder().evntSn(1L).otsdHrId("HR1").otsdHrNm("홍길동").build();
            assertThat(hr.getCrtDt()).isEqualTo(expectedKst);
            assertThat(hr.getMdfcnDt()).isEqualTo(expectedKst);
        } finally {
            java.util.TimeZone.setDefault(previous);
        }
    }

    @Test
    void deleteExternalHr_rejectsStaleOrMissingVersion() {
        authenticateWithPermissions("registrar", "EXT_HR_DELETE");
        ExternalHr entity = registeredBy("registrar");
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 2);
        given(externalHrRepository.findById(new ExternalHrId(1L, "HR1"))).willReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> externalHrService.deleteExternalHr(1L, "HR1", 1))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> externalHrService.deleteExternalHr(1L, "HR1", null))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verify(externalHrRepository, org.mockito.Mockito.never()).delete(any(ExternalHr.class));
        org.mockito.Mockito.verifyNoInteractions(sensitiveAuditPort);
    }
}
