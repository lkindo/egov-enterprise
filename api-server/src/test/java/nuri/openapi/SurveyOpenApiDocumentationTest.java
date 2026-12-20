package nuri.openapi;

import nuri.api.support.ApiHttpIntegrationTest;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.assertj.core.api.Assertions.assertThat;
import static nuri.openapi.OpenApiDocumentationTest.assertNullableProperties;
import static nuri.openapi.OpenApiDocumentationTest.assertOperationIds;

/** Domain fixture is removed with its explicit source dependency; common spec generation remains. */
@ApiHttpIntegrationTest
@org.springframework.test.context.TestPropertySource(properties = {
    "springdoc.api-docs.enabled=true", "springdoc.swagger-ui.enabled=true",
    "springdoc.default-flat-param-object=true"
})
class SurveyOpenApiDocumentationTest {
  @Autowired private MockMvc mockMvc;
  @Autowired private tools.jackson.databind.ObjectMapper objectMapper;

  @Test
  void submissionOverloadIsDocumented() throws Exception {
    mockMvc.perform(get("/v3/api-docs")).andExpect(status().isOk())
        .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
            "$['paths']['/api/v1/surveys/{srvySn}/responses']['post']"
            + "['responses']['503']['content']['application/json']['schema']['$ref']")
            .value("#/components/schemas/ApiResponseVoid"));
  }

  @Test
  @DisplayName("Survey의 실제 JSON null 생산 방식과 OpenAPI nullable 계약이 일치한다")
  void generatedSurveyJsonNullabilityContract_matchesRuntimeSerialization() throws Exception {
    String content = mockMvc.perform(get("/v3/api-docs")
        .contentType(MediaType.APPLICATION_JSON))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    tools.jackson.databind.JsonNode schemas = objectMapper.readTree(content)
        .path("components").path("schemas");

    nuri.business.service.survey.dto.SurveyResultDto survey =
        nuri.business.service.survey.dto.SurveyResultDto.builder()
            .srvyRspnsSn(1L)
            .srvySn(2L)
            .srvyTmpltSn(3L)
            .srvyQstnSn(4L)
            .srvyArtclSn(5L)
            .build();
    tools.jackson.databind.JsonNode surveyJson = objectMapper.valueToTree(survey);
    assertThat(surveyJson.path("srvyTtl").isNull()).isTrue();
    assertThat(surveyJson.path("artclCn").isNull()).isTrue();
    assertThat(surveyJson.path("rspdntAnsCn").isNull()).isTrue();
    assertThat(surveyJson.path("rspnsNm").isNull()).isTrue();
    assertThat(surveyJson.path("etcAnsCn").isNull()).isTrue();
    assertThat(surveyJson.path("frstRgtrId").isNull()).isTrue();
    assertThat(surveyJson.path("crtDt").isNull()).isTrue();
    assertNullableProperties(schemas.path("SurveyResultDto"),
        "srvyTtl", "artclCn", "rspdntAnsCn", "rspnsNm", "etcAnsCn", "frstRgtrId", "crtDt");
  }

  @Test
  @DisplayName("설문 조회의 operationId 번호는 경로 선언 순서(관리자 → 일반 사용자)를 따른다 — 생성 클라이언트의 같은 함수가 다른 경로를 부르지 않게")
  void multiPathOperationIds_followDeclarationOrder() throws Exception {
    assertOperationIds(objectMapper.readTree(mockMvc.perform(get("/v3/api-docs"))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8)), java.util.Map.of(
        "get /api/v1/admin/system/surveys/{srvySn}", "getSurvey",
        "get /api/v1/surveys/{srvySn}", "getSurvey_1"));
  }


}
