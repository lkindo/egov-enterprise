package nuri.business.service.deptjob;

import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.deptjob.DeptJobBox;
import nuri.business.domain.deptjob.DeptJobBoxRepository;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.user.entity.DeptManage;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.deptjob.dto.DeptJobBoxDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.LikePatterns;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service("deptJobBoxService")
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class DeptJobBoxService {

    private final DeptJobBoxRepository deptJobBoxRepository;
    /** 삭제 전 산하 업무 존재 검사용 — 업무함과 업무는 별개 엔티티다(연관관계 매핑 없음). */
    private final DeptJobRepository deptJobRepository;
    /** 담당 부서 존재 검사용 — tb_dept_job_bx.dept_id 에는 DB FK 가 없다. */
    private final DeptManageRepository deptManageRepository;

    public Page<DeptJobBoxDto> getDeptJobBoxList(String keyword, Pageable pageable) {
        return getDeptJobBoxList(keyword, false, pageable);
    }

    public Page<DeptJobBoxDto> getDeptJobBoxList(String keyword, boolean assignableOnly, Pageable pageable) {
        Pageable requested = Objects.requireNonNull(pageable);
        String literal = keyword == null ? "" : LikePatterns.literal(keyword);
        if (canReadAllBoxes(assignableOnly)) {
            return toDtos(deptJobBoxRepository.findByKeyword(literal, requested));
        }
        String esntlId = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank()).orElse(null);
        if (esntlId == null) {
            return Page.empty(requested);
        }
        return toDtos(deptJobBoxRepository.findAccessibleByUserAndKeyword(esntlId, literal, requested));
    }

    public Page<DeptJobBoxDto> getDeptJobBoxListByDept(String deptId, Pageable pageable) {
        return getDeptJobBoxListByDept(deptId, false, pageable);
    }

    public Page<DeptJobBoxDto> getDeptJobBoxListByDept(String deptId, boolean assignableOnly, Pageable pageable) {
        return getDeptJobBoxListByDept(deptId, "", assignableOnly, pageable);
    }

    public Page<DeptJobBoxDto> getDeptJobBoxListByDept(String deptId, String keyword, boolean assignableOnly, Pageable pageable) {
        Pageable requested = Objects.requireNonNull(pageable);
        String normalizedKeyword = keyword == null ? "" : LikePatterns.literal(keyword);
        if (canReadAllBoxes(assignableOnly)) {
            return toDtos(normalizedKeyword.isEmpty()
                    ? deptJobBoxRepository.findByDeptId(deptId, requested)
                    : deptJobBoxRepository.findByDeptIdAndKeyword(deptId, normalizedKeyword, requested));
        }
        String esntlId = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank()).orElse(null);
        if (esntlId == null || deptId == null || deptId.isBlank()) {
            return Page.empty(requested);
        }
        return toDtos(normalizedKeyword.isEmpty()
                ? deptJobBoxRepository.findAccessibleByUserAndDeptId(esntlId, deptId, requested)
                : deptJobBoxRepository.findSameDeptByUserAndDeptIdAndKeyword(esntlId, deptId, normalizedKeyword, requested));
    }

    public DeptJobBoxDto getDeptJobBox(Long deptTaskBoxSn, boolean assignableOnly) {
        Long id = Objects.requireNonNull(deptTaskBoxSn);
        DeptJobBox box;
        if (canReadAllBoxes(assignableOnly)) {
            box = deptJobBoxRepository.findById(id)
                    .orElseThrow(() -> new BusinessException(
                            CommonErrorCode.RESOURCE_NOT_FOUND, "부서업무함을 찾을 수 없습니다: " + id));
        } else {
            String esntlId = SecurityUtil.getCurrentEsntlId().filter(cur -> !cur.isBlank()).orElse(null);
            box = esntlId == null
                    ? null
                    : deptJobBoxRepository.findAccessibleByIdAndUser(id, esntlId).orElse(null);
            if (box == null) {
                if (esntlId != null && !deptJobBoxRepository.existsById(id)) {
                    throw new BusinessException(
                            CommonErrorCode.RESOURCE_NOT_FOUND, "부서업무함을 찾을 수 없습니다: " + id);
                }
                throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "소속 부서의 업무함만 조회할 수 있습니다.");
            }
        }
        DeptJobBoxDto dto = DeptJobBoxDto.fromEntity(box);
        if (box.getDeptId() != null && !box.getDeptId().isBlank()) {
            deptManageRepository.findById(box.getDeptId())
                    .map(DeptManage::getOgnzNm)
                    .ifPresent(dto::setDeptNm);
        }
        return dto;
    }

    public DeptJobBoxDto getDeptJobBox(Long deptTaskBoxSn) {
        return getDeptJobBox(deptTaskBoxSn, false);
    }

    private static boolean isDeptJobAdmin() {
        return SecurityUtil.hasPermission("DEPT_JOB_UPDATE_ALL");
    }

    private static boolean canReadAllBoxes(boolean assignableOnly) {
        if (isDeptJobAdmin()) {
            return true;
        }
        if (assignableOnly) {
            // 업무 등록·수정 시 실제 지정 가능 범위는 DEPT_JOB_UPDATE_ALL 기준과 동일해야 한다.
            return false;
        }
        return SecurityUtil.hasPermission("DEPT_BOX_CREATE")
                || SecurityUtil.hasPermission("DEPT_BOX_UPDATE")
                || SecurityUtil.hasPermission("DEPT_BOX_DELETE");
    }

    private Page<DeptJobBoxDto> toDtos(Page<DeptJobBox> page) {
        List<DeptJobBox> entities = page.getContent();
        if (entities.isEmpty()) {
            return page.map(DeptJobBoxDto::fromEntity);
        }
        Set<String> deptIds = entities.stream()
                .map(DeptJobBox::getDeptId)
                .filter(id -> id != null && !id.isBlank())
                .collect(Collectors.toSet());
        Map<String, String> deptNames = deptIds.isEmpty()
                ? Collections.emptyMap()
                : deptManageRepository.findAllById(deptIds).stream()
                        .filter(dept -> dept.getOgnzId() != null && dept.getOgnzNm() != null)
                        .collect(Collectors.toMap(DeptManage::getOgnzId, DeptManage::getOgnzNm, (a, b) -> a));
        List<DeptJobBoxDto> dtos = entities.stream().map(entity -> {
            DeptJobBoxDto dto = DeptJobBoxDto.fromEntity(entity);
            if (entity.getDeptId() != null) {
                dto.setDeptNm(deptNames.get(entity.getDeptId()));
            }
            return dto;
        }).toList();
        return new PageImpl<>(dtos, page.getPageable(), page.getTotalElements());
    }

    @Transactional
    public Long createDeptJobBox(String userId, DeptJobBoxDto dto) {
        // [헌법 제8조 이중검증] 컨트롤러 @PreAuthorize(1차) + 서비스 2차 가드. 부서 업무함은
        // 소유 모델이 없는 공유 관리 자원 → ADMIN/SYSTEM 전용(소유 스코프 승격 시 이 가드를 교체).
        SecurityUtil.assertPermission("DEPT_BOX_CREATE");
        String deptId = blankToNull(dto.getDeptId());
        assertDepartmentExists(deptId);
        DeptJobBox entity = DeptJobBox.builder()
                .deptTaskBoxNm(dto.getDeptTaskBoxNm())
                .deptId(deptId)
                .sortOrdr(dto.getSortOrdr())
                .build();
        return deptJobBoxRepository.save(Objects.requireNonNull(entity)).getDeptTaskBoxSn();
    }

    @Transactional
    public void updateDeptJobBox(Long deptTaskBoxSn, String userId, DeptJobBoxDto dto) {
        SecurityUtil.assertPermission("DEPT_BOX_UPDATE");
        // 업무함 행을 잠그고 현재 값을 읽는다. 이름·순서만 고치는 수정도 UPDATE 에 담당 부서를 다시 싣는다(@DynamicUpdate 없음) —
        //   잠금 없이 읽은 낡은 부서를 그대로 쓰면, 그 사이 다른 요청이 이 업무함을 옮기고 원래 부서를 지운 뒤 이 저장이 지워진 부서를
        //   되살린다. 잠근 뒤의 현재 값과 비교하므로, 바뀌지 않은 부서는 지금도 이 업무함이 가리키는 부서이고 부서 삭제가 그
        //   업무함을 센다.
        DeptJobBox entity = lockBox(deptTaskBoxSn);
        // 행 잠금은 같은 순간의 저장만 줄 세운다 — 먼저 연 화면의 늦은 저장이 그 사이의 저장을 덮지 않게 읽은 버전과 대조한다(없으면 400, 다르면 409).
        EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        // 이미 고아가 된 담당 부서를 그대로 왕복시키는 수정(이름·순서만 고침)은 막지 않는다 — 바뀐 값만 묻는다.
        String deptId = blankToNull(dto.getDeptId());
        if (!Objects.equals(deptId, entity.getDeptId())) {
            assertDepartmentExists(deptId);
        }

        entity.update(
                dto.getDeptTaskBoxNm(),
                deptId,
                dto.getSortOrdr());
    }

    /**
     * 부서 업무함 삭제.
     *
     * <p><b>산하 업무가 남아 있으면 삭제하지 않고 409(RESOURCE_IN_USE)로 되돌린다.</b> 업무(tb_dept_task_info)는 업무함을
     * 연관관계 매핑 없이 값으로 들고 있어, 함이 사라지면 업무함 이름·부서가 빈 고아 업무가 부서 스코프 조회에서 빠진다.</p>
     *
     * <p>V2_32 가 {@code fk_tb_dept_task_info_tb_dept_job_bx}(NO ACTION)를 걸어 DB 차원에서도
     * 고아 발생을 막는다. 이 선(先)검사는 그 제약 위반을 500(DataIntegrityViolation)이 아니라
     * <b>의미 있는 409</b>로 표면화하기 위한 것이다 — 함을 지우려면 산하 업무를 먼저 옮기거나 지워야 한다.</p>
     */
    @Transactional
    public void deleteDeptJobBox(Long deptTaskBoxSn, Integer version) {
        SecurityUtil.assertPermission("DEPT_BOX_DELETE");
        Long boxSn = Objects.requireNonNull(deptTaskBoxSn);

        // 없는 업무함은 조용히 성공하지 않고 404 다. 수정과 같은 행 잠금으로 읽어, 같은 업무함을 동시에 지우는 두 요청 가운데
        //   뒤 요청도 앞 삭제가 커밋된 뒤의 상태(없음)를 보고 404 가 된다.
        DeptJobBox entity = lockBox(boxSn);
        EntityVersions.assertCurrent(version, entity.getVersion());
        if (deptJobRepository.existsByDeptTaskBoxSn(boxSn)) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE);
        }

        deptJobBoxRepository.delete(entity);
    }

    private DeptJobBox lockBox(Long boxSn) {
        return deptJobBoxRepository.findByIdForUpdate(Objects.requireNonNull(boxSn))
                .orElseThrow(() -> new BusinessException(
                        CommonErrorCode.RESOURCE_NOT_FOUND, "부서업무함을 찾을 수 없습니다: " + boxSn));
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    /**
     * 담당 부서는 비워 둘 수 있지만(부서 미지정 업무함), 값을 주면 실제 부서여야 한다. 없는 부서를 담당으로 두면
     * '부서 전체' 열람(DeptJobService)에서 그 업무함이 어느 부서에도 잡히지 않아 조용히 빠진다.
     *
     * <p>부서 행을 잠그고(PESSIMISTIC_WRITE) 확인한다 — 부서 삭제({@code DeptManageService#deleteDeptManage})도 같은 행을 먼저
     * 잠근 뒤 담당 업무함을 세므로, 동시에 들어온 삭제와 배정이 서로의 검사를 비켜 고아 업무함을 남기지 못한다.
     */
    private void assertDepartmentExists(String deptId) {
        if (deptId == null || deptId.isBlank()) {
            return;
        }
        if (deptManageRepository.findByIdForUpdate(deptId).isEmpty()) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "담당 부서를 찾을 수 없습니다.");
        }
    }
}
