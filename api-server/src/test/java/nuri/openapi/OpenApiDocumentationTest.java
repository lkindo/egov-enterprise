package nuri.openapi;

import nuri.api.support.ApiHttpIntegrationTest;
import nuri.foundation.security.filter.CredentialRequestTargetPolicy;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * OpenAPI 문서화 테스트
 * API 문서화 생성 및 검증
 */
@ApiHttpIntegrationTest
@org.springframework.test.context.TestPropertySource(properties = {
    "springdoc.api-docs.enabled=true",
    "springdoc.swagger-ui.enabled=true",
    // [W1-15] `src/test/resources/application.yml` 이 main 을 shadow 하므로, main 에 선언한 springdoc
    //   설정은 이 컨텍스트에 도달하지 못한다 — 산출 api-docs.json 이 런타임 스펙과 달라진다.
    //   @TestPropertySource 는 그 shadow 보다 우선하므로 여기서 다시 못박는다.
    //   ⚠ main application.yml 의 springdoc 블록과 반드시 동일하게 유지할 것.
    "springdoc.default-flat-param-object=true"
})
class OpenApiDocumentationTest {

  private static final java.util.Set<String> HTTP_METHODS = java.util.Set.of(
      "get", "put", "post", "delete", "options", "head", "patch", "trace");
  @Autowired
  private MockMvc mockMvc;

  @Autowired
  private tools.jackson.databind.ObjectMapper objectMapper;

  @Test
  @DisplayName("사용자·그룹 일괄 변경 API들의 100건 입력 상한을 OpenAPI에 공개한다")
  void bulkUserDeletionLimit_isDocumented() throws Exception {
    String content = mockMvc.perform(get("/v3/api-docs"))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    var root = objectMapper.readTree(content);
    for (String bulkDeletePath : java.util.List.of("/api/v1/admin/system/users", "/api/v1/admin/system/groups")) {
      var requestSchema = root.path("paths")
          .path(bulkDeletePath).path("delete")
          .path("requestBody").path("content").path("application/json").path("schema");
      assertThat(requestSchema.path("type").asString()).as(bulkDeletePath).isEqualTo("array");
      assertThat(requestSchema.path("maxItems").asInt()).as(bulkDeletePath).isEqualTo(100);
    }
    var schemas = root.path("components").path("schemas");
    for (String dtoName : java.util.List.of("BulkStatusRequest", "BulkDeptMoveRequest")) {
      var userIdsProp = schemas.path(dtoName).path("properties").path("userIds");
      assertThat(userIdsProp.path("type").asString()).as(dtoName).isEqualTo("array");
      assertThat(userIdsProp.path("maxItems").asInt()).as(dtoName).isEqualTo(100);
    }
    for (String hierarchyPath : java.util.List.of("/api/v1/admin/system/departments/batch-hierarchy",
        "/api/v1/admin/system/codes/cmmn/batch-hierarchy")) {
      var hierarchySchema = root.path("paths")
          .path(hierarchyPath).path("put")
          .path("requestBody").path("content").path("application/json").path("schema");
      assertThat(hierarchySchema.path("type").asString()).as(hierarchyPath).isEqualTo("array");
      assertThat(hierarchySchema.path("maxItems").asInt()).as(hierarchyPath).isEqualTo(500);
    }
  }

  @Test
  @DisplayName("Swagger UI 엔드포인트 접근성 확인")
  void swaggerUi_endpoint_accessibility() throws Exception {
    // When & Then - Swagger UI 엔드포인트 확인
    mockMvc.perform(get("/swagger-ui/index.html")
        .contentType(MediaType.TEXT_HTML))
        .andExpect(status().isOk());
  }

  @Test
  @DisplayName("OpenAPI 스펙 JSON 생성 확인")
  void openApiSpec_endpoint_accessibility() throws Exception {
    // When & Then - OpenAPI 스펙 확인
    String content = mockMvc.perform(get("/v3/api-docs")
        .contentType(MediaType.APPLICATION_JSON))
        .andExpect(status().isOk())
        .andExpect(content().contentType(MediaType.APPLICATION_JSON))
        .andExpect(jsonPath("$.openapi").exists())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);

