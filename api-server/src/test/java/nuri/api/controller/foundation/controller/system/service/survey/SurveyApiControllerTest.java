package nuri.api.controller.foundation.controller.system.service.survey;

import nuri.business.test.BaseControllerTest;
import nuri.business.service.survey.SurveyService;
import nuri.business.service.survey.dto.SurveyInfoDto;
import nuri.business.service.survey.dto.SurveyTemplateDto;
import nuri.business.service.survey.dto.SurveyArticleDto;
import nuri.business.service.survey.dto.SurveyQuestionDto;
import nuri.business.service.survey.dto.SurveyChildWriteResult;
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

public class SurveyApiControllerTest extends BaseControllerTest {

    private SurveyService surveyService;
    private tools.jackson.databind.ObjectMapper objectMapper = tools.jackson.databind.json.JsonMapper.builder().configureForJackson2().build();

    @Override
    protected Object getController() {
        surveyService = mock(SurveyService.class);
        return new SurveyApiController(surveyService);
    }

    // --- Templates ---

    @Test
    public void getTemplates_ShouldReturnPagedTemplates() throws Exception {
        SurveyTemplateDto dto = SurveyTemplateDto.builder()
                .srvyTmpltSn(101L)
                .srvyTmpltExpln("만족도 설문 템플릿")
                .build();
        Page<SurveyTemplateDto> page = new PageImpl<>(Collections.singletonList(dto), PageRequest.of(0, 10), 1);

        when(surveyService.getTmplatList(eq("만족도"), any(Pageable.class))).thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/surveys/templates")
                .param("keyword", "만족도")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list[0].srvyTmpltSn").value(101))
                .andExpect(jsonPath("$.data.list[0].srvyTmpltExpln").value("만족도 설문 템플릿"));
    }

    @Test
    public void getTemplate_ShouldReturnTemplateDetail() throws Exception {
        SurveyTemplateDto dto = SurveyTemplateDto.builder()
                .srvyTmpltSn(101L)
                .srvyTmpltExpln("만족도 설문 템플릿")
                .build();

        when(surveyService.getTmplat(101L)).thenReturn(dto);

        mockMvc.perform(get("/api/v1/admin/system/surveys/templates/101")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.srvyTmpltSn").value(101));
    }

    @Test
    public void insertTemplate_ShouldSucceed() throws Exception {
        SurveyTemplateDto dto = SurveyTemplateDto.builder()
                .srvyTmpltExpln("신규 만족도 템플릿")
                .build();

        when(surveyService.insertTmplat(any(SurveyTemplateDto.class))).thenReturn(11L);

        mockMvc.perform(post("/api/v1/admin/system/surveys/templates")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true));

        verify(surveyService, times(1)).insertTmplat(any(SurveyTemplateDto.class));
    }

