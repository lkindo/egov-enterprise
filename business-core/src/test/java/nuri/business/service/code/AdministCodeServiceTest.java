package nuri.business.service.code;

import nuri.business.domain.code.AdministCode;
import nuri.business.domain.code.AdministCodeListFilter;
import nuri.business.repository.code.AdministCodeRepository;
import nuri.business.service.code.dto.AdministCodeDto;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.security.core.context.SecurityContextHolder;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.domain.code.exception.CodeErrorCode;

import java.util.Collections;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.verifyNoInteractions;

@ExtendWith(MockitoExtension.class)
@DisplayName("AdministCodeService (행정코드 관리) 테스트")
class AdministCodeServiceTest {

    @BeforeEach
    void authenticateAdmin() {
        SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("admin", "ESNTL_admin", "ROLE_ADMIN"));
    }

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    @Mock
    private AdministCodeRepository administCodeRepository;

    @InjectMocks
    private AdministCodeService administCodeService;

    /** 서비스가 저장소에 넘기는 첫 쪽 — 받은 쪽 나누기에 코드순(고유키)을 붙인 것이다. 정렬이 빠지면 아래 목록 시험이 붉다. */
    private static final PageRequest ORDERED_FIRST_PAGE =
            PageRequest.of(0, 10, Sort.by(Sort.Direction.ASC, "admdstCd"));

    @Test
    @DisplayName("행정코드 목록 조회 성공")
    void getAdministCodeList_Success() {
        // given
        PageRequest pageable = PageRequest.of(0, 10);
        AdministCode entity = AdministCode.builder()
                .admdstCd("1100000000")
                .admdstZoneNm("서울특별시")
                .build();
        Page<AdministCode> page = new PageImpl<>(Collections.singletonList(entity));
        given(administCodeRepository.findAll(ORDERED_FIRST_PAGE)).willReturn(page);

        // when
        Page<AdministCodeDto> result = administCodeService.getAdministCodeList(null, pageable);

        // then
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getAdmdstZoneNm()).isEqualTo("서울특별시");
        verify(administCodeRepository, never()).lockHierarchy();
    }

    @Test
    @DisplayName("사용 여부가 비어 있는 이관 행은 응답에서 빈 문자열(미지정)이다 — 필수 응답 계약이라 null 이면 목록 한 쪽이 화면에서 거부된다")
    void blankUseYnIsSentAsEmptyString() {
        PageRequest pageable = PageRequest.of(0, 10);
        AdministCode legacy = AdministCode.builder().admdstCd("1100000000").admdstZoneNm("서울특별시").build();
        given(administCodeRepository.findAll(ORDERED_FIRST_PAGE)).willReturn(new PageImpl<>(Collections.singletonList(legacy)));

        AdministCodeDto row = administCodeService.getAdministCodeList(null, pageable).getContent().get(0);

        // Y·N 중 하나로 지어내지 않는다 — 미지정은 화면이 보이고 수정할 때 고르게 한다.
        assertThat(row.getUseYn()).isEmpty();
    }

    @Test
    @DisplayName("행정코드 검색 조회 성공")
    void getAdministCodeList_WithSearch_Success() {
        PageRequest pageable = PageRequest.of(0, 10);
        AdministCode entity = AdministCode.builder()
                .admdstCd("1100000000")
                .admdstZoneNm("서울특별시")
                .build();
        Page<AdministCode> page = new PageImpl<>(Collections.singletonList(entity));
        given(administCodeRepository.searchAdministCodes("%서울%", null, null, ORDERED_FIRST_PAGE)).willReturn(page);

        Page<AdministCodeDto> result = administCodeService.getAdministCodeList(" 서울 ", pageable);

        assertThat(result.getContent()).hasSize(1);
        verify(administCodeRepository).searchAdministCodes("%서울%", null, null, ORDERED_FIRST_PAGE);
    }

    @Test
    @DisplayName("행정코드 구분·사용 여부 필터와 LIKE 이스케이프 패턴을 저장소에 전달한다")
    void getAdministCodeList_ForwardsFilterAndEscapesWildcards() {
        PageRequest pageable = PageRequest.of(0, 10);
        given(administCodeRepository.searchAdministCodes("%ab!_!%!!!%%", "2", "N", ORDERED_FIRST_PAGE))
                .willReturn(Page.empty());

        administCodeService.getAdministCodeList(" Ab_%!% ", AdministCodeListFilter.of("2", "n"), pageable);

        verify(administCodeRepository).searchAdministCodes("%ab!_!%!!!%%", "2", "N", ORDERED_FIRST_PAGE);
    }

    @Test
    @DisplayName("공백 검색어와 빈 필터는 findAll 경로를 사용한다")
    void getAdministCodeList_BlankKeywordAndEmptyFilterUsesFindAll() {
        PageRequest pageable = PageRequest.of(0, 10);
        given(administCodeRepository.findAll(ORDERED_FIRST_PAGE)).willReturn(Page.empty());

        administCodeService.getAdministCodeList("   ", AdministCodeListFilter.empty(), pageable);

        verify(administCodeRepository).findAll(ORDERED_FIRST_PAGE);
        verify(administCodeRepository, never()).searchAdministCodes(any(), any(), any(), any());
    }

    @Test
    @DisplayName("행정코드 상세 조회 테스트 - 존재하지 않는 경우")
    void getAdministCodeDetail_NotFound() {
        // given
        given(administCodeRepository.findById("NOT_FOUND")).willReturn(Optional.empty());

        nuri.foundation.core.exception.BusinessException error =
                org.junit.jupiter.api.Assertions.assertThrows(
                        nuri.foundation.core.exception.BusinessException.class,
                        () -> administCodeService.getAdministCodeDetail("NOT_FOUND"));

        assertThat(error.getErrorCode())
                .isEqualTo(nuri.business.domain.code.exception.CodeErrorCode.CODE_NOT_FOUND);
        verify(administCodeRepository, never()).lockHierarchy();
    }

    @Test
    @DisplayName("행정코드 등록 성공")
    void createAdministCode_Success() {
        // given
        AdministCodeDto dto = AdministCodeDto.builder()
                .admdstCd("1100000000")
                .admdstZoneNm("서울특별시")
                .admdstSeCd("1")
                .useYn("Y")
                .build();
 
        // when
        String result = administCodeService.createAdministCode(dto, "webmaster");
 
        // then
        assertThat(result).isEqualTo("1100000000");
        var order = inOrder(administCodeRepository);
        order.verify(administCodeRepository).lockHierarchy();
        order.verify(administCodeRepository).existsById("1100000000");
        order.verify(administCodeRepository).insert(any(AdministCode.class));
    }

    @Test
    @DisplayName("[2026-11-25 V2_155] 행정코드 수정 — 버전 누락은 400, 낡은 버전은 409 로 거부하고 명칭을 바꾸지 않는다")
    void updateAdministCode_RejectsMissingOrStaleVersion() {
        AdministCode entity = AdministCode.builder().admdstCd("1100000000").admdstZoneNm("Old Name").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 3);
        given(administCodeRepository.findById("1100000000")).willReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> administCodeService.updateAdministCode("1100000000",
                        AdministCodeDto.builder().admdstZoneNm("New Name").build(), "admin"))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> administCodeService.updateAdministCode("1100000000",
                        AdministCodeDto.builder().admdstZoneNm("New Name").version(2).build(), "admin"))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(entity.getAdmdstZoneNm()).isEqualTo("Old Name");
    }

    @Test
    @DisplayName("행정코드 수정 성공")
    void updateAdministCode_Success() {
        // given
        AdministCode entity = spy(AdministCode.builder()
                .admdstCd("1100000000")
                .admdstZoneNm("Old Name")
                .build());
        given(administCodeRepository.findById("1100000000")).willReturn(Optional.of(versioned(entity)));
 
        AdministCodeDto dto = AdministCodeDto.builder()
                .admdstZoneNm("New Name")
                .admdstSeCd("1")
                .useYn("Y")
                .build();
 
        // when
        updateVersioned("1100000000", dto, "admin");
 
        // then
        verify(entity).update(any(), eq("New Name"), any(), any(), eq("admin"));
        var order = inOrder(administCodeRepository);
        order.verify(administCodeRepository).lockHierarchy();
        order.verify(administCodeRepository).findById("1100000000");
    }

    @Test
    @DisplayName("행정코드 수정 실패 - 존재하지 않는 경우")
    void updateAdministCode_NotFound_ThrowsException() {
        // given
        given(administCodeRepository.findById("NOT_FOUND")).willReturn(Optional.empty());
        AdministCodeDto dto = AdministCodeDto.builder().build();

        // when & then
        // 미존재는 400 이 아니라 404 이고, 상세 조회·삭제와 같은 코드(CODE_NOT_FOUND)다.
        nuri.foundation.core.exception.BusinessException ex = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> updateVersioned("NOT_FOUND", dto, "admin"));
        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.business.domain.code.exception.CodeErrorCode.CODE_NOT_FOUND, ex.getErrorCode());
    }

    @Test
    @DisplayName("행정코드 삭제 성공 — 하위 코드가 없을 때만 지운다")
    void deleteAdministCode_Success() {
        AdministCode entity = AdministCode.builder().admdstCd("1100000000").admdstZoneNm("서울특별시").build();
        given(administCodeRepository.findById("1100000000")).willReturn(Optional.of(versioned(entity)));
        given(administCodeRepository.countByUpAdmdstCd("1100000000")).willReturn(0L);

        administCodeService.deleteAdministCode("1100000000", 0);

        var order = inOrder(administCodeRepository);
        order.verify(administCodeRepository).lockHierarchy();
        order.verify(administCodeRepository).findById("1100000000");
        order.verify(administCodeRepository).countByUpAdmdstCd("1100000000");
        order.verify(administCodeRepository).delete(entity);
    }

    @Test
    @DisplayName("없는 행정코드 삭제는 조용히 성공하지 않는다")
    void deleteAdministCode_NotFound_ThrowsException() {
        given(administCodeRepository.findById("NOT_FOUND")).willReturn(Optional.empty());

        BusinessException error = assertThrows(BusinessException.class,
                () -> administCodeService.deleteAdministCode("NOT_FOUND", 0));

        assertThat(error.getErrorCode()).isEqualTo(CodeErrorCode.CODE_NOT_FOUND);
        verify(administCodeRepository, never()).delete(any());
    }

    @Test
    @DisplayName("하위 행정코드가 남아 있으면 상위 삭제를 거부한다 — 끊긴 상위 참조를 만들지 않는다")
    void deleteAdministCode_WithChildren_Rejected() {
        AdministCode entity = AdministCode.builder().admdstCd("1100000000").admdstZoneNm("서울특별시").build();
        given(administCodeRepository.findById("1100000000")).willReturn(Optional.of(versioned(entity)));
        given(administCodeRepository.countByUpAdmdstCd("1100000000")).willReturn(3L);

        BusinessException error = assertThrows(BusinessException.class,
                () -> administCodeService.deleteAdministCode("1100000000", 0));

        assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE);
        assertThat(error.getMessage()).contains("3");
        verify(administCodeRepository, never()).delete(any());
    }

    @ParameterizedTest
    @ValueSource(strings = {"create", "update", "delete"})
    @DisplayName("행정코드 쓰기는 서비스 계층에서도 일반 사용자를 거부한다")
    void administCodeWriteRequiresAdminAtServiceBoundary(String operation) {
        SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("user", "ESNTL_user", "ROLE_USER"));

        BusinessException error = assertThrows(BusinessException.class, () -> {
            switch (operation) {
                case "create" -> administCodeService.createAdministCode(dto("1100000000", ""), "user");
                case "update" -> updateVersioned("1100000000", dto("1100000000", ""), "user");
                case "delete" -> administCodeService.deleteAdministCode("1100000000", null);
                default -> throw new AssertionError(operation);
            }
        });

        assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED);
        verifyNoInteractions(administCodeRepository);
    }
    /**
     * 상위 행정구역 지정의 무결성. [2026-09-17]
     *
     * <p>{@code tb_admdst_cd} 에는 자기참조 FK 가 없어 DB 가 아무것도 막지 않는다. 삭제 방향은
     * 하위 코드 가드가 닫았지만 쓰기 방향은 통째로 열려 있었다 — 존재하지 않는 상위,
     * 자기 자신, 순환 중 어느 것도 거부되지 않았다.
     *
     * <p>분기마다 부정 테스트를 두는 이유는 이 클래스가 CI 뮤테이션 하드 게이트 범위이기 때문이다.
     */
    @Test
    @DisplayName("상위 행정구역은 실재해야 하고 자기 자신·순환은 거부한다 (빈 값은 최상위로 통과)")
    void rejectsMissingSelfReferencingAndCyclicParents() {
        SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("admin", "ESNTL_admin", "ROLE_ADMIN"));

        // (가) 없는 상위 — 404
        given(administCodeRepository.existsById("1111000000")).willReturn(false);
        given(administCodeRepository.existsById("9999999999")).willReturn(false);
        BusinessException missing = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(dto("1111000000", "9999999999"), "admin"));
        assertThat(missing.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);

        // (나) 자기 자신 — 400. 저장되면 하위 건수 집계가 자기 자신을 세어 삭제까지 막힌다.
        BusinessException self = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(dto("1111000000", "1111000000"), "admin"));
        assertThat(self.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        // (다) 2단 순환 — A→B, B→A. FK 로는 막지 못하는 형태다.
        given(administCodeRepository.existsById("2200000000")).willReturn(true);
        given(administCodeRepository.findById("2200000000")).willReturn(java.util.Optional.of(
                AdministCode.builder().admdstCd("2200000000").upAdmdstCd("1111000000").build()));
        BusinessException cycle = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(dto("1111000000", "2200000000"), "admin"));
        assertThat(cycle.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        // (라) 대조군 — 빈 값은 최상위다. 시·도 등록을 막으면 안 된다(상위 코드는 필수가 아니다).
        administCodeService.createAdministCode(dto("1111000000", ""), "admin");
        verify(administCodeRepository).insert(any());
    }

    @Test
    @DisplayName("이미 등록된 코드로 등록하면 거부한다 — save() 가 merge 라 기존 행이 조용히 덮인다")
    void rejectsDuplicateCodeOnCreate() {
        SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("admin", "ESNTL_admin", "ROLE_ADMIN"));
        given(administCodeRepository.existsById("1100000000")).willReturn(true);

        BusinessException duplicate = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(dto("1100000000", ""), "admin"));

        assertThat(duplicate.getErrorCode())
                .isEqualTo(nuri.business.domain.code.exception.CodeErrorCode.DUPLICATE_CODE);
        verify(administCodeRepository, never()).insert(any());
    }

    @Test
    @DisplayName("최상위는 빈 문자열이 아니라 NULL 로 저장하고, 응답은 종전대로 빈 문자열을 낸다")
    void storesTopLevelParentAsNullButKeepsBlankOnTheWire() {
        // 화면은 최상위를 빈 문자열로 보낸다. 빈 문자열은 NULL 이 아니라서 V2_102 의
        // fk_tb_admdst_cd_up_admdst_cd 가 그것을 거부한다 — 정규화하지 않으면 시·도를 등록할 수 없다.
        administCodeService.createAdministCode(dto("1100000000", ""), "admin");

        org.mockito.ArgumentCaptor<AdministCode> saved =
                org.mockito.ArgumentCaptor.forClass(AdministCode.class);
        verify(administCodeRepository).insert(saved.capture());
        assertThat(saved.getValue().getUpAdmdstCd()).isNull();

        // 반대 방향 — 프런트 목록 파서가 문자열을 요구하므로 응답에서는 null 이 나가면 안 된다.
        given(administCodeRepository.findById("1100000000")).willReturn(Optional.of(versioned(
                AdministCode.builder().admdstCd("1100000000").admdstZoneNm("서울특별시").build())));
        assertThat(administCodeService.getAdministCodeDetail("1100000000").getUpAdmdstCd()).isEmpty();
    }

    @Test
    @DisplayName("수정에서 상위를 비우면 NULL 로 저장한다")
    void clearingParentOnUpdateStoresNull() {
        AdministCode entity = AdministCode.builder()
                .admdstCd("1111000000").admdstZoneNm("종로구").upAdmdstCd("1100000000").build();
        given(administCodeRepository.findById("1111000000")).willReturn(Optional.of(versioned(entity)));

        updateVersioned("1111000000", dto("1111000000", ""), "admin");

        assertThat(entity.getUpAdmdstCd()).isNull();
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource(delimiter = '|', nullValues = "NULL", value = {
            "NULL|시험 구역|행정구역 코드를 입력해 주세요.",
            "'   '|시험 구역|행정구역 코드를 입력해 주세요.",
            "' 1100000000'|시험 구역|행정구역 코드 앞뒤에 공백을 넣을 수 없습니다.",
            "1100000000|NULL|행정구역명을 입력해 주세요.",
            "1100000000|'  '|행정구역명을 입력해 주세요.",
    })
    @DisplayName("등록은 빈 코드·앞뒤 공백 코드·빈 구역명을 400 으로 거부하고 저장하지 않는다")
    void createRejectsBlankOrPaddedCodeAndBlankName(String code, String zoneName, String message) {
        AdministCodeDto dto = dto(code, "");
        dto.setAdmdstZoneNm(zoneName);

        BusinessException error = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(dto, "admin"));

        assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(error.getMessage()).isEqualTo(message);
        verify(administCodeRepository, never()).insert(any());
        // 실제 저장소의 existsById(null) 은 500 이다 — mock 은 false 를 돌려 그 경로를 가리므로 부르지 않았는지 본다.
        verify(administCodeRepository, never()).existsById(org.mockito.ArgumentMatchers.isNull());
    }

    @Test
    @DisplayName("등록의 입력 검사는 중복·상위 판정 뒤에 있다 — 그 판정으로 거부되던 요청은 409·404 를 그대로 받는다")
    void createKeepsDuplicateAndMissingParentVerdictsAheadOfInputChecks() {
        given(administCodeRepository.existsById(" 1100000000")).willReturn(true);
        AdministCodeDto duplicate = dto(" 1100000000", "");
        duplicate.setAdmdstZoneNm(" ");
        BusinessException conflict = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(duplicate, "admin"));
        assertThat(conflict.getErrorCode()).isEqualTo(CodeErrorCode.DUPLICATE_CODE);

        given(administCodeRepository.existsById("1111000000")).willReturn(false);
        given(administCodeRepository.existsById("9999999999")).willReturn(false);
        AdministCodeDto orphan = dto("1111000000", "9999999999");
        orphan.setAdmdstZoneNm(" ");
        BusinessException missing = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(orphan, "admin"));
        assertThat(missing.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);

        // 코드 검사도 상위 판정 뒤다 — 빈 코드라도 상위가 없으면 404 다.
        given(administCodeRepository.existsById("  ")).willReturn(false);
        AdministCodeDto blankCode = dto("  ", "9999999999");
        BusinessException blankMissing = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(blankCode, "admin"));
        assertThat(blankMissing.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);
        verify(administCodeRepository, never()).insert(any());
    }

    @Test
    @DisplayName("수정의 구역명 검사는 상위 판정 뒤에 있다 — 상위가 없으면 빈 구역명이어도 404 를 받는다")
    void updateKeepsMissingParentVerdictAheadOfZoneNameCheck() {
        AdministCode entity = AdministCode.builder().admdstCd("1111000000").admdstZoneNm("종로구").build();
        given(administCodeRepository.findById("1111000000")).willReturn(Optional.of(versioned(entity)));
        given(administCodeRepository.existsById("9999999999")).willReturn(false);
        AdministCodeDto dto = dto("1111000000", "9999999999");
        dto.setAdmdstZoneNm(" ");

        BusinessException error = assertThrows(BusinessException.class,
                () -> updateVersioned("1111000000", dto, "admin"));

        assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);
        assertThat(entity.getAdmdstZoneNm()).isEqualTo("종로구");
    }

    @Test
    @DisplayName("수정은 빈 구역명을 400 으로 거부하고 기존 이름을 바꾸지 않는다")
    void updateRejectsBlankName() {
        AdministCode entity = AdministCode.builder().admdstCd("1100000000").admdstZoneNm("서울특별시").build();
        given(administCodeRepository.findById("1100000000")).willReturn(Optional.of(versioned(entity)));
        AdministCodeDto dto = dto("1100000000", "");
        dto.setAdmdstZoneNm(" ");

        BusinessException error = assertThrows(BusinessException.class,
                () -> updateVersioned("1100000000", dto, "admin"));

        assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(error.getMessage()).isEqualTo("행정구역명을 입력해 주세요.");
        assertThat(entity.getAdmdstZoneNm()).isEqualTo("서울특별시");
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource(delimiter = '|', nullValues = "NULL", value = {
            "3|Y|행정구역 구분 코드는 법정동(1) 또는 행정동(2)이어야 합니다.",
            "''|Y|행정구역 구분 코드는 법정동(1) 또는 행정동(2)이어야 합니다.",
            "NULL|Y|행정구역 구분 코드는 법정동(1) 또는 행정동(2)이어야 합니다.",
            "1|X|사용 여부는 Y 또는 N이어야 합니다.",
            "1|''|사용 여부는 Y 또는 N이어야 합니다.",
            "1|NULL|사용 여부는 Y 또는 N이어야 합니다.",
    })
    @DisplayName("등록·수정은 허용되지 않은 구분 코드·사용 여부를 400 으로 거부한다")
    void rejectsInvalidSectionCodeAndUseYn(String sectionCode, String useYn, String message) {
        AdministCodeDto createDto = AdministCodeDto.builder()
                .admdstCd("1100000000").admdstZoneNm("서울특별시").admdstSeCd(sectionCode).useYn(useYn).build();
        BusinessException createError = assertThrows(BusinessException.class,
                () -> administCodeService.createAdministCode(createDto, "admin"));
        assertThat(createError.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(createError.getMessage()).isEqualTo(message);
        verify(administCodeRepository, never()).insert(any());

        AdministCode entity = AdministCode.builder().admdstCd("1100000000").admdstZoneNm("서울특별시").useYn("Y").build();
        given(administCodeRepository.findById("1100000000")).willReturn(Optional.of(versioned(entity)));
        AdministCodeDto updateDto = AdministCodeDto.builder()
                .admdstZoneNm("서울특별시").admdstSeCd(sectionCode).useYn(useYn).build();
        BusinessException updateError = assertThrows(BusinessException.class,
                () -> updateVersioned("1100000000", updateDto, "admin"));
        assertThat(updateError.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(updateError.getMessage()).isEqualTo(message);
    }

    private static AdministCodeDto dto(String code, String parent) {
        AdministCodeDto dto = new AdministCodeDto();
        dto.setAdmdstCd(code);
        dto.setUpAdmdstCd(parent);
        dto.setAdmdstSeCd("1");
        dto.setAdmdstZoneNm("시험 구역");
        dto.setUseYn("Y");
        return dto;
    }

    /** [V2_155] 버전을 싣지 않은 수정 요청에 저장된 행과 같은 버전(0)을 싣는다 — 버전 대조는 전용 시험이 본다. */
    private void updateVersioned(String code, nuri.business.service.code.dto.AdministCodeDto dto, String userId) {
        if (dto.getVersion() == null) dto.setVersion(0);
        administCodeService.updateAdministCode(code, dto, userId);
    }

    /** [V2_155] 저장된 행처럼 버전(0)을 가진 엔티티. mock 은 선언 직후에 getVersion() 을 따로 스텁한다(다른 스텁 안에서 스텁하지 않는다). */
    private static <T> T versioned(T entity) {
        if (!org.mockito.Mockito.mockingDetails(entity).isMock() || org.mockito.Mockito.mockingDetails(entity).isSpy()) {
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        }
        return entity;
    }

    @Test
    void deleteAdministCode_rejectsStaleOrMissingVersion() {
        AdministCode entity = AdministCode.builder().admdstCd("1100000000").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 2);
        given(administCodeRepository.findById("1100000000")).willReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> administCodeService.deleteAdministCode("1100000000", 1))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> administCodeService.deleteAdministCode("1100000000", null))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verify(administCodeRepository, org.mockito.Mockito.never()).delete(any(AdministCode.class));
        verify(administCodeRepository, never()).countByUpAdmdstCd("1100000000");
    }
}
