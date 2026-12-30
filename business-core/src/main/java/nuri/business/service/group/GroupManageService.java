package nuri.business.service.group;

import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.group.GroupManage;
import nuri.business.domain.group.GroupManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.group.dto.GroupManageDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.IdGenerationUtil;
import nuri.foundation.core.util.LikePatterns;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service("projectGroupManageService")
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class GroupManageService {

    /** 그룹 관리 화면의 최대 페이지 크기와 같은 일괄 삭제 상한. 중복 ID도 요청 건수에 포함한다. */
    public static final int MAX_BULK_DELETE_GROUPS = 100;

    /**
     * 목록의 고정 순서. 정렬 없는 쪽 나누기는 쪽 사이 순서가 정해지지 않아 같은 그룹이 두 쪽에 나오거나 빠질 수 있다.
     */
    private static final Sort LIST_ORDER = Sort.by(Sort.Direction.ASC, "groupId");
    private static final DateTimeFormatter GROUP_CRT_FORMAT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final Pattern SAFE_GROUP_ID = Pattern.compile("^[A-Za-z0-9_-]{1,20}$");

    private final GroupManageRepository groupManageRepository;
    private final UserRepository userRepository;

    public List<GroupManageDto> selectGroupList(BaseSearchDto searchVO) {
        Pageable pageable = searchVO.toPageable(LIST_ORDER);

        Page<GroupManage> page;
        String keyword = searchVO.getSearchKeyword();
        if (keyword != null && !keyword.isEmpty()) {
            page = groupManageRepository.searchByKeyword(LikePatterns.literal(keyword), pageable);
        } else {
            page = groupManageRepository.findAll(pageable);
        }
        return page.getContent().stream().map(this::toDto).collect(Collectors.toList());
    }

    public int selectGroupListTotCnt(BaseSearchDto searchVO) {
        String keyword = searchVO.getSearchKeyword();
        if (keyword != null && !keyword.isEmpty()) {
            return (int) groupManageRepository.countByKeyword(LikePatterns.literal(keyword));
        }
        return (int) groupManageRepository.count();
    }

    public GroupManageDto selectGroup(String groupId) {
        return groupManageRepository.findById(Objects.requireNonNull(groupId))
                .map(this::toDto)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "그룹을 찾을 수 없습니다: " + groupId));
    }

    /**
     * 등록은 신규 전용이다. 식별자를 직접 지정할 수 있으므로 이미 있는 그룹 ID 면 409 로 거부해 그 그룹의 이름·설명을 덮어쓰지
     * 않고, 사전 조회 뒤의 생성 경합도 명시적 INSERT와 PK 제약으로 거부한다. 수정은 수정 경로로만 한다.
     */
    @Transactional
    public String insertGroup(GroupManageDto dto) {
        SecurityUtil.assertPermission("CLASS_GRP_CREATE");
        String groupId = dto.getGroupId();
        if (groupId == null || groupId.isBlank()) {
            groupId = IdGenerationUtil.generateId("GROUP_", 10);
        } else {
            groupId = groupId.trim();
            if (!SAFE_GROUP_ID.matcher(groupId).matches()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "그룹 ID는 영문, 숫자, 하이픈(-), 밑줄(_) 1~20자로 입력해 주세요.");
            }
        }
        if (groupManageRepository.existsById(groupId)) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "이미 등록된 그룹 ID 입니다: " + groupId);
        }

        GroupManage entity = GroupManage.builder()
                .groupId(groupId)
                .groupNm(requireGroupName(dto))
                .groupDc(dto.getGroupDc())
                .build();
        groupManageRepository.insert(Objects.requireNonNull(entity));
        return groupId;
    }

    @Transactional
    public void updateGroup(GroupManageDto dto) {
        SecurityUtil.assertPermission("CLASS_GRP_UPDATE");
        GroupManage entity = groupManageRepository.findById(Objects.requireNonNull(dto.getGroupId()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "그룹을 찾을 수 없습니다: " + dto.getGroupId()));
        // 화면이 읽은 버전과 대조한다 — 다르면 다른 관리자가 먼저 고친 것이다(409, V2_155).
        EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        entity.update(requireGroupName(dto), dto.getGroupDc());
    }

    /**
     * 그룹명은 필수다. 요청 DTO 가 조회 응답과 같은 형이라 필드에 필수 제약을 달면 응답 계약까지 필수가 되므로 여기서 본다 —
     * 컬럼이 NULL 을 허용해, 이 검사가 없으면 이름이 빠진 수정 본문이 기존 이름을 지우고 이름 없는 그룹도 만들어진다.
     */
    private static String requireGroupName(GroupManageDto dto) {
        if (dto.getGroupNm() == null || dto.getGroupNm().isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "그룹명을 입력해 주세요.");
        }
        return dto.getGroupNm();
    }

    @Transactional
    public void deleteGroup(String groupId, Integer version) {
        SecurityUtil.assertPermission("CLASS_GRP_DELETE");
        Objects.requireNonNull(groupId);
        GroupManage entity = groupManageRepository.findByIdForUpdate(groupId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "그룹을 찾을 수 없습니다: " + groupId));
        EntityVersions.assertCurrent(version, entity.getVersion());
        // [V2_14 결속] fk_tb_user_info_tb_authrt_group_info(NO ACTION) — 배정 사용자 참조 해제 후 삭제
        userRepository.lockByGroupIdsInOrder(List.of(groupId));
        userRepository.clearGroupIdByGroupIdIn(List.of(groupId));
        groupManageRepository.delete(entity);
    }

    @Transactional
    public void deleteGroups(String[] groupIds) {
        SecurityUtil.assertPermission("CLASS_GRP_DELETE");
        List<String> ids = Arrays.asList(Objects.requireNonNull(groupIds));
        if (ids.size() > MAX_BULK_DELETE_GROUPS) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "한 번에 삭제할 그룹 ID는 " + MAX_BULK_DELETE_GROUPS + "개 이하여야 합니다.");
        }
        if (ids.isEmpty()) {
            return;
        }
        if (ids.stream().anyMatch(id -> id == null || id.isBlank())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "삭제할 그룹 ID가 비어 있습니다.");
        }
        List<String> normalized = ids.stream().map(String::trim).distinct().sorted().toList();
        List<GroupManage> locked = groupManageRepository.findAllByGroupIdInOrderByGroupIdAscForUpdate(normalized);
        if (locked.isEmpty()) {
            return;
        }
        List<String> existingIds = locked.stream().map(GroupManage::getGroupId).toList();
        // [V2_14 결속] 위 deleteGroup 과 동일 사유의 참조 해제
        userRepository.lockByGroupIdsInOrder(existingIds);
        userRepository.clearGroupIdByGroupIdIn(existingIds);
        groupManageRepository.deleteAllById(existingIds);
    }

    private GroupManageDto toDto(GroupManage entity) {
        return GroupManageDto.builder()
                .groupId(entity.getGroupId())
                .groupNm(entity.getGroupNm())
                .groupDc(entity.getGroupDc())
                .groupCrtDt(entity.getGroupCrtDt() != null ? entity.getGroupCrtDt().format(GROUP_CRT_FORMAT) : "")
                .version(entity.getVersion())
                .build();
    }
}
