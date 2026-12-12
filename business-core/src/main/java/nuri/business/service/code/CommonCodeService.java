package nuri.business.service.code;
import nuri.business.domain.code.exception.CodeErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.code.CommonCode;
import nuri.business.domain.code.CommonCodeRepository;
import nuri.business.service.code.dto.CommonCodeDto;
import nuri.business.service.code.dto.CommonCodeMapper;
import nuri.business.security.util.SecurityUtil;

import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.List;
import java.util.stream.Collectors;
import nuri.business.domain.code.CommonCodeCategory;
import nuri.business.domain.code.CommonCodeChange;
import nuri.business.domain.code.CommonCodeChangeRepository;
import nuri.business.domain.code.CommonCodeCategoryRepository;
import nuri.business.domain.code.CommonCodeGroup;
import nuri.business.domain.code.CommonCodeGroupRepository;
import nuri.business.service.code.dto.CmmnClCodeDto;
import nuri.business.service.code.dto.CmmnCodeDto;
import nuri.business.service.code.dto.CmmnCodeHierarchyDto;
import nuri.business.service.code.dto.CmmnDetailCodeDto;
import nuri.business.domain.common.BaseSearchDto;
import nuri.foundation.core.util.EntityVersions;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.jspecify.annotations.NonNull;

@Service
@Slf4j
@Transactional(readOnly = true)
public class CommonCodeService extends BaseAbstractService {

        private final CommonCodeRepository commonCodeRepository;
        private final CommonCodeCategoryRepository commonCodeCategoryRepository;
        private final CommonCodeGroupRepository commonCodeGroupRepository;
        private final CommonCodeMapper commonCodeMapper;
        private final CommonCodeChangeRepository changeRepository;
        private final CommonCodeUsageCatalog usageCatalog;

        public CommonCodeService(CommonCodeRepository commonCodeRepository,
                        CommonCodeCategoryRepository commonCodeCategoryRepository,
                        CommonCodeGroupRepository commonCodeGroupRepository,
                        CommonCodeMapper commonCodeMapper,
                        CommonCodeChangeRepository changeRepository,
                        CommonCodeUsageCatalog usageCatalog) {
                this.commonCodeRepository = required(commonCodeRepository, "CommonCodeRepository 는 null 일 수 없습니다");
                this.commonCodeCategoryRepository = required(commonCodeCategoryRepository,
                                "CommonCodeCategoryRepository 는 null 일 수 없습니다");
                this.commonCodeGroupRepository = required(commonCodeGroupRepository,
                                "CommonCodeGroupRepository 는 null 일 수 없습니다");
                this.commonCodeMapper = required(commonCodeMapper, "CommonCodeMapper 는 null 일 수 없습니다");
                this.changeRepository = required(changeRepository, "CommonCodeChangeRepository 는 null 일 수 없습니다");
                this.usageCatalog = required(usageCatalog, "CommonCodeUsageCatalog 는 null 일 수 없습니다");
        }

        // --- 변경 이력 ---
        // 코드 행은 최종 수정자·일시만 덮어쓰므로, 누가 언제 명칭을 바꾸거나 쓰지 않게 했는지 따로 남긴다.
        // 변경과 같은 트랜잭션에서 한 건씩 남긴다 — 변경이 롤백되면 이력도 남지 않는다. 바뀐 값이 없으면 남기지 않는다.

        private static final int CHANGE_TEXT_MAX = 4000;

        /** 코드 계층 일괄 저장 한 번의 항목 상한. 화면은 옮긴 그룹만 보낸다. */
        public static final int MAX_HIERARCHY_BATCH_SIZE = 500;

        private static String codeSummary(String name, String explanation, String useYn) {
                return "명칭: " + (name == null ? "" : name)
                                + " / 설명: " + (explanation == null ? "" : explanation)
                                + " / 사용: " + (useYn == null ? "" : useYn);
        }

        private static String changedItems(String beforeName, String beforeExpln, String beforeUse,
                        String afterName, String afterExpln, String afterUse) {
                List<String> items = new java.util.ArrayList<>();
                if (!java.util.Objects.equals(beforeName, afterName)) items.add("명칭");
                if (!java.util.Objects.equals(beforeExpln, afterExpln)) items.add("설명");
                if (!java.util.Objects.equals(beforeUse, afterUse)) items.add("사용 여부");
                return String.join("·", items);
        }

