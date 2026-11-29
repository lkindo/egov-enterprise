package nuri.business.service.department;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.util.IdGenerationUtil;
import nuri.business.domain.user.entity.DeptManage;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.department.dto.DeptManageDto;
import nuri.business.service.department.dto.DeptManageMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class DeptManageService {

    /** 조직 계층 탐색 시 데이터 이상(순환 등)으로 인한 무한 루프를 막는 상한. */
    private static final int MAX_HIERARCHY_DEPTH = 50;
    /** 조직도 일괄 저장 요청의 최대 항목 수 — 전체 조직 행 잠금을 잡은 트랜잭션 안에서 무제한 반복 처리로 잠금 보유 시간이 길어지는 것을 막는다. */
    public static final int MAX_HIERARCHY_BATCH_SIZE = 500;

    private final DeptManageRepository deptManageRepository;
    private final DeptManageMapper deptManageMapper;
    /** 부서 삭제 시 소속 사용자 잔존 여부 확인용. */
    private final UserRepository userRepository;
    /** 부서 삭제 시 그 부서를 담당으로 둔 업무함 잔존 여부 확인용(tb_dept_job_bx.dept_id 에 DB FK 가 없다). */
    private final nuri.business.domain.deptjob.DeptJobBoxRepository deptJobBoxRepository;

    public Page<DeptManageDto> getDeptManageList(String keyword, @org.jspecify.annotations.NonNull Pageable pageable) {
        return deptManageRepository.searchDeptManages(keyword, pageable).map(deptManageMapper::toDto);
    }

    public DeptManageDto getDeptManage(String ognzId) {
        return deptManageRepository.findById(Objects.requireNonNull(ognzId))
                .map(deptManageMapper::toDto)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional
    public String insertDeptManage(DeptManageDto dto) {
        nuri.business.security.util.SecurityUtil.assertPermission("DEPT_CREATE");
        // [PK 채번] 종전에는 dto.getOgnzId() 를 그대로 썼고 DTO 가 @NotBlank 였는데, 등록 폼은 이 값을
        //   수집하지 않는다. 그래서 부서 등록이 항상 400 이었고 조직이 '기본조직' 1건뿐이었다.
        //   기존 데이터 컨벤션(ORGNZT_...)을 이어가되 서버가 채번한다. 'ORGNZT_'(7) + 13 = 20자(컬럼 상한).
        String ognzId = IdGenerationUtil.generateUniqueId("ORGNZT_", 13, deptManageRepository::existsById);
        validateParent(ognzId, dto.getUpOgnzId());

        String upOgnzId = blankToNull(dto.getUpOgnzId());
        DeptManage entity = DeptManage.builder()
                .ognzId(ognzId)
                .ognzNm(dto.getOgnzNm())
                .ognzExpln(dto.getOgnzExpln())
                .upOgnzId(upOgnzId)
                .sortOrdr(sortOrderForNewDept(dto.getSortOrdr(), upOgnzId))
                .build();
        deptManageRepository.save(entity);
        return ognzId;
    }

    /**
     * [2026-09-26 DIP C5] 순서를 정하지 않은 새 부서는 형제의 맨 뒤에 둔다. 종전에는 0 으로 저장돼, 목록이
     * 정렬 순서로 읽히면서 새 부서가 형제의 맨 앞으로 끼어들었다. 요청이 1 이상의 순서를 주면 그것을 따른다.
     */
    private int sortOrderForNewDept(Integer requested, String upOgnzId) {
        if (requested != null && requested > 0) {
            return requested;
        }
        int max = upOgnzId == null ? deptManageRepository.findMaxSortOrdrOfRoots() : deptManageRepository.findMaxSortOrdrUnder(upOgnzId);
        return max + 1;
    }

    @Transactional
    public void updateDeptManage(DeptManageDto dto) {
        nuri.business.security.util.SecurityUtil.assertPermission("DEPT_UPDATE");
        DeptManage entity = deptManageRepository.findByIdForUpdate(Objects.requireNonNull(dto.getOgnzId()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // [2026-11-25 V2_155] 행 잠금은 같은 순간의 저장만 줄 세운다 — 화면이 읽은 버전과 대조해 읽은 뒤 다른 관리자가 고친 내용을
        //   덮지 않는다(409).
        nuri.foundation.core.util.EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        entity.update(dto.getOgnzNm(), dto.getOgnzExpln());
    }

    /**
     * 조직도 편집(드래그앤드롭) 결과를 일괄 반영한다. 각 항목의 상위/순서만 갱신하며 명칭·설명은 건드리지 않는다.
     * 종전에는 프론트가 존재하지 않는 PUT /batch-hierarchy 를 호출해 404 를 받고 있었다.
     */
    @Transactional
    public void updateDeptHierarchy(List<DeptManageDto> items) {
        nuri.business.security.util.SecurityUtil.assertPermission("DEPT_UPDATE");
        if (items == null || items.isEmpty()) {
            return;
        }
        if (items.size() > MAX_HIERARCHY_BATCH_SIZE || items.stream().anyMatch(Objects::isNull)) {
            throw new BusinessException(
                    "조직도 일괄 저장 항목이 유효하지 않거나 허용 건수(" + MAX_HIERARCHY_BATCH_SIZE + "건)를 초과합니다.",
                    CommonErrorCode.INVALID_INPUT_VALUE);
        }
        Map<String, String> parents = new LinkedHashMap<>();
        deptManageRepository.findParentLinksForUpdate().forEach(link ->
                parents.put(link.getOgnzId(), blankToNull(link.getUpOgnzId())));
        Map<String, DeptManageDto> changes = new LinkedHashMap<>();
        for (DeptManageDto item : items) {
            String ognzId = Objects.requireNonNull(item.getOgnzId(), "ognzId 는 필수다");
            if (!parents.containsKey(ognzId)) {
                throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
            }
            if (changes.putIfAbsent(ognzId, item) != null) {
                throw new BusinessException("같은 부서는 한 번만 지정할 수 있습니다.", CommonErrorCode.INVALID_INPUT_VALUE);
            }
            String parent = blankToNull(item.getUpOgnzId());
            if (parent != null && !parents.containsKey(parent)) {
                throw new BusinessException("상위 부서가 존재하지 않습니다.", CommonErrorCode.RESOURCE_NOT_FOUND);
            }
            parents.put(ognzId, parent);
        }
        // 중간 이동 순서가 아니라 최종 그래프를 검증하며, 검증 전에는 어떤 엔티티도 바꾸지 않는다.
        changes.keySet().forEach(ognzId -> validateParentPath(ognzId, parents));
        // 잠근 뒤 화면이 읽은 버전과 대조한다 — 행 잠금은 같은 순간의 저장만 줄 세우므로, 대조하지 않으면 화면을 연 뒤 다른 관리자가
        //   옮긴 부서 배치를 낡은 화면의 저장이 조용히 덮는다(409). 모든 항목을 대조한 뒤에야 바꾼다.
        Map<String, DeptManage> entities = new LinkedHashMap<>();
        for (DeptManageDto item : changes.values()) {
            DeptManage entity = deptManageRepository.findById(item.getOgnzId())
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            nuri.foundation.core.util.EntityVersions.assertCurrent(item.getVersion(), entity.getVersion());
            entities.put(item.getOgnzId(), entity);
        }
        for (DeptManageDto item : changes.values()) {
            entities.get(item.getOgnzId()).updateHierarchy(blankToNull(item.getUpOgnzId()),
                    item.getSortOrdr() != null ? item.getSortOrdr() : 0);
        }
    }

    private void validateParentPath(String ognzId, Map<String, String> parents) {
        String cursor = parents.get(ognzId);
        java.util.Set<String> visited = new java.util.HashSet<>();
        for (int depth = 0; cursor != null && depth < MAX_HIERARCHY_DEPTH; depth++) {
            if (cursor.equals(ognzId) || !visited.add(cursor)) {
                throw new BusinessException("순환 참조가 발생하는 상위 부서입니다.", CommonErrorCode.INVALID_INPUT_VALUE);
            }
            cursor = parents.get(cursor);
        }
        if (cursor != null) {
            throw new BusinessException("허용된 부서 계층 깊이를 초과합니다.", CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }

    @Transactional
    public void deleteDeptManage(String ognzId) {
        nuri.business.security.util.SecurityUtil.assertPermission("DEPT_DELETE");
        Objects.requireNonNull(ognzId);
        // 부서 행을 먼저 잠근다 — 업무함 생성·담당 부서 변경(DeptJobBoxService)이 같은 행을 잠그고 존재를 확인하므로, 동시에 들어온
        //   배정과 삭제가 서로의 검사를 비켜 고아 업무함을 남기지 못한다(배정이 먼저면 아래 업무함 수가 그것을 센다).
        // [2026-11-24] 없는 부서는 404 다 — 종전에는 잠금 결과를 버렸고 deleteById 가 없는 행을 조용히 넘겨 성공으로 끝났다.
        deptManageRepository.findByIdForUpdate(ognzId).orElseThrow(() -> new BusinessException(
                CommonErrorCode.RESOURCE_NOT_FOUND, "부서를 찾을 수 없습니다: " + ognzId));

        // [삭제 가드] tb_user_info.ognz_id 와 tb_ognz_info.up_ognz_id 모두 DB FK 가 없어(NO_CONSTRAINT)
        //   무조건 삭제하면 고아 참조가 남는다. 참조가 있으면 409 로 막고 사용자가 먼저 정리하게 한다.
        long memberCount = userRepository.countByOgnzId(ognzId);
        if (memberCount > 0) {
            throw new BusinessException(
                    "소속 사용자가 " + memberCount + "명 있어 삭제할 수 없습니다. 사용자를 다른 부서로 이동한 뒤 다시 시도하세요.",
                    CommonErrorCode.RESOURCE_IN_USE);
        }
        long childCount = deptManageRepository.countByUpOgnzId(ognzId);
        if (childCount > 0) {
            throw new BusinessException(
                    "하위 부서가 " + childCount + "개 있어 삭제할 수 없습니다. 하위 부서를 먼저 정리하세요.",
                    CommonErrorCode.RESOURCE_IN_USE);
        }
        // 담당 업무함이 남은 부서를 지우면 그 업무함이 고아가 되어 '부서 전체' 열람에서 조용히 빠진다.
        long boxCount = deptJobBoxRepository.findByDeptId(ognzId).size();
        if (boxCount > 0) {
            throw new BusinessException(
                    "이 부서를 담당으로 둔 업무함이 " + boxCount + "개 있어 삭제할 수 없습니다. 업무함의 담당 부서를 먼저 바꾸세요.",
                    CommonErrorCode.RESOURCE_IN_USE);
        }

        deptManageRepository.deleteById(ognzId);
    }

    /**
     * "최상위(루트)" 의 저장 표현을 NULL 하나로 모은다. [2026-09-17]
     *
     * <p>V2_26 은 컬럼 주석에 "NULL 이면 최상위(루트)" 라고 못박았지만 쓰기 경로는 빈 문자열을
     * 그대로 저장할 수 있었다. 빈 문자열은 NULL 이 아니므로 V2_102 가 추가한
     * {@code fk_tb_ognz_info_up_ognz_id} 가 그것을 거부한다. 조직도 편집 화면은 루트를 아예
     * 전송하지 않아(null) 오늘은 무해하지만, API 직접 호출은 빈 문자열을 보낼 수 있다.
     */
    private static String blankToNull(String value) {
        return (value == null || value.isBlank()) ? null : value;
    }

    /** 자기 자신을 상위로 두거나(자기참조) 자기 후손을 상위로 두는(순환) 구조를 차단한다. */
    private void validateParent(String ognzId, String upOgnzId) {
        if (upOgnzId == null || upOgnzId.isBlank()) {
            return; // 최상위(루트)
        }
        if (upOgnzId.equals(ognzId)) {
            throw new BusinessException("자기 자신을 상위 부서로 지정할 수 없습니다.", CommonErrorCode.INVALID_INPUT_VALUE);
        }
        if (!deptManageRepository.existsById(upOgnzId)) {
            throw new BusinessException("상위 부서가 존재하지 않습니다.", CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        // 조상 사슬을 거슬러 올라가며 자기 자신이 나오면 순환이다. 깊이는 데이터 이상 시의 무한루프 방지용 상한.
        String cursor = upOgnzId;
        java.util.Set<String> visited = new java.util.HashSet<>();
        for (int depth = 0; cursor != null && depth < MAX_HIERARCHY_DEPTH; depth++) {
            if (cursor.equals(ognzId) || !visited.add(cursor)) {
                throw new BusinessException("순환 참조가 발생하는 상위 부서입니다.", CommonErrorCode.INVALID_INPUT_VALUE);
            }
            cursor = deptManageRepository.findById(cursor).map(d -> d.getUpOgnzId()).orElse(null);
        }
        if (cursor != null) {
            throw new BusinessException("허용된 부서 계층 깊이를 초과합니다.", CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }
}