    @Test
    public void updateTemplate_ShouldSucceed() throws Exception {
        SurveyTemplateDto dto = SurveyTemplateDto.builder()
                .srvyTmpltExpln("수정 만족도 템플릿")
                .build();

        doNothing().when(surveyService).updateTmplat(any(SurveyTemplateDto.class));

        mockMvc.perform(put("/api/v1/admin/system/surveys/templates/101")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(surveyService, times(1)).updateTmplat(argThat(t -> Long.valueOf(101L).equals(t.getSrvyTmpltSn())));
    }

    @Test
    public void deleteTemplate_ShouldSucceed() throws Exception {
        doNothing().when(surveyService).deleteTmplat(101L, 2);

        mockMvc.perform(delete("/api/v1/admin/system/surveys/templates/101").param("version", "2"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(surveyService, times(1)).deleteTmplat(101L, 2);
    }

    // --- Survey Info ---

    @Test
    public void getSurveys_ShouldReturnPagedSurveys() throws Exception {
        SurveyInfoDto dto = SurveyInfoDto.builder()
                .srvySn(201L)
                .srvyTtl("2026년 상반기 임직원 만족도 조사")
                .build();
        Page<SurveyInfoDto> page = new PageImpl<>(Collections.singletonList(dto), PageRequest.of(0, 10), 1);

        when(surveyService.getSurveyList(eq("상반기"), eq(null), eq(null), any(Pageable.class))).thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/surveys")
                .param("keyword", "상반기")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list[0].srvySn").value(201))
                .andExpect(jsonPath("$.data.list[0].srvyTtl").value("2026년 상반기 임직원 만족도 조사"));

        when(surveyService.getSurveyList(eq("상반기"), eq("ACTIVE"), eq(Boolean.FALSE), any(Pageable.class))).thenReturn(page);
        mockMvc.perform(get("/api/v1/admin/system/surveys")
                .param("keyword", "상반기")
                .param("status", "ACTIVE")
                .param("responded", "false")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.list[0].srvySn").value(201));
        verify(surveyService).getSurveyList(eq("상반기"), eq("ACTIVE"), eq(Boolean.FALSE), any(Pageable.class));
    }

    @Test
    public void getSurvey_ShouldReturnSurveyDetail() throws Exception {
        SurveyInfoDto dto = SurveyInfoDto.builder()
                .srvySn(201L)
                .srvyTtl("2026년 상반기 임직원 만족도 조사")
                .build();

        when(surveyService.getSurvey(201L)).thenReturn(dto);

        mockMvc.perform(get("/api/v1/admin/system/surveys/201")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.srvySn").value(201));
    }

    @Test
    public void insertSurvey_ShouldSucceed() throws Exception {
        SurveyInfoDto dto = SurveyInfoDto.builder()
                .srvyTmpltSn(101L)
                .srvyTtl("신규 설문조사")
                .build();

        when(surveyService.insertSurvey(any(SurveyInfoDto.class))).thenReturn(201L);

        mockMvc.perform(post("/api/v1/admin/system/surveys")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true));

        verify(surveyService, times(1)).insertSurvey(any(SurveyInfoDto.class));
    }

    @Test
    @org.junit.jupiter.api.DisplayName("[DIP B5 F6] 설문 복제는 새 제목·기간을 서비스로 넘기고 사본 번호를 돌려준다 — 기간이 비면 400")
    public void copySurvey_passesTitleAndPeriodAndRejectsMissingPeriod() throws Exception {
        when(surveyService.copySurvey(org.mockito.ArgumentMatchers.eq(201L),
                any(nuri.business.service.survey.dto.SurveyCopyRequest.class))).thenReturn(305L);

        mockMvc.perform(post("/api/v1/admin/system/surveys/201/copy")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"srvyTtl\":\"2차 조사\",\"srvyBgngYmd\":\"20261001\",\"srvyEndYmd\":\"20261031\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data").value(305));

        org.mockito.ArgumentCaptor<nuri.business.service.survey.dto.SurveyCopyRequest> captor =
                org.mockito.ArgumentCaptor.forClass(nuri.business.service.survey.dto.SurveyCopyRequest.class);
        verify(surveyService).copySurvey(org.mockito.ArgumentMatchers.eq(201L), captor.capture());
        org.assertj.core.api.Assertions.assertThat(captor.getValue().getSrvyTtl()).isEqualTo("2차 조사");
        org.assertj.core.api.Assertions.assertThat(captor.getValue().getSrvyBgngYmd()).isEqualTo("20261001");

        mockMvc.perform(post("/api/v1/admin/system/surveys/201/copy")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"srvyTtl\":\"2차 조사\"}"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(post("/api/v1/admin/system/surveys/201/copy")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"srvyTtl\":\"2차 조사\",\"srvyBgngYmd\":\"20261031\",\"srvyEndYmd\":\"20261001\"}"))
                .andExpect(status().isBadRequest());
        verify(surveyService, times(1)).copySurvey(any(), any());
    }

    @Test
    public void updateSurvey_ShouldSucceed() throws Exception {
        SurveyInfoDto dto = SurveyInfoDto.builder()
                .srvySn(201L)
                .srvyTmpltSn(101L)
                .srvyTtl("수정 설문조사")
                .build();

        doNothing().when(surveyService).updateSurvey(any(SurveyInfoDto.class));

        mockMvc.perform(put("/api/v1/admin/system/surveys/201")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(surveyService, times(1)).updateSurvey(argThat(s -> Long.valueOf(201L).equals(s.getSrvySn())));
    }

    @Test
    public void deleteSurvey_ShouldSucceed() throws Exception {
        doNothing().when(surveyService).deleteSurvey(201L, 3);

        mockMvc.perform(delete("/api/v1/admin/system/surveys/201").param("version", "3"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(surveyService, times(1)).deleteSurvey(201L, 3);
    }

    // --- Questions ---

    @Test
    public void getQuestions_ShouldReturnList() throws Exception {
        SurveyQuestionDto dto = SurveyQuestionDto.builder()
                .srvyQstnSn(301L)
                .qstnCn("현재 직무에 만족하십니까?")
                .build();

        when(surveyService.getQuestionList(201L)).thenReturn(Collections.singletonList(dto));

        mockMvc.perform(get("/api/v1/admin/system/surveys/201/questions")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].srvyQstnSn").value(301));
    }

    @Test
    public void insertQuestion_ShouldSucceed() throws Exception {
        SurveyQuestionDto dto = SurveyQuestionDto.builder()
                .srvySn(201L)
                .qstnCn("직무 만족도 질문")
                .srvyVersion(3)
                .build();

        when(surveyService.insertQuestion(any(SurveyQuestionDto.class))).thenReturn(new SurveyChildWriteResult(301L, 4));

        mockMvc.perform(post("/api/v1/admin/system/surveys/201/questions")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.id").value(301))
                .andExpect(jsonPath("$.data.srvyVersion").value(4));

        verify(surveyService, times(1)).insertQuestion(argThat(q -> Long.valueOf(201L).equals(q.getSrvySn())
                && Integer.valueOf(3).equals(q.getSrvyVersion())));
    }

    @Test
    public void updateQuestion_ShouldSucceed() throws Exception {
        SurveyQuestionDto dto = SurveyQuestionDto.builder()
                .srvyQstnSn(301L)
                .srvySn(201L)
                .qstnCn("직무 만족도 질문 수정")
                .srvyVersion(4)
                .build();

        when(surveyService.updateQuestion(any(SurveyQuestionDto.class))).thenReturn(new SurveyChildWriteResult(301L, 5));

        mockMvc.perform(put("/api/v1/admin/system/surveys/201/questions/301")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.srvyVersion").value(5));

        verify(surveyService, times(1)).updateQuestion(argThat(q -> Long.valueOf(201L).equals(q.getSrvySn())
                && Long.valueOf(301L).equals(q.getSrvyQstnSn()) && Integer.valueOf(4).equals(q.getSrvyVersion())));
    }

    @Test
    public void deleteQuestion_ShouldSucceed() throws Exception {
        when(surveyService.deleteQuestion(201L, 301L, 5)).thenReturn(new SurveyChildWriteResult(301L, 6));

        mockMvc.perform(delete("/api/v1/admin/system/surveys/201/questions/301").param("srvyVersion", "5"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.srvyVersion").value(6));

        verify(surveyService, times(1)).deleteQuestion(201L, 301L, 5);
    }

    /** 삭제는 본문이 없어 읽은 설문 버전을 질의 문자열로 받는다 — 빠지면 서비스에 닿기 전에 400 이다. */
    @Test
    public void deleteQuestionAndItem_withoutSurveyVersion_areRejected() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/system/surveys/201/questions/301"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(delete("/api/v1/admin/system/surveys/questions/items/401"))
                .andExpect(status().isBadRequest());

        verify(surveyService, never()).deleteQuestion(any(), any(), any());
        verify(surveyService, never()).deleteItem(any(), any());
    }

    /**
     * 등록·수정 본문의 설문 버전은 필수다 — 빠지면 서비스에 닿기 전에 400 이다. 서비스가 먼저 응답 존재(409)를 따지면 응답이 모인
     * 설문에서는 버전이 빠진 요청이 400 대신 409 가 된다.
     */
    @Test
    public void childWrites_withoutSurveyVersionInTheBody_areRejectedBeforeTheService() throws Exception {
        String question = objectMapper.writeValueAsString(SurveyQuestionDto.builder().srvySn(201L).qstnCn("버전 없는 문항").build());
        String item = objectMapper.writeValueAsString(SurveyArticleDto.builder().srvyQstnSn(301L).srvySn(201L).artclCn("버전 없는 항목").build());

        mockMvc.perform(post("/api/v1/admin/system/surveys/201/questions").contentType(MediaType.APPLICATION_JSON).content(question))
                .andExpect(status().isBadRequest());
        mockMvc.perform(put("/api/v1/admin/system/surveys/201/questions/301").contentType(MediaType.APPLICATION_JSON).content(question))
                .andExpect(status().isBadRequest());
        mockMvc.perform(post("/api/v1/admin/system/surveys/questions/301/items").contentType(MediaType.APPLICATION_JSON).content(item))
                .andExpect(status().isBadRequest());
        mockMvc.perform(put("/api/v1/admin/system/surveys/questions/items/401").contentType(MediaType.APPLICATION_JSON).content(item))
                .andExpect(status().isBadRequest());

        verify(surveyService, never()).insertQuestion(any());
        verify(surveyService, never()).updateQuestion(any());
        verify(surveyService, never()).insertItem(any());
        verify(surveyService, never()).updateItem(any());
    }

    // --- Items ---

    @Test
    public void insertItem_ShouldSucceed() throws Exception {
        SurveyArticleDto dto = SurveyArticleDto.builder()
                .srvyQstnSn(301L)
                .srvySn(201L)
                .artclCn("매우 만족")
                .srvyVersion(6)
                .build();

        when(surveyService.insertItem(any(SurveyArticleDto.class))).thenReturn(new SurveyChildWriteResult(401L, 7));

        mockMvc.perform(post("/api/v1/admin/system/surveys/questions/301/items")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.id").value(401))
                .andExpect(jsonPath("$.data.srvyVersion").value(7));

        verify(surveyService, times(1)).insertItem(argThat(i -> Long.valueOf(301L).equals(i.getSrvyQstnSn())
                && Integer.valueOf(6).equals(i.getSrvyVersion())));
    }

    @Test
    public void updateItem_ShouldSucceed() throws Exception {
        SurveyArticleDto dto = SurveyArticleDto.builder()
                .srvyArtclSn(401L)
                .srvyQstnSn(301L)
                .srvySn(201L)
                .artclCn("매우 만족 수정")
                .srvyVersion(7)
                .build();

        when(surveyService.updateItem(any(SurveyArticleDto.class))).thenReturn(new SurveyChildWriteResult(401L, 8));

        mockMvc.perform(put("/api/v1/admin/system/surveys/questions/items/401")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.srvyVersion").value(8));

        verify(surveyService, times(1)).updateItem(argThat(i -> Long.valueOf(401L).equals(i.getSrvyArtclSn())));
    }

    @Test
    public void deleteItem_ShouldSucceed() throws Exception {
        when(surveyService.deleteItem(401L, 8)).thenReturn(new SurveyChildWriteResult(401L, 9));

        mockMvc.perform(delete("/api/v1/admin/system/surveys/questions/items/401").param("srvyVersion", "8"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.srvyVersion").value(9));

        verify(surveyService, times(1)).deleteItem(401L, 8);
    }
}
