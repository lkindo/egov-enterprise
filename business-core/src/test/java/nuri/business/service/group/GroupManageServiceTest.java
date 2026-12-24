package nuri.business.service.group;

import nuri.business.domain.group.GroupManage;
import nuri.business.domain.group.GroupManageRepository;
import nuri.business.service.group.dto.GroupManageDto;
import nuri.business.domain.common.BaseSearchDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

@ExtendWith(MockitoExtension.class)
@DisplayName("GroupManageService (그룹 관리 서비스) 테스트")
class GroupManageServiceTest {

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
    private GroupManageRepository groupManageRepository;

    @Mock
    private nuri.business.domain.user.repository.UserRepository userRepository;

    @InjectMocks
    private GroupManageService groupManageService;

    @Test
    @DisplayName("그룹 목록 조회 성공")
    void selectGroupList_Success() {
        // Given
        BaseSearchDto searchVO = new BaseSearchDto();
        searchVO.setPageIndex(1);
        searchVO.setPageUnit(10);
        GroupManage entity = GroupManage.builder().groupId("G1").groupNm("Group1").build();
        given(groupManageRepository.findAll(any(Pageable.class))).willReturn(new PageImpl<>(List.of(entity)));

        // When
        List<GroupManageDto> result = groupManageService.selectGroupList(searchVO);

        // Then
        assertThat(result).hasSize(1);
        assertThat(result.get(0).getGroupNm()).isEqualTo("Group1");
        // 정렬 없는 쪽 나누기는 쪽 사이 순서가 정해지지 않는다 — 그룹 ID 순(고유키)으로 읽는다.
        verify(groupManageRepository).findAll(PageRequest.of(0, 10, Sort.by(Sort.Direction.ASC, "groupId")));
    }

    @Test
    @DisplayName("그룹 상세 조회 성공")
    void selectGroup_Success() {
        // Given
        GroupManage entity = GroupManage.builder().groupId("G1").groupNm("Group1").build();
        given(groupManageRepository.findById("G1")).willReturn(Optional.of(versioned(entity)));

        // When
        GroupManageDto result = groupManageService.selectGroup("G1");

        // Then
        assertThat(result.getGroupId()).isEqualTo("G1");
    }

    @Test
    @DisplayName("그룹 등록 성공")
    void insertGroup_Success() {
        // Given
        GroupManageDto dto = GroupManageDto.builder().groupNm("New Group").build();

        // When
        String groupId = groupManageService.insertGroup(dto);

        // Then
        assertThat(groupId).startsWith("GROUP_");
        verify(groupManageRepository).insert(any(GroupManage.class));
    }

    @Test
    @DisplayName("그룹 수정 성공")
    void updateGroup_Success() {
        // Given
        GroupManage entity = GroupManage.builder().groupId("G1").build();
        given(groupManageRepository.findById("G1")).willReturn(Optional.of(versioned(entity)));
        GroupManageDto dto = GroupManageDto.builder().groupId("G1").groupNm("Updated Name").build();

        // When
        updateVersioned(dto);

        // Then
        assertThat(entity.getGroupNm()).isEqualTo("Updated Name");
    }

