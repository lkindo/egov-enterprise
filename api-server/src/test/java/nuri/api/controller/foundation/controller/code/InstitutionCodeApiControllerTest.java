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
        Page<InstitutionCodeDto> page = new PageImpl<>(List.of(new InstitutionCodeDto()), PageRequest.of(0, 10), 42);
        when(institutionCodeService.selectInstitutionCodeList(any(BaseSearchDto.class), eq("0"))).thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/codes/institution")
                .param("page", "1")
                .param("size", "10")
                .param("ablYn", "0")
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
        Page<InstitutionCodeRecptnDto> page = new PageImpl<>(
                List.of(new InstitutionCodeRecptnDto()), PageRequest.of(0, 10), 37);
        when(institutionCodeService.selectInstitutionCodeRecptnList(any(BaseSearchDto.class), eq("1"))).thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/codes/institution/receptions")
                .param("page", "1")
                .param("procSe", "1")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.list.length()").value(1))
                .andExpect(jsonPath("$.data.total").value(37));
    }

    @Test
    @DisplayName("기관코드 목록/수신 이력은 잘못된 필터 값을 400 으로 응답한다")
    void rejectsInvalidFilterValues() throws Exception {
        when(institutionCodeService.selectInstitutionCodeList(any(BaseSearchDto.class), eq("Y")))
                .thenThrow(new nuri.foundation.core.exception.BusinessException(
                        nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, "invalid"));
        when(institutionCodeService.selectInstitutionCodeRecptnList(any(BaseSearchDto.class), eq("9")))
                .thenThrow(new nuri.foundation.core.exception.BusinessException(
                        nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE, "invalid"));

        mockMvc.perform(get("/api/v1/admin/system/codes/institution")
                .param("ablYn", "Y")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        mockMvc.perform(get("/api/v1/admin/system/codes/institution/receptions")
                .param("procSe", "9")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());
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