        private static String clip(String value) {
                return value == null || value.length() <= CHANGE_TEXT_MAX ? value : value.substring(0, CHANGE_TEXT_MAX);
        }

        private void recordChange(String target, String type, String clsfCd, String cdId, String dtlCd,
                        String item, String before, String after) {
                changeRepository.save(CommonCodeChange.builder()
                                .chgTrgtTypeCd(target)
                                .chgTypeCd(type)
                                .clsfCd(clsfCd)
                                .cdId(cdId)
                                .dtlCd(dtlCd)
                                .chgArtclNm(item)
                                .chgBfrCn(clip(before))
                                .chgAftrCn(clip(after))
                                .chgUserIdntfr(SecurityUtil.getCurrentEsntlId().orElse(null))
                                .frstRgtrId(SecurityUtil.getCurrentLoginId().orElse("SYSTEM"))
                                .crtDt(java.time.LocalDateTime.now())
                                .build());
        }

        /*
         * 그룹의 '사용' 상세 코드. 캐시를 두지 않는다 — 로컬 캐시는 쓴 인스턴스만 비워, 서버가 여러 대면 다른 인스턴스가 옛 목록으로
         * 결재 업무 구분을 검증·표시한다(사용 안 함으로 바꾼 코드로 상신이 통과하거나 새 코드가 거부된다). 소비처는 결재(COM075)
         * 하나이고 요청마다 한 번, (cd_id, use_yn) 조건으로 기본 키 앞부분을 쓰는 수십 행 이하의 조회라 무시할 비용이다. 다시 캐시를
         * 둔다면 인스턴스 사이 무효화(공유 캐시·버전 키)를 함께 둔다.
         *
         * 그룹과 그 분류가 '사용' 일 때만 상세 코드를 준다. 관리 화면은 분류가 사용 안 함인 그룹, 그룹이 사용 안 함인 상세 코드를
         * 목록에서 감추므로(CommonCodeGroupRepositoryImpl·CommonCodeRepositoryImpl), 상세 코드의 사용 여부만 보면 관리자가 볼 수도
         * 고칠 수도 없는 코드를 업무(결재 업무 구분)가 계속 쓴다. 순서는 상세 코드 순으로 고정한다 — 순서 없는 조회는 DB 와 실행
         * 계획에 따라 선택 목록의 순서가 바뀐다.
         */
        @Transactional(readOnly = true)
        public List<CommonCodeDto> getCodesByGroup(@NonNull String codeGroupId) {
                String groupId = required(codeGroupId, "codeGroupId 는 null 일 수 없습니다");
                boolean inUse = commonCodeGroupRepository.findById(groupId)
                                .filter(group -> "Y".equals(group.getUseYn()))
                                .flatMap(group -> group.getClsfCd() == null ? java.util.Optional.<CommonCodeCategory>empty()
                                                : commonCodeCategoryRepository.findById(group.getClsfCd()))
                                .filter(category -> "Y".equals(category.getUseYn()))
                                .isPresent();
                if (!inUse) {
                        return List.of();
                }
                return commonCodeRepository
                                .findByCdIdAndUseYn(groupId, "Y")
                                .stream()
                                .sorted(java.util.Comparator.comparing(CommonCode::getDtlCd))
                                .map(commonCodeMapper::toDto)
                                .collect(Collectors.toList());
        }

        // --- 공통분류코드 (CmmnClCode) ---

        public List<CmmnClCodeDto> selectCmmnClCodeList(@NonNull BaseSearchDto searchVO) {
                Pageable pageable = searchVO.toPageable();
                Page<CommonCodeCategory> page = commonCodeCategoryRepository.searchCommonCodeCategories(
                                searchVO.getSearchCondition(), searchVO.getSearchKeyword(),
                                required(pageable, "pageable 는 null 일 수 없습니다"));
                return page.getContent().stream().map(this::toDto).collect(Collectors.toList());
        }

        public int selectCmmnClCodeListTotCnt(@NonNull BaseSearchDto searchVO) {
                Pageable pageable = PageRequest.of(0, 1);
                return (int) commonCodeCategoryRepository.searchCommonCodeCategories(
                                searchVO.getSearchCondition(), searchVO.getSearchKeyword(), pageable)
                                .getTotalElements();
        }

