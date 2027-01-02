package nuri.business.service.event;

import nuri.business.domain.event.EventInfoRepository;
import nuri.business.domain.event.ExternalHr;
import nuri.business.domain.event.ExternalHrId;
import nuri.business.domain.event.ExternalHrRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.event.dto.ExternalHrDto;
import nuri.business.service.event.dto.ExternalHrListItemDto;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.validation.Ymd;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Arrays;
import java.util.HashMap;
import java.util.Objects;
import java.util.regex.Pattern;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class ExternalHrService {

    /** 받은 정렬(기본은 등록일) 뒤에 붙이는 고유키. 등록일이 같은 행이 쪽 경계에서 두 쪽에 나오거나 빠지지 않게 한다. */
    private static final Sort UNIQUE_TIE_BREAKER = Sort.by(Sort.Order.desc("evntSn"), Sort.Order.desc("otsdHrId"));

    private final ExternalHrRepository externalHrRepository;
    private final EventInfoRepository eventInfoRepository;
    private final SensitiveAuditPort sensitiveAuditPort;

    /**
     * 외부인사 목록 조회(페이징). evntSn·성명(name) 필터를 지원하며 민감 연락처·생년월일은 마스킹 DTO 로 반환한다.
     * 목록 응답은 컨트롤러에서 {@code PageResponse.of(...)} 로 표준화된다.
     */
    public Page<ExternalHrListItemDto> getExternalHrList(Long evntSn, String name, Pageable pageable) {
        Pageable page = PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(),
                pageable.getSort().and(UNIQUE_TIE_BREAKER));
        var rows = findExternalHrs(evntSn, name, page);
        if (rows.isEmpty() || !SecurityUtil.hasPermission("EVENT_READ")) {
            return rows.map(ExternalHrListItemDto::from);
        }
        var ids = rows.stream().map(ExternalHr::getEvntSn).distinct().toList();
        var eventNames = new HashMap<Long, String>();
        eventInfoRepository.findAllById(ids).forEach(event ->
                eventNames.put(event.getEvntSn(), event.getEvntNm()));
        return rows.map(hr -> ExternalHrListItemDto.from(hr, eventNames.get(hr.getEvntSn())));
    }

    private Page<ExternalHr> findExternalHrs(Long evntSn, String name, Pageable page) {
        String trimmed = name == null ? null : name.strip();
        boolean hasName = trimmed != null && !trimmed.isEmpty();
        if (evntSn != null && hasName) {
            return externalHrRepository.findByEvntSnAndOtsdHrNmContainingIgnoreCase(evntSn, trimmed, page);
        }
        if (evntSn != null) {
            return externalHrRepository.findByEvntSn(evntSn, page);
        }
        if (hasName) {
            return externalHrRepository.findByOtsdHrNmContainingIgnoreCase(trimmed, page);
        }
        return externalHrRepository.findAll(page);
    }

    /** 외부인사 단건 상세 조회(원문) — 복합키 도메인 좌표를 감사 원장에 남긴다. */
    @Transactional
    public ExternalHrDto getExternalHr(Long evntSn, String otsdHrId) {
        SecurityUtil.assertPermission("EXT_HR_READ");
        ExternalHr hr = findRequired(evntSn, otsdHrId);
        sensitiveAuditPort.recordMutation("EXTERNAL_HR_READ", auditTarget(hr.getEvntSn(), hr.getOtsdHrId()));
        return convertToDto(hr);
    }

    @Transactional
    public ExternalHrDto createExternalHr(ExternalHrDto dto) {
        SecurityUtil.assertPermission("EXT_HR_CREATE");
        String actorLoginId = currentLoginId();
        requireContactFormats(dto);
        if (dto.getEvntSn() == null || !eventInfoRepository.existsById(dto.getEvntSn())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "존재하지 않는 행사입니다.");
        }
        ExternalHrId id = new ExternalHrId(dto.getEvntSn(), dto.getOtsdHrId());
        if (externalHrRepository.existsById(id)) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "이미 등록된 외부인사입니다.");
        }
        ExternalHr hr = ExternalHr.builder()
                .evntSn(dto.getEvntSn())
                .otsdHrId(dto.getOtsdHrId())
                .otsdHrNm(dto.getOtsdHrNm())
                .gndrCd(dto.getGndrCd())
                .crTypeCd(dto.getCrTypeCd())
                .ogdpInstNm(dto.getOgdpInstNm())
                .brdtYmd(dto.getBrdtYmd())
                .areaNo(dto.getAreaNo())
                .mdTelno(dto.getMdTelno())
                .endTelno(dto.getEndTelno())
                .emlAddr(dto.getEmlAddr())
                .frstRgtrId(actorLoginId)
                .lastMdfrId(actorLoginId)
                .build();
        ExternalHr saved = externalHrRepository.save(hr);
        sensitiveAuditPort.recordMutation("EXTERNAL_HR_CREATE", auditTarget(saved.getEvntSn(), saved.getOtsdHrId()));
        return convertToDto(saved);
    }

    /**
     * 외부인사 수정 — 식별자(evntSn·otsdHrId)는 바꾸지 않는다.
     * 수정 권한에 더해 그 행의 등록자이거나 수정 대행 권한({@code EXT_HR_UPDATE_ALL})이 있어야 한다. 수정자는 요청 본문이
     * 아니라 인증 주체에서 fail-closed 로 해석한다({@link #currentLoginId()}) — 클라이언트가 스스로를 다른 사람이라
     * 주장할 수 없다.
     */
    @Transactional
    public ExternalHrDto updateExternalHr(Long evntSn, String otsdHrId, ExternalHrDto dto) {
        SecurityUtil.assertPermission("EXT_HR_UPDATE");
        requireContactFormats(dto);
        String actorLoginId = currentLoginId();
        ExternalHr hr = findRequired(evntSn, otsdHrId);
        assertUpdateOwnerOrAll(hr);
        EntityVersions.assertCurrent(dto.getVersion(), hr.getVersion());
        hr.update(dto.getGndrCd(), dto.getOtsdHrNm(), dto.getCrTypeCd(), dto.getOgdpInstNm(), dto.getBrdtYmd(),
                dto.getAreaNo(), dto.getMdTelno(), dto.getEndTelno(), dto.getEmlAddr(), actorLoginId);
        externalHrRepository.flush();
        sensitiveAuditPort.recordMutation("EXTERNAL_HR_UPDATE", auditTarget(evntSn, otsdHrId));
        return convertToDto(hr);
    }

    /**
     * 외부인사 삭제. 없는 대상은 RESOURCE_NOT_FOUND — 조용히 성공으로 끝내지 않는다. 삭제 권한에 더해 그 행의 등록자이거나
     * 삭제 대행 권한({@code EXT_HR_DELETE_ALL})이 있어야 한다.
     */
    @Transactional
    public void deleteExternalHr(Long evntSn, String otsdHrId, Integer version) {
        SecurityUtil.assertPermission("EXT_HR_DELETE");
        ExternalHr hr = findRequired(evntSn, otsdHrId);
        assertDeleteOwnerOrAll(hr);
        EntityVersions.assertCurrent(version, hr.getVersion());
        externalHrRepository.delete(hr);
        sensitiveAuditPort.recordMutation("EXTERNAL_HR_DELETE", auditTarget(evntSn, otsdHrId));
    }

    private static String auditTarget(Long evntSn, String otsdHrId) {
        return "EXTERNAL_HR:" + evntSn + ":" + otsdHrId;
    }

    // 도메인 조각이 점을 담지 않게 해 조각 경계가 하나로 정해진다 — `[^\s@]+\.[^\s@]+` 꼴은 점 위치를 여러 갈래로 시도해
    //   긴 입력에서 다항 시간 역추적이 된다(CodeQL java/polynomial-redos).
    private static final Pattern EMAIL = Pattern.compile("^[^\\s@]+@[^\\s@.]+(?:\\.[^\\s@.]+)+$");
    private static final Pattern TELNO_PART = Pattern.compile("^\\d{1,4}$");

    /**
     * 값이 있을 때의 형식만 본다(2026-11-14). 화면(ExternalHrClient)은 이메일 형식과 전화번호 숫자를 검사하지만 서버는 길이만 봐서,
     * API·이관으로 들어온 값은 형식이 틀린 채 저장됐다. 필수 여부는 강제하지 않는다 — 최소 필드만 가진 행도 고칠 수 있어야 한다는
     * 규칙을 지킨다(그 필수는 서버 DTO·엔티티·물리 컬럼 어디에도 없다).
     */
    private static void requireContactFormats(ExternalHrDto dto) {
        if (filled(dto.getBrdtYmd())) {
            if (dto.getBrdtYmd().contains("*")) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "마스킹된 생년월일은 그대로 저장할 수 없습니다.");
            }
            Ymd.validateCompatible(dto.getBrdtYmd());
        }
        if (filled(dto.getEmlAddr())) {
            if (dto.getEmlAddr().contains("*") || !EMAIL.matcher(dto.getEmlAddr()).matches()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이메일 형식이 올바르지 않습니다.");
            }
        }
        for (String part : Arrays.asList(dto.getAreaNo(), dto.getMdTelno(), dto.getEndTelno())) {
            if (filled(part) && !TELNO_PART.matcher(part).matches()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "전화번호는 숫자만 입력해 주세요.");
            }
        }
    }

    private static boolean filled(String value) {
        return value != null && !value.isBlank();
    }

    private ExternalHr findRequired(Long evntSn, String otsdHrId) {
        return externalHrRepository
                .findById(new ExternalHrId(Objects.requireNonNull(evntSn), Objects.requireNonNull(otsdHrId)))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    private String currentLoginId() {
        return SecurityUtil.getCurrentLoginId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
    }

    // 등록자는 그 행을 등록한 사람의 로그인 아이디다(행사의 등록자가 아니다). 등록자가 비어 있는 행은 대행 권한 보유자만 다룬다.
    private static void assertUpdateOwnerOrAll(ExternalHr hr) {
        SecurityUtil.assertOwnerOrPermission(hr.getFrstRgtrId(), "EXT_HR_UPDATE_ALL");
    }

    private static void assertDeleteOwnerOrAll(ExternalHr hr) {
        SecurityUtil.assertOwnerOrPermission(hr.getFrstRgtrId(), "EXT_HR_DELETE_ALL");
    }

    private ExternalHrDto convertToDto(ExternalHr hr) {
        return ExternalHrDto.builder()
                .evntSn(hr.getEvntSn())
                .otsdHrId(hr.getOtsdHrId())
                .otsdHrNm(hr.getOtsdHrNm())
                .gndrCd(hr.getGndrCd())
                .crTypeCd(hr.getCrTypeCd())
                .ogdpInstNm(hr.getOgdpInstNm())
                .brdtYmd(hr.getBrdtYmd())
                .areaNo(hr.getAreaNo())
                .mdTelno(hr.getMdTelno())
                .endTelno(hr.getEndTelno())
                .emlAddr(hr.getEmlAddr())
                .frstRgtrId(hr.getFrstRgtrId())
                .crtDt(hr.getCrtDt())
                .lastMdfrId(hr.getLastMdfrId())
                .mdfcnDt(hr.getMdfcnDt())
                .version(hr.getVersion())
                .build();
    }
}