    @Test
    @DisplayName("[2026-11-25 V2_155] 그룹 수정 — 버전 누락은 400, 낡은 버전은 409 로 거부하고 이름을 바꾸지 않는다")
    void updateGroup_RejectsMissingOrStaleVersion() {
        GroupManage entity = GroupManage.builder().groupId("G1").groupNm("기존 이름").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 2);
        given(groupManageRepository.findById("G1")).willReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> groupManageService.updateGroup(
                        GroupManageDto.builder().groupId("G1").groupNm("새 이름").build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> groupManageService.updateGroup(
                        GroupManageDto.builder().groupId("G1").groupNm("새 이름").version(1).build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(entity.getGroupNm()).isEqualTo("기존 이름");
    }

    @Test
    @DisplayName("[2026-11-24] 그룹명이 비면 등록·수정을 400 으로 거부하고 기존 이름을 지우지 않는다")
    void blankGroupNameIsRejected() {
        GroupManage entity = GroupManage.builder().groupId("G1").groupNm("기존 이름").build();
        given(groupManageRepository.findById("G1")).willReturn(Optional.of(versioned(entity)));

        for (String blank : java.util.Arrays.asList(null, "", "   ")) {
            var update = assertThrows(nuri.foundation.core.exception.BusinessException.class,
                    () -> updateVersioned(GroupManageDto.builder().groupId("G1").groupNm(blank).build()));
            assertThat(update.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
            var insert = assertThrows(nuri.foundation.core.exception.BusinessException.class,
                    () -> groupManageService.insertGroup(GroupManageDto.builder().groupId("NEW").groupNm(blank).build()));
            assertThat(insert.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        }
        assertThat(entity.getGroupNm()).isEqualTo("기존 이름");
        verify(groupManageRepository, never()).insert(any(GroupManage.class));
    }

    @Test
    @DisplayName("그룹 목록 조회 - 키워드 검색")
    void selectGroupList_WithKeyword() {
        // Given
        BaseSearchDto searchVO = new BaseSearchDto();
        searchVO.setPageIndex(1);
        searchVO.setPageUnit(0); // Test pageUnit <= 0 fallback to 10
        searchVO.setSearchKeyword("test");
        GroupManage entity = GroupManage.builder().groupId("G1").groupNm("Group1").build();
        given(groupManageRepository.searchByKeyword(any(), any(Pageable.class))).willReturn(new PageImpl<>(List.of(entity)));

        // When
        List<GroupManageDto> result = groupManageService.selectGroupList(searchVO);

        // Then
        assertThat(result).hasSize(1);
        verify(groupManageRepository).searchByKeyword(
                "test", PageRequest.of(0, 10, Sort.by(Sort.Direction.ASC, "groupId")));
    }

    @Test
    @DisplayName("그룹 총 건수 조회 - 키워드 없음")
    void selectGroupListTotCnt_NoKeyword() {
        // Given
        BaseSearchDto searchVO = new BaseSearchDto();
        given(groupManageRepository.count()).willReturn(5L);

        // When
        int result = groupManageService.selectGroupListTotCnt(searchVO);

        // Then
        assertThat(result).isEqualTo(5);
    }

    @Test
    @DisplayName("그룹 총 건수 조회 - 키워드 있음")
    void selectGroupListTotCnt_WithKeyword() {
        // Given
        BaseSearchDto searchVO = new BaseSearchDto();
        searchVO.setSearchKeyword("test");
        given(groupManageRepository.countByKeyword("test")).willReturn(5L);

        // When
        int result = groupManageService.selectGroupListTotCnt(searchVO);

        // Then
        assertThat(result).isEqualTo(5);
    }

    @Test
    @DisplayName("그룹 상세 조회 실패 - 존재하지 않음")
    void selectGroup_NotFound() {
        // Given
        given(groupManageRepository.findById("G1")).willReturn(Optional.empty());

        // When & Then
        // [W1-F3] RuntimeException 단언은 vacuous 였다 — BusinessException 이 그 하위라
        //   404 로 고쳐도 그대로 green 이어서 이 수정이 게이트로 증명되지 않는다.
        //   타입과 ErrorCode 를 함께 조여야 '미존재는 404' 라는 계약이 고정된다.
        nuri.foundation.core.exception.BusinessException ex = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class, () -> groupManageService.selectGroup("G1"));
        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, ex.getErrorCode());
    }

    @Test
    @DisplayName("🚨 이미 있는 그룹 ID 로 등록하면 409 이고 기존 그룹을 덮어쓰지 않는다 (DIP I4)")
    void insertGroup_rejectsExistingId() {
        given(groupManageRepository.existsById("EXISTING")).willReturn(true);
        GroupManageDto dto = GroupManageDto.builder().groupId("EXISTING").groupNm("덮어쓸 이름").build();

        nuri.foundation.core.exception.BusinessException ex = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class, () -> groupManageService.insertGroup(dto));

        assertThat(ex.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.DUPLICATE_RESOURCE);
        org.mockito.Mockito.verify(groupManageRepository, org.mockito.Mockito.never()).insert(any(GroupManage.class));
    }

