package nuri.openapi;

import nuri.api.support.ApiHttpIntegrationTest;
import nuri.business.service.event.dto.ExternalHrDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.assertj.core.api.Assertions.assertThat;

/** Domain fixture is removed with its explicit source dependency; common spec generation remains. */
@ApiHttpIntegrationTest
@org.springframework.test.context.TestPropertySource(properties = {
    "springdoc.api-docs.enabled=true", "springdoc.swagger-ui.enabled=true",
    "springdoc.default-flat-param-object=true"
})
class OperationOpenApiDocumentationTest {
  @Autowired private MockMvc mockMvc;
  @Autowired private tools.jackson.databind.ObjectMapper objectMapper;

  @Test
  @DisplayName("외부인사 등록 시 없는 행사·중복과 수정 시 버전 충돌을 문서화한다")
  void externalHrWriteResponsesAreDocumented() throws Exception {
    String content = mockMvc.perform(get("/v3/api-docs")
        .contentType(MediaType.APPLICATION_JSON))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    var document = objectMapper.readTree(content);
    var paths = document.path("paths");
    String endpoint = "/api/v1/admin/operation/external-hr";
    var responses = paths.path(endpoint).at("/post/responses");
    String responseSchemaName = "ApiResponse" + ExternalHrDto.class.getSimpleName();
    String schema = "/content/application~1json/schema/$ref";
    assertThat(responses.path("201").at(schema).asString()).isEqualTo("#/components/schemas/" + responseSchemaName);
    assertThat(document.at("/components/schemas/" + responseSchemaName).isObject()).isTrue();
    var stale = paths.path(endpoint + "/{evntSn}/{otsdHrId}").at("/put/responses/409");
    assertThat(responses.at("/409/description").asString()).contains("중복");
    assertThat(responses.at("/404/description").asString()).contains("C007");
    assertThat(stale.path("description").asString()).contains("C013");
    for (var error : java.util.List.of(responses.path("409"), responses.path("404"), stale)) {
      assertThat(error.isObject()).isTrue();
      assertThat(error.at(schema).asString()).isEqualTo("#/components/schemas/ApiResponseVoid");
    }
  }

}
