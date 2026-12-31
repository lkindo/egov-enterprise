package nuri.business.service.code;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.code.*;
import nuri.business.domain.code.exception.CodeErrorCode;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.service.code.dto.*;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("CommonCodeService 단위 테스트")
class CommonCodeServiceTest {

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
    private CommonCodeRepository commonCodeRepository;

    @Mock
    private CommonCodeCategoryRepository commonCodeCategoryRepository;

    @Mock
    private CommonCodeGroupRepository commonCodeGroupRepository;

    // [2026-09-27 DIP B5 F11] 변경 이력 저장소. 생성자 required() 가드가 있어 목이 없으면 @InjectMocks 가 null 을 넣어 즉사한다.
    @Mock
    private CommonCodeChangeRepository changeRepository;

    // 실제 MapStruct 생성 구현체를 @InjectMocks 생성자에 공급(from() 대체 매퍼 검증).
    @Spy
    private CommonCodeMapper commonCodeMapper = new CommonCodeMapperImpl();

    // [2026-10-20] 사용처 — 기능 기여 하나로 조립한 실제 카탈로그(GRP1 만 읽는다).
    @Spy
    private CommonCodeUsageCatalog usageCatalog = new CommonCodeUsageCatalog(List.of(
            () -> List.of(new nuri.foundation.core.code.CommonCodeUsageContributor.Usage("GRP1", "결재 업무 구분 선택지"))));

    @InjectMocks
    private CommonCodeService commonCodeService;

