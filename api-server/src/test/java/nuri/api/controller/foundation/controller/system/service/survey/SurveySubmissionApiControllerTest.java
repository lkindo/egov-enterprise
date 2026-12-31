package nuri.api.controller.foundation.controller.system.service.survey;

import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.survey.SurveyResultService;
import nuri.business.service.survey.dto.SurveyResponseSubmitDto;
import nuri.business.service.survey.dto.SurveyStatsDto;
import nuri.business.support.ControllerTestSupport;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 설문 응답 제출·통계 API 검증 — 컨트롤러 테스트가 <b>하나도 없던</b> 엔드포인트다.
 *
 * <p>인가 축이 이 도메인의 핵심이다. 설문은 <b>열람·제출을 인증 사용자에게
 * 개방</b>하고 관리 뮤테이션만 ADMIN/SYSTEM 으로 좁히기로 결정했다. 종전에는 컨트롤러에
 * 메서드 인가가 없어 URL 게이트 한 겹에만 의존했고, 제출 엔드포인트가 핸들러에 닿기도 전에
 * 403 으로 죽어 애노테이션의 의미와 실행 의미가 어긋나 있었다(GAP-AUTH-001).
 * 그 결정이 코드에서 유지되는지를 고정한다.
 */
@WebMvcTest(SurveySubmissionApiController.class)
@AutoConfigureMockMvc(addFilters = false)
@DisplayName("SurveySubmissionApiController 테스트")
class SurveySubmissionApiControllerTest extends ControllerTestSupport {

