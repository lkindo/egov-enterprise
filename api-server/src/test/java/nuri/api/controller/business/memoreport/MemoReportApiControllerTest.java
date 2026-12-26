package nuri.api.controller.business.memoreport;

import nuri.business.service.memoreport.MemoReportService;
import nuri.business.service.memoreport.dto.MemoReportDto;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.core.MethodParameter;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.MediaType;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class MemoReportApiControllerTest {

    private static final String READ_TOKEN = "a".repeat(64);

    private MockMvc mockMvc;
    private MemoReportService memoReportService;
    private ObjectMapper objectMapper = JsonMapper.builder().configureForJackson2().build();

    @BeforeEach
    void setUp() {
        memoReportService = mock(MemoReportService.class);
        
        HandlerMethodArgumentResolver userDetailsResolver = new HandlerMethodArgumentResolver() {
            @Override
            public boolean supportsParameter(MethodParameter parameter) {
                return parameter.getParameterType().equals(UserDetails.class);
            }

            @Override
            public Object resolveArgument(MethodParameter parameter, ModelAndViewContainer mavContainer,
                                        NativeWebRequest webRequest, WebDataBinderFactory binderFactory) {
                UserDetails user = mock(UserDetails.class);
                when(user.getUsername()).thenReturn("testUser");
                return user;
            }
        };

        mockMvc = MockMvcBuilders.standaloneSetup(new MemoReportApiController(memoReportService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setCustomArgumentResolvers(nuri.business.support.PageableTestResolvers.standard(), userDetailsResolver)
                .build();
    }

    @Test
    @DisplayName("메모보고 목록 조회 - 성공")
    void getMemoReports_success() throws Exception {
        when(memoReportService.getMemoReportList(any(), any(), any(), any())).thenReturn(new PageImpl<>(Collections.emptyList()));
        mockMvc.perform(get("/api/v1/memo-reports")).andExpect(status().isOk());
    }

    @Test
    @DisplayName("나의 메모보고 목록 조회 - 성공")
    void getMyReports_success() throws Exception {
        when(memoReportService.getMyReportList(anyString(), any(), any(), any(), any())).thenReturn(new PageImpl<>(Collections.emptyList()));
        mockMvc.perform(get("/api/v1/memo-reports/my")).andExpect(status().isOk());
    }

    @Test
    @DisplayName("수신 메모보고 목록 조회 - 성공")
    void getReceivedReports_success() throws Exception {
        when(memoReportService.getReceivedReportList(anyString(), any(), any(), any(), any())).thenReturn(new PageImpl<>(Collections.emptyList()));
        mockMvc.perform(get("/api/v1/memo-reports/received")).andExpect(status().isOk());
    }

    @Test
    @DisplayName("전체·발신함·수신함이 검색어·미열람·지시 여부 필터를 서비스로 전달한다")
    void scopedLists_passSearchKeyword() throws Exception {
        when(memoReportService.getMemoReportList(any(), any(), any(), any())).thenReturn(new PageImpl<>(Collections.emptyList()));
        when(memoReportService.getMyReportList(anyString(), any(), any(), any(), any())).thenReturn(new PageImpl<>(Collections.emptyList()));
        when(memoReportService.getReceivedReportList(anyString(), any(), any(), any(), any())).thenReturn(new PageImpl<>(Collections.emptyList()));

        mockMvc.perform(get("/api/v1/memo-reports").param("searchKeyword", "보고").param("unreadOnly", "true").param("instructed", "false"))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/memo-reports/my").param("searchKeyword", "보고").param("unreadOnly", "true").param("instructed", "true"))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/memo-reports/received").param("searchKeyword", "보고").param("unreadOnly", "false").param("instructed", "false"))
                .andExpect(status().isOk());

        verify(memoReportService).getMemoReportList(eq("보고"), eq(true), eq(false), any());
        verify(memoReportService).getMyReportList(anyString(), eq("보고"), eq(true), eq(true), any());
        verify(memoReportService).getReceivedReportList(anyString(), eq("보고"), eq(false), eq(false), any());
    }

    @Test
    @DisplayName("잘못된 unreadOnly·instructed boolean 값은 400으로 거절한다")
    void listFilters_rejectInvalidBooleans() throws Exception {
        mockMvc.perform(get("/api/v1/memo-reports").param("unreadOnly", "invalid")).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/memo-reports/my").param("instructed", "invalid")).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/memo-reports/received").param("unreadOnly", "maybe")).andExpect(status().isBadRequest());
        verifyNoInteractions(memoReportService);
    }

    @Test
    @DisplayName("메모보고 상세 조회 - 성공")
    void getMemoReport_success() throws Exception {
        when(memoReportService.getMemoReport(1L)).thenReturn(MemoReportDto.builder().memoRptSn(1L)
                .instructionReadToken(READ_TOKEN).attachments(List.of(nuri.business.service.file.dto.FileDto.builder()
                        .atchFileSn(12L).fileSn(1).orignlFileNm("보고.pdf").fileMg(15L).build())).build());
        mockMvc.perform(get("/api/v1/memo-reports/1")).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.instructionReadToken").value(READ_TOKEN))
                .andExpect(jsonPath("$.data.attachments[0].orignlFileNm").value("보고.pdf"))
                .andExpect(jsonPath("$.data.attachments[0].fileStrgPath").doesNotExist())
                .andExpect(jsonPath("$.data.attachments[0].strgFileNm").doesNotExist())
                .andExpect(jsonPath("$.data.attachments[0].id").doesNotExist());
        verify(memoReportService).getMemoReport(1L);
        verifyNoMoreInteractions(memoReportService);
    }

    @Test
    @DisplayName("메모보고 등록 - 성공")
    void createMemoReport_success() throws Exception {
        when(memoReportService.createMemoReport(eq("testUser"), any())).thenReturn(2L);
        mockMvc.perform(post("/api/v1/memo-reports")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {
                          "memoRptSn": 999,
                          "rptTtl": "Subject",
                          "memoRptYmd": "20260906",
                          "userId": "forged-writer",
                          "wrterNm": "forged-writer-name",
                          "rptrId": "USER",
                          "rptrNm": "forged-recipient-name",
                          "rptCn": "Content",
                          "drctnMttr": "forged-instruction",
                          "drctnMttrRegDt": "2026-09-06T01:00:00",
                          "rptrInqDt": "2026-09-06T02:00:00",
                          "crtDt": "2026-09-06T03:00:00"
                          ,"instructionReadToken": "forged-token"
                          ,"attachments": [{"atchFileSn": 99, "fileSn": 1}]
                        }
                        """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data").value(2));

        ArgumentCaptor<MemoReportDto> dto = ArgumentCaptor.forClass(MemoReportDto.class);
        verify(memoReportService).createMemoReport(eq("testUser"), dto.capture());
        assertEquals("Subject", dto.getValue().getRptTtl());
        assertEquals("USER", dto.getValue().getRptrId());
        assertNull(dto.getValue().getMemoRptSn());
        assertNull(dto.getValue().getUserId());
        assertNull(dto.getValue().getWrterNm());
        assertNull(dto.getValue().getRptrNm());
        assertNull(dto.getValue().getDrctnMttr());
        assertNull(dto.getValue().getDrctnMttrRegDt());
        assertNull(dto.getValue().getRptrInqDt());
        assertNull(dto.getValue().getCrtDt());
        assertNull(dto.getValue().getInstructionReadToken());
        assertNull(dto.getValue().getAttachments());
    }

    @Test
    @DisplayName("메모보고 등록은 직접 저장 문자열의 필수·물리 길이 계약을 검증한다")
    void createMemoReport_rejectsInvalidStorageContract() throws Exception {
        List<Map<String, Object>> invalidBodies = List.of(
                Map.of("rptTtl", " ", "memoRptYmd", "20260906", "rptrId", "USER", "rptCn", "내용"),
                Map.of("rptTtl", "제목", "memoRptYmd", "20260906", "rptrId", " ", "rptCn", "내용"),
                Map.of("rptTtl", "가".repeat(101), "memoRptYmd", "20260906", "rptrId", "USER", "rptCn", "내용"),
                Map.of("rptTtl", "제목", "memoRptYmd", "202609061", "rptrId", "USER", "rptCn", "내용"),
                Map.of("rptTtl", "제목", "memoRptYmd", "20260906", "rptrId", "U".repeat(21), "rptCn", "내용"),
                Map.of("rptTtl", "제목", "memoRptYmd", "20260906", "rptrId", "USER", "rptCn", "가".repeat(4001)));

        for (Map<String, Object> body : invalidBodies) {
            mockMvc.perform(post("/api/v1/memo-reports")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(body)))
                    .andExpect(status().isBadRequest());
        }

        verifyNoInteractions(memoReportService);
    }

    @Test
    @DisplayName("메모보고 수정 - 성공")
    void updateMemoReport_success() throws Exception {
        MemoReportDto dto = MemoReportDto.builder().rptTtl("Update").rptrId("USER").build();
        mockMvc.perform(put("/api/v1/memo-reports/1")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk());
        verify(memoReportService).updateMemoReport(eq(1L), eq("testUser"), any());
    }

    @Test
    @DisplayName("메모보고 수정도 직접 저장 문자열 계약을 우회하지 않는다")
    void updateMemoReport_rejectsInvalidStorageContract() throws Exception {
        mockMvc.perform(put("/api/v1/memo-reports/1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "rptTtl", "제목",
                                "memoRptYmd", "20260906",
                                "rptrId", "USER",
                                "rptCn", "가".repeat(4001)))))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(memoReportService);
    }

    @Test
    @DisplayName("지시사항 typed JSON 업데이트 - 성공")
    void updateDrctMatter_typedJsonSuccess() throws Exception {
        mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(Map.of("drctnMttr", "Do it now",
                        "instructionReadToken", READ_TOKEN))))
                .andExpect(status().isOk());
        verify(memoReportService).updateDrctMatter(1L, "Do it now", READ_TOKEN);
    }

    @Test
    @DisplayName("지시사항은 공백이 아니고 입력 한도 4000자 이하여야 한다")
    void updateDrctMatter_rejectsInvalidTypedJson() throws Exception {
        for (String instruction : new String[]{"   ", "가".repeat(4001)}) {
            mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(
                                    java.util.Map.of("drctnMttr", instruction, "instructionReadToken", READ_TOKEN))))
                    .andExpect(status().isBadRequest());
        }

        verifyNoInteractions(memoReportService);
    }

    @Test
    @DisplayName("기존 application/json 문자열 지시사항 요청은 토큰이 없어 거절한다")
    void updateDrctMatter_rejectsLegacyJsonString() throws Exception {
        mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString("Legacy JSON instruction")))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(memoReportService);
    }

    @Test
    void updateDrctMatter_acceptsExistingMaximumLength() throws Exception {
        String instruction = "가".repeat(4000);
        mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn").contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("drctnMttr", instruction,
                                "instructionReadToken", READ_TOKEN))))
                .andExpect(status().isOk());
        verify(memoReportService).updateDrctMatter(1L, instruction, READ_TOKEN);
    }

    @Test
    void updateDrctMatter_rejectsNonStringAndNonCanonicalToken() throws Exception {
        for (Object token : List.of(true, Map.of("token", READ_TOKEN), List.of(READ_TOKEN),
                "A".repeat(64), "a".repeat(63), "a".repeat(65), READ_TOKEN + "\n", " " + READ_TOKEN)) {
            mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn").contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(Map.of("drctnMttr", "지시",
                                    "instructionReadToken", token))))
                    .andExpect(status().isBadRequest());
        }
        verifyNoInteractions(memoReportService);
    }

    @Test
    void updateDrctMatter_rejectsNonStringInstructionEvenWithValidToken() throws Exception {
        for (Object instruction : List.of(123, true, Map.of("text", "지시"), List.of("지시"))) {
            mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn").contentType(MediaType.APPLICATION_JSON)
                            .content(objectMapper.writeValueAsString(Map.of("drctnMttr", instruction,
                                    "instructionReadToken", READ_TOKEN))))
                    .andExpect(status().isBadRequest());
        }
        verifyNoInteractions(memoReportService);
    }

    @Test
    void updateDrctMatter_preservesRecipientOnlyForbiddenResponse() throws Exception {
        doThrow(new nuri.foundation.core.exception.BusinessException(
                nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED))
                .when(memoReportService).updateDrctMatter(1L, "관리자 지시", READ_TOKEN);
        mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn").contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("drctnMttr", "관리자 지시",
                                "instructionReadToken", READ_TOKEN))))
                .andExpect(status().isForbidden());
    }

    @Test
    void updateDrctMatter_reportsConflictWithoutReturningCurrentToken() throws Exception {
        doThrow(new nuri.foundation.core.exception.BusinessException(
                nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION))
                .when(memoReportService).updateDrctMatter(1L, "지시", READ_TOKEN);
        mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn").contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("drctnMttr", "지시",
                                "instructionReadToken", READ_TOKEN))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.instructionReadToken").doesNotExist());
    }

    @Test
    @DisplayName("메모보고 삭제 - 성공")
    void deleteMemoReport_success() throws Exception {
        mockMvc.perform(delete("/api/v1/memo-reports/1").param("version", "3")).andExpect(status().isOk());
        verify(memoReportService).deleteMemoReport(1L, 3);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {
            "\"Legacy JSON instruction\"",
            "{\"drctnMttr\":\"Do it now\"}",
            "{\"drctnMttr\":\"Do it now\",\"instructionReadToken\":null}",
            "{\"drctnMttr\":\"Do it now\",\"instructionReadToken\":123}",
            "{\"drctnMttr\":\"Do it now\",\"instructionReadToken\":1111111111111111111111111111111111111111111111111111111111111111}",
            "{\"drctnMttr\":\"Do it now\",\"instructionReadToken\":\"abc\"}"
    })
    @DisplayName("읽은 본문·첨부를 확인할 토큰 없는 지시는 저장하지 않는다")
    void instructionRequiresAWellFormedReadToken(String body) throws Exception {
        mockMvc.perform(patch("/api/v1/memo-reports/1/instr-cn")
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(memoReportService);
    }

    @Test
    void deleteMemoReport_rejectsNegativeVersion() throws Exception {
        mockMvc.perform(delete("/api/v1/memo-reports/1").param("version", "-1"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(memoReportService);
    }
}
