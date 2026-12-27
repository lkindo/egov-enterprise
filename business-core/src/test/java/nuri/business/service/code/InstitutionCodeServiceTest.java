package nuri.business.service.code;

import nuri.business.domain.code.InstitutionCode;
import nuri.business.domain.code.InstitutionCodeRecptnLog;
import nuri.business.domain.code.InstitutionCodeRecptnLogRepository;
import nuri.business.repository.code.InstitutionCodeRepository;
import nuri.business.service.code.dto.InstitutionCodeDto;
import nuri.business.service.code.dto.InstitutionCodeRecptnDto;
import nuri.business.domain.common.BaseSearchDto;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.MockitoAnnotations;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Sort;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import java.util.Optional;

import nuri.foundation.core.exception.BusinessException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@DisplayName("InstitutionCodeService 단위 테스트")
class InstitutionCodeServiceTest {

    /** 쓰기 서비스는 현재 권한을 다시 본다(백엔드 헌법 제8조). 권한을 따로 쥐지 않은 시험은 관리자로 돈다. */
    @org.junit.jupiter.api.BeforeEach
    void authorizeServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
    }

    @org.junit.jupiter.api.AfterEach
    void clearServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Mock
    private InstitutionCodeRepository institutionCodeRepository;

    @Mock
    private InstitutionCodeRecptnLogRepository institutionCodeRecptnLogRepository;

    @InjectMocks
    private InstitutionCodeService institutionCodeService;

    @BeforeEach
    void setUp() {
        MockitoAnnotations.openMocks(this);
    }

    @Test
    @DisplayName("기관코드 목록 조회")
    void selectInstitutionCodeList() {
        InstitutionCode entity = InstitutionCode.builder().instCd("INST1").allInstNm("Inst 1").build();
        Page<InstitutionCode> page = new PageImpl<>(List.of(entity));
        when(institutionCodeRepository.searchInstitutionCodes(any(), any(), any(Pageable.class))).thenReturn(page);

        BaseSearchDto searchDto = new BaseSearchDto();
        searchDto.setPageIndex(1);
        searchDto.setPageUnit(10);
        Page<InstitutionCodeDto> result = institutionCodeService.selectInstitutionCodeList(searchDto);

        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getInstCd()).isEqualTo("INST1");
        assertThat(result.getTotalElements()).isEqualTo(1);
        verify(institutionCodeRepository, never()).count();
    }

    @Test
    @DisplayName("기관코드 목록/수신 이력은 허용되지 않은 ablYn·procSe 값을 400 으로 거부한다")
    void rejectsInvalidAblYnAndProcSe() {
        BaseSearchDto searchDto = new BaseSearchDto();
        assertThatThrownBy(() -> institutionCodeService.selectInstitutionCodeList(searchDto, "Y"))
                .isInstanceOfSatisfying(BusinessException.class,
                        error -> assertThat(error.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE));
        assertThatThrownBy(() -> institutionCodeService.selectInstitutionCodeRecptnList(searchDto, "2"))
                .isInstanceOfSatisfying(BusinessException.class,
                        error -> assertThat(error.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE));
        verifyNoInteractions(institutionCodeRepository, institutionCodeRecptnLogRepository);
    }

    @Test
    @DisplayName("기관코드 상세 조회")
    void selectInstitutionCodeDetail() {
        // given
        InstitutionCode entity = InstitutionCode.builder().instCd("INST1").allInstNm("Inst 1").build();
        when(institutionCodeRepository.findById("INST1")).thenReturn(Optional.of(entity));

        // when
        InstitutionCodeDto result = institutionCodeService.selectInstitutionCodeDetail(InstitutionCodeDto.builder().instCd("INST1").build());

        // then
        assertThat(result).isNotNull();
        assertThat(result.getInstCd()).isEqualTo("INST1");
    }

    @Test
    @DisplayName("기관코드 상세 조회 - 존재하지 않음")
    void selectInstitutionCodeDetail_NotFound() {
        // given
        when(institutionCodeRepository.findById("NOT_EXIST")).thenReturn(Optional.empty());

        nuri.foundation.core.exception.BusinessException error =
                org.junit.jupiter.api.Assertions.assertThrows(
                        nuri.foundation.core.exception.BusinessException.class,
                        () -> institutionCodeService.selectInstitutionCodeDetail(
                                InstitutionCodeDto.builder().instCd("NOT_EXIST").build()));

        assertThat(error.getErrorCode())
                .isEqualTo(nuri.business.domain.code.exception.CodeErrorCode.CODE_NOT_FOUND);
    }

    @Test
    @DisplayName("기관코드 수신 내역 조회")
    void selectInstitutionCodeRecptnList() {
        InstitutionCodeRecptnLogId id = new InstitutionCodeRecptnLogId("20240101", "I1", 1L);
        InstitutionCodeRecptnLog entity = InstitutionCodeRecptnLog.builder().id(id).frstRgtrId("loader").build();
        when(institutionCodeRecptnLogRepository
                .searchReceptions(any(), any(), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(entity)));

        BaseSearchDto searchDto = new BaseSearchDto();
        searchDto.setSearchKeyword(" 서울_100% ");
        Page<InstitutionCodeRecptnDto> result = institutionCodeService.selectInstitutionCodeRecptnList(searchDto, "0");

        assertThat(result.getContent()).hasSize(1);
        verify(institutionCodeRecptnLogRepository, never()).findAll();
        assertThat(result.getContent().getFirst().getCrtDt()).isEqualTo(entity.getCrtDt()).isNotNull();
        assertThat(result.getContent().getFirst().getFrstRgtrId()).isEqualTo("loader");

        ArgumentCaptor<String> pattern = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> procSe = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Pageable> pageable = ArgumentCaptor.forClass(Pageable.class);
        verify(institutionCodeRecptnLogRepository)
                .searchReceptions(pattern.capture(), procSe.capture(), pageable.capture());
        assertThat(pattern.getValue()).isEqualTo("%서울!_100!%%");
        assertThat(procSe.getValue()).isEqualTo("0");
        assertThat(pageable.getValue().getPageSize()).isEqualTo(10);
        assertThat(pageable.getValue().getSort()).isEqualTo(Sort.by(
                Sort.Order.desc("id.ocrnYmd"), Sort.Order.asc("id.instCd"), Sort.Order.desc("id.jobSn")));
    }

    @Test
    @DisplayName("기관코드 수신 처리")
    void updateInstitutionCodeRecptn() {
        // given
        InstitutionCodeRecptnLog logEntity = mock(InstitutionCodeRecptnLog.class);
        when(institutionCodeRecptnLogRepository.findByIdForUpdate(any())).thenReturn(Optional.of(logEntity));

        // when — 호출자가 엉뚱한 값을 보내거나 아예 빠뜨려도 완료 판정은 서버가 한다.
        InstitutionCodeRecptnDto dto = InstitutionCodeRecptnDto.builder()
                .ocrnYmd("20240101")
                .instCd("I1")
                .jobSn(1L)
                .procSe("9")
                .build();
        institutionCodeService.updateInstitutionCodeRecptn(dto);

        // then — [2026-11-24] 처리자는 고정값 "SYSTEM" 이 아니라 처리한 관리자의 로그인 ID 다.
        verify(logEntity).updateProcessSe("1", "fixture");
    }

    @Test
    @DisplayName("[2026-11-24] 이미 처리한 수신 건은 다시 쓰지 않는다 — 처음 처리한 사람·시각을 남기고 성공으로 끝난다")
    void updateInstitutionCodeRecptnKeepsTheFirstProcessor() {
        InstitutionCodeRecptnLog logEntity = mock(InstitutionCodeRecptnLog.class);
        when(logEntity.getProcSe()).thenReturn("1");
        when(institutionCodeRecptnLogRepository.findByIdForUpdate(any())).thenReturn(Optional.of(logEntity));

        institutionCodeService.updateInstitutionCodeRecptn(InstitutionCodeRecptnDto.builder()
                .ocrnYmd("20240101").instCd("I1").jobSn(1L).build());

        verify(logEntity, never()).updateProcessSe(anyString(), anyString());
    }

    /**
     * 이 경로가 원장을 건드리지 않는다는 사실을 계약으로 고정한다.
     *
     * <p>화면은 오래 "기관코드 원장에 반영합니다" 라고 말해 왔지만 실제로는 수신 로그의
     * {@code procSe} 만 바뀐다. 둘 중 하나는 틀린 것이고, 근거상 틀린 쪽은 문구였다 —
     * {@code chgSeCd}(변경구분)의 값 도메인이 확정돼 있지 않아 payload 를 원장에 적용할
     * 근거가 없기 때문이다(GAP-CODE-001).
     *
     * <p>이 테스트는 <b>두 방향</b>을 모두 막는다. 나중에 누군가 원장 쓰기를 여기에 넣으면
     * 실패하므로, 값 도메인을 확정하지 않은 채 코어 데이터를 덮어쓰는 변경이 조용히 들어오지
     * 못한다. 반대로 반영 경로를 정식 설계하면 이 테스트를 그 설계와 함께 고쳐야 한다.
     */
    @Test
    @DisplayName("수신 처리는 원장을 건드리지 않는다 — 화면 문구가 이 사실과 맞아야 한다")
    void updateInstitutionCodeRecptnDoesNotTouchLedger() {
        InstitutionCodeRecptnLog logEntity = mock(InstitutionCodeRecptnLog.class);
        when(institutionCodeRecptnLogRepository.findByIdForUpdate(any())).thenReturn(Optional.of(logEntity));

        institutionCodeService.updateInstitutionCodeRecptn(InstitutionCodeRecptnDto.builder()
                .ocrnYmd("20240101").instCd("I1").jobSn(1L).build());

        verify(institutionCodeRepository, never()).save(any());
        verify(institutionCodeRepository, never()).deleteById(any());
    }

    @Test
    @DisplayName("기관코드 수신 처리 — 대상이 없으면 조용히 성공하지 않는다")
    void updateInstitutionCodeRecptnMissingTarget() {
        // given
        when(institutionCodeRecptnLogRepository.findByIdForUpdate(any())).thenReturn(Optional.empty());

        InstitutionCodeRecptnDto dto = InstitutionCodeRecptnDto.builder()
                .ocrnYmd("20240101")
                .instCd("NOPE")
                .jobSn(1L)
                .build();

        // when / then — 종전 ifPresent 구현은 200 을 돌려줘 화면이 '반영되었습니다' 를 띄웠다.
        assertThatThrownBy(() -> institutionCodeService.updateInstitutionCodeRecptn(dto))
                .isInstanceOf(BusinessException.class);
    }

    // Helper static class
    private static class InstitutionCodeRecptnLogId extends nuri.business.domain.code.InstitutionCodeRecptnLog.InstitutionCodeRecptnLogId {
        public InstitutionCodeRecptnLogId(String ocrnYmd, String instCd, Long jobSn) {
            super(ocrnYmd, instCd, jobSn);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // [2026-08-09 뮤테이션 보강] PIT 이 8개를 살려 보냈다 — 페이징 3 · 차수변환 4 · toLogDto 1.
    //   차수(instCycl)는 API 계약이 String, 물리 도메인이 Integer(V2_19)라 경계 변환이 있다.
    // [2026-10-07] 원장 쓰기 경로(insertInstitutionCode 등)를 걷으면서 저장 방향(String → Integer)
    //   변환도 사라졌다. 남은 것은 조회 방향(Integer → String)이며, 상세와 수신 이력 두 매핑을
    //   아래 테스트가 값으로 고정한다.
    // ─────────────────────────────────────────────────────────────────────────

    private Pageable capturePageable(BaseSearchDto searchVO) {
        given(institutionCodeRepository.searchInstitutionCodes(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));
        institutionCodeService.selectInstitutionCodeList(searchVO);
        ArgumentCaptor<Pageable> captor = ArgumentCaptor.forClass(Pageable.class);
        verify(institutionCodeRepository).searchInstitutionCodes(any(), any(), captor.capture());
        return captor.getValue();
    }

    @Test
    @DisplayName("페이징: 1-based pageIndex 가 0-based 로 변환된다")
    void pagingConvertsIndex() {
        BaseSearchDto vo = new BaseSearchDto();
        vo.setPageIndex(4);
        vo.setPageUnit(20);
        Pageable pageable = capturePageable(vo);
        assertEquals(3, pageable.getPageNumber(), "1-based 4페이지는 0-based 3");
        assertEquals(20, pageable.getPageSize());
        assertEquals(Sort.by(Sort.Direction.ASC, "instCd"), pageable.getSort(),
                "정렬 없는 쪽 나누기는 쪽 사이 순서가 정해지지 않는다 — 코드순(고유키)으로 고정한다");
    }

    @Test
    @DisplayName("페이징: pageUnit 0 이하는 기본 10 으로 대체된다")
    void pagingFallsBackToDefaultUnit() {
        BaseSearchDto vo = new BaseSearchDto();
        vo.setPageUnit(0);
        assertEquals(10, capturePageable(vo).getPageSize(), "0 이면 기본 10");
    }

    @Test
    @DisplayName("기관차수: 원장의 Integer 차수는 API 계약의 String 으로 내려간다")
    void instCyclIsFormattedAsStringOnDetail() {
        given(institutionCodeRepository.findById("INST1")).willReturn(Optional.of(
                InstitutionCode.builder().instCd("INST1").allInstNm("기관1").instCycl(7).build()));

        InstitutionCodeDto result = institutionCodeService.selectInstitutionCodeDetail(
                InstitutionCodeDto.builder().instCd("INST1").build());

        // null·빈 문자열을 돌려주는 뮤턴트, 조건을 뒤집은 뮤턴트가 여기서 죽는다.
        assertEquals("7", result.getInstCycl(), "Integer 7 은 String \"7\" 로 내려가야 한다");
    }

    @Test
    @DisplayName("기관차수: 비어 있는 차수는 null 로 내려간다 (\"null\" 문자열이 아니다)")
    void instCyclNullStaysNullOnDetail() {
        given(institutionCodeRepository.findById("I2")).willReturn(Optional.of(
                InstitutionCode.builder().instCd("I2").allInstNm("기관2").build()));

        InstitutionCodeDto result = institutionCodeService.selectInstitutionCodeDetail(
                InstitutionCodeDto.builder().instCd("I2").build());

        // 조건을 뒤집은 뮤턴트는 String.valueOf(null) 로 "null" 을 내려보낸다 → 죽는다.
        assertNull(result.getInstCycl(), "차수가 없으면 null 이어야 한다 — 0 이나 \"null\" 은 값처럼 보인다");
    }

    @Test
    @DisplayName("수신 이력 매핑: 키와 차수가 응답에 그대로 실린다")
    void receptionLogMappingCarriesKeyAndInstCycl() {
        InstitutionCodeRecptnLog entity = InstitutionCodeRecptnLog.builder()
                .id(new InstitutionCodeRecptnLogId("20240101", "I1", 3L))
                .allInstNm("기관1")
                .instCycl(7)
                .build();
        given(institutionCodeRecptnLogRepository
                .searchReceptions(any(), any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(entity)));

        InstitutionCodeRecptnDto result = institutionCodeService
                .selectInstitutionCodeRecptnList(new BaseSearchDto()).getContent().get(0);

        // 수신 처리는 이 세 키로 대상을 찾는다 — 매핑이 빠지면 처리 요청이 엉뚱한 행을 가리킨다.
        assertThat(result.getOcrnYmd()).isEqualTo("20240101");
        assertThat(result.getInstCd()).isEqualTo("I1");
        assertThat(result.getJobSn()).isEqualTo(3L);
        assertThat(result.getInstCycl()).isEqualTo("7");
    }
}
