package nuri.business.service.code;
import java.util.Locale;
import nuri.business.domain.code.exception.CodeErrorCode;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.code.InstitutionCode;
import nuri.business.domain.code.InstitutionCodeRecptnLog;
import nuri.business.domain.code.InstitutionCodeRecptnLogRepository;
import nuri.business.repository.code.InstitutionCodeRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.code.dto.InstitutionCodeDto;
import nuri.business.service.code.dto.InstitutionCodeRecptnDto;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import nuri.business.domain.common.BaseSearchDto;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.jspecify.annotations.NonNull;

@Service
@Transactional(readOnly = true)
public class InstitutionCodeService extends BaseAbstractService {

    /** 수신 이력의 '처리 완료' 구분값. 화면(InstitutionCodeClient)도 이 값으로 완료/대기를 판정한다. */
    private static final String PROC_SE_DONE = "1";

    /**
     * 두 목록의 고정 순서. 정렬 없는 쪽 나누기는 쪽 사이 순서가 정해지지 않아 같은 행이 두 쪽에 나오거나 빠질 수 있다.
     * 수신 이력은 최근 발생일이 먼저이고, 복합키 세 열을 모두 실어 같은 날·같은 기관의 여러 작업도 순서가 정해진다.
     */
    private static final Sort CODE_ORDER = Sort.by(Sort.Direction.ASC, "instCd");
    private static final Sort RECEPTION_ORDER = Sort.by(
            Sort.Order.desc("id.ocrnYmd"), Sort.Order.asc("id.instCd"), Sort.Order.desc("id.jobSn"));

    private final InstitutionCodeRepository institutionCodeRepository;
    private final InstitutionCodeRecptnLogRepository institutionCodeRecptnLogRepository;

    public InstitutionCodeService(InstitutionCodeRepository institutionCodeRepository,
            InstitutionCodeRecptnLogRepository institutionCodeRecptnLogRepository) {
        this.institutionCodeRepository = required(institutionCodeRepository, "InstitutionCodeRepository 는 null 일 수 없습니다");
        this.institutionCodeRecptnLogRepository = required(institutionCodeRecptnLogRepository,
                "InstitutionCodeRecptnLogRepository 는 null 일 수 없습니다");
    }

    /** 기관코드 목록을 검색 조건과 함께 한 페이지 조회한다 — 목록과 총건수를 한 {@link Page} 에서 얻어 둘이 어긋나지 않는다. */
    @Transactional(readOnly = true)
    public Page<InstitutionCodeDto> selectInstitutionCodeList(@NonNull BaseSearchDto searchVO) {
        return selectInstitutionCodeList(searchVO, null);
    }

    @Transactional(readOnly = true)
    public Page<InstitutionCodeDto> selectInstitutionCodeList(@NonNull BaseSearchDto searchVO, String ablYn) {
        Pageable pageable = required(searchVO.toPageable(CODE_ORDER), "pageable 는 null 일 수 없습니다");
        String normalizedAblYn = normalizeFlag01(ablYn, "폐지 여부는 0(사용 중) 또는 1(폐지)이어야 합니다.");
        return institutionCodeRepository.searchInstitutionCodes(
                searchVO.getSearchKeyword(), normalizedAblYn, pageable)
                .map(this::toDto);
    }

    // 이 애플리케이션에는 기관코드 원장(tb_inst_cd)과 수신 로그에 행을 만드는 경로가 없다 — 두 테이블의 행은 DB 직접 적재로만
    //   들어온다. 이 서비스의 쓰기는 수신 로그의 procSe 완료 표시(처리자·시각 포함) 하나뿐이다(GAP-CODE-001).

    /**
     * 수신 이력을 기관코드 원장에 반영 완료로 표시한다. ⚠ <b>원장(tb_inst_cd)에는 아무것도 쓰지 않고</b> 수신 로그 한 행의
     * {@code procSe} 를 완료로 바꿀 뿐이다.
     *
     * <p>완료 값은 호출자가 보낸 {@code procSe} 가 아니라 서버 상수다(빠뜨린 값이 상태를 지우지 않게). 대상이 없으면 조용히
     * 통과하지 않고 예외다.
     *
     * <p>수신 payload 를 원장에 적용하는 경로를 여기 만들지 않은 이유는 {@code chgSeCd}(변경구분)
     * 의 값 도메인이 저장소 어디에도 확정돼 있지 않기 때문이다 — 화면은 1/2/3 으로 해석하고
     * 이 모듈의 테스트는 "I" 를 쓴다. DB 주석은 '변경구분코드' 뿐이고 seed·enum·계약이 없다.
     * 근거 없이 해석하면 코어 데이터를 잘못 덮어쓰거나 지운다(AGENTS.md H4). 반영 경로 설계는 GAP-CODE-001 로 남긴다.
     */
    @Transactional
    public void updateInstitutionCodeRecptn(InstitutionCodeRecptnDto dto) {
        SecurityUtil.assertPermission("INST_CODE_IMPORT");
        InstitutionCodeRecptnLog.InstitutionCodeRecptnLogId id = new InstitutionCodeRecptnLog.InstitutionCodeRecptnLogId(
                dto.getOcrnYmd(), dto.getInstCd(), dto.getJobSn());
        InstitutionCodeRecptnLog entity = institutionCodeRecptnLogRepository.findByIdForUpdate(id)
                .orElseThrow(() -> new BusinessException(CodeErrorCode.CODE_NOT_FOUND));
        // 이미 처리한 건은 다시 쓰지 않는다 — 행을 잠근 뒤 완료 여부를 확인하므로, 같은 대기 건을 뒤이어(또는 동시에) 완료한
        //   요청이 처음 처리한 사람·시각을 덮어쓰지 않는다. 이미 완료된 건도 그대로 성공 응답이다.
        if (PROC_SE_DONE.equals(entity.getProcSe())) {
            return;
        }
        // 처리한 사람을 직접 남긴다 — 이 엔티티는 감사 리스너가 없다. 감사 컬럼 규약(로그인 ID, LoginUserAuditorAware)과 같은 축이다.
        entity.updateProcessSe(PROC_SE_DONE, SecurityUtil.getCurrentLoginId().orElse("SYSTEM"));
    }

