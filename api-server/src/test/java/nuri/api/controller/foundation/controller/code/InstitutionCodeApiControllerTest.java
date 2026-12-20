package nuri.api.controller.foundation.controller.code;

import nuri.foundation.core.exception.GlobalExceptionHandler;
import nuri.business.service.code.InstitutionCodeService;
import nuri.business.service.code.dto.InstitutionCodeDto;
import nuri.business.service.code.dto.InstitutionCodeRecptnDto;
import nuri.business.domain.common.BaseSearchDto;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.MockitoAnnotations;
import org.springframework.http.MediaType;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;

import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@DisplayName("InstitutionCodeApiController 단위 테스트")
class InstitutionCodeApiControllerTest {

    private MockMvc mockMvc;

    @Mock
    private InstitutionCodeService institutionCodeService;

    @InjectMocks
    private InstitutionCodeApiController institutionCodeApiController;

    @BeforeEach
    void setUp() {
        MockitoAnnotations.openMocks(this);
        mockMvc = MockMvcBuilders.standaloneSetup(institutionCodeApiController)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("기관코드 목록 조회")
    void getInstitutionCodeList() throws Exception {
        // 총건수는 목록과 같은 Page 에서 나온다. 검색을 무시하던 별도 count() 경로는 제거됐다.
        Page<InstitutionCodeDto> page = new PageImpl<>(List.of(new InstitutionCodeDto()), PageRequest.of(0, 10), 42);
        when(institutionCodeService.selectInstitutionCodeList(any(BaseSearchDto.class))).thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/codes/institution")
                .param("page", "1")
                .param("size", "10")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.total").value(42));
    }

    @Test
    @DisplayName("기관코드 상세 조회")
    void getInstitutionCodeDetail() throws Exception {
        InstitutionCodeDto dto = new InstitutionCodeDto();
        dto.setInstCd("INST1");
        when(institutionCodeService.selectInstitutionCodeDetail(any(InstitutionCodeDto.class))).thenReturn(dto);

        mockMvc.perform(get("/api/v1/admin/system/codes/institution/INST1")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.instCd").value("INST1"));
    }

    @Test
    @DisplayName("기관코드 수신 내역 조회")
    void getInstitutionCodeRecptnList() throws Exception {
        // 종전에는 서버가 전량을 내려주고 컨트롤러가 list.size() 를 총건수로 썼다 —
        // 화면은 그 값으로 도달할 수 없는 페이지 번호를 그렸다.
        Page<InstitutionCodeRecptnDto> page = new PageImpl<>(
                List.of(new InstitutionCodeRecptnDto()), PageRequest.of(0, 10), 37);
        when(institutionCodeService.selectInstitutionCodeRecptnList(any(BaseSearchDto.class))).thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/codes/institution/receptions")
                .param("page", "1")
                .param("processSe", "1")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.list.length()").value(1))
                .andExpect(jsonPath("$.data.total").value(37));
    }

    @Test
    @DisplayName("기관코드 수신 처리 (익명)")
    void processInstitutionCodeRecptn_Anonymous() throws Exception {
        mockMvc.perform(post("/api/v1/admin/system/codes/institution/receptions/process")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"ocrnYmd\":\"20240101\", \"instCd\":\"I1\", \"jobSn\":1}")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk());
    }

    @org.junit.jupiter.params.ParameterizedTest(name = "수신 처리 필수 키 누락 거부: {0}")
    @org.junit.jupiter.params.provider.ValueSource(strings = {
            "{\"instCd\":\"I1\", \"jobSn\":1}",
            "{\"ocrnYmd\":\"20240101\", \"jobSn\":1}",
            "{\"ocrnYmd\":\"20240101\", \"instCd\":\"I1\"}"
    })
    @DisplayName("기관코드 수신 처리는 ocrnYmd·instCd·jobSn 누락 시 400 으로 거부한다")
    void processInstitutionCodeRecptn_RejectsMissingKey(String payload) throws Exception {
        mockMvc.perform(post("/api/v1/admin/system/codes/institution/receptions/process")
                .contentType(MediaType.APPLICATION_JSON)
                .content(payload)
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());
    }
}
