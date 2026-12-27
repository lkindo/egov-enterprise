package nuri.api.controller.foundation.controller.code;

import nuri.business.domain.code.AdministCodeListFilter;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import nuri.foundation.security.service.CustomUserDetails;
import nuri.business.service.code.AdministCodeService;
import nuri.business.service.code.dto.AdministCodeDto;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.MockitoAnnotations;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@DisplayName("AdministCodeApiController 단위 테스트")
class AdministCodeApiControllerTest {

    private MockMvc mockMvc;

    @Mock
    private AdministCodeService administCodeService;

    @InjectMocks
    private AdministCodeApiController administCodeApiController;

    private final ObjectMapper objectMapper = JsonMapper.builder().configureForJackson2().build();

    @BeforeEach
    void setUp() {
        MockitoAnnotations.openMocks(this);
        mockMvc = MockMvcBuilders.standaloneSetup(administCodeApiController)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("행정코드 목록 조회")
    void getAdministCodeList() throws Exception {
        Page<AdministCodeDto> page = new PageImpl<>(List.of(new AdministCodeDto()));
        when(administCodeService.getAdministCodeList(
                eq("test"), eq(AdministCodeListFilter.of("1", "Y")), any(PageRequest.class)))
                .thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/codes/administ")
                .param("page", "1")
                .param("size", "10")
                .param("searchKeyword", "test")
                .param("admdstSeCd", "1")
                .param("useYn", "Y")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));
    }

    @Test
    @DisplayName("행정코드 목록 조회 - 허용되지 않은 구분/사용 여부는 서비스 호출 전 400")
    void getAdministCodeListRejectsInvalidFilter() throws Exception {
        mockMvc.perform(get("/api/v1/admin/system/codes/administ")
                        .param("admdstSeCd", "9")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        mockMvc.perform(get("/api/v1/admin/system/codes/administ")
                        .param("useYn", "Z")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(administCodeService);
    }

    @Test
    @DisplayName("행정코드 목록 조회 - pageUnit 안전 상한 초과는 서비스 호출 전 400")
    void getAdministCodeListRejectsOversizedPageUnit() throws Exception {
        mockMvc.perform(get("/api/v1/admin/system/codes/administ")
                        .param("page", "1")
                        .param("size", "101")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(administCodeService);
    }

    @Test
    @DisplayName("행정코드 상세 조회")
    void getAdministCodeDetail() throws Exception {
        AdministCodeDto dto = new AdministCodeDto();
        dto.setAdmdstCd("A1");
        when(administCodeService.getAdministCodeDetail("A1")).thenReturn(dto);

        mockMvc.perform(get("/api/v1/admin/system/codes/administ/A1")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.admdstCd").value("A1"));
    }

    @Test
    @DisplayName("행정코드 등록 (익명)")
    void createAdministCode_Anonymous() throws Exception {
        AdministCodeDto dto = new AdministCodeDto();
        dto.setAdmdstCd("A1");
        dto.setUseYn("Y");

        mockMvc.perform(post("/api/v1/admin/system/codes/administ")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated());
    }

    @Test
    @DisplayName("행정코드 등록 (인증)")
    void createAdministCode_Authenticated() throws Exception {
        CustomUserDetails userDetails = mock(CustomUserDetails.class);
        when(userDetails.getEsntlId()).thenReturn("USR_1");
        UsernamePasswordAuthenticationToken auth = new UsernamePasswordAuthenticationToken(userDetails, null);
        SecurityContextHolder.getContext().setAuthentication(auth);

        AdministCodeDto dto = new AdministCodeDto();
        dto.setAdmdstCd("A1");
        dto.setUseYn("Y");

        mockMvc.perform(post("/api/v1/admin/system/codes/administ")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated());
    }

    @Test
    @DisplayName("행정코드 수정")
    void updateAdministCode() throws Exception {
        AdministCodeDto dto = new AdministCodeDto();
        dto.setAdmdstCd("A1");
        dto.setUseYn("Y");

        mockMvc.perform(put("/api/v1/admin/system/codes/administ/A1")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("행정코드 삭제")
    void deleteAdministCode() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/system/codes/administ/A1").param("version", "3")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk());
        org.mockito.Mockito.verify(administCodeService).deleteAdministCode("A1", 3);
    }

    @Test
    void deleteAdministCode_rejectsNegativeVersion() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/system/codes/administ/A1").param("version", "-1"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(administCodeService);
    }
}