    /** 수신 이력을 검색 조건과 함께 한 페이지 조회한다. */
    @Transactional(readOnly = true)
    public Page<InstitutionCodeRecptnDto> selectInstitutionCodeRecptnList(@NonNull BaseSearchDto searchVO) {
        return selectInstitutionCodeRecptnList(searchVO, null);
    }

    @Transactional(readOnly = true)
    public Page<InstitutionCodeRecptnDto> selectInstitutionCodeRecptnList(@NonNull BaseSearchDto searchVO, String procSe) {
        Pageable pageable = required(searchVO.toPageable(RECEPTION_ORDER), "pageable 는 null 일 수 없습니다");
        String normalizedProcSe = normalizeFlag01(procSe, "처리 상태는 0(대기) 또는 1(완료)이어야 합니다.");
        String rawKeyword = searchVO.getSearchKeyword();
        String trimmed = (rawKeyword == null || rawKeyword.isBlank()) ? null : rawKeyword.trim();
        String pattern = trimmed == null ? null : "%" + escapeLike(trimmed.toLowerCase(Locale.ROOT)) + "%";
        return institutionCodeRecptnLogRepository
                .searchReceptions(pattern, normalizedProcSe, pageable)
                .map(this::toLogDto);
    }

    private static String normalizeFlag01(String value, String message) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String trimmed = value.trim();
        if (!"0".equals(trimmed) && !"1".equals(trimmed)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message);
        }
        return trimmed;
    }

    private static String escapeLike(String raw) {
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    public InstitutionCodeDto selectInstitutionCodeDetail(InstitutionCodeDto dto) {
        return institutionCodeRepository.findById(dto.getInstCd())
                .map(this::toDto)
                .orElseThrow(() -> new BusinessException(
                        CodeErrorCode.CODE_NOT_FOUND, "기관코드를 찾을 수 없습니다: " + dto.getInstCd()));
    }

    /**
     * 기관차수 물리 도메인 수N2(Integer, V2_19) → API 계약(String) 경계 변환.
     * V2_16(sys_log prcs_tm)과 동일 패턴 — DTO 는 String 유지로 Breaking Change 차단.
     * 원장 쓰기 경로가 없으므로 반대 방향(String → Integer) 변환은 두지 않는다.
     */
    private static String formatInstCycl(Integer instCycl) {
        return instCycl == null ? null : String.valueOf(instCycl);
    }

    private InstitutionCodeDto toDto(InstitutionCode entity) {
        return InstitutionCodeDto.builder()
                .instCd(entity.getInstCd())
                .allInstNm(entity.getAllInstNm())
                .lwstInstNm(entity.getLwstInstNm())
                .instAbbrNm(entity.getInstAbbrNm())
                .odr(entity.getOdr())
                .ord(entity.getOrd())
                .instCycl(formatInstCycl(entity.getInstCycl()))
                .topInstCd(entity.getTopInstCd())
                .uprInstCd(entity.getUprInstCd())
                .reprsInstCd(entity.getReprsInstCd())
                .instTypeLclsf(entity.getInstTypeLclsf())
                .instTypeMclsf(entity.getInstTypeMclsf())
                .instTypeSclsf(entity.getInstTypeSclsf())
                .telno(entity.getTelno())
                .faxNo(entity.getFaxNo())
                .crtYmd(entity.getCrtYmd())
                .ablYmd(entity.getAblYmd())
                .ablYn(entity.getAblYn())
                .chgYmd(entity.getChgYmd())
                .chgTm(entity.getChgTm())
                .crtrYmd(entity.getCrtrYmd())
                .sortOrdr(entity.getSortOrdr())
                .build();
    }

    private InstitutionCodeRecptnDto toLogDto(InstitutionCodeRecptnLog entity) {
        return InstitutionCodeRecptnDto.builder()
                .ocrnYmd(entity.getId().getOcrnYmd())
                .instCd(entity.getId().getInstCd())
                .jobSn(entity.getId().getJobSn())
                .chgSeCd(entity.getChgSeCd())
                .procSe(entity.getProcSe())
                .etcCd(entity.getEtcCd())
                .allInstNm(entity.getAllInstNm())
                .lwstInstNm(entity.getLwstInstNm())
                .instAbbrNm(entity.getInstAbbrNm())
                .odr(entity.getOdr())
                .ord(entity.getOrd())
                .instCycl(formatInstCycl(entity.getInstCycl()))
                .topInstCd(entity.getTopInstCd())
                .uprInstCd(entity.getUprInstCd())
                .reprsInstCd(entity.getReprsInstCd())
                .instTypeLclsf(entity.getInstTypeLclsf())
                .instTypeMclsf(entity.getInstTypeMclsf())
                .instTypeSclsf(entity.getInstTypeSclsf())
                .telno(entity.getTelno())
                .faxNo(entity.getFaxNo())
                .crtYmd(entity.getCrtYmd())
                .ablYmd(entity.getAblYmd())
                .ablYn(entity.getAblYn())
                .chgYmd(entity.getChgYmd())
                .chgTm(entity.getChgTm())
                .crtrYmd(entity.getCrtrYmd())
                .sortOrdr(entity.getSortOrdr())
                .crtDt(entity.getCrtDt())
                .frstRgtrId(entity.getFrstRgtrId())
                .build();
    }
}