    @Test
    void waitsOutsideServiceOnlyForSameSurveyAndReleasesAfterFailure() throws Exception {
        var api = new SurveySubmissionApiController(surveyResultService, 1);
        var started = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        var dto = new SurveyResponseSubmitDto(0, null, List.of());
        given(surveyResultService.submitResponse(1L, dto)).willAnswer(call -> {
            started.countDown();
            if (!release.await(15, java.util.concurrent.TimeUnit.SECONDS)) throw new AssertionError("blocked");
            throw new BusinessException(CommonErrorCode.INVALID_STATE);
        }).willReturn(1);
        given(surveyResultService.submitResponse(2L, dto)).willReturn(1);
        try (var workers = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor()) {
            var first = workers.submit(() -> api.submit(1L, dto));
            try {
                assertThat(started.await(5, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
                assertThat(api.submit(2L, dto).getStatusCode().is2xxSuccessful()).isTrue();
                org.assertj.core.api.Assertions.assertThatThrownBy(() -> api.submit(1L, dto))
                        .isInstanceOfSatisfying(BusinessException.class,
                                error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.SERVER_OVERLOAD));
                verify(surveyResultService).submitResponse(1L, dto);
            } finally {
                release.countDown();
            }
            org.assertj.core.api.Assertions.assertThatThrownBy(first::get).hasCauseInstanceOf(BusinessException.class);
            assertThat(api.submit(1L, dto).getStatusCode().is2xxSuccessful()).isTrue();
        }
    }

    @Test
    void configuredSlotsBoundConcurrentSubmissionsBeforeEnteringTheService() throws Exception {
        var api = new SurveySubmissionApiController(surveyResultService, 2);
        var entered = new java.util.concurrent.CountDownLatch(2);
        var release = new java.util.concurrent.CountDownLatch(1);
        var dto = new SurveyResponseSubmitDto(0, null, List.of());
        given(surveyResultService.submitResponse(1L, dto)).willAnswer(call -> {
            entered.countDown();
            if (!release.await(15, java.util.concurrent.TimeUnit.SECONDS)) throw new AssertionError("blocked");
            return 1;
        });
        try (var workers = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor()) {
            var first = workers.submit(() -> api.submit(1L, dto));
            var second = workers.submit(() -> api.submit(1L, dto));
            try {
                assertThat(entered.await(5, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
                org.assertj.core.api.Assertions.assertThatThrownBy(() -> api.submit(1L, dto))
                        .isInstanceOfSatisfying(BusinessException.class,
                                error -> assertThat(error.getErrorCode()).isEqualTo(CommonErrorCode.SERVER_OVERLOAD));
                verify(surveyResultService, org.mockito.Mockito.times(2)).submitResponse(1L, dto);
            } finally {
                release.countDown();
            }
            assertThat(first.get().getStatusCode().is2xxSuccessful()).isTrue();
            assertThat(second.get().getStatusCode().is2xxSuccessful()).isTrue();
        }
    }

    @MockitoBean
    private SurveyResultService surveyResultService;

    private static final String VALID_SUBMISSION = """
            {"srvyVersion":0,"answers":[{"srvyQstnSn":1,"srvyArtclSn":2,"rspdntAnsCn":"매우 만족"}]}
            """;

    @Test
    @WithMockCustomUser(username = "user01", esntlId = "user01")
    @DisplayName("일반 인증 사용자가 설문 통계를 조회한다")
    void getStats_openToAuthenticatedUser() throws Exception {
        given(surveyResultService.getStats(anyLong())).willReturn(List.of());

        mockMvc.perform(get("/api/v1/surveys/7/stats").accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data").isArray());
    }

    @Test
    @WithMockCustomUser(username = "user01", esntlId = "user01")
    @DisplayName("응답을 제출하면 저장된 답변 수를 돌려준다")
    void submit_returnsSavedAnswerCount() throws Exception {
        given(surveyResultService.submitResponse(anyLong(), any(SurveyResponseSubmitDto.class))).willReturn(3);

        mockMvc.perform(post("/api/v1/surveys/7/responses")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(VALID_SUBMISSION)
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").value(3));
    }

    @Test
    @WithMockCustomUser(username = "user01", esntlId = "user01")
    void rejectSubmissionWithoutReadVersion() throws Exception {
        mockMvc.perform(post("/api/v1/surveys/7/responses")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(VALID_SUBMISSION.replace("\"srvyVersion\":0,", "")))
                .andExpect(status().isBadRequest());
        verify(surveyResultService, never()).submitResponse(anyLong(), any());
    }

    /**
     * 답변이 하나도 없는 제출은 서비스에 도달하면 안 된다 — 응답 행 0개짜리 참여 기록이 생겨
     * 통계의 분모만 늘리고 분자는 늘리지 않는다.
     */
    @Test
    @WithMockCustomUser(username = "user01", esntlId = "user01")
    @DisplayName("빈 답변 제출은 서비스에 도달하지 않는다")
    void submit_rejectsEmptyAnswers() throws Exception {
        mockMvc.perform(post("/api/v1/surveys/7/responses")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"srvyVersion\":0,\"answers\":[]}")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        verify(surveyResultService, never()).submitResponse(anyLong(), any());
    }

    /** null 답변 항목은 서비스가 {@code a.srvyQstnSn()} 에서 NPE(500)로 죽었다. */
    @Test
    @WithMockCustomUser(username = "user01", esntlId = "user01")
    @DisplayName("null 답변 항목은 서비스에 도달하지 않는다")
    void submit_rejectsNullAnswerItem() throws Exception {
        mockMvc.perform(post("/api/v1/surveys/7/responses")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"srvyVersion\":0,\"answers\":[null]}")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        verify(surveyResultService, never()).submitResponse(anyLong(), any());
    }

    /**
     * 중복 제출 거부는 서비스가 판정한다(fast-path + 유니크 제약 위반 변환). 컨트롤러가 그
     * 실패를 삼켜 200 으로 바꾸면 사용자는 두 번째 제출이 반영됐다고 믿는다.
     */
    @Test
    @WithMockCustomUser(username = "user01", esntlId = "user01")
    @DisplayName("중복 제출 거부가 성공으로 번역되지 않는다")
    void submit_propagatesDuplicateRejection() throws Exception {
        given(surveyResultService.submitResponse(anyLong(), any(SurveyResponseSubmitDto.class)))
                .willThrow(new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이미 응답한 설문입니다."));

        mockMvc.perform(post("/api/v1/surveys/7/responses")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(VALID_SUBMISSION)
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false));
    }

    /** Initial USER grants preserve participation, while grant revocation closes the exact operation. */
    @Test
    @DisplayName("기본 사용자 참여 권한과 기능별 회수 경계를 유지한다")
    void readAndSubmitStayOpenToAuthenticatedUsers() throws NoSuchMethodException {
        var stats = SurveySubmissionApiController.class.getMethod("getStats", Long.class);
        var submit = SurveySubmissionApiController.class.getMethod("submit", Long.class, SurveyResponseSubmitDto.class);
        nuri.security.support.MethodPermissionContract.assertOperation(stats, "SURVEY_READ", false);
        nuri.security.support.MethodPermissionContract.assertOperation(submit, "SURVEY_SUBMIT", false);
        var policy = new nuri.business.security.authorization.PermissionPolicy();
        var user = nuri.business.support.AuthorizationTestPrincipal.authentication("participant", "participant-id", "ROLE_USER");
        assertThat(policy.allowed(user, stats.getDeclaringClass().getName() + "#" + stats.getName())).isTrue();
        assertThat(policy.allowed(user, submit.getDeclaringClass().getName() + "#" + submit.getName())).isTrue();
    }

    /** 통계 응답이 배열 계약을 유지하는지 — 소비 화면이 map 을 기대하도록 바뀌면 red 다. */
    @Test
    @WithMockCustomUser(username = "user01", esntlId = "user01")
    @DisplayName("통계는 문항×항목 평면 배열로 응답한다")
    void getStats_returnsFlatArray() throws Exception {
        given(surveyResultService.getStats(anyLong()))
                .willReturn(List.of(SurveyStatsDto.builder().build()));

        mockMvc.perform(get("/api/v1/surveys/7/stats").accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isArray())
                .andExpect(jsonPath("$.data.length()").value(1));
    }

    @Test
    @WithMockCustomUser(username = "user01", esntlId = "user01")
    @DisplayName("[DIP B5 F6] 결과 통계를 화면과 같은 행으로 xlsx 첨부 반출한다")
    void exportStats_streamsXlsxAttachment() throws Exception {
        given(surveyResultService.getStats(7L)).willReturn(List.of(
                SurveyStatsDto.builder().srvyQstnSn(1L).qstnCn("만족하십니까").qstnTypeCd("1").srvyArtclSn(2L).artclCn("예")
                        .count(3).percentage(75.0).respondentCount(4).build(),
                SurveyStatsDto.builder().srvyQstnSn(2L).qstnCn("의견을 적어 주세요").qstnTypeCd("2").srvyArtclSn(null).artclCn("주관식 응답")
                        .count(2).percentage(50.0).respondentCount(4).build()));

        org.springframework.test.web.servlet.MvcResult pending = mockMvc.perform(get("/api/v1/surveys/7/stats/export.xlsx"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.request().asyncStarted())
                .andReturn();
        byte[] body = mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch(pending))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.header()
                        .string("Content-Disposition", org.hamcrest.Matchers.startsWith("attachment; filename=\"survey-7-stats-")))
                .andReturn().getResponse().getContentAsByteArray();

        try (org.apache.poi.xssf.usermodel.XSSFWorkbook workbook =
                     new org.apache.poi.xssf.usermodel.XSSFWorkbook(new java.io.ByteArrayInputStream(body))) {
            var sheet = workbook.getSheetAt(0);
            assertThat(sheet.getRow(0).getCell(0).getStringCellValue()).isEqualTo("문항");
            assertThat(sheet.getRow(1).getCell(0).getStringCellValue()).isEqualTo("만족하십니까");
            assertThat(sheet.getRow(1).getCell(1).getStringCellValue()).isEqualTo("객관식");
            assertThat(sheet.getRow(1).getCell(2).getStringCellValue()).isEqualTo("예");
            assertThat(sheet.getRow(1).getCell(3).getNumericCellValue()).isEqualTo(3.0);
            assertThat(sheet.getRow(1).getCell(4).getNumericCellValue()).isEqualTo(75.0);
            assertThat(sheet.getRow(1).getCell(5).getNumericCellValue()).isEqualTo(4.0);
            assertThat(sheet.getRow(2).getCell(1).getStringCellValue()).isEqualTo("주관식");
        }
    }
}
