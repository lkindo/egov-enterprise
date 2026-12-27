package nuri.business.service.code;

import nuri.business.domain.code.AdministCode;
import nuri.business.domain.code.AdministCodeListFilter;
import nuri.business.repository.code.AdministCodeRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.code.dto.AdministCodeDto;
import nuri.business.domain.code.exception.CodeErrorCode;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AdministCodeService {
    /** 조상 사슬 순회 상한 — 깨진 데이터에서도 멈춘다. */
    private static final int MAX_HIERARCHY_DEPTH = 50;

    /**
     * 목록의 순서. 정렬 없는 쪽 나누기는 쪽 사이 순서가 정해지지 않아 같은 코드가 두 쪽에 나오거나 빠질 수 있다 —
     * 받은 정렬 뒤에 코드(고유키)를 붙여 순서를 고정한다.
     */
    private static final Sort LIST_ORDER = Sort.by(Sort.Direction.ASC, "admdstCd");


    private final AdministCodeRepository administCodeRepository;

    public Page<AdministCodeDto> getAdministCodeList(String searchWrd, Pageable pageable) {
        return getAdministCodeList(searchWrd, AdministCodeListFilter.empty(), pageable);
    }

    public Page<AdministCodeDto> getAdministCodeList(
            String searchWrd,
            AdministCodeListFilter filter,
            Pageable pageable) {
        Pageable ordered = PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(),
                pageable.getSort().and(LIST_ORDER));
        AdministCodeListFilter effective = filter == null ? AdministCodeListFilter.empty() : filter;
        String trimmed = (searchWrd == null || searchWrd.isBlank()) ? null : searchWrd.trim();
        Page<AdministCode> entities;
        if (trimmed == null && effective.isEmpty()) {
            entities = administCodeRepository.findAll(ordered);
        } else {
            String pattern = trimmed == null ? null : "%" + escapeLike(trimmed.toLowerCase(Locale.ROOT)) + "%";
            entities = administCodeRepository.searchAdministCodes(
                    pattern, effective.admdstSeCd(), effective.useYn(), ordered);
        }
        return entities.map(this::convertToDto);
    }

    private static String escapeLike(String raw) {
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    public AdministCodeDto getAdministCodeDetail(String code) {
        return convertToDto(findAdministCode(code));
    }

    // All hierarchy writers share one boundary, including create/delete, for depth and reference checks.
    // READ_COMMITTED ensures that reads after a lock wait see the preceding writer's commit.
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public String createAdministCode(AdministCodeDto dto, String userId) {
        SecurityUtil.assertPermission("ADMCODE_CREATE");
        administCodeRepository.lockHierarchy();

        // 등록은 신규 전용이다(클라이언트가 보낸 문자열 PK). V2_155 의 @Version 으로 새 엔티티는 판별되지만, 중복을 PK
        //   위반(500)이 아니라 이 안내로 알리려고 계층 잠금 안에서 존재를 먼저 확인한 뒤 insert(persist) 한다.
        //   null 은 조회 자체가 실패(500)하므로 건너뛴다 — 상위 판정을 지나면 아래 입력 검사가 400 으로 거부한다.
        if (dto.getAdmdstCd() != null && administCodeRepository.existsById(dto.getAdmdstCd())) {
            throw new BusinessException(CodeErrorCode.DUPLICATE_CODE,
                    "이미 등록된 행정구역 코드입니다: " + dto.getAdmdstCd());
        }
        assertHierarchy(dto.getAdmdstCd(), dto.getUpAdmdstCd(), null);
        // 입력 검사는 중복(409)·상위(400/404) 판정 뒤에 둔다 — 그 판정으로 거부되던 요청은 같은 응답을 받는다.
        assertCode(dto.getAdmdstCd());
        assertZoneName(dto.getAdmdstZoneNm());
        assertSectionCode(dto.getAdmdstSeCd());
        assertUseYn(dto.getUseYn());

        AdministCode entity = AdministCode.builder()
                .admdstCd(dto.getAdmdstCd())
                .admdstSeCd(dto.getAdmdstSeCd())
                .admdstZoneNm(dto.getAdmdstZoneNm())
                .upAdmdstCd(blankToNull(dto.getUpAdmdstCd()))
                .useYn(dto.getUseYn())
                .crtYmd(dto.getCrtYmd())
                .build();
        administCodeRepository.insert(entity);
        return entity.getAdmdstCd();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void updateAdministCode(String code, AdministCodeDto dto, String userId) {
        SecurityUtil.assertPermission("ADMCODE_UPDATE");
        administCodeRepository.lockHierarchy();

        AdministCode entity = findAdministCode(code);
        // 화면이 읽은 버전과 대조한다 — 다르면 다른 관리자가 먼저 고친 것이다(409, V2_155).
        EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        assertHierarchy(code, dto.getUpAdmdstCd(), entity.getUpAdmdstCd());
        // 구역명 검사는 대상(404)·버전(409)·상위(400/404) 판정 뒤에 둔다 — 그 판정으로 거부되던 요청은 같은 응답을 받는다.
        assertZoneName(dto.getAdmdstZoneNm());
        assertSectionCode(dto.getAdmdstSeCd());
        assertUseYn(dto.getUseYn());
        entity.update(dto.getAdmdstSeCd(), dto.getAdmdstZoneNm(), blankToNull(dto.getUpAdmdstCd()), dto.getUseYn(), userId);
    }

    /**
     * 행정구역 코드 삭제. <b>물리 삭제</b>라(공통코드 분류·그룹의 {@code useYn='N'} 논리 삭제와 다르다) 두 가지를 먼저 확인한다.
     *
     * <ol>
     *   <li>없는 코드는 조용히 성공하지 않고 {@code CODE_NOT_FOUND} 다.</li>
     *   <li>이 코드를 상위로 두는 하위 코드가 있으면 거부한다 — V2_102 의 자기참조 FK 도 참조 중인 부모 삭제를 막지만,
     *       서비스에서 먼저 확인해 하위 코드 건수와 함께 {@code RESOURCE_IN_USE} 를 반환한다.</li>
     * </ol>
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void deleteAdministCode(String code, Integer version) {
        SecurityUtil.assertPermission("ADMCODE_DELETE");
        administCodeRepository.lockHierarchy();

        AdministCode entity = findAdministCode(code);

        EntityVersions.assertCurrent(version, entity.getVersion());
        long children = administCodeRepository.countByUpAdmdstCd(code);
        if (children > 0) {
            throw new BusinessException(
                    CommonErrorCode.RESOURCE_IN_USE,
                    "하위 행정구역 코드 " + children + "건이 이 코드를 상위로 두고 있어 삭제할 수 없습니다. 먼저 하위 코드를 정리해 주세요.");
        }

        administCodeRepository.delete(entity);
    }

    private AdministCode findAdministCode(String code) {
        return administCodeRepository.findById(code)
                .orElseThrow(() -> new BusinessException(
                        CodeErrorCode.CODE_NOT_FOUND, "행정구역 코드를 찾을 수 없습니다: " + code));
    }

    private AdministCodeDto convertToDto(AdministCode entity) {
        return AdministCodeDto.builder()
                .admdstCd(entity.getAdmdstCd())
                .admdstSeCd(entity.getAdmdstSeCd())
                .admdstZoneNm(entity.getAdmdstZoneNm())
                .upAdmdstCd(nullToBlank(entity.getUpAdmdstCd()))
                // 컬럼은 NULL 을 허용한다(이관한 옛 행). 응답 계약은 필수 문자열이라 null 이면 목록 한 쪽 전체가 화면에서 거부된다 —
                //   빈 문자열(미지정)로 내보내고, Y·N 중 하나로 지어내지 않는다. 수정은 화면이 사용 여부를 고르게 한다.
                .useYn(nullToBlank(entity.getUseYn()))
                .crtYmd(entity.getCrtYmd())
                .ablYmd(entity.getAblYmd())
                .frstRgtrId(entity.getFrstRgtrId())
                .crtDt(entity.getCrtDt())
                .lastMdfrId(entity.getLastMdfrId())
                .mdfcnDt(entity.getMdfcnDt())
                .version(entity.getVersion())
                .build();
    }
    /**
     * "상위 없음"의 저장 표현과 응답 표현을 각각 고정한다.
     *
     * <p><b>저장은 NULL</b> — 화면은 최상위를 빈 문자열로 보내는데(등록 폼의 {@code upAdmdstCd} 기본값이 {@code ''}),
     * 빈 문자열은 NULL 이 아니므로 V2_102 가 추가한 {@code fk_tb_admdst_cd_up_admdst_cd} 가 그것을 거부해 상위 없는 시·도를
     * 등록할 수 없게 된다.
     *
     * <p><b>응답은 빈 문자열</b> — 프런트 목록 파서({@code CodeAdminService.requireAdministCode})가 {@code upAdmdstCd} 를
     * 문자열로 요구해, null 을 내보내면 행정코드 목록 화면 전체가 예외로 죽는다.
     */
    private static String blankToNull(String value) {
        return (value == null || value.isBlank()) ? null : value;
    }

    private static String nullToBlank(String value) {
        return value == null ? "" : value;
    }

    /**
     * 등록하는 코드는 비어 있지 않고 앞뒤 공백이 없어야 한다. 코드는 문자열 PK 라, 빈 코드는 고를 수 없는 행이 되고 앞뒤 공백을
     * 붙인 코드는 같은 코드처럼 보이는 다른 행이 된다. 요청 규칙(@NotBlank)으로 두지 않는 것은 수정 요청이 같은 DTO 를 쓰되
     * 코드를 경로에서 받기 때문이다.
     */
    private static void assertCode(String code) {
        if (code == null || code.isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "행정구역 코드를 입력해 주세요.");
        }
        if (!code.equals(code.strip())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "행정구역 코드 앞뒤에 공백을 넣을 수 없습니다.");
        }
    }

    /** 이름 없는 행정구역은 목록·선택 화면에서 고를 수 없는 빈 행이 된다. */
    private static void assertZoneName(String zoneName) {
        if (zoneName == null || zoneName.isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "행정구역명을 입력해 주세요.");
        }
    }

    /**
     * 구분 코드는 법정동(1)·행정동(2)만 쓴다. DTO 는 이관 행의 빈 값을 내보내는 조회 응답과 공용이라
     * DTO 패턴 대신 쓰기 경계에서 강제한다.
     */
    private static void assertSectionCode(String sectionCode) {
        if (!"1".equals(sectionCode) && !"2".equals(sectionCode)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "행정구역 구분 코드는 법정동(1) 또는 행정동(2)이어야 합니다.");
        }
    }

    /**
     * 사용 여부는 Y 또는 N 만 쓴다. DTO 는 이관된 옛 행의 빈 값을 빈 문자열로 내보내는 조회 응답과 공용이라
     * DTO 패턴 대신 쓰기 경계에서 강제한다.
     */
    private static void assertUseYn(String useYn) {
        if (!"Y".equals(useYn) && !"N".equals(useYn)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "사용 여부는 Y 또는 N이어야 합니다.");
        }
    }

    /**
     * 상위 행정구역 지정의 무결성 검사.
     *
     * <p>V2_102 의 자기참조 FK 는 새로 쓰는 부모 참조의 존재와 참조 중인 부모 삭제를 보호하지만
     * 순환은 막지 못한다. {@code NOT VALID} 로 추가하고 고아가 없는 경우에만 검증하므로,
     * 기존 데이터에는 존재하지 않는 조상을 가리키는 행이 남아 있을 수 있다.
     *
     * <p>⚠ 빈 값은 최상위다. 이 화면은 상위 없는 시·도를 등록할 수 있어야 하므로 그대로 통과시킨다
     * (상위 코드 필수 제약을 다시 걸지 않는다). 저장은 {@link #blankToNull}, 응답은
     * {@link #nullToBlank} 로 변환해 프런트 문자열 계약과 DB 의 NULL 표현을 함께 지킨다.
     *
     * <p>순환은 FK 로 막지 못한다. 조상 사슬을 거슬러 자기 자신에 닿으면 거부하며, 이미 순환이
     * 들어가 있는 데이터에서도 멈추도록 방문 집합과 깊이 상한을 함께 둔다. 새 상위 연결은 상한 안에
     * 검증을 끝내지 못하면 거부한다. 기존 상위를 유지하면 상한 초과에 따른 거부만 면제하며,
     * 탐색 중 발견한 순환 등 기존 검사는 유지한다.
     */
    private void assertHierarchy(String code, String upAdmdstCd, String currentUpAdmdstCd) {
        if (upAdmdstCd == null || upAdmdstCd.isBlank()) {
            return; // 최상위
        }
        if (upAdmdstCd.equals(code)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "자기 자신을 상위 행정구역으로 지정할 수 없습니다: " + code);
        }
        if (!administCodeRepository.existsById(upAdmdstCd)) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND,
                    "상위 행정구역 코드를 찾을 수 없습니다: " + upAdmdstCd);
        }
        Set<String> visited = new HashSet<>();
        String ancestor = upAdmdstCd;
        for (int depth = 0; depth < MAX_HIERARCHY_DEPTH && ancestor != null; depth++) {
            if (ancestor.equals(code)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "상위 행정구역이 순환합니다: " + code + " → " + upAdmdstCd);
            }
            if (!visited.add(ancestor)) {
                return; // 기존 데이터에 이미 있는 순환 — 이 요청이 만든 것이 아니므로 통과시킨다.
            }
            ancestor = administCodeRepository.findById(ancestor)
                    .map(AdministCode::getUpAdmdstCd)
                    .map(AdministCodeService::blankToNull)
                    .orElse(null);
        }
        if (ancestor != null && !upAdmdstCd.equals(currentUpAdmdstCd)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "상위 행정구역 계층이 " + MAX_HIERARCHY_DEPTH + "단계를 넘어 순환 여부를 확인할 수 없습니다: "
                            + code + " → " + upAdmdstCd);
        }
    }
}
