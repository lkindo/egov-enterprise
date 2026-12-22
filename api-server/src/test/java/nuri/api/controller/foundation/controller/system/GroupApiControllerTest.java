package nuri.api.controller.foundation.controller.system;

import nuri.business.test.BaseControllerTest;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import nuri.business.service.group.GroupManageService;
import nuri.business.service.group.dto.GroupManageDto;
import org.springframework.http.MediaType;

import java.util.Collections;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@DisplayName("GroupApiController 테스트")
class GroupApiControllerTest extends BaseControllerTest {

    private GroupManageService groupManageService;
    private tools.jackson.databind.ObjectMapper objectMapper = tools.jackson.databind.json.JsonMapper.builder().configureForJackson2().build();

    @Override
    protected Object getController() {
        groupManageService = mock(GroupManageService.class);
        return new GroupApiController(groupManageService);
    }

    @Test
    @DisplayName("그룹 목록 조회 성공")
    void testGetGroups() throws Exception {
        // Given
        when(groupManageService.selectGroupList(any())).thenReturn(Collections.emptyList());
        when(groupManageService.selectGroupListTotCnt(any())).thenReturn(0);

        // When & Then
        mockMvc.perform(get("/api/v1/admin/system/groups")
                .param("page", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));
    }

    @Test
    @DisplayName("그룹 상세 조회 성공")
    void testGetGroup() throws Exception {
        // Given
        GroupManageDto dto = new GroupManageDto();
        dto.setGroupId("GROUP_001");
        dto.setGroupNm("관리자 그룹");
        when(groupManageService.selectGroup("GROUP_001")).thenReturn(dto);

        // When & Then
        mockMvc.perform(get("/api/v1/admin/system/groups/GROUP_001"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.groupId").value("GROUP_001"));
    }

    @Test
    @DisplayName("그룹 등록 성공")
    void testCreateGroup() throws Exception {
        // Given
        GroupManageDto dto = new GroupManageDto();
        dto.setGroupId("GROUP_NEW");
        dto.setGroupNm("신규 그룹");

        // When & Then
        mockMvc.perform(post("/api/v1/admin/system/groups")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated());

        verify(groupManageService, times(1)).insertGroup(any(GroupManageDto.class));
    }

    @Test
    @DisplayName("그룹 삭제 성공")
    void testDeleteGroup() throws Exception {
        // When & Then
        mockMvc.perform(delete("/api/v1/admin/system/groups/GROUP_001")
                .param("version", "0"))
                .andExpect(status().isOk());

        verify(groupManageService, times(1)).deleteGroup("GROUP_001", 0);
    }

    @Test
    @DisplayName("그룹 삭제는 버전 누락이나 음수 버전을 서비스 호출 전에 400으로 거부한다")
    void testDeleteGroupRequiresValidVersion() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/system/groups/GROUP_001"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(delete("/api/v1/admin/system/groups/GROUP_001")
                .param("version", "-1"))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(groupManageService);
    }

    @Test
    @DisplayName("그룹 수정 성공")
    void testUpdateGroup() throws Exception {
        GroupManageDto dto = new GroupManageDto();
        dto.setGroupNm("Updated");
        mockMvc.perform(put("/api/v1/admin/system/groups/GROUP_001")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("그룹 다중 삭제")
    void testDeleteGroups() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/system/groups")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(List.of("G1", "G2"))))
                .andExpect(status().isOk());
        verify(groupManageService).deleteGroups(any());
    }

    @Test
    @DisplayName("그룹 다중 삭제는 최대 100개 ID를 허용하고 101개 이상은 서비스 호출 전에 거부한다")
    void testDeleteGroupsBatchSizeBoundary() throws Exception {
        List<String> maxIds = java.util.stream.IntStream.range(0, 100).mapToObj(i -> "G" + i).toList();
        mockMvc.perform(delete("/api/v1/admin/system/groups")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(maxIds)))
                .andExpect(status().isOk());
        verify(groupManageService).deleteGroups(any());

        clearInvocations(groupManageService);
        List<String> oversizedIds = java.util.stream.IntStream.range(0, 101).mapToObj(i -> "G" + i).toList();
        mockMvc.perform(delete("/api/v1/admin/system/groups")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(oversizedIds)))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(groupManageService);
    }
}