    String exportPath = System.getProperty("openapi.export.path");
    if (exportPath != null && !exportPath.isEmpty()) {
      java.nio.file.Path path = java.nio.file.Paths.get(exportPath);
      if (path.getParent() != null) {
        java.nio.file.Files.createDirectories(path.getParent());
      }
      java.nio.file.Files.writeString(path, normalizeForCommit(content),
          java.nio.charset.StandardCharsets.UTF_8);
    }
  }

  @Test
  @DisplayName("[DEC-OPS-433] 스펙의 sort 는 정렬 허용 목록(@SortableBy) 핸들러에만 있고 허용 속성을 설명에 싣는다")
  void sortParameterAppearsOnlyForAllowlistedHandlers() throws Exception {
    // 기본 문서와 그룹 문서(all) 모두 본다 — 그룹 문서는 전역 사용자화만 받는다(Codex 검토).
    for (String docs : new String[] {"/v3/api-docs", "/v3/api-docs/all"}) {
      var spec = objectMapper.readTree(mockMvc.perform(get(docs))
          .andExpect(status().isOk())
          .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8));
      java.util.List<String> offenders = new java.util.ArrayList<>();
      int paged = 0;
      for (String path : spec.path("paths").propertyNames()) {
        var operations = spec.path("paths").path(path);
        for (String method : operations.propertyNames()) {
          var parameters = operations.path(method).path("parameters");
          boolean pageable = false;
          String sortDescription = null;
          for (var parameter : parameters) {
            if (!"query".equals(parameter.path("in").asString())) continue;
            if ("page".equals(parameter.path("name").asString())) pageable = true;
            if ("sort".equals(parameter.path("name").asString())) sortDescription = parameter.path("description").asString();
          }
          if (!pageable) continue;
          paged++;
          if (sortDescription != null && !sortDescription.startsWith("정렬 — 속성,방향")) {
            offenders.add(method.toUpperCase(java.util.Locale.ROOT) + " " + path);
          }
          // 쪽지 받은 목록이 있는 구성이면 정렬을 받지 않는다(허용 목록 없음) — 접두사 검사로는 다시 실려도 놓칠 수 있어 직접 본다.
          if ("/api/v1/notes/received".equals(path) && "get".equals(method)) {
            assertThat(sortDescription).as(docs + " 쪽지 받은 목록 정렬").isNull();
          }
          // 도움말 목록이 있는 구성이면 그 정렬은 정확히 hlpSn 하나를 허용한다.
          if ("/api/v1/help/hpcm".equals(path) && "get".equals(method)) {
            assertThat(sortDescription).as(docs + " 도움말 목록 정렬").contains("허용 속성: hlpSn.");
          }
        }
      }
      assertThat(paged).as(docs + " 페이지 연산이 하나도 없다 — 검사가 빈다").isPositive();
      assertThat(offenders).as(docs + " 허용 목록 없이 sort 를 싣는 페이지 연산 — Pageable 은 기본으로 클라이언트 정렬을 받지 않는다").isEmpty();
    }
  }

  @Test
  @DisplayName("경로를 여럿 둔 컨트롤러의 operationId 번호는 경로 선언 순서를 따른다 — 생성 클라이언트의 같은 함수가 다른 경로를 부르지 않게")
  void multiPathOperationIds_followDeclarationOrder() throws Exception {
    assertOperationIds(objectMapper.readTree(mockMvc.perform(get("/v3/api-docs"))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8)), java.util.Map.of(
        "post /api/v1/files", "uploadFiles",
        "post /api/v1/admin/system/files", "uploadFiles_1",
        "post /api/v1/admin/content/files", "uploadFiles_2",
        "post /api/v1/admin/operation/files", "uploadFiles_3"));
  }

  @Test
  @DisplayName("GroupedOpenApi(/v3/api-docs/all, /v3/api-docs/admin)도 전역 사용자화로 공통 오류 응답·PUBLIC security: []·operationId 번호를 공유한다")
  void groupedApiDocsShareGlobalCustomizers() throws Exception {
    var groupSpec = objectMapper.readTree(mockMvc.perform(get("/v3/api-docs/all"))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8));
    var login = groupSpec.path("paths").path("/api/v1/auth/login").path("post");
    assertThat(login.path("security").isArray() && login.path("security").isEmpty()).isTrue();
    assertThat(login.path("responses").has("400")).isTrue();
    assertThat(login.path("responses").has("500")).isTrue();
    assertThat(login.path("responses").has("401")).isFalse();
    var me = groupSpec.path("paths").path("/api/v1/auth/me").path("get");
    assertThat(me.path("responses").has("401")).isTrue();
    assertThat(me.path("responses").has("403")).isTrue();

    var adminSpec = objectMapper.readTree(mockMvc.perform(get("/v3/api-docs/admin"))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8));
    assertOperationIds(adminSpec, java.util.Map.of(
        "post /api/v1/admin/system/files", "uploadFiles_1",
        "post /api/v1/admin/content/files", "uploadFiles_2",
        "post /api/v1/admin/operation/files", "uploadFiles_3"));
  }

  /** {@code "메서드 경로" → operationId}. 기능과 함께 빠지는 컨트롤러(설문 등)는 그 기능의 문서 시험에서 쓴다. */
  static void assertOperationIds(tools.jackson.databind.JsonNode spec, java.util.Map<String, String> expected) {
    expected.forEach((operation, operationId) -> {
      String[] methodAndPath = operation.split(" ", 2);
      assertThat(spec.path("paths").path(methodAndPath[1]).path(methodAndPath[0]).path("operationId").asString())
          .as(operation).isEqualTo(operationId);
    });
  }

  @Test
  @DisplayName("서버 URL 과 경로를 이어 붙여도 API 기본 경로가 한 번만 나온다")
  void serverUrls_doNotRepeatThePathPrefix() throws Exception {
    tools.jackson.databind.JsonNode spec = objectMapper.readTree(mockMvc.perform(get("/v3/api-docs"))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8));
    assertThat(spec.path("servers").isArray() && !spec.path("servers").isEmpty())
        .as("서버 목록이 없으면 이 검사가 무의미해진다").isTrue();
    java.util.List<String> paths = new java.util.ArrayList<>(spec.path("paths").propertyNames());
    assertThat(paths).as("문서화된 경로가 없다").isNotEmpty();

    java.util.List<String> doubled = new java.util.ArrayList<>();
    for (tools.jackson.databind.JsonNode server : spec.path("servers")) {
      String url = server.path("url").asString();
      String basePath = java.net.URI.create(url).getPath().replaceAll("/+$", "");
      if (basePath.isEmpty()) {
        continue;
      }
      paths.stream().filter(path -> path.startsWith(basePath + "/")).findFirst()
          .ifPresent(path -> doubled.add(url + " + " + path));
    }
    assertThat(doubled)
        .as("OpenAPI 는 서버 URL 뒤에 경로를 붙여 호출한다 — 경로에 이미 있는 기본 경로를 서버 URL 에 두면 두 번 붙는다")
        .isEmpty();
  }

  @Test
  @DisplayName("User/Auth의 실제 JSON null 생략 방식과 OpenAPI optional non-null 계약이 일치한다")
  void generatedUserJsonNullabilityContract_matchesRuntimeSerialization() throws Exception {
    String content = mockMvc.perform(get("/v3/api-docs")
        .contentType(MediaType.APPLICATION_JSON))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    tools.jackson.databind.JsonNode schemas = objectMapper.readTree(content)
        .path("components").path("schemas");

    nuri.business.service.user.dto.UserDto user =
        nuri.business.service.user.dto.UserDto.builder()
            .userId("user01")
            .userNm("홍길동")
            .build();
    tools.jackson.databind.JsonNode userJson = objectMapper.valueToTree(user);
    assertThat(userJson.has("esntlId"))
        .as("UserDto optional non-null schema requires null-valued response fields to be absent")
        .isFalse();
    assertThat(userJson.has("emlAddr")).isFalse();
    assertThat(isNullableSchema(schemas.path("UserDto").path("properties").path("esntlId")))
        .isFalse();

    nuri.api.controller.foundation.auth.dto.CurrentUserResponse currentUser =
        new nuri.api.controller.foundation.auth.dto.CurrentUserResponse(
            "user01", null, "홍길동", null, null, null);
    tools.jackson.databind.JsonNode currentUserJson = objectMapper.valueToTree(currentUser);
    assertThat(currentUserJson.has("esntlId"))
        .as("CurrentUserResponse optional non-null schema requires null-valued fields to be absent")
        .isFalse();
    assertThat(currentUserJson.has("role")).isFalse();
    assertThat(currentUserJson.has("userSe")).isFalse();
    assertThat(currentUserJson.has("email")).isFalse();
  }

  @Test
  @DisplayName("조직 계층 일괄 저장은 전용 최소 요청 계약을 문서화한다")
  void departmentHierarchyRequestContract_isDocumented() throws Exception {
    String content = mockMvc.perform(get("/v3/api-docs")
        .contentType(MediaType.APPLICATION_JSON))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    tools.jackson.databind.JsonNode document =
        tools.jackson.databind.json.JsonMapper.builder().configureForJackson2().build().readTree(content);
    tools.jackson.databind.JsonNode itemSchema = document.path("paths")
        .path("/api/v1/admin/system/departments/batch-hierarchy")
        .path("put").path("requestBody").path("content").path("application/json")
        .path("schema").path("items");
    String reference = itemSchema.path("$ref").asString();
    String schemaName = reference.substring(reference.lastIndexOf('/') + 1);
    tools.jackson.databind.JsonNode schema =
        document.path("components").path("schemas").path(schemaName);

    assertThat(schema.path("properties").propertyStream().map(java.util.Map.Entry::getKey).toList())
        .containsExactlyInAnyOrder("ognzId", "upOgnzId", "sortOrdr", "version");
    // 항목마다 조직도에서 받은 버전을 싣는다 — 낡은 화면의 저장을 409 로 가르는 근거다.
    assertThat(schema.path("required").valueStream()
        .map(tools.jackson.databind.JsonNode::asString).toList())
        .contains("ognzId", "version");
    assertThat(schema.path("properties").has("ognzNm")).isFalse();
  }



  @Test
  @DisplayName("사용자 수정은 등록 DTO가 아닌 비밀번호 없는 프로필 요청 계약을 문서화한다")
  void userProfileUpdateContract_isDocumented() throws Exception {
    String content = mockMvc.perform(get("/v3/api-docs")
        .contentType(MediaType.APPLICATION_JSON))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    tools.jackson.databind.JsonNode document =
        tools.jackson.databind.json.JsonMapper.builder().configureForJackson2().build().readTree(content);
    tools.jackson.databind.JsonNode request = document.path("paths")
        .path("/api/v1/users/me").path("put")
        .path("requestBody").path("content").path("application/json").path("schema");
    String schemaName = request.path("$ref").asString()
        .substring(request.path("$ref").asString().lastIndexOf('/') + 1);
    tools.jackson.databind.JsonNode schema = document.path("components").path("schemas").path(schemaName);
    java.util.List<String> required = schema.path("required").valueStream()
        .map(tools.jackson.databind.JsonNode::asString).toList();

    assertThat(required).contains("userNm");
    assertThat(schema.path("properties").has("userId")).isFalse();
    assertThat(schema.path("properties").has("pswd")).isFalse();
    assertThat(schema.path("properties").has("groupId")).isFalse();
    assertThat(schema.path("properties").has("ognzId")).isFalse();
    assertThat(schema.path("properties").has("pstinstCd")).isFalse();

    tools.jackson.databind.JsonNode adminRequest = document.path("paths")
        .path("/api/v1/admin/system/users/{userId}").path("put")
        .path("requestBody").path("content").path("application/json").path("schema");
    String adminSchemaName = adminRequest.path("$ref").asString()
        .substring(adminRequest.path("$ref").asString().lastIndexOf('/') + 1);
    tools.jackson.databind.JsonNode adminSchema =
        document.path("components").path("schemas").path(adminSchemaName);
    assertThat(adminSchema.path("properties").has("groupId")).isTrue();
    assertThat(adminSchema.path("properties").has("ognzId")).isTrue();
    assertThat(adminSchema.path("properties").has("pstinstCd")).isTrue();
  }



  @Test
  @DisplayName("자격증명·소유 증명 값은 OpenAPI path/query request-target에 존재하지 않는다")
  void credentialValues_areAbsentFromEveryRequestTarget() throws Exception {
    String content = mockMvc.perform(get("/v3/api-docs")
        .contentType(MediaType.APPLICATION_JSON))
        .andExpect(status().isOk())
        .andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    tools.jackson.databind.JsonNode document = objectMapper.readTree(content);

    CredentialRequestTargetScan scan = scanCredentialRequestTargets(document);

    // 모집단 하한은 항상 포함되는 core 구성에서도 성립해야 한다(Phase 2 D6). 이 검사는 생성물에도 남고 어떤 구성도
    // core 보다 작지 않다. 실측(2026-10-10) path parameter 는 원본 268·core 95 — 종전 하한 100 은 core 에서 처음부터
    // 붉었다. 런타임 문서의 모집단이라 생성기가 지운 몫을 셀 수 없어, 붕괴만 잡는 수준으로 core 아래에 둔다.
    assertThat(scan.operationCount())
        .as("빈 OpenAPI 문서라서 자격증명 검사가 공허하게 통과하면 안 된다")
        .isGreaterThan(100);
    assertThat(scan.queryParameterCount())
        .as("query parameter 모집단이 사라져 검사가 공허하게 통과하면 안 된다")
        .isGreaterThan(100);
    assertThat(scan.pathParameterCount())
        .as("path parameter 모집단이 사라져 검사가 공허하게 통과하면 안 된다")
        .isGreaterThan(80);
    assertThat(scan.violations())
        .as("request-target(path/query)은 브라우저·프록시·access log에 남으므로 자격증명을 둘 수 없다")
        .isEmpty();
  }

  @Test
  @DisplayName("자격증명 request-target 게이트는 합성 pswd/token 위반을 red로 분류한다")
  void credentialRequestTargetGate_rejectsSyntheticViolations() throws Exception {
    tools.jackson.databind.JsonNode synthetic = objectMapper.readTree("""
        {
          "openapi": "3.0.1",
          "paths": {
            "/synthetic/{access_token}": {
              "parameters": [
                {"name": "access_token", "in": "path", "required": true}
              ],
              "get": {
                "parameters": [
                  {"name": "X-Auth-Token", "in": "header"}
                ]
              }
            },
            "/synthetic-delete": {
              "delete": {
                "parameters": [{"$ref": "#/components/parameters/PasswordProof"}],
                "requestBody": {
                  "content": {"application/json": {"schema": {"properties": {"password": {"type": "string"}}}}}
                }
              }
            }
          },
          "components": {
            "parameters": {
              "PasswordProof": {"$ref": "#/components/parameters/PasswordProofDefinition"},
              "PasswordProofDefinition": {"name": "pswd", "in": "query"}
            }
          }
        }
        """);

    CredentialRequestTargetScan scan = scanCredentialRequestTargets(synthetic);

    assertThat(scan.operationCount()).isEqualTo(2);
    assertThat(scan.requestTargetParameterCount()).isEqualTo(2);
    assertThat(scan.queryParameterCount()).isEqualTo(1);
    assertThat(scan.pathParameterCount()).isEqualTo(1);
    assertThat(scan.violations()).containsExactly(
        "DELETE /synthetic-delete query:pswd",
        "GET /synthetic/{access_token} path:access_token");
  }

  @Test
  @DisplayName("자격증명 request-target 게이트는 해석할 수 없는 parameter ref를 fail-closed 한다")
  void credentialRequestTargetGate_rejectsUnresolvedReferences() throws Exception {
    tools.jackson.databind.JsonNode synthetic = objectMapper.readTree("""
        {
          "openapi": "3.0.1",
          "paths": {
            "/synthetic": {
              "get": {
                "parameters": [{"$ref": "#/components/parameters/Missing"}]
              }
            }
          }
        }
        """);

    assertThatThrownBy(() -> scanCredentialRequestTargets(synthetic))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("OpenAPI parameter ref");
  }

  private static CredentialRequestTargetScan scanCredentialRequestTargets(
      tools.jackson.databind.JsonNode document) {
    java.util.List<String> violations = new java.util.ArrayList<>();
    int[] requestTargetCounts = new int[3];
    int operationCount = 0;
    java.util.Iterator<java.util.Map.Entry<String, tools.jackson.databind.JsonNode>> paths =
        document.path("paths").properties().iterator();
    while (paths.hasNext()) {
      java.util.Map.Entry<String, tools.jackson.databind.JsonNode> pathEntry = paths.next();
      String path = pathEntry.getKey();
      tools.jackson.databind.JsonNode pathItem = pathEntry.getValue();
      for (String method : HTTP_METHODS) {
        tools.jackson.databind.JsonNode operation = pathItem.path(method);
        if (!operation.isObject()) {
          continue;
        }
        operationCount++;
        collectCredentialParameters(
            document, path, method, pathItem.path("parameters"), violations, requestTargetCounts);
        collectCredentialParameters(
            document, path, method, operation.path("parameters"), violations, requestTargetCounts);
      }
    }
    violations.sort(String::compareTo);
    return new CredentialRequestTargetScan(
        operationCount,
        requestTargetCounts[0],
        requestTargetCounts[1],
        requestTargetCounts[2],
        java.util.List.copyOf(violations));
  }

  private static void collectCredentialParameters(
      tools.jackson.databind.JsonNode document,
      String path,
      String method,
      tools.jackson.databind.JsonNode parameters,
      java.util.List<String> violations,
      int[] requestTargetCounts) {
    if (!parameters.isArray()) {
      return;
    }
    for (tools.jackson.databind.JsonNode unresolved : parameters) {
      tools.jackson.databind.JsonNode parameter = resolveLocalReference(document, unresolved);
      String location = parameter.path("in").asString();
      String name = parameter.path("name").asString();
      if ("query".equals(location) || "path".equals(location)) {
        requestTargetCounts[0]++;
        requestTargetCounts["query".equals(location) ? 1 : 2]++;
      }
      if (("path".equals(location) || "query".equals(location))
          && CredentialRequestTargetPolicy.isForbiddenName(name)) {
        violations.add(method.toUpperCase(java.util.Locale.ROOT) + " " + path + " " + location + ":" + name);
      }
    }
  }

  static tools.jackson.databind.JsonNode resolveLocalReference(
      tools.jackson.databind.JsonNode document,
      tools.jackson.databind.JsonNode candidate) {
    java.util.Set<String> visited = new java.util.HashSet<>();
    tools.jackson.databind.JsonNode resolved = candidate;
    while (resolved.has("$ref")) {
      String reference = resolved.path("$ref").asString();
      if (!reference.startsWith("#/") || !visited.add(reference)) {
        throw new IllegalArgumentException("OpenAPI parameter ref is external or cyclic: " + reference);
      }
      resolved = document.at(reference.substring(1));
      if (resolved.isMissingNode()) {
        throw new IllegalArgumentException("OpenAPI parameter ref cannot be resolved: " + reference);
      }
    }
    return resolved;
  }

  private record CredentialRequestTargetScan(
      int operationCount,
      int requestTargetParameterCount,
      int queryParameterCount,
      int pathParameterCount,
      java.util.List<String> violations) {
  }

  static boolean isNullableSchema(tools.jackson.databind.JsonNode schema) {
    if (schema.path("nullable").asBoolean(false)) {
      return true;
    }
    tools.jackson.databind.JsonNode type = schema.path("type");
    if (type.isArray()) {
      for (tools.jackson.databind.JsonNode candidate : type) {
        if ("null".equals(candidate.asString())) {
          return true;
        }
      }
    }
    return containsNullType(schema.path("anyOf")) || containsNullType(schema.path("oneOf"));
  }

  static void assertNullableProperties(
      tools.jackson.databind.JsonNode schema, String... propertyNames) {
    assertThat(schema.isMissingNode()).isFalse();
    tools.jackson.databind.JsonNode properties = schema.path("properties");
    for (String propertyName : propertyNames) {
      assertThat(isNullableSchema(properties.path(propertyName)))
          .as("%s.%s must accept explicit JSON null", schema.path("name").asString("schema"), propertyName)
          .isTrue();
    }
  }

  private static boolean containsNullType(tools.jackson.databind.JsonNode alternatives) {
    if (!alternatives.isArray()) {
      return false;
    }
    for (tools.jackson.databind.JsonNode alternative : alternatives) {
      if ("null".equals(alternative.path("type").asString())) {
        return true;
      }
    }
    return false;
  }

  /**
   * 커밋본과 <b>바이트 동일</b>한 형태로 정규화한다. [2026-08-03 신설]
   *
   * <p>[왜 필요한가 — 잠복 파손] Wave 2 가 {@code api-docs.json} 을 pretty 로 바꿨다(1줄 282KB →
   * 25,616줄). 라인 단위 diff 가 가능해져 동시 개발 시 머지 충돌이 줄어드는 정당한 개선이다.
   * 그런데 <b>재생성 경로는 그대로 minify 였다</b> — 이 메서드가 없으면 CI 의
   * {@code ./gradlew build -Dopenapi.export.path=api-docs.json}(ci.yml:155)가 minify 로 덮어쓰고,
   * 곧바로 뒤따르는 {@code git diff --exit-code api-docs.json}(ci.yml:183, api-docs-gate)이
   * <b>내용이 의미상 동일해도 항상 non-empty</b> 가 되어 게이트가 <b>영구 red</b> 가 된다.
   * 로컬에서는 이 경로를 돌 일이 드물어 드러나지 않고, CI 가 복구되는 시점에 즉시 터진다.
   *
   * <p>[왜 Jackson 기본 pretty 가 아닌가] 포맷터가 둘이면 둘 다 맞아야 한다.
   * 저장소의 다른 정규화 지점은 {@code frontend/package.json} 의 {@code format:api-docs}
   * ({@code JSON.stringify(d, null, 2) + '\n'}) 이므로, 여기서도 <b>그 출력과 정확히 일치</b>하도록
   * 구분자·들여쓰기를 맞춘다. Jackson 기본값은 {@code "key" : value}(콜론 앞 공백)이고 배열을
   * 한 줄에 붙이므로 그대로 쓰면 두 포맷터가 매 재생성마다 서로를 덮어쓴다.
   *
   * <p>JSON.stringify와 같은 정수 인덱스 키 순서만 적용한다. 그 밖의 키는 springdoc의
   * 산출 순서를 유지해 schema·타입 선언 순서를 불필요하게 바꾸지 않는다.
   */
  @Test
  void normalizationMatchesJsonStringifyIntegerKeyOrder() throws Exception {
    assertThat(normalizeForCommit("{\"responses\":{\"409\":{},\"default\":{},\"400\":{},\"200\":{}},\"schema\":{\"z\":{},\"a\":{}}}"))
        .isEqualTo("""
            {
              "responses": {
                "200": {},
                "400": {},
                "409": {},
                "default": {}
              },
              "schema": {
                "z": {},
                "a": {}
              }
            }
            """);
  }

  private static String normalizeForCommit(String rawJson) throws Exception {
    tools.jackson.databind.ObjectMapper mapper = tools.jackson.databind.json.JsonMapper.builder().configureForJackson2().build();
    Object tree = normalizeIntegerKeyOrder(mapper.readValue(rawJson, Object.class));

    tools.jackson.core.util.DefaultIndenter indenter =
        new tools.jackson.core.util.DefaultIndenter("  ", "\n");
    // JSON.stringify 는 `"key": value` 이고 빈 컨테이너가 `[]`·`{}` 다. Jackson 기본은 콜론 **앞**에도 공백을
    //   넣고 빈 컨테이너 안에 공백을 둔다(`[ ]`). 한 글자만 어긋나도 재생성본과 커밋본이 매번 달라져
    //   api-docs 게이트가 영구 red 가 된다. Jackson 2 에서는 빈 컨테이너를 서브클래스로 고쳤지만(_nesting 까지
    //   되돌려야 했다), Jackson 3 는 빈 컨테이너 구분자를 Separators 로 받는다(ADR-0024 2단계).
    tools.jackson.core.util.DefaultPrettyPrinter printer =
        new tools.jackson.core.util.DefaultPrettyPrinter(tools.jackson.core.util.Separators.createDefaultInstance()
                .withObjectNameValueSpacing(tools.jackson.core.util.Separators.Spacing.AFTER)
                .withArrayEmptySeparator("")
                .withObjectEmptySeparator(""))
            .withObjectIndenter(indenter)
            .withArrayIndenter(indenter);

    return mapper.writer().with(printer).writeValueAsString(tree) + "\n";
  }

  private static Object normalizeIntegerKeyOrder(Object value) {
    if (value instanceof java.util.Map<?, ?> map) {
      var entries = new java.util.ArrayList<>(map.entrySet());
      entries.sort((left, right) -> {
        long first = integerKeyIndex(left.getKey().toString());
        long second = integerKeyIndex(right.getKey().toString());
        return first >= 0 && second >= 0 ? Long.compare(first, second)
            : first >= 0 ? -1 : second >= 0 ? 1 : 0;
      });
      var normalized = new java.util.LinkedHashMap<String, Object>();
      entries.forEach(entry -> normalized.put(entry.getKey().toString(), normalizeIntegerKeyOrder(entry.getValue())));
      return normalized;
    }
    if (value instanceof java.util.List<?> list) return list.stream().map(OpenApiDocumentationTest::normalizeIntegerKeyOrder).toList();
    return value;
  }

  private static long integerKeyIndex(String key) {
    if (!key.matches("0|[1-9][0-9]{0,9}")) return -1;
    long index = Long.parseLong(key);
    return index < 4_294_967_295L ? index : -1;
  }

  @Test
  @DisplayName("[Wave 2 · H5] 운영과 동일하게 빈 덮어쓰기·순환 참조 금지 상태에서 ApiServerApplication 전체 빈 그래프가 기동하고 중복 빈은 즉시 거부된다")
  void strictBeanGraph_bootsWithoutBeanOverridingOrCircularReferences_andRejectsDuplicateBean() {
    String h2Url = "jdbc:h2:mem:strict_bean_graph;MODE=PostgreSQL;DB_CLOSE_DELAY=-1;NON_KEYWORDS=KEY,VALUE";
    String[] strictBootArgs = {
        "--spring.main.allow-bean-definition-overriding=false",
        "--spring.main.allow-circular-references=false",
        "--spring.datasource.url=" + h2Url,
        "--spring.datasource.driver-class-name=org.h2.Driver",
        "--spring.datasource.username=sa",
        "--spring.datasource.password=",
        "--spring.flyway.enabled=false",
        "--spring.jpa.hibernate.ddl-auto=create",
        "--spring.jpa.properties.hibernate.dialect=org.hibernate.dialect.H2Dialect",
        "--nuri.durable-work.enabled=false",
        "--server.port=0",
        // 키링 없이 저장소의 개발용 서명키로 실제 웹 서버를 띄우므로 루프백에만 바인딩한다(ADR-0060 2차 — 아니면 기동을 멈춘다).
        "--server.address=127.0.0.1"
    };

    java.util.Set<String> postgresLiveMetadataBarriers = java.util.Set.of(
        "vendorProductCheck", "authorizationSchemaBarrier", "logDurationReadinessBarrier");
    org.springframework.context.ApplicationContextInitializer<org.springframework.context.ConfigurableApplicationContext> strictInitializer = ctx -> {
      ctx.getBeanFactory().registerSingleton(
          ProductionClasspathOnlyExcludeFilter.class.getName(),
          new ProductionClasspathOnlyExcludeFilter());
      if (ctx.getBeanFactory() instanceof org.springframework.beans.factory.support.DefaultListableBeanFactory beanFactory) {
        beanFactory.setAllowBeanDefinitionOverriding(false);
        beanFactory.setAllowCircularReferences(false);
      }
      ctx.addBeanFactoryPostProcessor(bf -> bf.addBeanPostProcessor(
          new org.springframework.beans.factory.config.BeanPostProcessor() {
            @Override
            public Object postProcessBeforeInitialization(Object bean, String beanName) {
              if (postgresLiveMetadataBarriers.contains(beanName)) {
                return (org.springframework.beans.factory.InitializingBean) () -> {};
              }
              return bean;
            }
          }));
    };

    try (var context = new org.springframework.boot.builder.SpringApplicationBuilder(nuri.ApiServerApplication.class)
        .initializers(strictInitializer)
        .run(strictBootArgs)) {
      assertThat(context.isActive()).isTrue();
      assertThat(context.getBean("characterEncodingFilter"))
          .isInstanceOf(org.springframework.web.filter.CharacterEncodingFilter.class);
    }

    assertThatThrownBy(() -> {
      try (var ignored = new org.springframework.boot.builder.SpringApplicationBuilder(
              nuri.ApiServerApplication.class, DuplicateBeanProbeConfiguration.class)
          .initializers(strictInitializer)
          .run(strictBootArgs)) {
        // unreachable
      }
    }).isInstanceOf(org.springframework.beans.factory.support.BeanDefinitionOverrideException.class);

    assertThatThrownBy(() -> {
      try (var ignored = new org.springframework.boot.builder.SpringApplicationBuilder(
              nuri.ApiServerApplication.class, CircularReferenceProbeConfiguration.class)
          .initializers(strictInitializer)
          .run(strictBootArgs)) {
        // unreachable
      }
    }).hasRootCauseInstanceOf(org.springframework.beans.factory.BeanCurrentlyInCreationException.class);
  }

  @Test
  @DisplayName("[2026-11-14] 운영 빈 그래프 시험은 main 이 아닌 Gradle 소스 세트 출력을 모두 시험용으로 거른다 — 단일 모듈 생성물의 fixtures 포함")
  void productionClasspathFilterExcludesEveryNonMainSourceSet() throws Exception {
    var filter = new ProductionClasspathOnlyExcludeFilter();
    for (String sourceSet : java.util.List.of("test", "testFixtures", "fixtures", "integrationTest")) {
      assertThat(filter.match(classAt("file [D:/work/app/build/classes/java/" + sourceSet + "/nuri/business/core/config/TestCacheConfig.class]"), null))
          .as(sourceSet).isTrue();
    }
    assertThat(filter.match(classAt("file [D:/work/app/build/classes/java/main/nuri/foundation/core/config/CacheConfig.class]"), null)).isFalse();
    assertThat(filter.match(classAt("file [/work/app/foundation/build/classes/java/main/nuri/X.class]"), null)).isFalse();
    assertThat(filter.match(classAt("URL [jar:file:/work/app/foundation/build/libs/foundation-plain.jar!/nuri/X.class]"), null)).isFalse();
    assertThat(filter.match(classAt("URL [jar:file:/work/app/business-core/build/libs/business-core-test-fixtures.jar!/nuri/X.class]"), null)).isTrue();
  }

  private static org.springframework.core.type.classreading.MetadataReader classAt(String description) {
    var resource = org.mockito.Mockito.mock(org.springframework.core.io.Resource.class);
    org.mockito.Mockito.when(resource.getDescription()).thenReturn(description);
    var annotations = org.mockito.Mockito.mock(org.springframework.core.type.AnnotationMetadata.class);
    var reader = org.mockito.Mockito.mock(org.springframework.core.type.classreading.MetadataReader.class);
    org.mockito.Mockito.when(reader.getResource()).thenReturn(resource);
    org.mockito.Mockito.when(reader.getAnnotationMetadata()).thenReturn(annotations);
    return reader;
  }

  static final class ProductionClasspathOnlyExcludeFilter extends org.springframework.boot.context.TypeExcludeFilter {
    private static final java.util.regex.Pattern NON_MAIN_GRADLE_OUTPUT =
        java.util.regex.Pattern.compile("/build/classes/java/(?!main/)[^/]+/");

    @Override
    public boolean match(
        org.springframework.core.type.classreading.MetadataReader metadataReader,
        org.springframework.core.type.classreading.MetadataReaderFactory metadataReaderFactory) {
      String resourceDescription = metadataReader.getResource().getDescription().replace('\\', '/');
      // Gradle 출력 가운데 운영 코드는 main 소스 세트뿐이다. 이름을 하나씩 적으면 배치가 새 소스 세트를 쓸 때 시험용 클래스가
      // 운영 그래프로 샌다 — 단일 모듈 생성물은 고정물을 `fixtures` 소스 세트로 컴파일해, TestCacheConfig 의 cacheManager 가
      // 운영 CacheConfig 와 겹쳐 덮어쓰기 금지에서 기동이 실패했다(2026-11 야간 검증).
      return NON_MAIN_GRADLE_OUTPUT.matcher(resourceDescription).find()
          || resourceDescription.contains("-test-fixtures.jar")
          || resourceDescription.contains("/out/test/")
          || metadataReader.getAnnotationMetadata().isAnnotated(
              "org.springframework.boot.test.context.TestConfiguration");
    }

    @Override
    public boolean equals(Object obj) {
      return obj != null && getClass() == obj.getClass();
    }

    @Override
    public int hashCode() {
      return getClass().hashCode();
    }
  }

  static class DuplicateBeanProbeConfiguration {
    @org.springframework.context.annotation.Bean("characterEncodingFilter")
    String collidingBeanOne() {
      return "one";
    }

    @org.springframework.context.annotation.Bean("characterEncodingFilter")
    Integer collidingBeanTwo() {
      return 2;
    }
  }

  static class CircularReferenceProbeConfiguration {
    static class Alpha {
      @org.springframework.beans.factory.annotation.Autowired Beta beta;
    }

    static class Beta {
      @org.springframework.beans.factory.annotation.Autowired Alpha alpha;
    }

    @org.springframework.context.annotation.Bean
    Alpha circularAlpha() {
      return new Alpha();
    }

    @org.springframework.context.annotation.Bean
    Beta circularBeta() {
      return new Beta();
    }
  }
}