        public CmmnClCodeDto selectCmmnClCodeDetail(@NonNull CmmnClCodeDto dto) {
                return commonCodeCategoryRepository
                                .findById(required(dto.getClsfCd(), "dto.getClsfCd() 는 null 일 수 없습니다"))
                                .map(this::toDto)
                                .orElseThrow(() -> new BusinessException(
                                                CodeErrorCode.CODE_NOT_FOUND,
                                                "공통분류코드를 찾을 수 없습니다: " + dto.getClsfCd()));
        }

        @Transactional
        public void insertCmmnClCode(@NonNull CmmnClCodeDto dto) {
                SecurityUtil.assertPermission("CODE_CREATE");

                // 식별자와 이름은 빈 문자열·공백만으로도 받지 않는다(400) — DTO 는 길이만 재고 이름 열에는 NOT NULL 이 없다.
                String clsfCd = notBlank(dto.getClsfCd(), "dto.getClsfCd() 는 비어 있을 수 없습니다");
                if (commonCodeCategoryRepository.existsById(clsfCd)) {
                        throw new BusinessException(CodeErrorCode.DUPLICATE_CODE);
                }
                CommonCodeCategory entity = CommonCodeCategory.builder()
                                .clsfCd(clsfCd)
                                .clsfCdNm(notBlank(dto.getClsfCdNm(), "dto.getClsfCdNm() 는 비어 있을 수 없습니다"))
                                .clsfCdExpln(dto.getClsfCdExpln())
                                .useYn(dto.getUseYn())
                                .build();
                commonCodeCategoryRepository.insert(required(entity, "entity 는 null 일 수 없습니다"));
                recordChange("CLSF", "ADD", entity.getClsfCd(), null, null, "분류 등록", null,
                                codeSummary(entity.getClsfCdNm(), entity.getClsfCdExpln(), entity.getUseYn()));
        }

        @Transactional
        public void updateCmmnClCode(@NonNull CmmnClCodeDto dto) {
                SecurityUtil.assertPermission("CODE_UPDATE");

                // 없는 분류를 고치면 조용히 성공하지 않고 404 다.
                CommonCodeCategory entity = commonCodeCategoryRepository
                                .findById(required(dto.getClsfCd(), "dto.getClsfCd() 는 null 일 수 없습니다"))
                                .orElseThrow(() -> categoryNotFound(dto.getClsfCd()));
                // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다.
                EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
                String bfrNm = entity.getClsfCdNm(), bfrExpln = entity.getClsfCdExpln(), bfrUse = entity.getUseYn();
                entity.update(notBlank(dto.getClsfCdNm(), "dto.getClsfCdNm() 는 비어 있을 수 없습니다"),
                                dto.getClsfCdExpln(),
                                dto.getUseYn(),
                                dto.getLastMdfrId());
                String items = changedItems(bfrNm, bfrExpln, bfrUse,
                                entity.getClsfCdNm(), entity.getClsfCdExpln(), entity.getUseYn());
                if (!items.isEmpty()) {
                        recordChange("CLSF", "UPDATE", entity.getClsfCd(), null, null, items,
                                        codeSummary(bfrNm, bfrExpln, bfrUse),
                                        codeSummary(entity.getClsfCdNm(), entity.getClsfCdExpln(), entity.getUseYn()));
                }
        }

        @Transactional
        public void deleteCmmnClCode(@NonNull CmmnClCodeDto dto) {
                SecurityUtil.assertPermission("CODE_DELETE");

                // 없는 분류를 지우면 조용히 성공하지 않고 404 다.
                CommonCodeCategory category = commonCodeCategoryRepository
                                .findById(required(dto.getClsfCd(), "dto.getClsfCd() 는 null 일 수 없습니다"))
                                .orElseThrow(() -> categoryNotFound(dto.getClsfCd()));
                String bfrUse = category.getUseYn();
                category.delete();
                if (!java.util.Objects.equals(bfrUse, category.getUseYn())) recordChange("CLSF", "REMOVE", category.getClsfCd(), null, null, "분류 삭제(사용 안 함)",
                                "사용: " + bfrUse, "사용: " + category.getUseYn());
        }