    private void groupInUse(String groupUse, String categoryUse) {
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(CommonCodeGroup.builder()
                .cdId("GRP1").cdIdNm("업무 구분").clsfCd("CL1").useYn(groupUse).build()));
        lenient().when(commonCodeCategoryRepository.findById("CL1"))
                .thenReturn(Optional.of(CommonCodeCategory.builder().clsfCd("CL1").clsfCdNm("분류").useYn(categoryUse).build()));
    }

    private void resetRepositories() {
        org.mockito.Mockito.reset(commonCodeGroupRepository);
        org.mockito.Mockito.reset(commonCodeCategoryRepository);
        org.mockito.Mockito.reset(commonCodeRepository);
    }

    private static CommonCode detail(String dtlCd) {
        return CommonCode.builder().cdId("GRP1").dtlCd(dtlCd).dtlCdNm("코드 " + dtlCd).useYn("Y").build();
    }

    @Test
    @DisplayName("그룹별 코드 목록 — 그룹과 분류가 사용일 때 사용 상세 코드를 상세 코드 순으로 준다")
    void getCodesByGroupTest() {
        groupInUse("Y", "Y");
        given(commonCodeRepository.findByCdIdAndUseYn("GRP1", "Y"))
                .willReturn(List.of(detail("CODE3"), detail("CODE1"), detail("CODE2")));

        List<CommonCodeDto> result = commonCodeService.getCodesByGroup("GRP1");

        assertEquals(List.of("CODE1", "CODE2", "CODE3"), result.stream().map(CommonCodeDto::dtlCd).toList());
    }

    @Test
    @DisplayName("[2026-11-14] 그룹이나 그 분류를 사용 안 함으로 바꾸면 소비 경로도 그 상세 코드를 주지 않는다 — 관리 화면에서 사라진 코드를 업무가 계속 쓰지 않게")
    void disabledGroupOrCategoryYieldsNoCodes() {
        for (String[] uses : new String[][] { { "N", "Y" }, { "Y", "N" } }) {
            resetRepositories();
            groupInUse(uses[0], uses[1]);
            lenient().when(commonCodeRepository.findByCdIdAndUseYn("GRP1", "Y")).thenReturn(List.of(detail("CODE1")));

            assertEquals(List.of(), commonCodeService.getCodesByGroup("GRP1"), String.join("/", uses));
        }
        // 없는 그룹, 분류가 없는 그룹도 같다.
        resetRepositories();
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.empty());
        assertEquals(List.of(), commonCodeService.getCodesByGroup("GRP1"));
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(CommonCodeGroup.builder()
                .cdId("GRP1").cdIdNm("업무 구분").useYn("Y").build()));
        assertEquals(List.of(), commonCodeService.getCodesByGroup("GRP1"));
        verify(commonCodeRepository, never()).findByCdIdAndUseYn(anyString(), anyString());
    }

    @Test
    @DisplayName("공통분류코드 목록 조회 테스트")
    void selectCmmnClCodeListTest() {
        BaseSearchDto searchVO = new BaseSearchDto();
        Page<CommonCodeCategory> page = new PageImpl<>(List.of(
                CommonCodeCategory.builder().clsfCd("CL1").clsfCdNm("분류1").build()
        ));

        given(commonCodeCategoryRepository.searchCommonCodeCategories(any(), any(), any(Pageable.class)))
                .willReturn(page);

        List<CmmnClCodeDto> result = commonCodeService.selectCmmnClCodeList(searchVO).getContent();

        assertEquals(1, result.size());
        assertEquals("CL1", result.get(0).getClsfCd());
    }

    @Test
    @DisplayName("공통분류코드 등록 테스트")
    void insertCmmnClCodeTest() {
        CmmnClCodeDto dto = CmmnClCodeDto.builder().clsfCd("CL1").clsfCdNm("분류1").build();
        given(commonCodeCategoryRepository.existsById("CL1")).willReturn(false);

        commonCodeService.insertCmmnClCode(dto);

        verify(commonCodeCategoryRepository).insert(any());
    }

    @Test
    @DisplayName("공통코드 쓰기는 서비스 계층에서도 일반 사용자를 거부한다")
    void commonCodeWriteRequiresAdminAtServiceBoundary() {
        SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("user", "ESNTL_user", "ROLE_USER"));
        CmmnClCodeDto dto = CmmnClCodeDto.builder().clsfCd("CL1").clsfCdNm("분류1").build();

        BusinessException error = assertThrows(BusinessException.class,
                () -> commonCodeService.insertCmmnClCode(dto));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED, error.getErrorCode());
        verifyNoInteractions(commonCodeCategoryRepository);
    }

    @Test
    @DisplayName("공통코드(그룹) 목록 조회 테스트")
    void selectCmmnCodeListTest() {
        BaseSearchDto searchVO = new BaseSearchDto();
        CommonCodeGroupProjection projection = mock(CommonCodeGroupProjection.class);
        given(projection.getCdId()).willReturn("GRP1");
        
        Page<CommonCodeGroupProjection> page = new PageImpl<>(List.of(projection));
        given(commonCodeGroupRepository.searchCommonCodeGroups(any(), any(), any(Pageable.class)))
                .willReturn(page);

        List<CmmnCodeDto> result = commonCodeService.selectCmmnCodeList(searchVO).getContent();

        assertEquals(1, result.size());
        assertEquals("GRP1", result.get(0).getCdId());
    }

    @Test
    @DisplayName("공통상세코드 목록 조회 테스트")
    void selectCmmnDetailCodeListTest() {
        BaseSearchDto searchVO = new BaseSearchDto();
        CommonCodeDetailProjection projection = mock(CommonCodeDetailProjection.class);
        given(projection.getDtlCd()).willReturn("DTL1");
        
        Page<CommonCodeDetailProjection> page = new PageImpl<>(List.of(projection));
        given(commonCodeRepository.searchCommonCodeDetails(any(), any(), any(Pageable.class)))
                .willReturn(page);

        List<CmmnDetailCodeDto> result = commonCodeService.selectCmmnDetailCodeList(searchVO).getContent();
        assertNotNull(result);
    }

    @Test
    @DisplayName("공통분류코드 전체 건수 조회")
    void selectCmmnClCodeListTotCntTest() {
        BaseSearchDto searchVO = new BaseSearchDto();
        Page<CommonCodeCategory> page = new PageImpl<>(List.of(), PageRequest.of(0, 1), 10);
        given(commonCodeCategoryRepository.searchCommonCodeCategories(any(), any(), any(Pageable.class)))
                .willReturn(page);

        long count = commonCodeService.selectCmmnClCodeList(searchVO).getTotalElements();
        assertEquals(10, count);
    }

    @Test
    @DisplayName("공통분류코드 상세 조회")
    void selectCmmnClCodeDetailTest() {
        CmmnClCodeDto dto = CmmnClCodeDto.builder().clsfCd("CL1").build();
        CommonCodeCategory entity = CommonCodeCategory.builder().clsfCd("CL1").build();
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(entity));

        CmmnClCodeDto result = commonCodeService.selectCmmnClCodeDetail(dto);
        assertNotNull(result);
        assertEquals("CL1", result.getClsfCd());
    }

    @Test
    @DisplayName("공통분류코드 상세 조회 - 미존재는 404 도메인 오류")
    void selectCmmnClCodeDetailNotFound() {
        CmmnClCodeDto dto = CmmnClCodeDto.builder().clsfCd("MISSING").build();
        given(commonCodeCategoryRepository.findById("MISSING")).willReturn(Optional.empty());

        BusinessException error = assertThrows(BusinessException.class,
                () -> commonCodeService.selectCmmnClCodeDetail(dto));

        assertEquals(CodeErrorCode.CODE_NOT_FOUND, error.getErrorCode());
    }

    // ── [2026-09-27 DIP B5 F11] 변경 이력 ─────────────────────────────────────────────

    private CommonCodeChange savedChange() {
        ArgumentCaptor<CommonCodeChange> captor = ArgumentCaptor.forClass(CommonCodeChange.class);
        verify(changeRepository).save(captor.capture());
        return captor.getValue();
    }

    @Test
    @DisplayName("[DIP B5 F11] 분류 수정은 바뀐 항목과 전후 값을 변경자와 함께 남기고, 바뀐 값이 없으면 남기지 않는다")
    void classificationUpdateRecordsChangedItemsOnly() {
        CommonCodeCategory entity = CommonCodeCategory.builder().clsfCd("CL1").clsfCdNm("업무").clsfCdExpln("설명").useYn("Y").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(entity));

        commonCodeService.updateCmmnClCode(CmmnClCodeDto.builder().clsfCd("CL1").clsfCdNm("업무 분류").clsfCdExpln("설명").useYn("Y").version(0).build());

        CommonCodeChange change = savedChange();
        assertEquals("CLSF", change.getChgTrgtTypeCd());
        assertEquals("UPDATE", change.getChgTypeCd());
        assertEquals("CL1", change.getClsfCd());
        assertEquals("명칭", change.getChgArtclNm());
        assertTrue(change.getChgBfrCn().contains("명칭: 업무 /"));
        assertTrue(change.getChgAftrCn().contains("명칭: 업무 분류"));
        assertEquals("admin", change.getFrstRgtrId());
        assertEquals("ESNTL_admin", change.getChgUserIdntfr());

        org.mockito.Mockito.clearInvocations(changeRepository);
        commonCodeService.updateCmmnClCode(CmmnClCodeDto.builder().clsfCd("CL1").clsfCdNm("업무 분류").clsfCdExpln("설명").useYn("Y").version(0).build());
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("[DIP B5 F11] 그룹 삭제(사용 안 함)는 한 번만 남는다 — 이미 쓰지 않는 그룹을 다시 지우면 남기지 않는다")
    void groupDeleteRecordsOnlyWhenUseChanges() {
        CommonCodeGroup group = CommonCodeGroup.builder().cdId("GRP1").cdIdNm("그룹").clsfCd("CL1").useYn("Y").build();
        org.springframework.test.util.ReflectionTestUtils.setField(group, "version", 0);
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(group));

        commonCodeService.deleteCmmnCode(CmmnCodeDto.builder().cdId("GRP1").version(0).build());
        CommonCodeChange change = savedChange();
        assertEquals("CODE", change.getChgTrgtTypeCd());
        assertEquals("REMOVE", change.getChgTypeCd());
        assertEquals("GRP1", change.getCdId());
        assertEquals("사용: Y", change.getChgBfrCn());
        assertEquals("사용: N", change.getChgAftrCn());

        org.mockito.Mockito.clearInvocations(changeRepository);
        commonCodeService.deleteCmmnCode(CmmnCodeDto.builder().cdId("GRP1").version(0).build());
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("[DIP B5 F11] 상세 코드 등록은 그룹·상세 코드와 등록 값을 남긴다")
    void detailInsertRecordsAdd() {
        given(commonCodeRepository.existsById(any())).willReturn(false);
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(
                CommonCodeGroup.builder().cdId("GRP1").cdIdNm("그룹").clsfCd("CL1").useYn("Y").build()));

        commonCodeService.insertCmmnDetailCode(CmmnDetailCodeDto.builder()
                .cdId("GRP1").dtlCd("D01").dtlCdNm("상세").useYn("Y").build());

        CommonCodeChange change = savedChange();
        assertEquals("DTL", change.getChgTrgtTypeCd());
        assertEquals("ADD", change.getChgTypeCd());
        assertEquals("GRP1", change.getCdId());
        assertEquals("D01", change.getDtlCd());
        assertNull(change.getChgBfrCn());
        assertTrue(change.getChgAftrCn().contains("명칭: 상세"));
    }

    @Test
    @DisplayName("[DIP B5 F11] 그룹의 소속 분류 이동은 전후 분류를 남기고, 같은 분류로 두면 남기지 않는다")
    void hierarchyMoveRecordsClassificationChange() {
        CommonCodeGroup group = CommonCodeGroup.builder().cdId("GRP1").cdIdNm("그룹").clsfCd("CL1").useYn("Y").build();
        org.springframework.test.util.ReflectionTestUtils.setField(group, "version", 0);
        stubHierarchyLookups(List.of("CL2"), group);

        commonCodeService.updateCmmnCodeHierarchy(List.of(CmmnCodeHierarchyDto.builder().cdId("GRP1").clsfCd("CL2").version(0).build()));
        CommonCodeChange change = savedChange();
        assertEquals("소속 분류", change.getChgArtclNm());
        assertEquals("분류: CL1", change.getChgBfrCn());
        assertEquals("분류: CL2", change.getChgAftrCn());

        org.mockito.Mockito.clearInvocations(changeRepository);
        commonCodeService.updateCmmnCodeHierarchy(List.of(CmmnCodeHierarchyDto.builder().cdId("GRP1").clsfCd("CL2").version(0).build()));
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("공통분류코드 수정")
    void updateCmmnClCodeTest() {
        CmmnClCodeDto dto = CmmnClCodeDto.builder().clsfCd("CL1").clsfCdNm("Update").version(0).build();
        CommonCodeCategory entity = mock(CommonCodeCategory.class);
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(entity));

        commonCodeService.updateCmmnClCode(dto);
        verify(entity).update(eq("Update"), any(), any());
    }

    @Test
    @DisplayName("공통분류코드 삭제")
    void deleteCmmnClCodeTest() {
        CmmnClCodeDto dto = CmmnClCodeDto.builder().clsfCd("CL1").version(0).build();
        CommonCodeCategory entity = mock(CommonCodeCategory.class);
        given(entity.getVersion()).willReturn(0);
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(entity));

        commonCodeService.deleteCmmnClCode(dto);
        verify(entity).delete();
    }

    @Test
    @DisplayName("공통코드 3계층 삭제 — 버전 누락은 400, 낡은 버전은 409 로 거부한다")
    void deleteRejectsMissingOrStaleVersion() {
        CommonCodeCategory category = mock(CommonCodeCategory.class);
        CommonCodeGroup group = mock(CommonCodeGroup.class);
        CommonCode detail = mock(CommonCode.class);
        given(category.getVersion()).willReturn(3);
        given(group.getVersion()).willReturn(3);
        given(detail.getVersion()).willReturn(3);
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(category));
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(group));
        given(commonCodeRepository.findById(new CommonCodeId("GRP1", "CD1"))).willReturn(Optional.of(detail));

        for (org.junit.jupiter.api.function.Executable call : List.<org.junit.jupiter.api.function.Executable>of(
                () -> commonCodeService.deleteCmmnClCode(CmmnClCodeDto.builder().clsfCd("CL1").build()),
                () -> commonCodeService.deleteCmmnCode(CmmnCodeDto.builder().cdId("GRP1").build()),
                () -> commonCodeService.deleteCmmnDetailCode(CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").build()))) {
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE,
                    assertThrows(BusinessException.class, call).getErrorCode());
        }
        for (org.junit.jupiter.api.function.Executable call : List.<org.junit.jupiter.api.function.Executable>of(
                () -> commonCodeService.deleteCmmnClCode(CmmnClCodeDto.builder().clsfCd("CL1").version(2).build()),
                () -> commonCodeService.deleteCmmnCode(CmmnCodeDto.builder().cdId("GRP1").version(2).build()),
                () -> commonCodeService.deleteCmmnDetailCode(CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").version(2).build()))) {
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION,
                    assertThrows(BusinessException.class, call).getErrorCode());
        }
        verify(category, never()).delete();
        verify(group, never()).delete();
        verify(detail, never()).delete();
    }

    @Test
    @DisplayName("공통코드 등록 - 중복 예외")
    void insertCmmnCodeDuplicateTest() {
        CmmnCodeDto dto = CmmnCodeDto.builder().cdId("GRP1").build();
        given(commonCodeGroupRepository.existsById("GRP1")).willReturn(true);

        assertThrows(BusinessException.class, () -> commonCodeService.insertCmmnCode(dto));
    }

    @Test
    void insertCmmnCodeUsesCreationOnlyWrite() {
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(
                CommonCodeCategory.builder().clsfCd("CL1").clsfCdNm("분류").useYn("Y").build()));
        commonCodeService.insertCmmnCode(CmmnCodeDto.builder()
                .cdId("GRP1").cdIdNm("그룹").clsfCd("CL1").useYn("Y").build());

        verify(commonCodeGroupRepository).insert(any(CommonCodeGroup.class));
        verify(commonCodeGroupRepository, never()).save(any());
        assertEquals("ADD", savedChange().getChgTypeCd());
    }

    @Test
    @DisplayName("[2026-11-24] 공통코드 그룹 등록 - 없는 분류에는 등록하지 않고 404(계층 저장과 같은 판정)")
    void insertCmmnCodeRejectsGhostClassification() {
        given(commonCodeCategoryRepository.findById("GHOST")).willReturn(Optional.empty());

        BusinessException missing = assertThrows(BusinessException.class, () -> commonCodeService.insertCmmnCode(
                CmmnCodeDto.builder().cdId("GRP1").cdIdNm("그룹").clsfCd("GHOST").useYn("Y").build()));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, missing.getErrorCode());
        verify(commonCodeGroupRepository, never()).insert(any(CommonCodeGroup.class));
    }

    @Test
    @DisplayName("공통코드 그룹 등록 - 사용 중이 아닌 분류에는 등록하지 않고 400")
    void insertCmmnCodeRejectsInactiveClassification() {
        given(commonCodeCategoryRepository.findById("OLD")).willReturn(Optional.of(
                CommonCodeCategory.builder().clsfCd("OLD").clsfCdNm("미사용 분류").useYn("N").build()));

        BusinessException inactive = assertThrows(BusinessException.class, () -> commonCodeService.insertCmmnCode(
                CmmnCodeDto.builder().cdId("GRP1").cdIdNm("그룹").clsfCd("OLD").useYn("Y").build()));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, inactive.getErrorCode());
        verify(commonCodeGroupRepository, never()).insert(any(CommonCodeGroup.class));
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("공통코드 상세 조회")
    void selectCmmnCodeDetailTest() {
        CmmnCodeDto dto = CmmnCodeDto.builder().cdId("GRP1").build();
        CommonCodeGroup entity = CommonCodeGroup.builder().cdId("GRP1").cdIdNm("Name").clsfCd("CL1").build();
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(entity));
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.empty());

        CmmnCodeDto result = commonCodeService.selectCmmnCodeDetail(dto);
        assertNotNull(result);
        assertEquals("GRP1", result.getCdId());
    }

    @Test
    @DisplayName("공통코드 상세 조회 - 미존재는 404 도메인 오류")
    void selectCmmnCodeDetailNotFound() {
        CmmnCodeDto dto = CmmnCodeDto.builder().cdId("MISSING").build();
        given(commonCodeGroupRepository.findById("MISSING")).willReturn(Optional.empty());

        BusinessException error = assertThrows(BusinessException.class,
                () -> commonCodeService.selectCmmnCodeDetail(dto));

        assertEquals(CodeErrorCode.CODE_NOT_FOUND, error.getErrorCode());
    }

    @Test
    @DisplayName("공통코드 수정")
    void updateCmmnCodeTest() {
        CmmnCodeDto dto = CmmnCodeDto.builder().cdId("GRP1").cdIdNm("Update").version(0).build();
        CommonCodeGroup entity = mock(CommonCodeGroup.class);
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(entity));

        commonCodeService.updateCmmnCode(dto);
        verify(entity).update(eq("Update"), any(), any());
    }

    @Test
    @DisplayName("공통코드 삭제")
    void deleteCmmnCodeTest() {
        CmmnCodeDto dto = CmmnCodeDto.builder().cdId("GRP1").version(0).build();
        CommonCodeGroup entity = mock(CommonCodeGroup.class);
        given(entity.getVersion()).willReturn(0);
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(entity));

        commonCodeService.deleteCmmnCode(dto);
        verify(entity).delete();
    }

    @Test
    @DisplayName("공통상세코드 전체 건수 조회")
    void selectCmmnDetailCodeListTotCntTest() {
        BaseSearchDto searchVO = new BaseSearchDto();
        Page<nuri.business.domain.code.CommonCodeDetailProjection> page = new PageImpl<>(List.of(), PageRequest.of(0, 1), 20);
        given(commonCodeRepository.searchCommonCodeDetails(any(), any(), any(Pageable.class))).willReturn(page);

        long count = commonCodeService.selectCmmnDetailCodeList(searchVO).getTotalElements();
        assertEquals(20, count);
    }

    @Test
    @DisplayName("공통상세코드 상세 조회")
    void selectCmmnDetailCodeDetailTest() {
        CmmnDetailCodeDto dto = CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").build();
        CommonCode entity = CommonCode.builder().cdId("GRP1").dtlCd("CD1").dtlCdNm("Name").build();
        CommonCodeId id = new CommonCodeId("GRP1", "CD1");
        given(commonCodeRepository.findById(id)).willReturn(Optional.of(entity));

        CmmnDetailCodeDto result = commonCodeService.selectCmmnDetailCodeDetail(dto);
        assertNotNull(result);
        assertEquals("CD1", result.getDtlCd());
    }

    @Test
    @DisplayName("공통상세코드 상세 조회 - 미존재는 404 도메인 오류")
    void selectCmmnDetailCodeDetailNotFound() {
        CmmnDetailCodeDto dto = CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("MISSING").build();
        given(commonCodeRepository.findById(new CommonCodeId("GRP1", "MISSING")))
                .willReturn(Optional.empty());

        BusinessException error = assertThrows(BusinessException.class,
                () -> commonCodeService.selectCmmnDetailCodeDetail(dto));

        assertEquals(CodeErrorCode.CODE_NOT_FOUND, error.getErrorCode());
    }

    @Test
    @DisplayName("공통상세코드 등록 - 성공")
    void insertCmmnDetailCodeSuccessTest() {
        CmmnDetailCodeDto dto = CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").dtlCdNm("Code 1").build();
        CommonCodeId id = new CommonCodeId("GRP1", "CD1");
        given(commonCodeRepository.existsById(id)).willReturn(false);
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(
                CommonCodeGroup.builder().cdId("GRP1").cdIdNm("그룹").clsfCd("CL1").useYn("Y").build()));

        commonCodeService.insertCmmnDetailCode(dto);
        verify(commonCodeRepository).insert(any(CommonCode.class));
    }

    @Test
    @DisplayName("공통상세코드 등록 - 없는 그룹에는 등록하지 않고 404(그룹 등록이 분류를 확인하는 것과 같은 판정)")
    void insertCmmnDetailCodeRejectsGhostGroup() {
        given(commonCodeRepository.existsById(new CommonCodeId("GHOST", "CD1"))).willReturn(false);
        given(commonCodeGroupRepository.findById("GHOST")).willReturn(Optional.empty());

        BusinessException missing = assertThrows(BusinessException.class, () -> commonCodeService.insertCmmnDetailCode(
                CmmnDetailCodeDto.builder().cdId("GHOST").dtlCd("CD1").dtlCdNm("상세").useYn("Y").build()));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, missing.getErrorCode());
        verify(commonCodeRepository, never()).insert(any(CommonCode.class));
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("공통상세코드 등록 - 사용 중이 아닌 그룹에는 등록하지 않고 400")
    void insertCmmnDetailCodeRejectsInactiveGroup() {
        given(commonCodeRepository.existsById(new CommonCodeId("OLD", "CD1"))).willReturn(false);
        given(commonCodeGroupRepository.findById("OLD")).willReturn(Optional.of(
                CommonCodeGroup.builder().cdId("OLD").cdIdNm("미사용 그룹").clsfCd("CL1").useYn("N").build()));

        BusinessException inactive = assertThrows(BusinessException.class, () -> commonCodeService.insertCmmnDetailCode(
                CmmnDetailCodeDto.builder().cdId("OLD").dtlCd("CD1").dtlCdNm("상세").useYn("Y").build()));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, inactive.getErrorCode());
        verify(commonCodeRepository, never()).insert(any(CommonCode.class));
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("등록은 빈 문자열·공백만인 식별자와 이름을 받지 않는다(400) — 아무것도 저장하지 않는다")
    void insertRejectsBlankIdentifiersAndNames() {
        given(commonCodeCategoryRepository.existsById("CL1")).willReturn(false);
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(
                CommonCodeCategory.builder().clsfCd("CL1").clsfCdNm("분류").useYn("Y").build()));
        given(commonCodeGroupRepository.existsById("GRP1")).willReturn(false);
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(
                CommonCodeGroup.builder().cdId("GRP1").cdIdNm("그룹").clsfCd("CL1").useYn("Y").build()));

        // 식별자
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.insertCmmnClCode(
                CmmnClCodeDto.builder().clsfCd(" ").clsfCdNm("분류").build()));
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.insertCmmnCode(
                CmmnCodeDto.builder().cdId("").cdIdNm("그룹").clsfCd("CL1").build()));
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.insertCmmnDetailCode(
                CmmnDetailCodeDto.builder().cdId(" ").dtlCd("CD1").dtlCdNm("상세").build()));
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.insertCmmnDetailCode(
                CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("").dtlCdNm("상세").build()));
        // 이름 — 중복·상위 존재 판정을 지난 뒤에 걸린다.
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.insertCmmnClCode(
                CmmnClCodeDto.builder().clsfCd("CL1").clsfCdNm("").build()));
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.insertCmmnCode(
                CmmnCodeDto.builder().cdId("GRP1").cdIdNm("  ").clsfCd("CL1").build()));
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.insertCmmnDetailCode(
                CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").dtlCdNm(" ").build()));

        verify(commonCodeCategoryRepository, never()).insert(any());
        verify(commonCodeGroupRepository, never()).insert(any());
        verify(commonCodeRepository, never()).insert(any());
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("수정은 빈 문자열·공백만인 이름을 받지 않는다(400) — 저장된 이름을 지우지 않는다")
    void updateRejectsBlankNames() {
        CommonCodeCategory category = mock(CommonCodeCategory.class);
        CommonCodeGroup group = mock(CommonCodeGroup.class);
        CommonCode detailCode = mock(CommonCode.class);
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(category));
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(group));
        given(commonCodeRepository.findById(new CommonCodeId("GRP1", "CD1"))).willReturn(Optional.of(detailCode));

        assertThrows(IllegalArgumentException.class, () -> commonCodeService.updateCmmnClCode(
                CmmnClCodeDto.builder().clsfCd("CL1").clsfCdNm(" ").version(0).build()));
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.updateCmmnCode(
                CmmnCodeDto.builder().cdId("GRP1").cdIdNm("").version(0).build()));
        assertThrows(IllegalArgumentException.class, () -> commonCodeService.updateCmmnDetailCode(
                CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").dtlCdNm("  ").version(0).build()));

        verify(category, never()).update(any(), any(), any());
        verify(group, never()).update(any(), any(), any());
        verify(detailCode, never()).update(any(), any(), any());
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("공통상세코드 수정")
    void updateCmmnDetailCodeTest() {
        CmmnDetailCodeDto dto = CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").dtlCdNm("Update").version(0).build();
        CommonCode entity = mock(CommonCode.class);
        CommonCodeId id = new CommonCodeId("GRP1", "CD1");
        given(commonCodeRepository.findById(id)).willReturn(Optional.of(entity));

        commonCodeService.updateCmmnDetailCode(dto);
        verify(entity).update(eq("Update"), any(), any());
    }

    @Test
    @DisplayName("공통상세코드 삭제")
    void deleteCmmnDetailCodeTest() {
        CmmnDetailCodeDto dto = CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").version(0).build();
        CommonCode entity = mock(CommonCode.class);
        given(entity.getVersion()).willReturn(0);
        CommonCodeId id = new CommonCodeId("GRP1", "CD1");
        given(commonCodeRepository.findById(id)).willReturn(Optional.of(entity));

        commonCodeService.deleteCmmnDetailCode(dto);
        verify(entity).delete();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // [2026-08-09 뮤테이션 보강] 아래는 PIT 이 살려 보낸 뮤턴트를 정확히 겨냥한다.
    //   측정값: nuri.business.{service.code,domain.log,service.deptjob} 스코어 61%(113/186).
    //   CommonCodeService 단독으로 미제거 24개 — 그중 페이징 9개와 계층검증 8개가 여기 대상이다.
    //
    //   ⚠ 왜 기존 테스트가 못 잡았나: 종전 목록 테스트는 "결과 1건이 돌아온다" 만 봤다.
    //   그러면 pageIndex 계산을 `-1` 에서 `+1` 로 바꿔도, `> 0` 을 `>= 0` 으로 바꿔도
    //   목(mock)이 같은 Page 를 돌려주므로 **테스트가 통과한다.**
    //   경계를 검증하려면 서비스가 만든 Pageable 을 붙잡아 그 값을 확인해야 한다.
    // ─────────────────────────────────────────────────────────────────────────

    /** 서비스가 저장소에 넘긴 Pageable 을 캡처한다 — 페이징 계산의 유일한 관측 지점이다. */
    private Pageable captureCategoryPageable(BaseSearchDto searchVO) {
        given(commonCodeCategoryRepository.searchCommonCodeCategories(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));
        commonCodeService.selectCmmnClCodeList(searchVO);
        ArgumentCaptor<Pageable> captor = ArgumentCaptor.forClass(Pageable.class);
        verify(commonCodeCategoryRepository).searchCommonCodeCategories(any(), any(), captor.capture());
        return captor.getValue();
    }

    @Test
    @DisplayName("페이징: pageIndex 는 1-based → 0-based 로 변환된다 (3페이지 → offset 2)")
    void pagingConvertsOneBasedIndexToZeroBased() {
        BaseSearchDto searchVO = new BaseSearchDto();
        searchVO.setPageIndex(3);
        searchVO.setPageUnit(10);

        Pageable pageable = captureCategoryPageable(searchVO);

        // `-1` 을 `+1` 로 바꾼 뮤턴트는 4 가 되어 여기서 죽는다.
        assertEquals(2, pageable.getPageNumber(), "1-based 3페이지는 0-based 2여야 한다");
    }

    @Test
    @DisplayName("페이징: pageIndex 0·음수는 0으로 눌린다 (Math.max 경계)")
    void pagingClampsNonPositiveIndexToZero() {
        BaseSearchDto first = new BaseSearchDto();
        first.setPageIndex(1);
        assertEquals(0, captureCategoryPageable(first).getPageNumber(), "1페이지는 offset 0");

        // Math.max(0, ...) 가 없으면 PageRequest.of 가 IllegalArgumentException 을 던진다.
        // 즉 이 단언은 클램프가 실제로 동작함을 증명한다.
        reset(commonCodeCategoryRepository);
        BaseSearchDto zero = new BaseSearchDto();
        zero.setPageIndex(0);
        assertEquals(0, captureCategoryPageable(zero).getPageNumber(), "0페이지도 offset 0 으로 눌려야 한다");
    }

    @Test
    @DisplayName("페이징: pageUnit 이 0 이하면 기본값 10 으로 대체된다 (조건 경계)")
    void pagingFallsBackToDefaultUnitWhenNonPositive() {
        BaseSearchDto zero = new BaseSearchDto();
        zero.setPageUnit(0);
        // `> 0` 을 `>= 0` 으로 바꾼 뮤턴트는 0 을 그대로 써 PageRequest 가 터진다 → 죽는다.
        assertEquals(10, captureCategoryPageable(zero).getPageSize(), "pageUnit 0 이면 기본 10");

        reset(commonCodeCategoryRepository);
        BaseSearchDto positive = new BaseSearchDto();
        positive.setPageUnit(25);
        // 조건을 뒤집은 뮤턴트는 25 를 무시하고 10 을 써 여기서 죽는다.
        assertEquals(25, captureCategoryPageable(positive).getPageSize(), "양수 pageUnit 은 그대로 쓴다");
    }

    // ── updateCmmnCodeHierarchy: 검증 분기 5개가 전부 미커버(NO_COVERAGE)였다 ──

    /** 계층 저장은 분류·그룹을 한 번씩 묶어 읽는다 — 있는 분류와 그룹만 돌려준다. */
    private void stubHierarchyLookups(List<String> categories, CommonCodeGroup... groups) {
        given(commonCodeCategoryRepository.findAllById(any())).willReturn(categories.stream()
                .map(clsfCd -> CommonCodeCategory.builder().clsfCd(clsfCd).useYn("Y").build()).toList());
        given(commonCodeGroupRepository.findAllById(any())).willReturn(List.of(groups));
    }

    private static CommonCodeGroup groupMock(String cdId, Integer version) {
        CommonCodeGroup group = mock(CommonCodeGroup.class);
        given(group.getCdId()).willReturn(cdId);
        if (version != null) given(group.getVersion()).willReturn(version);
        return group;
    }

    @Test
    @DisplayName("계층 변경: 분류와 그룹은 항목 수와 관계없이 한 번씩 묶어 읽는다")
    void updateHierarchyLoadsCategoriesAndGroupsOnceForTheWholeBatch() {
        CommonCodeGroup first = groupMock("CD1", 0);
        CommonCodeGroup second = groupMock("CD2", 0);
        stubHierarchyLookups(List.of("CL1", "CL2"), first, second);

        commonCodeService.updateCmmnCodeHierarchy(List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD1").clsfCd("CL2").version(0).build(),
                CmmnCodeHierarchyDto.builder().cdId("CD2").clsfCd("CL1").version(0).build()));

        verify(commonCodeCategoryRepository, times(1)).findAllById(java.util.Set.of("CL1", "CL2"));
        verify(commonCodeGroupRepository, times(1)).findAllById(java.util.Set.of("CD1", "CD2"));
        verify(commonCodeCategoryRepository, never()).findById(any());
        verify(commonCodeGroupRepository, never()).findById(any());
        verify(first).updateClassification("CL2");
        verify(second).updateClassification("CL1");
    }

    @Test
    @DisplayName("계층 변경: 묶어 읽은 결과에서 빗나간 값만 한 건씩 다시 묻는다 — DB 가 같다고 보는 값(뒤 공백 등)은 예전처럼 통과한다")
    void updateHierarchyFallsBackToSingleLookupsOnlyForMisses() {
        CommonCodeGroup stored = groupMock("CD1", 0);
        stubHierarchyLookups(List.of("CL1"), stored);
        given(commonCodeCategoryRepository.findById("CL1 ")).willReturn(Optional.of(
                CommonCodeCategory.builder().clsfCd("CL1").useYn("Y").build()));
        given(commonCodeGroupRepository.findById("CD1 ")).willReturn(Optional.of(stored));

        commonCodeService.updateCmmnCodeHierarchy(List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD1 ").clsfCd("CL1 ").version(0).build()));

        verify(commonCodeCategoryRepository).findById("CL1 ");
        verify(commonCodeGroupRepository).findById("CD1 ");
        verify(stored).updateClassification("CL1 ");
    }

    @Test
    @DisplayName("계층 변경: 사용 중이 아닌 상위 분류로는 이동하지 않고 400 이지만, 이미 그 분류에 있는 항목을 그대로 두면 통과한다")
    void updateHierarchyRejectsInactiveClassification() {
        CommonCodeGroup moving = groupMock("CD1", null);
        given(moving.getClsfCd()).willReturn("ACTIVE");
        CommonCodeGroup unchanged = groupMock("CD2", 0);
        given(unchanged.getClsfCd()).willReturn("OLD");
        given(commonCodeCategoryRepository.findAllById(any())).willReturn(List.of(
                CommonCodeCategory.builder().clsfCd("OLD").clsfCdNm("미사용 분류").useYn("N").build()));
        given(commonCodeGroupRepository.findAllById(any())).willReturn(List.of(moving, unchanged));

        BusinessException ex = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnCodeHierarchy(List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD1").clsfCd("OLD").version(0).build())));
        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, ex.getErrorCode());
        verify(moving, never()).updateClassification(any());
        verify(changeRepository, never()).save(any());

        commonCodeService.updateCmmnCodeHierarchy(List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD2").clsfCd("OLD").version(0).build()));
        verify(unchanged).updateClassification("OLD");
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("계층 변경: null·빈 목록은 조용히 통과한다 (저장소 접근 없음)")
    void updateHierarchyIgnoresNullAndEmpty() {
        commonCodeService.updateCmmnCodeHierarchy(null);
        commonCodeService.updateCmmnCodeHierarchy(List.of());
        verifyNoInteractions(commonCodeGroupRepository);
    }

    @Test
    @DisplayName("계층 변경: cdId 가 비면 거부한다")
    void updateHierarchyRejectsBlankCodeId() {
        List<CmmnCodeHierarchyDto> items = List.of(
                CmmnCodeHierarchyDto.builder().cdId("  ").clsfCd("CL1").build());
        BusinessException ex = assertThrows(BusinessException.class,
                () -> commonCodeService.updateCmmnCodeHierarchy(items));
        assertTrue(ex.getMessage().contains("코드 ID"), "cdId 누락 사유가 드러나야 한다");
    }

    @Test
    @DisplayName("계층 변경: clsfCd 가 비면 거부한다 — 루트 이동은 조용한 데이터 유실이다")
    void updateHierarchyRejectsBlankClassification() {
        List<CmmnCodeHierarchyDto> items = List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD1").clsfCd("").build());
        BusinessException ex = assertThrows(BusinessException.class,
                () -> commonCodeService.updateCmmnCodeHierarchy(items));
        assertTrue(ex.getMessage().contains("분류코드"), "분류 소속 강제 사유가 드러나야 한다");
    }

    @Test
    @DisplayName("계층 변경: 자기 자신을 상위로 지정하면 거부한다")
    void updateHierarchyRejectsSelfReference() {
        List<CmmnCodeHierarchyDto> items = List.of(
                CmmnCodeHierarchyDto.builder().cdId("SAME").clsfCd("SAME").build());
        BusinessException ex = assertThrows(BusinessException.class,
                () -> commonCodeService.updateCmmnCodeHierarchy(items));
        assertTrue(ex.getMessage().contains("자기 자신"), "자기참조 사유가 드러나야 한다");
    }

    @Test
    @DisplayName("계층 변경: 존재하지 않는 상위 분류는 거부한다 (유령 부모 차단)")
    void updateHierarchyRejectsMissingParent() {
        stubHierarchyLookups(List.of());
        List<CmmnCodeHierarchyDto> items = List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD1").clsfCd("GHOST").build());
        BusinessException ex = assertThrows(BusinessException.class,
                () -> commonCodeService.updateCmmnCodeHierarchy(items));
        assertTrue(ex.getMessage().contains("상위 분류코드가 존재하지 않습니다"));
    }

    @Test
    @DisplayName("계층 변경: 코드그룹이 없으면 거부한다")
    void updateHierarchyRejectsMissingCodeGroup() {
        stubHierarchyLookups(List.of("CL1"));
        List<CmmnCodeHierarchyDto> items = List.of(
                CmmnCodeHierarchyDto.builder().cdId("NOPE").clsfCd("CL1").build());
        BusinessException ex = assertThrows(BusinessException.class,
                () -> commonCodeService.updateCmmnCodeHierarchy(items));
        assertTrue(ex.getMessage().contains("코드그룹이 존재하지 않습니다"));
    }

    @Test
    @DisplayName("계층 변경: 정상 입력은 엔티티의 분류를 실제로 갱신한다")
    void updateHierarchyAppliesClassification() {
        CommonCodeGroup entity = groupMock("CD9", 4);
        stubHierarchyLookups(List.of("CL9"), entity);

        commonCodeService.updateCmmnCodeHierarchy(List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD9").clsfCd("CL9").version(4).build()));

        // `removed call to updateClassification` 뮤턴트는 여기서 죽는다.
        verify(entity).updateClassification("CL9");
    }

    @Test
    @DisplayName("계층 변경: 한 그룹이라도 읽은 버전이 낡았으면 409 이고 앞 항목도 바꾸지 않는다")
    void updateHierarchyRejectsStaleVersionBeforeAnyChange() {
        CommonCodeGroup current = groupMock("CD1", 2);
        CommonCodeGroup movedByOther = groupMock("CD2", 5);
        stubHierarchyLookups(List.of("CL2"), current, movedByOther);

        BusinessException ex = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnCodeHierarchy(List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD1").clsfCd("CL2").version(2).build(),
                CmmnCodeHierarchyDto.builder().cdId("CD2").clsfCd("CL2").version(4).build())));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION, ex.getErrorCode());
        verify(current, never()).updateClassification(any());
        verify(movedByOther, never()).updateClassification(any());
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("계층 변경: 버전 없이 보낸 항목은 400 이다 — 대조할 근거가 없다")
    void updateHierarchyRejectsMissingVersion() {
        CommonCodeGroup entity = groupMock("CD1", null);
        stubHierarchyLookups(List.of("CL1"), entity);

        BusinessException ex = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnCodeHierarchy(List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD1").clsfCd("CL1").build())));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, ex.getErrorCode());
        verify(entity, never()).updateClassification(any());
    }

    @Test
    @DisplayName("계층 변경: 같은 그룹을 두 번 지정하거나 상한을 넘기거나 빈 항목이 있으면 400 이다")
    void updateHierarchyRejectsDuplicateOversizedAndNullItems() {
        stubHierarchyLookups(List.of("CL1", "CL2"), groupMock("CD1", null));
        BusinessException duplicate = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnCodeHierarchy(List.of(
                CmmnCodeHierarchyDto.builder().cdId("CD1").clsfCd("CL1").version(0).build(),
                CmmnCodeHierarchyDto.builder().cdId("CD1").clsfCd("CL2").version(0).build())));
        assertTrue(duplicate.getMessage().contains("한 번만"), duplicate.getMessage());

        List<CmmnCodeHierarchyDto> oversized = java.util.stream.IntStream.rangeClosed(0, CommonCodeService.MAX_HIERARCHY_BATCH_SIZE)
                .mapToObj(i -> CmmnCodeHierarchyDto.builder().cdId("CD" + i).clsfCd("CL1").version(0).build()).toList();
        java.util.List<CmmnCodeHierarchyDto> withNull = new java.util.ArrayList<>();
        withNull.add(null);
        for (List<CmmnCodeHierarchyDto> items : List.of(oversized, withNull)) {
            BusinessException ex = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnCodeHierarchy(items));
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, ex.getErrorCode());
        }
    }

    // ── 페이징 로직은 세 메서드에 복제돼 있다. 하나만 검증하면 나머지 두 곳의 뮤턴트가 산다. ──

    @Test
    @DisplayName("페이징(코드그룹): pageIndex·pageUnit 변환이 동일하게 적용된다")
    void codeGroupListAppliesSamePagingRule() {
        BaseSearchDto vo = new BaseSearchDto();
        vo.setPageIndex(5);
        vo.setPageUnit(0);   // 0 -> 기본 10

        given(commonCodeGroupRepository.searchCommonCodeGroups(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));
        commonCodeService.selectCmmnCodeList(vo);

        ArgumentCaptor<Pageable> captor = ArgumentCaptor.forClass(Pageable.class);
        verify(commonCodeGroupRepository).searchCommonCodeGroups(any(), any(), captor.capture());
        assertEquals(4, captor.getValue().getPageNumber(), "1-based 5페이지는 0-based 4");
        assertEquals(10, captor.getValue().getPageSize(), "pageUnit 0 이면 기본 10");
    }

    @Test
    @DisplayName("페이징(상세코드): pageIndex·pageUnit 변환이 동일하게 적용된다")
    void detailCodeListAppliesSamePagingRule() {
        BaseSearchDto vo = new BaseSearchDto();
        vo.setPageIndex(2);
        vo.setPageUnit(50);

        given(commonCodeRepository.searchCommonCodeDetails(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));
        List<CmmnDetailCodeDto> result = commonCodeService.selectCmmnDetailCodeList(vo).getContent();

        ArgumentCaptor<Pageable> captor = ArgumentCaptor.forClass(Pageable.class);
        verify(commonCodeRepository).searchCommonCodeDetails(any(), any(), captor.capture());
        assertEquals(1, captor.getValue().getPageNumber(), "1-based 2페이지는 0-based 1");
        assertEquals(50, captor.getValue().getPageSize());
        // `replaced return value with Collections.emptyList` 뮤턴트를 잡기 위해
        // 반환이 저장소 결과에서 유래함을 확인한다(빈 Page -> 빈 결과).
        assertNotNull(result, "결과는 null 이 아니어야 한다");
        assertTrue(result.isEmpty(), "빈 Page 는 빈 목록으로 매핑된다");
    }

    @Test
    @DisplayName("총건수: 저장소가 보고한 totalElements 를 그대로 돌려준다 (0 고정 아님)")
    void codeGroupTotalCountReflectsRepository() {
        given(commonCodeGroupRepository.searchCommonCodeGroups(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(), PageRequest.of(0, 1), 137));
        assertEquals(137, commonCodeService.selectCmmnCodeList(new BaseSearchDto()).getTotalElements());
    }

    // ── [2026-10-18] 낙관적 잠금 버전과 없는 대상 ──
    //   종전에는 수정·삭제가 ifPresent 라 없는 코드를 고치거나 지워도 200 이었고, 읽은 뒤 다른 사람이 고친 행을
    //   옛 내용으로 조용히 덮었다.

    @Test
    @DisplayName("[2026-10-18] 분류·그룹·상세 코드 수정은 읽은 버전이 다르면 409 이고 아무것도 바꾸지 않는다")
    void staleVersionIsRejectedWithoutChanges() {
        CommonCodeCategory category = mock(CommonCodeCategory.class);
        given(category.getVersion()).willReturn(3);
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(category));
        CommonCodeGroup group = mock(CommonCodeGroup.class);
        given(group.getVersion()).willReturn(3);
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(group));
        CommonCode detail = mock(CommonCode.class);
        given(detail.getVersion()).willReturn(3);
        given(commonCodeRepository.findById(new CommonCodeId("GRP1", "CD1"))).willReturn(Optional.of(detail));

        BusinessException categoryError = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnClCode(
                CmmnClCodeDto.builder().clsfCd("CL1").clsfCdNm("옛 화면").version(2).build()));
        BusinessException groupError = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnCode(
                CmmnCodeDto.builder().cdId("GRP1").cdIdNm("옛 화면").version(2).build()));
        BusinessException detailError = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnDetailCode(
                CmmnDetailCodeDto.builder().cdId("GRP1").dtlCd("CD1").dtlCdNm("옛 화면").version(2).build()));

        for (BusinessException error : List.of(categoryError, groupError, detailError)) {
            assertEquals(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION, error.getErrorCode());
        }
        verify(category, never()).update(any(), any(), any());
        verify(group, never()).update(any(), any(), any());
        verify(detail, never()).update(any(), any(), any());
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("[2026-10-18] 버전 없이 보낸 코드 수정은 400 이다 — 대조할 근거가 없다")
    void missingVersionIsRejected() {
        CommonCodeGroup group = mock(CommonCodeGroup.class);
        given(commonCodeGroupRepository.findById("GRP1")).willReturn(Optional.of(group));

        BusinessException error = assertThrows(BusinessException.class, () -> commonCodeService.updateCmmnCode(
                CmmnCodeDto.builder().cdId("GRP1").cdIdNm("버전 없음").build()));

        assertEquals(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, error.getErrorCode());
        verify(group, never()).update(any(), any(), any());
    }

    @Test
    @DisplayName("수정 시 요청 DTO의 lastMdfrId 를 무시하고 기존 감사 컬럼을 덮어쓰지 않는다")
    void updateDoesNotOverwriteLastMdfrIdFromRequestDto() {
        CommonCodeCategory category = CommonCodeCategory.builder().clsfCd("CL1").clsfCdNm("기존").clsfCdExpln("설명").useYn("Y").build();
        org.springframework.test.util.ReflectionTestUtils.setField(category, "version", 0);
        org.springframework.test.util.ReflectionTestUtils.setField(category, "lastMdfrId", "original-admin");
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.of(category));

        commonCodeService.updateCmmnClCode(CmmnClCodeDto.builder()
                .clsfCd("CL1").clsfCdNm("기존").clsfCdExpln("설명").useYn("Y").lastMdfrId("spoofed").version(0).build());

        assertEquals("original-admin", category.getLastMdfrId());
    }

    @Test
    @DisplayName("[2026-10-18] 없는 분류·그룹·상세 코드를 고치거나 지우면 404(CODE_NOT_FOUND)다 — 200 으로 성공처럼 보이지 않는다")
    void missingCodesAreNotFound() {
        given(commonCodeCategoryRepository.findById("NO_CL")).willReturn(Optional.empty());
        given(commonCodeGroupRepository.findById("NO_GRP")).willReturn(Optional.empty());
        given(commonCodeRepository.findById(new CommonCodeId("NO_GRP", "NO_CD"))).willReturn(Optional.empty());

        List<org.junit.jupiter.api.function.Executable> calls = List.of(
                () -> commonCodeService.updateCmmnClCode(CmmnClCodeDto.builder().clsfCd("NO_CL").clsfCdNm("x").version(0).build()),
                () -> commonCodeService.deleteCmmnClCode(CmmnClCodeDto.builder().clsfCd("NO_CL").build()),
                () -> commonCodeService.updateCmmnCode(CmmnCodeDto.builder().cdId("NO_GRP").cdIdNm("x").version(0).build()),
                () -> commonCodeService.deleteCmmnCode(CmmnCodeDto.builder().cdId("NO_GRP").build()),
                () -> commonCodeService.updateCmmnDetailCode(
                        CmmnDetailCodeDto.builder().cdId("NO_GRP").dtlCd("NO_CD").dtlCdNm("x").version(0).build()),
                () -> commonCodeService.deleteCmmnDetailCode(CmmnDetailCodeDto.builder().cdId("NO_GRP").dtlCd("NO_CD").build()));
        for (org.junit.jupiter.api.function.Executable call : calls) {
            BusinessException error = assertThrows(BusinessException.class, call);
            assertEquals(CodeErrorCode.CODE_NOT_FOUND, error.getErrorCode());
            assertEquals(org.springframework.http.HttpStatus.NOT_FOUND, error.getErrorCode().getStatus());
        }
        verify(changeRepository, never()).save(any());
    }

    @Test
    @DisplayName("[2026-10-18] 목록·상세 응답은 수정 화면이 돌려보낼 버전을 싣는다")
    void readModelsCarryVersion() {
        given(commonCodeGroupRepository.searchCommonCodeGroups(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(new CommonCodeGroupProjection("GRP1", "그룹", null, "CL1", "분류", "Y", 7))));
        given(commonCodeRepository.searchCommonCodeDetails(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(new CommonCodeDetailProjection("GRP1", "그룹", "CD1", "코드", null, "Y", 4))));

        assertEquals(7, commonCodeService.selectCmmnCodeList(new BaseSearchDto()).getContent().getFirst().getVersion());
        assertEquals(4, commonCodeService.selectCmmnDetailCodeList(new BaseSearchDto()).getContent().getFirst().getVersion());
    }

    @Test
    @DisplayName("[2026-10-20] 그룹 목록은 이 제품이 그 그룹을 읽는 곳(사용처)을 싣고, 읽지 않는 그룹은 빈 목록이다")
    void groupListCarriesUsages() {
        given(commonCodeGroupRepository.searchCommonCodeGroups(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(
                        new CommonCodeGroupProjection("GRP1", "읽는 그룹", null, "CL1", "분류", "Y", 0),
                        new CommonCodeGroupProjection("GRP9", "레거시 그룹", null, "CL1", "분류", "Y", 0))));

        List<CmmnCodeDto> result = commonCodeService.selectCmmnCodeList(new BaseSearchDto()).getContent();

        assertEquals(List.of("결재 업무 구분 선택지"), result.get(0).getUsages());
        // 읽지 않는 그룹도 null 이 아니라 빈 목록이다 — 화면이 '읽지 않음'을 판정할 근거가 응답에 있다.
        assertEquals(List.of(), result.get(1).getUsages());
    }

    @Test
    @DisplayName("[2026-10-20] 그룹 상세도 같은 사용처를 싣는다")
    void groupDetailCarriesUsages() {
        given(commonCodeGroupRepository.findById("GRP1"))
                .willReturn(Optional.of(CommonCodeGroup.builder().cdId("GRP1").cdIdNm("Name").clsfCd("CL1").build()));
        given(commonCodeCategoryRepository.findById("CL1")).willReturn(Optional.empty());

        CmmnCodeDto result = commonCodeService.selectCmmnCodeDetail(CmmnCodeDto.builder().cdId("GRP1").build());

        assertEquals(List.of("결재 업무 구분 선택지"), result.getUsages());
    }

    @Test
    @DisplayName("[2026-10-20] 그룹별 코드 조회는 캐시하지 않는다 — 다른 인스턴스가 바꾼 값을 다음 요청이 바로 읽는다")
    void codesByGroupCarriesNoCache() throws NoSuchMethodException {
        // 캐시를 다시 두면 여러 인스턴스 사이 무효화가 함께 있어야 한다(서비스 주석). 애노테이션이 돌아오면 이 시험이 알린다.
        java.lang.reflect.Method method = CommonCodeService.class.getMethod("getCodesByGroup", String.class);
        assertNull(org.springframework.core.annotation.AnnotatedElementUtils.findMergedAnnotation(method,
                org.springframework.cache.annotation.Cacheable.class));
        for (java.lang.reflect.Method declared : CommonCodeService.class.getDeclaredMethods()) {
            assertNull(org.springframework.core.annotation.AnnotatedElementUtils.findMergedAnnotation(declared,
                    org.springframework.cache.annotation.CacheEvict.class), declared.getName());
        }
    }
}
