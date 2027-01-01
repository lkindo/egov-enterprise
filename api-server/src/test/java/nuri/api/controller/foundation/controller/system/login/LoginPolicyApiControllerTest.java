package nuri.api.controller.foundation.controller.system.login;

import nuri.foundation.core.exception.GlobalExceptionHandler;
import nuri.business.service.login.LoginPolicyManageService;
import nuri.business.service.login.dto.LoginPolicyDto;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.MockitoAnnotations;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.Collections;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@DisplayName("LoginPolicyApiController 테스트")
class LoginPolicyApiControllerTest {

    private MockMvc mockMvc;

    @Mock
    private LoginPolicyManageService loginPolicyManageService;

    @InjectMocks
    private LoginPolicyApiController loginPolicyApiController;

    private ObjectMapper objectMapper = JsonMapper.builder().configureForJackson2().build();

    @BeforeEach
    void setUp() {
        MockitoAnnotations.openMocks(this);
        mockMvc = MockMvcBuilders.standaloneSetup(loginPolicyApiController)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    @DisplayName("로그인 정책 목록 조회 성공 — 단일 Page 쿼리로 2중 COUNT 를 피한다")
    void testGetLoginPolicyList() throws Exception {
        // Given
        LoginPolicyDto row = LoginPolicyDto.builder().userId("user01").userNm("사용자1").regYn("Y").build();
        when(loginPolicyManageService.selectLoginPolicyPage(any(), any(), any())).thenReturn(
                new org.springframework.data.domain.PageImpl<>(
                        java.util.List.of(row), org.springframework.data.domain.PageRequest.of(0, 10), 1));

        // When & Then
        mockMvc.perform(get("/api/v1/admin/system/login-policies")
                .param("page", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.total").value(1))
                .andExpect(jsonPath("$.data.page").value(1))
                .andExpect(jsonPath("$.data.list[0].userId").value("user01"));

        verify(loginPolicyManageService).selectLoginPolicyPage(
                any(),
                eq(nuri.business.domain.login.LoginPolicyListFilter.empty()),
                eq(org.springframework.data.domain.Sort.unsorted()));
        verifyNoMoreInteractions(loginPolicyManageService);
    }

    @Test
    @DisplayName("로그인 정책 목록 조회는 필터와 허용 정렬(userId/userNm)을 전달하고 어휘 밖 값은 400 으로 거부한다")
    void testGetLoginPolicyList_validatesFiltersAndSort() throws Exception {
        when(loginPolicyManageService.selectLoginPolicyPage(any(), any(), any())).thenReturn(
                new org.springframework.data.domain.PageImpl<>(
                        Collections.emptyList(), org.springframework.data.domain.PageRequest.of(0, 10), 0));

        mockMvc.perform(get("/api/v1/admin/system/login-policies")
                .param("regYn", "Y")
                .param("lmtYn", "N")
                .param("sortBy", "userNm")
                .param("sortDir", "desc"))
                .andExpect(status().isOk());

        verify(loginPolicyManageService).selectLoginPolicyPage(
                any(),
                eq(nuri.business.domain.login.LoginPolicyListFilter.of("Y", "N")),
                eq(org.springframework.data.domain.Sort.by(org.springframework.data.domain.Sort.Direction.DESC, "userNm")));

        clearInvocations(loginPolicyManageService);
        for (String[] invalid : new String[][] {
                { "regYn", "X" },
                { "lmtYn", "y" },
                { "sortBy", "lmtYn" },
                { "sortBy", "userId", "sortDir", "sideways" },
                { "sortDir", "asc" },
        }) {
            var req = get("/api/v1/admin/system/login-policies");
            for (int i = 0; i < invalid.length; i += 2) req = req.param(invalid[i], invalid[i + 1]);
            mockMvc.perform(req).andExpect(status().isBadRequest());
        }
        verifyNoInteractions(loginPolicyManageService);
    }

    @Test
    @DisplayName("로그인 정책 상세 조회 성공")
    void testGetLoginPolicy() throws Exception {
        // Given
        LoginPolicyDto dto = LoginPolicyDto.builder()
                .userId("user01")
                .userNm("사용자1")
                .regYn("Y")
                .build();
        when(loginPolicyManageService.selectLoginPolicy("user01")).thenReturn(dto);

        // When & Then
        mockMvc.perform(get("/api/v1/admin/system/login-policies/user01"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.userId").value("user01"));
    }

    @Test
    @DisplayName("로그인 정책 저장 성공 - 신규")
    void testSaveLoginPolicy_New() throws Exception {
        // Given
        LoginPolicyDto dto = LoginPolicyDto.builder().userId("user01").ipAddr("127.0.0.1").build();

        // When & Then
        mockMvc.perform(post("/api/v1/admin/system/login-policies/user01")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated());

        verify(loginPolicyManageService, times(1)).insertLoginPolicy(any());
    }

    @Test
    @DisplayName("로그인 정책 저장 성공 - 기존 업데이트")
    void testSaveLoginPolicy_Update() throws Exception {
        // Given
        LoginPolicyDto dto = LoginPolicyDto.builder().userId("user01").ipAddr("127.0.0.1").build();

        // When & Then
        mockMvc.perform(put("/api/v1/admin/system/login-policies/user01")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk());

        verify(loginPolicyManageService, times(1)).updateLoginPolicy(any());
    }

    @Test
    @DisplayName("로그인 정책 삭제 성공")
    void testDeleteLoginPolicy() throws Exception {
        // When & Then
        mockMvc.perform(delete("/api/v1/admin/system/login-policies/user01").param("version", "2"))
                .andExpect(status().isOk());

        verify(loginPolicyManageService, times(1)).deleteLoginPolicy(org.mockito.ArgumentMatchers.argThat(
                dto -> "user01".equals(dto.getUserId()) && Integer.valueOf(2).equals(dto.getVersion())));
    }
}