        private static BusinessException categoryNotFound(String clsfCd) {
                return new BusinessException(CodeErrorCode.CODE_NOT_FOUND, "공통분류코드를 찾을 수 없습니다: " + clsfCd);
        }

        private CmmnClCodeDto toDto(CommonCodeCategory entity) {
                return CmmnClCodeDto.builder()
                                .clsfCd(entity.getClsfCd())
                                .clsfCdNm(entity.getClsfCdNm())
                                .clsfCdExpln(entity.getClsfCdExpln())
                                .useYn(entity.getUseYn())
                                .frstRgtrId(entity.getFrstRgtrId())
                                .lastMdfrId(entity.getLastMdfrId())
                                .version(entity.getVersion())
                                .build();
        }

        // --- 공통코드 (CmmnCode) ---

        public List<CmmnCodeDto> selectCmmnCodeList(@NonNull BaseSearchDto searchVO) {
                Pageable pageable = searchVO.toPageable();
                Page<nuri.business.domain.code.CommonCodeGroupProjection> page = commonCodeGroupRepository
                                .searchCommonCodeGroups(
                                                searchVO.getSearchCondition(), searchVO.getSearchKeyword(),
                                                required(pageable, "pageable 는 null 일 수 없습니다"));
                return page.getContent().stream().map(this::toDto).collect(Collectors.toList());
        }

        public int selectCmmnCodeListTotCnt(@NonNull BaseSearchDto searchVO) {
                Pageable pageable = PageRequest.of(0, 1);
                return (int) commonCodeGroupRepository.searchCommonCodeGroups(
                                searchVO.getSearchCondition(), searchVO.getSearchKeyword(), pageable)
                                .getTotalElements();
        }

        public CmmnCodeDto selectCmmnCodeDetail(@NonNull CmmnCodeDto dto) {
                return commonCodeGroupRepository.findById(required(dto.getCdId(), "dto.getCdId() 는 null 일 수 없습니다"))
                                .map(this::toDto)
                                .orElseThrow(() -> new BusinessException(
                                                CodeErrorCode.CODE_NOT_FOUND,
                                                "공통코드를 찾을 수 없습니다: " + dto.getCdId()));
        }