    @Test
    @DisplayName("그룹 등록 성공 - ID 직접 지정")
    void insertGroup_WithId() {
        // Given
        GroupManageDto dto = GroupManageDto.builder().groupId("CUSTOM_ID").groupNm("New Group").groupDc("New Group description").build();

        // When
        String groupId = groupManageService.insertGroup(dto);

        // Then — 저장하는 엔티티에 요청의 이름·설명이 그대로 실려야 한다(어느 칸이 빠지거나 바뀌어도 등록은 성공으로 끝난다).
        assertThat(groupId).isEqualTo("CUSTOM_ID");
        var saved = org.mockito.ArgumentCaptor.forClass(GroupManage.class);
        verify(groupManageRepository).insert(saved.capture());
        assertThat(saved.getValue().getGroupId()).isEqualTo("CUSTOM_ID");
        assertThat(saved.getValue().getGroupNm()).isEqualTo("New Group");
        assertThat(saved.getValue().getGroupDc()).isEqualTo("New Group description");
    }

    @Test
    @DisplayName("그룹 수정 실패 - 존재하지 않음")
    void updateGroup_NotFound() {
        // Given
        given(groupManageRepository.findById("G1")).willReturn(Optional.empty());
        GroupManageDto dto = GroupManageDto.builder().groupId("G1").groupNm("Updated Name").build();

        // When & Then
        nuri.foundation.core.exception.BusinessException ex = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class, () -> updateVersioned(dto));
        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND, ex.getErrorCode());
    }

    @Test
    @DisplayName("그룹 삭제")
    void deleteGroup() {
        GroupManage entity = versioned(GroupManage.builder().groupId("G1").groupNm("Group1").build());
        given(groupManageRepository.findByIdForUpdate("G1")).willReturn(Optional.of(entity));

        groupManageService.deleteGroup("G1", 0);

        var order = org.mockito.Mockito.inOrder(userRepository, groupManageRepository);
        order.verify(userRepository).lockByGroupIdsInOrder(List.of("G1"));
        order.verify(userRepository).clearGroupIdByGroupIdIn(List.of("G1"));
        order.verify(groupManageRepository).delete(entity);
    }

    @Test
    @DisplayName("그룹 삭제 - 존재하지 않으면 404, 버전 누락은 400, 낡은 버전은 409 로 거부하고 참조를 풀지 않는다")
    void deleteGroupValidatesExistenceAndVersion() {
        given(groupManageRepository.findByIdForUpdate("MISSING")).willReturn(Optional.empty());
        var notFound = assertThrows(nuri.foundation.core.exception.BusinessException.class,
                () -> groupManageService.deleteGroup("MISSING", 0));
        assertThat(notFound.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);

        GroupManage entity = GroupManage.builder().groupId("G1").groupNm("Group1").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 2);
        given(groupManageRepository.findByIdForUpdate("G1")).willReturn(Optional.of(entity));

        var missingVersion = assertThrows(nuri.foundation.core.exception.BusinessException.class,
                () -> groupManageService.deleteGroup("G1", null));
        assertThat(missingVersion.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);

        var staleVersion = assertThrows(nuri.foundation.core.exception.BusinessException.class,
                () -> groupManageService.deleteGroup("G1", 1));
        assertThat(staleVersion.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);

        verify(userRepository, never()).clearGroupIdByGroupIdIn(any());
        verify(groupManageRepository, never()).delete(any(GroupManage.class));
    }

    @Test
    @DisplayName("그룹 등록 - 공백 ID 는 자동 생성하고 허용되지 않은 형식의 ID 는 400 으로 거부한다")
    void insertGroup_validatesGroupIdFormatAndTreatsBlankAsAutoGenerated() {
        String generated = groupManageService.insertGroup(GroupManageDto.builder().groupId("   ").groupNm("Blank ID").build());
        assertThat(generated).startsWith("GROUP_");

        for (String invalidId : List.of("GRP/../1", "GRP 1", "A".repeat(21), "한글그룹")) {
            var ex = assertThrows(nuri.foundation.core.exception.BusinessException.class,
                    () -> groupManageService.insertGroup(GroupManageDto.builder().groupId(invalidId).groupNm("Invalid").build()));
            assertThat(ex.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }

    @Test
    @DisplayName("그룹 다중 삭제 - 중복 제거·오름차순 잠금 후 잠긴 기존 그룹만 참조 해제하고 삭제한다")
    void deleteGroups() {
        GroupManage g1 = GroupManage.builder().groupId("G1").groupNm("Group1").build();
        GroupManage g2 = GroupManage.builder().groupId("G2").groupNm("Group2").build();
        given(groupManageRepository.findAllByGroupIdInOrderByGroupIdAscForUpdate(List.of("G1", "G2")))
                .willReturn(List.of(g1, g2));

        // When
        groupManageService.deleteGroups(new String[]{" G2 ", "G1", "G2"});

        // Then
        var order = org.mockito.Mockito.inOrder(groupManageRepository, userRepository);
        order.verify(groupManageRepository).findAllByGroupIdInOrderByGroupIdAscForUpdate(List.of("G1", "G2"));
        order.verify(userRepository).lockByGroupIdsInOrder(List.of("G1", "G2"));
        order.verify(userRepository).clearGroupIdByGroupIdIn(List.of("G1", "G2"));
        order.verify(groupManageRepository).deleteAllById(List.of("G1", "G2"));
    }

    @Test
    @DisplayName("그룹 다중 삭제 - null 또는 공백 ID 원소가 있으면 400 으로 거부하고 잠금·삭제하지 않는다")
    void deleteGroupsRejectsBlankOrNullElement() {
        var blankEx = assertThrows(nuri.foundation.core.exception.BusinessException.class,
                () -> groupManageService.deleteGroups(new String[]{"G1", "   "}));
        assertThat(blankEx.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);

        var nullEx = assertThrows(nuri.foundation.core.exception.BusinessException.class,
                () -> groupManageService.deleteGroups(new String[]{"G1", null}));
        assertThat(nullEx.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        verifyNoInteractions(userRepository, groupManageRepository);
    }

    @Test
    @DisplayName("그룹 다중 삭제 - 101개 초과는 저장소 호출 전에 거부하고 빈 목록은 무연산으로 통과한다")
    void deleteGroupsEnforcesBatchSizeAndEmptyShortCircuit() {
        groupManageService.deleteGroups(new String[0]);
        verifyNoInteractions(userRepository, groupManageRepository);

        String[] oversized = java.util.stream.IntStream.range(0, 101).mapToObj(i -> "G" + i).toArray(String[]::new);
        nuri.foundation.core.exception.BusinessException ex = org.junit.jupiter.api.Assertions.assertThrows(
                nuri.foundation.core.exception.BusinessException.class,
                () -> groupManageService.deleteGroups(oversized));
        org.junit.jupiter.api.Assertions.assertEquals(
                nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, ex.getErrorCode());
        verifyNoInteractions(userRepository, groupManageRepository);
    }

    /** [V2_155] 버전을 싣지 않은 수정 요청에 저장된 행과 같은 버전(0)을 싣는다 — 버전 대조는 전용 시험이 본다. */
    private void updateVersioned(nuri.business.service.group.dto.GroupManageDto dto) {
        if (dto.getVersion() == null) dto.setVersion(0);
        groupManageService.updateGroup(dto);
    }

    /** [V2_155] 저장된 행처럼 버전(0)을 가진 엔티티. mock 은 선언 직후에 getVersion() 을 따로 스텁한다(다른 스텁 안에서 스텁하지 않는다). */
    private static <T> T versioned(T entity) {
        if (!org.mockito.Mockito.mockingDetails(entity).isMock() || org.mockito.Mockito.mockingDetails(entity).isSpy()) {
            org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        }
        return entity;
    }
}
