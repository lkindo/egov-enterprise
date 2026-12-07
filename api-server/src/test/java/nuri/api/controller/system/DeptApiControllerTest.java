package nuri.api.controller.system;

import nuri.business.test.BaseControllerTest;
import nuri.business.service.department.DeptManageService;
import nuri.business.service.department.dto.DeptManageDto;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.http.MediaType;

import java.util.Collections;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

public class DeptApiControllerTest extends BaseControllerTest {

    private DeptManageService deptManageService;
    private tools.jackson.databind.ObjectMapper objectMapper = tools.jackson.databind.json.JsonMapper.builder().configureForJackson2().build();

    @Override
    protected Object getController() {
        deptManageService = mock(DeptManageService.class);
        return new DeptApiController(deptManageService);
    }

    @Test
    public void getDeptTree_ShouldReturnListUsingUnpagedSearch() throws Exception {
        DeptManageDto dto = DeptManageDto.builder()
                .ognzId("DEPT_TREE_TEST")
                .ognzNm("검색 부서")
                .build();
        when(deptManageService.getDeptManageList(eq("검색"), argThat(Pageable::isUnpaged)))
                .thenReturn(new PageImpl<>(Collections.singletonList(dto)));

        mockMvc.perform(get("/api/v1/admin/system/departments/tree")
                .param("keyword", "검색")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data").isArray())
                .andExpect(jsonPath("$.data[0].ognzId").value("DEPT_TREE_TEST"));

        verify(deptManageService).getDeptManageList(eq("검색"), argThat(Pageable::isUnpaged));
    }

    @Test
    public void getDepts_ShouldReturnPagedDepts() throws Exception {
        DeptManageDto dto = DeptManageDto.builder()
                .ognzId("ORGNZT_0000000000001")
                .ognzNm("테스트 부서")
                .ognzExpln("테스트 부서 설명")
                .build();
        Page<DeptManageDto> page = new PageImpl<>(Collections.singletonList(dto), PageRequest.of(0, 10), 1);

        when(deptManageService.getDeptManageList(eq("테스트"), any(Pageable.class))).thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/departments")
                .param("keyword", "테스트")
                .param("page", "1")
                .param("size", "10")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list[0].ognzId").value("ORGNZT_0000000000001"))
                .andExpect(jsonPath("$.data.list[0].ognzNm").value("테스트 부서"));
    }

    @Test
    public void getDept_ShouldReturnDeptDetail() throws Exception {
        DeptManageDto dto = DeptManageDto.builder()
                .ognzId("ORGNZT_0000000000001")
                .ognzNm("테스트 부서")
                .ognzExpln("테스트 부서 설명")
                .build();

        when(deptManageService.getDeptManage("ORGNZT_0000000000001")).thenReturn(dto);

        mockMvc.perform(get("/api/v1/admin/system/departments/ORGNZT_0000000000001")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.ognzId").value("ORGNZT_0000000000001"))
                .andExpect(jsonPath("$.data.ognzNm").value("테스트 부서"));
    }

    /**
     * ⚠ 회귀 방지: 종전 이 테스트는 요청 본문에 ognzId("ORGNZT_NEW")를 명시해 통과했고, 그 때문에
     * "실제 등록 폼은 ognzId 를 보내지 않아 @NotBlank 로 항상 400" 이라는 결함을 잡지 못했다.
     * 이제 ognzId 를 **보내지 않는** 실제 UI 계약으로 요청하고, 서버가 채번한 ID 가 응답되는지 단언한다.
     */
    @Test
    public void insertDept_ShouldSucceed() throws Exception {
        DeptManageDto dto = DeptManageDto.builder()
                .ognzNm("신규 부서")
                .ognzExpln("신규 부서 설명")
                .build();

        when(deptManageService.insertDeptManage(any(DeptManageDto.class))).thenReturn("ORGNZT_GENERATED");

        mockMvc.perform(post("/api/v1/admin/system/departments")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data").value("ORGNZT_GENERATED"));

        verify(deptManageService, times(1)).insertDeptManage(any(DeptManageDto.class));
    }

    @Test
    public void updateDeptHierarchy_ShouldSucceed() throws Exception {
        String body = "[{\"ognzId\":\"ORGNZT_CHILD\",\"upOgnzId\":\"ORGNZT_PARENT\",\"sortOrdr\":1,\"version\":3}]";
        doNothing().when(deptManageService).updateDeptHierarchy(any());

        mockMvc.perform(put("/api/v1/admin/system/departments/batch-hierarchy")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(deptManageService, times(1)).updateDeptHierarchy(argThat(items ->
                items.size() == 1
                        && "ORGNZT_CHILD".equals(items.get(0).getOgnzId())
                        && "ORGNZT_PARENT".equals(items.get(0).getUpOgnzId())
                        && Integer.valueOf(1).equals(items.get(0).getSortOrdr())
                        && Integer.valueOf(3).equals(items.get(0).getVersion())));
    }

    @Test
    public void updateDeptHierarchy_MissingVersion_ShouldBeRejected() throws Exception {
        // 조직도에서 받은 버전이 없으면 낡은 화면의 저장을 가를 수 없다 — 서비스에 닿기 전에 400 이다.
        mockMvc.perform(put("/api/v1/admin/system/departments/batch-hierarchy")
                .contentType(MediaType.APPLICATION_JSON)
                .content("[{\"ognzId\":\"ORGNZT_CHILD\",\"sortOrdr\":1}]"))
                .andExpect(status().isBadRequest());

        verify(deptManageService, never()).updateDeptHierarchy(any());
    }

    @Test
    public void updateDeptHierarchy_MissingDepartmentId_ShouldBeRejected() throws Exception {
        String body = "[{\"upOgnzId\":\"ORGNZT_PARENT\",\"sortOrdr\":1}]";

        mockMvc.perform(put("/api/v1/admin/system/departments/batch-hierarchy")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
                .andExpect(status().isBadRequest());

        verify(deptManageService, never()).updateDeptHierarchy(any());
    }

    @Test
    public void updateDeptHierarchy_NullItemOrOversizedBatch_ShouldBeRejected() throws Exception {
        mockMvc.perform(put("/api/v1/admin/system/departments/batch-hierarchy")
                .contentType(MediaType.APPLICATION_JSON)
                .content("[null]"))
                .andExpect(status().isBadRequest());

        String oversized = java.util.stream.IntStream.rangeClosed(1, 501)
                .mapToObj(i -> "{\"ognzId\":\"DEPT_" + i + "\",\"sortOrdr\":" + i + ",\"version\":0}")
                .collect(java.util.stream.Collectors.joining(",", "[", "]"));
        mockMvc.perform(put("/api/v1/admin/system/departments/batch-hierarchy")
                .contentType(MediaType.APPLICATION_JSON)
                .content(oversized))
                .andExpect(status().isBadRequest());

        verify(deptManageService, never()).updateDeptHierarchy(any());
    }

    @Test
    public void updateDept_ShouldSucceed() throws Exception {
        DeptManageDto dto = DeptManageDto.builder()
                .ognzId("ORGNZT_0000000000001")
                .ognzNm("수정 부서")
                .ognzExpln("수정 부서 설명")
                .build();

        doNothing().when(deptManageService).updateDeptManage(any(DeptManageDto.class));

        mockMvc.perform(put("/api/v1/admin/system/departments/ORGNZT_0000000000001")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(deptManageService, times(1)).updateDeptManage(argThat(d -> "ORGNZT_0000000000001".equals(d.getOgnzId())));
    }

    @Test
    public void deleteDept_ShouldSucceed() throws Exception {
        doNothing().when(deptManageService).deleteDeptManage("ORGNZT_0000000000001", 3);

        mockMvc.perform(delete("/api/v1/admin/system/departments/ORGNZT_0000000000001").param("version", "3"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(deptManageService, times(1)).deleteDeptManage("ORGNZT_0000000000001", 3);
    }

    @Test
    public void deleteDept_WithoutVersionIsBadRequestAndDoesNotDelete() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/system/departments/ORGNZT_0000000000001"))
                .andExpect(status().isBadRequest());

        verify(deptManageService, never()).deleteDeptManage(anyString(), any());
    }
}