        @Transactional
        public void insertCmmnCode(@NonNull CmmnCodeDto dto) {
                SecurityUtil.assertPermission("CODE_CREATE");

                String cdId = notBlank(dto.getCdId(), "dto.getCdId() 는 비어 있을 수 없습니다");
                if (commonCodeGroupRepository.existsById(cdId)) {
                        throw new BusinessException(CodeErrorCode.DUPLICATE_CODE);
                }
                // 소속 분류가 실제로 있어야 한다 — 일괄 계층 저장(updateCmmnCodeHierarchy)과 같은 검사다. tb_com_cd.clsf_cd
                //   에는 FK 가 없고 관리 목록은 분류와 inner join 하므로, 없는 분류로 등록한 그룹은 목록에서 조용히 사라진다.
                String clsfCd = required(dto.getClsfCd(), "dto.getClsfCd() 는 null 일 수 없습니다");
                if (!commonCodeCategoryRepository.existsById(clsfCd)) {
                        throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND,
                                        "상위 분류코드가 존재하지 않습니다: " + clsfCd);
                }
                CommonCodeGroup entity = CommonCodeGroup.builder()
                                .cdId(cdId)
                                .cdIdNm(notBlank(dto.getCdIdNm(), "dto.getCdIdNm() 는 비어 있을 수 없습니다"))
                                .cdIdExpln(dto.getCdIdExpln())
                                .clsfCd(clsfCd)
                                .useYn(dto.getUseYn())
                                .build();
                commonCodeGroupRepository.insert(required(entity, "entity 는 null 일 수 없습니다"));
                recordChange("CODE", "ADD", entity.getClsfCd(), entity.getCdId(), null, "그룹 등록", null,
                                codeSummary(entity.getCdIdNm(), entity.getCdIdExpln(), entity.getUseYn()));
        }

        @Transactional
        public void updateCmmnCode(@NonNull CmmnCodeDto dto) {
                SecurityUtil.assertPermission("CODE_UPDATE");

                // 없는 그룹을 고치면 404, 읽은 버전이 다르면 409 다(분류 코드와 같은 규칙).
                CommonCodeGroup entity = commonCodeGroupRepository
                                .findById(required(dto.getCdId(), "dto.getCdId() 는 null 일 수 없습니다"))
                                .orElseThrow(() -> groupNotFound(dto.getCdId()));
                EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
                String bfrNm = entity.getCdIdNm(), bfrExpln = entity.getCdIdExpln(), bfrUse = entity.getUseYn();
                entity.update(notBlank(dto.getCdIdNm(), "dto.getCdIdNm() 는 비어 있을 수 없습니다"),
                                dto.getCdIdExpln(),
                                dto.getUseYn(),
                                dto.getLastMdfrId());
                String items = changedItems(bfrNm, bfrExpln, bfrUse,
                                entity.getCdIdNm(), entity.getCdIdExpln(), entity.getUseYn());
                if (!items.isEmpty()) {
                        recordChange("CODE", "UPDATE", entity.getClsfCd(), entity.getCdId(), null, items,
                                        codeSummary(bfrNm, bfrExpln, bfrUse),
                                        codeSummary(entity.getCdIdNm(), entity.getCdIdExpln(), entity.getUseYn()));
                }
        }

        private static BusinessException groupNotFound(String cdId) {
                return new BusinessException(CodeErrorCode.CODE_NOT_FOUND, "공통코드를 찾을 수 없습니다: " + cdId);
        }

        /**
         * 코드 탐색기 편집(드래그앤드롭) 결과를 일괄 반영한다. 코드그룹의 소속 분류(clsfCd)만 갱신하며
         * 명칭·설명·사용여부는 건드리지 않는다.
         *
         * <p>순환 참조는 분류(tb_com_clsf_cd)와 코드그룹(tb_com_cd)이 서로 다른 테이블인 2단 고정 계층이라
         * 구조적으로 발생하지 않지만, 잘못된 payload 로 인한 자기참조·유령 부모는 아래에서 명시적으로 막는다.
         *
         * <p>항목마다 화면이 읽은 버전과 대조한다 — 대조하지 않으면 화면을 연 뒤 다른 관리자가 옮기거나 고친 그룹을 낡은 화면의
         * 저장이 조용히 되돌린다(409). 모든 항목을 검증·대조한 뒤에야 바꾼다(부서 계층 저장과 같은 순서).
         */
        @Transactional
        public void updateCmmnCodeHierarchy(List<CmmnCodeHierarchyDto> items) {
                SecurityUtil.assertPermission("CODE_UPDATE");
                if (items == null || items.isEmpty()) {
                        return;
                }
                if (items.size() > MAX_HIERARCHY_BATCH_SIZE || items.stream().anyMatch(java.util.Objects::isNull)) {
                        throw new BusinessException(
                                        CommonErrorCode.INVALID_INPUT_VALUE,
                                        "코드 계층 일괄 저장 항목이 유효하지 않거나 허용 건수(" + MAX_HIERARCHY_BATCH_SIZE + "건)를 초과합니다.");
                }
                // 항목마다 분류 존재 확인·그룹 조회를 따로 보내면 문장 수가 항목 수의 두 배가 된다(500건이면 1,000번 왕복).
                //   한 번씩 묶어 읽고, 아래 검사는 항목 순서대로 그대로 해 같은 입력에 같은 오류를 낸다. 묶어 읽은 결과에서 빗나간 값만
                //   예전처럼 한 건씩 다시 묻는다 — 뒤 공백을 무시하는 DB 처럼 DB 의 같음과 Java 의 같음이 다를 때도 판정이 그대로다.
                java.util.Set<String> existingCategories = commonCodeCategoryRepository
                                .findAllById(nonBlankIds(items, CmmnCodeHierarchyDto::getClsfCd)).stream()
                                .map(CommonCodeCategory::getClsfCd)
                                .collect(java.util.stream.Collectors.toSet());
                java.util.Map<String, CommonCodeGroup> groups = new java.util.HashMap<>();
                commonCodeGroupRepository.findAllById(nonBlankIds(items, CmmnCodeHierarchyDto::getCdId))
                                .forEach(group -> groups.put(group.getCdId(), group));
                java.util.Map<String, CommonCodeGroup> targets = new java.util.LinkedHashMap<>();
                for (CmmnCodeHierarchyDto item : items) {
                        String cdId = item.getCdId();
                        String clsfCd = item.getClsfCd();

                        // @Valid 는 List 원소까지 캐스케이드되지 않으므로(컨트롤러 애노테이션은 문서화 의도) 여기서 실검증한다.
                        if (cdId == null || cdId.isBlank()) {
                                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "코드 ID 는 필수입니다.");
                        }
                        // 분류가 비면 트리에서 사라져(목록이 clsfCd 로 매칭) 조용한 데이터 유실이 된다. 루트 이동은 허용하지 않는다.
                        if (clsfCd == null || clsfCd.isBlank()) {
                                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                                                "코드그룹은 반드시 분류코드에 소속되어야 합니다: " + cdId);
                        }
                        if (clsfCd.equals(cdId)) {
                                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                                                "자기 자신을 상위 분류로 지정할 수 없습니다: " + cdId);
                        }
                        if (!existingCategories.contains(clsfCd) && !commonCodeCategoryRepository.existsById(clsfCd)) {
                                throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND,
                                                "상위 분류코드가 존재하지 않습니다: " + clsfCd);
                        }

                        if (targets.containsKey(cdId)) {
                                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                                                "같은 코드그룹은 한 번만 지정할 수 있습니다: " + cdId);
                        }
                        CommonCodeGroup entity = groups.containsKey(cdId) ? groups.get(cdId)
                                        : commonCodeGroupRepository.findById(cdId).orElseThrow(() -> new BusinessException(
                                                        CodeErrorCode.CODE_NOT_FOUND, "코드그룹이 존재하지 않습니다: " + cdId));
                        EntityVersions.assertCurrent(item.getVersion(), entity.getVersion());
                        targets.put(cdId, entity);
                }
                for (CmmnCodeHierarchyDto item : items) {
                        CommonCodeGroup entity = targets.get(item.getCdId());
                        String clsfCd = item.getClsfCd();
                        String bfrClsf = entity.getClsfCd();
                        entity.updateClassification(clsfCd);
                        if (!java.util.Objects.equals(bfrClsf, clsfCd)) {
                                recordChange("CODE", "UPDATE", clsfCd, item.getCdId(), null, "소속 분류",
                                                "분류: " + bfrClsf, "분류: " + clsfCd);
                        }
                }
        }

        private static java.util.Set<String> nonBlankIds(List<CmmnCodeHierarchyDto> items,
                        java.util.function.Function<CmmnCodeHierarchyDto, String> id) {
                return items.stream().map(id).filter(value -> value != null && !value.isBlank())
                                .collect(java.util.stream.Collectors.toSet());
        }

        @Transactional
        public void deleteCmmnCode(@NonNull CmmnCodeDto dto) {
                SecurityUtil.assertPermission("CODE_DELETE");

                // 없는 그룹을 지우면 조용히 성공하지 않고 404 다.
                CommonCodeGroup group = commonCodeGroupRepository
                                .findById(required(dto.getCdId(), "dto.getCdId() 는 null 일 수 없습니다"))
                                .orElseThrow(() -> groupNotFound(dto.getCdId()));
                String bfrUse = group.getUseYn();
                group.delete();
                if (!java.util.Objects.equals(bfrUse, group.getUseYn())) recordChange("CODE", "REMOVE", group.getClsfCd(), group.getCdId(), null, "그룹 삭제(사용 안 함)",
                                "사용: " + bfrUse, "사용: " + group.getUseYn());
        }

        private CmmnCodeDto toDto(nuri.business.domain.code.CommonCodeGroupProjection projection) {
                return CmmnCodeDto.builder()
                                .cdId(projection.getCdId())
                                .cdIdNm(projection.getCdIdNm())
                                .cdIdExpln(projection.getCdIdExpln())
                                .clsfCd(projection.getClsfCd())
                                .clsfCdNm(projection.getClsfCdNm())
                                .useYn(projection.getUseYn())
                                .version(projection.getVersion())
                                .usages(usageCatalog.usagesOf(projection.getCdId()))
                                .build();
        }

        private CmmnCodeDto toDto(CommonCodeGroup entity) {
                String clCodeNm = commonCodeCategoryRepository
                                .findById(required(entity.getClsfCd(), "entity.getClsfCd() 는 null 일 수 없습니다"))
                                .map(cat -> cat.getClsfCdNm()).orElse("");
                return CmmnCodeDto.builder()
                                .cdId(entity.getCdId())
                                .cdIdNm(entity.getCdIdNm())
                                .cdIdExpln(entity.getCdIdExpln())
                                .clsfCd(entity.getClsfCd())
                                .clsfCdNm(clCodeNm)
                                .useYn(entity.getUseYn())
                                .frstRgtrId(entity.getFrstRgtrId())
                                .lastMdfrId(entity.getLastMdfrId())
                                .version(entity.getVersion())
                                .usages(usageCatalog.usagesOf(entity.getCdId()))
                                .build();
        }

        // --- 공통상세코드 (CmmnDetailCode) ---

        public List<CmmnDetailCodeDto> selectCmmnDetailCodeList(@NonNull BaseSearchDto searchVO) {
                Pageable pageable = searchVO.toPageable();
                Page<nuri.business.domain.code.CommonCodeDetailProjection> page = commonCodeRepository
                                .searchCommonCodeDetails(
                                                searchVO.getSearchCondition(), searchVO.getSearchKeyword(),
                                                required(pageable, "pageable 는 null 일 수 없습니다"));
                return page.getContent().stream().map(this::toDto).collect(Collectors.toList());
        }

        public int selectCmmnDetailCodeListTotCnt(@NonNull BaseSearchDto searchVO) {
                Pageable pageable = PageRequest.of(0, 1);
                return (int) commonCodeRepository.searchCommonCodeDetails(
                                searchVO.getSearchCondition(), searchVO.getSearchKeyword(), pageable)
                                .getTotalElements();
        }

        public CmmnDetailCodeDto selectCmmnDetailCodeDetail(@NonNull CmmnDetailCodeDto dto) {
                return commonCodeRepository
                                .findById(required(
                                                new nuri.business.domain.code.CommonCodeId(
                                                                dto.getCdId(), dto.getDtlCd()),
                                                "CommonCodeId 는 null 일 수 없습니다"))
                                .map(this::toDto)
                                .orElseThrow(() -> new BusinessException(
                                                CodeErrorCode.CODE_NOT_FOUND,
                                                "공통상세코드를 찾을 수 없습니다: " + dto.getCdId() + "/" + dto.getDtlCd()));
        }

        @Transactional
        public void insertCmmnDetailCode(@NonNull CmmnDetailCodeDto dto) {
                SecurityUtil.assertPermission("CODE_CREATE");

                String cdId = notBlank(dto.getCdId(), "dto.getCdId() 는 비어 있을 수 없습니다");
                String dtlCd = notBlank(dto.getDtlCd(), "dto.getDtlCd() 는 비어 있을 수 없습니다");
                if (commonCodeRepository.existsById(new nuri.business.domain.code.CommonCodeId(cdId, dtlCd))) {
                        throw new BusinessException(CodeErrorCode.DUPLICATE_CODE);
                }
                // 소속 그룹이 실제로 있어야 한다 — 그룹 등록이 분류를 확인하는 것과 같은 검사다. 없는 그룹이면 외래키 위반으로
                //   넘기지 않고 404 로 알린다.
                if (!commonCodeGroupRepository.existsById(cdId)) {
                        throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND,
                                        "상위 코드그룹이 존재하지 않습니다: " + cdId);
                }
                CommonCode entity = CommonCode.builder()
                                .cdId(cdId)
                                .dtlCd(dtlCd)
                                .dtlCdNm(notBlank(dto.getDtlCdNm(), "dto.getDtlCdNm() 는 비어 있을 수 없습니다"))
                                .dtlCdExpln(dto.getDtlCdExpln())
                                .useYn(dto.getUseYn())
                                .build();
                commonCodeRepository.insert(required(entity, "entity 는 null 일 수 없습니다"));
                recordChange("DTL", "ADD", null, entity.getCdId(), entity.getDtlCd(), "상세 코드 등록", null,
                                codeSummary(entity.getDtlCdNm(), entity.getDtlCdExpln(), entity.getUseYn()));
        }

        @Transactional
        public void updateCmmnDetailCode(@NonNull CmmnDetailCodeDto dto) {
                SecurityUtil.assertPermission("CODE_UPDATE");

                // 없는 상세 코드를 고치면 404, 읽은 버전이 다르면 409 다(분류·그룹과 같은 규칙).
                CommonCode entity = commonCodeRepository
                                .findById(required(
                                                new nuri.business.domain.code.CommonCodeId(
                                                                dto.getCdId(), dto.getDtlCd()),
                                                "CommonCodeId 는 null 일 수 없습니다"))
                                .orElseThrow(() -> detailNotFound(dto.getCdId(), dto.getDtlCd()));
                EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
                String bfrNm = entity.getDtlCdNm(), bfrExpln = entity.getDtlCdExpln(), bfrUse = entity.getUseYn();
                entity.update(notBlank(dto.getDtlCdNm(), "dto.getDtlCdNm() 는 비어 있을 수 없습니다"),
                                dto.getDtlCdExpln(),
                                dto.getUseYn(),
                                dto.getLastMdfrId());
                String items = changedItems(bfrNm, bfrExpln, bfrUse,
                                entity.getDtlCdNm(), entity.getDtlCdExpln(), entity.getUseYn());
                if (!items.isEmpty()) {
                        recordChange("DTL", "UPDATE", null, entity.getCdId(), entity.getDtlCd(), items,
                                        codeSummary(bfrNm, bfrExpln, bfrUse),
                                        codeSummary(entity.getDtlCdNm(), entity.getDtlCdExpln(), entity.getUseYn()));
                }
        }

        private static BusinessException detailNotFound(String cdId, String dtlCd) {
                return new BusinessException(CodeErrorCode.CODE_NOT_FOUND, "공통상세코드를 찾을 수 없습니다: " + cdId + "/" + dtlCd);
        }

        @Transactional
        public void deleteCmmnDetailCode(@NonNull CmmnDetailCodeDto dto) {
                SecurityUtil.assertPermission("CODE_DELETE");

                // 없는 상세 코드를 지우면 조용히 성공하지 않고 404 다.
                CommonCode code = commonCodeRepository
                                .findById(required(
                                                new nuri.business.domain.code.CommonCodeId(
                                                                dto.getCdId(), dto.getDtlCd()),
                                                "CommonCodeId 는 null 일 수 없습니다"))
                                .orElseThrow(() -> detailNotFound(dto.getCdId(), dto.getDtlCd()));
                String bfrUse = code.getUseYn();
                code.delete();
                if (!java.util.Objects.equals(bfrUse, code.getUseYn())) recordChange("DTL", "REMOVE", null, code.getCdId(), code.getDtlCd(), "상세 코드 삭제(사용 안 함)",
                                "사용: " + bfrUse, "사용: " + code.getUseYn());
        }

        private CmmnDetailCodeDto toDto(
                        nuri.business.domain.code.CommonCodeDetailProjection projection) {
                return CmmnDetailCodeDto.builder()
                                .cdId(projection.getCdId())
                                .cdIdNm(projection.getCdIdNm())
                                .dtlCd(projection.getDtlCd())
                                .dtlCdNm(projection.getDtlCdNm())
                                .dtlCdExpln(projection.getDtlCdExpln())
                                .useYn(projection.getUseYn())
                                .version(projection.getVersion())
                                .build();
        }

        private CmmnDetailCodeDto toDto(CommonCode entity) {
                String codeGroupIdNm = commonCodeGroupRepository.findById(entity.getCdId())
                                .map(group -> group.getCdIdNm()).orElse("");
 
                return CmmnDetailCodeDto.builder()
                                .cdId(entity.getCdId())
                                .cdIdNm(codeGroupIdNm)
                                .dtlCd(entity.getDtlCd())
                                .dtlCdNm(entity.getDtlCdNm())
                                .dtlCdExpln(entity.getDtlCdExpln())
                                .useYn(entity.getUseYn())
                                .frstRgtrId(entity.getFrstRgtrId())
                                .lastMdfrId(entity.getLastMdfrId())
                                .version(entity.getVersion())
                                .build();
        }
}
