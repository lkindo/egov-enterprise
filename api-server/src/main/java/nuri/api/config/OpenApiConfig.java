package nuri.api.config;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import io.swagger.v3.oas.models.info.Contact;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.info.License;
import io.swagger.v3.oas.models.media.Content;
import io.swagger.v3.oas.models.media.MediaType;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.parameters.Parameter;
import io.swagger.v3.oas.models.responses.ApiResponse;
import io.swagger.v3.oas.models.responses.ApiResponses;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import io.swagger.v3.oas.models.servers.Server;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Set;
import java.util.stream.Collectors;
import nuri.api.support.PaginationRequestFilter;
import nuri.api.support.SortableBy;
import nuri.business.security.annotation.LoginUser;
import nuri.business.security.authorization.PermissionPolicy;
import nuri.foundation.security.service.CustomUserDetails;
import org.springdoc.core.customizers.GlobalOpenApiCustomizer;
import org.springdoc.core.customizers.GlobalOperationCustomizer;
import org.springdoc.core.models.GroupedOpenApi;
import org.springdoc.core.utils.SpringDocUtils;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.web.method.HandlerMethod;

/**
 * OpenAPI 3.0 (Swagger) 설정
 * 
 * API 문서를 자동 생성하고, JWT 인증을 지원합니다.
 * - http://localhost:8080/swagger-ui.html
 */
@Configuration
public class OpenApiConfig {

    static {
        // 유령 required 파라미터를 막는다. springdoc 은 @AuthenticationPrincipal 을 기본으로 무시하지만
        //   (SpringDocSecurityConfiguration) 이 프로젝트의 메타애노테이션 @LoginUser 는 모르므로, 그대로 두면 서버가
        //   SecurityContext 에서 주입하는 CustomUserDetails 를 **클라이언트가 보내야 하는 파라미터**로 문서화한다
        //   (생성된 타입·Zod 스키마에도 유령 필드가 실린다).
        //
        //   타입 기준(addRequestWrapperToIgnore)으로도 막는다 — @LoginUser 없이 CustomUserDetails 를
        //   직접 선언하는 경우까지 덮기 위해서다. 컨트롤러 파라미터는 하나도 건드리지 않는다.
        SpringDocUtils.getConfig()
                .addAnnotationsToIgnore(LoginUser.class)
                .addRequestWrapperToIgnore(CustomUserDetails.class);
    }

    /**
     * 표준 응답 봉투의 produces 를 와일드카드({@code *}&#47;{@code *})에서 {@code application/json} 으로 정정한다 —
     * 와일드카드면 생성된 클라이언트가 응답 타입을 좁히지 못한다. 다만 전역 {@code springdoc.default-produces-media-type}
     * 으로 일괄 치환하면 <b>파일 다운로드(string/binary)까지 JSON 이라고 거짓 표기</b>한다.
     *
     * <p>그래서 일괄 치환 대신 <b>스키마를 근거로 개별 판정</b>한다 — 응답 스키마가
     * 우리 표준 봉투({@code ApiResponse*})를 가리킬 때만 JSON 으로 확정하고, 그 외(바이너리 등)는
     * 손대지 않는다. 판정 근거가 스펙 자체에 있으므로 대상이 늘거나 줄어도 자동으로 맞는다.
     * (H4 — 의미가 다른 호출부를 같은 방식으로 쓸어담지 않는다.)
     */
    @Bean
    public GlobalOperationCustomizer jsonEnvelopeProducesCustomizer() {
        return (operation, handlerMethod) -> {
            ApiResponses responses = operation.getResponses();
            if (responses == null) {
                return operation;
            }
            responses.values().forEach(response -> normalizeEnvelopeMediaType(response.getContent()));
            return operation;
        };
    }

    /**
     * {@link nuri.api.support.ConflictResponse} 가 붙은 연산에 409 응답을 싣는다. 컨트롤러가 {@code @ApiResponse} 로 409 를 직접
     * 선언했으면 그쪽을 둔다. 본문은 다른 오류 응답과 같은 표준 봉투다.
     */
    @Bean
    public GlobalOperationCustomizer conflictResponseCustomizer() {
        return (operation, handlerMethod) -> {
            nuri.api.support.ConflictResponse conflict = handlerMethod.getMethodAnnotation(nuri.api.support.ConflictResponse.class);
            ApiResponses responses = operation.getResponses();
            if (conflict == null || responses == null || responses.containsKey("409")) {
                return operation;
            }
            responses.addApiResponse("409", new ApiResponse().description(conflict.value())
                    .content(new Content().addMediaType(APPLICATION_JSON,
                            new MediaType().schema(new Schema<>().$ref(ERROR_ENVELOPE_REF)))));
            return operation;
        };
    }

    private static void normalizeEnvelopeMediaType(Content content) {
        if (content == null) {
            return;
        }
        MediaType wildcard = content.get("*/*");
        if (wildcard == null || content.containsKey(APPLICATION_JSON)) {
            return;
        }
        String ref = wildcard.getSchema() == null ? null : wildcard.getSchema().get$ref();
        if (ref == null || !ref.startsWith(ENVELOPE_REF_PREFIX)) {
            return; // 표준 봉투가 아니다 — 실제 미디어 타입을 모르므로 그대로 둔다.
        }
        content.remove("*/*");
        content.addMediaType(APPLICATION_JSON, wildcard);
    }

    /**
     * [ADR-0036] 목록의 {@code page}·{@code size} 를 1 기반 규약대로 서술한다.
     *
     * <p>springdoc 은 {@code one-indexed-parameters} 를 읽어 {@code page} 의 설명·기본값만 바꾸고 최솟값은 0, {@code size}
     * 상한은 없는 채로 둔다. 그대로면 생성 계약이 {@code page: min(0)} 이라 프런트가 {@code page=0} 을 보낼 수 있다.
     * 그래서 이름이 {@code page}·{@code size} 인 query 파라미터를 HTTP 경계({@code PaginationRequestFilter})와 같은 범위로
     * 맞춘다. 스펙의 {@code page}·{@code size} 는 목록 연산에만 있다(PageableConstructionLinterTest 가 스펙으로 확인).
     *
     * <p>정렬({@code sort})은 {@link nuri.api.support.SortableBy} 가 붙은 {@code Pageable}·{@code Sort} 에만 싣고 허용 속성을 설명에 적는다 —
     * 표시가 없거나 {@link nuri.api.support.UnsortedPageable} 이면 서버가 정렬을 받지 않으므로 뺀다. 받지 않는 파라미터를
     * 광고하지 않는다.
     */
    @Bean
    // 전역 사용자화로 둔다 — 일반 OperationCustomizer 는 기본 문서에만 붙어 그룹 문서(all·admin)에는 정렬 허용 목록이 빠진다.
    public GlobalOperationCustomizer paginationParameterCustomizer(
            @Value("${spring.data.web.sort.sort-parameter:sort}") String sortParameter) {
        return (operation, handlerMethod) -> {
            if (operation.getParameters() == null) {
                return operation;
            }
            customizeSortParameter(operation, handlerMethod, sortParameter);
            operation.getParameters().forEach(OpenApiConfig::customizePaginationBounds);
            return operation;
        };
    }

    private static void customizeSortParameter(Operation operation, HandlerMethod handlerMethod, String sortParameter) {
        // Pageable 은 기본으로 클라이언트 정렬을 받지 않는다 — @SortableBy 가 있을 때만 sort 를 싣고 허용 속성을
        //   설명에 적는다. @UnsortedPageable 과 표시 없는 Pageable 은 sort 를 뺀다(SortParameterGuard 가 같은 규칙으로 거부·무시한다).
        var pageable = Arrays.stream(handlerMethod.getMethodParameters())
                .filter(parameter -> Pageable.class.isAssignableFrom(parameter.getParameterType())
                        || Sort.class.isAssignableFrom(parameter.getParameterType()))
                .findFirst();
        SortableBy sortable = pageable.map(parameter -> parameter.getParameterAnnotation(SortableBy.class)).orElse(null);
        if (pageable.isPresent() && sortable == null) {
            operation.getParameters().removeIf(parameter -> isQueryParam(parameter, sortParameter));
            return;
        }
        if (sortable != null) {
            String description = "정렬 — 속성,방향(asc·desc). 허용 속성: "
                    + String.join(", ", sortable.value()) + ". 그 밖의 속성은 400 이다.";
            operation.getParameters().stream()
                    .filter(parameter -> isQueryParam(parameter, sortParameter))
                    .forEach(parameter -> parameter.setDescription(description));
        }
    }

    private static void customizePaginationBounds(Parameter parameter) {
        if (!"query".equals(parameter.getIn()) || parameter.getSchema() == null) {
            return;
        }
        if (PaginationRequestFilter.PAGE.equals(parameter.getName())) {
            parameter.setDescription("1부터 시작하는 페이지 번호(1..N). 옛 이름 pageIndex 는 한 릴리스 동안 별칭으로 받는다(폐기 예정).");
            parameter.getSchema().setMinimum(BigDecimal.ONE);
        } else if (PaginationRequestFilter.SIZE.equals(parameter.getName())) {
            parameter.setDescription("페이지당 건수(1~" + PaginationRequestFilter.MAX_SIZE
                    + "). 옛 이름 pageUnit 은 한 릴리스 동안 별칭으로 받는다(폐기 예정).");
            parameter.getSchema().setMinimum(BigDecimal.ONE);
            parameter.getSchema().setMaximum(BigDecimal.valueOf(PaginationRequestFilter.MAX_SIZE));
        }
    }

    private static boolean isQueryParam(Parameter parameter, String name) {
        return "query".equals(parameter.getIn()) && name.equals(parameter.getName());
    }

    private static final String APPLICATION_JSON = "application/json";

    /** 표준 응답 봉투 스키마 참조 접두사 ({@code ApiResponseVoid}, {@code ApiResponseBoardDto} …). */
    private static final String ENVELOPE_REF_PREFIX = "#/components/schemas/ApiResponse";

    /** 에러 응답 본문 스키마. {@code data} 는 항상 null 이므로 Void 봉투가 정확한 표현이다. */
    private static final String ERROR_ENVELOPE_SCHEMA = "ApiResponseVoid";
    private static final String ERROR_ENVELOPE_REF = "#/components/schemas/" + ERROR_ENVELOPE_SCHEMA;

    private record MethodPath(String method, String path) {}

    /**
     * 공통 에러 응답을 스펙에 주입한다.
     *
     * <p>[왜 필요한가] {@code GlobalExceptionHandler} 가 실제로 반환하는 공통 오류({@code CommonErrorCode})를 컨트롤러가
     * 선언하지 않아도 스펙에 싣는다. 스펙에 없으면 <b>계약이 코드에는 있고 스펙에는 없어</b>, {@code openapi-typescript} 가
     * 생성하는 타입에 에러 형태가 없고 클라이언트는 실패 응답을 추측으로 처리해야 한다.
     *
     * <p>[왜 컨트롤러마다 애노테이션을 달지 않는가] 새 컨트롤러가 추가될 때마다 사람이 기억해야 하므로
     * <b>반드시 빠진다</b>. 여기서 한 번 주입하면 대상이 늘거나 줄어도 자동으로 맞는다.
     *
     * <p>[왜 일괄 주입이 아닌가 — H4] 모든 오퍼레이션에 같은 코드를 쓸어 담으면 스펙이 거짓말을
     * 한다. 그래서 <b>스펙 자체를 근거로 개별 판정</b>한다(위 {@code jsonEnvelopeProducesCustomizer}
     * 와 같은 원칙):
     * <ul>
     *   <li>{@code 400}·{@code 500} — 모든 오퍼레이션. 검증 실패와 서버 오류는 어느 경로에서나 난다.</li>
     *   <li>{@code 401}·{@code 403} — <b>operation binding에서 PUBLIC이 아닌</b> method/path만. 공개 경로는
     *       미인증으로 401 을 내지 않으므로 붙이면 오히려 틀린 문서가 된다.</li>
     *   <li>{@code security: []} — <b>PUBLIC</b> 연산은 빈 보안 요구로 전역 {@code bearerAuth} 를 지운다.
     *       그대로 두면 공개 연산을 토큰이 필요한 연산으로 광고해 생성 클라이언트·API 스캐너가 틀리게 읽는다.
     *       판정은 401·403 과 같은 operation binding 이다.</li>
     *   <li>{@code 404} — <b>경로 변수를 가진</b> 오퍼레이션만. 식별자로 조회하지 않는 목록 API 에
     *       404 를 광고할 이유가 없다.</li>
     *   <li>{@code 409} — <b>붙이지 않는다.</b> 중복·낙관적 락 충돌은 도메인마다 성립 조건이 달라
     *       기계가 판정할 수 없다. 필요한 연산이 {@link nuri.api.support.ConflictResponse} 로 조건을 적고
     *       {@code conflictResponseCustomizer} 가 싣는다.</li>
     * </ul>
     *
     * <p>이미 선언된 상태 코드는 <b>덮어쓰지 않는다</b> — 컨트롤러가 명시한 구체적 설명이 이 일반
     * 설명보다 항상 정확하기 때문이다.
     *
     * <p>{@code OperationCustomizer} 가 아니라 {@code OpenApiCustomizer} 인 이유: 401/404 판정에
     * <b>경로 문자열</b>이 필요한데, {@code Operation} 객체는 자신이 어느 경로에 속하는지 모른다.
     *
     * <p>적용 범위: 모든 customizer 를 {@code Global*} 로 등록해 기본 문서({@code /v3/api-docs} — 커밋하는
     * {@code api-docs.json} 계약 정본)와 {@code GroupedOpenApi} 그룹 문서({@code /v3/api-docs/{group}})가
     * 동일한 오류 응답·{@code security: []}·409·응답 봉투 produces·다중 경로 operationId 규칙을 공유한다.
     */
    @Bean
    public GlobalOpenApiCustomizer commonErrorResponsesCustomizer(PermissionPolicy permissionPolicy) {
        return openApi -> {
            if (openApi.getPaths() == null) {
                return;
            }
            boolean envelopeAvailable = openApi.getComponents() != null
                    && openApi.getComponents().getSchemas() != null
                    && openApi.getComponents().getSchemas().containsKey(ERROR_ENVELOPE_SCHEMA);
            Set<MethodPath> publicEndpoints = permissionPolicy.bindings().stream()
                    .filter(binding -> "PUBLIC".equals(binding.access()))
                    .map(binding -> new MethodPath(binding.method(), binding.path()))
                    .collect(Collectors.toSet());

            openApi.getPaths().forEach((path, pathItem) -> {
                boolean hasPathVariable = path.indexOf('{') >= 0;
                pathItem.readOperationsMap().forEach((method, operation) -> applyCommonErrors(
                        operation,
                        publicEndpoints.contains(new MethodPath(method.name(), path)),
                        hasPathVariable,
                        envelopeAvailable));
            });
        };
    }

    private static void applyCommonErrors(
            Operation operation, boolean isPublic, boolean hasPathVariable, boolean envelopeAvailable) {
        if (isPublic) {
            operation.setSecurity(new ArrayList<>());
        }
        ApiResponses responses = operation.getResponses();
        if (responses == null) {
            return;
        }
        putIfAbsent(responses, "400",
                "요청 값이 유효하지 않음 — 검증 실패 시 errors[] 에 필드별 사유가 실린다 (code: C001/C005/C009)",
                envelopeAvailable);
        if (!isPublic) {
            putIfAbsent(responses, "401",
                    "인증되지 않음 — 토큰이 없거나 만료·위조 (code: A001/A002/A003)",
                    envelopeAvailable);
            putIfAbsent(responses, "403",
                    "권한 부족 — 인증은 되었으나 해당 자원에 대한 권한이 없음 (code: C010)",
                    envelopeAvailable);
        }
        if (hasPathVariable) {
            putIfAbsent(responses, "404",
                    "대상을 찾을 수 없음 (code: C003/C007)",
                    envelopeAvailable);
        }
        putIfAbsent(responses, "500",
                "서버 내부 오류 (code: C004/S001)",
                envelopeAvailable);
    }

    /**
     * 클래스 {@code @RequestMapping} 에 경로를 여럿 둔 핸들러의 operationId 를 <b>경로 선언 순서</b>로 짝짓는다.
     *
     * <p>springdoc 은 겹치는 이름에 문서의 경로 순서대로 {@code _1}·{@code _2} 를 붙이는데, 한 메서드가 여러 경로에 걸리면 그
     * 경로를 PathPattern 의 구체성 순으로 문서에 싣는다. 그대로 두면 이름과 경로의 짝이 경로 문자열의 모양에 따라 정해져, 경로가
     * 바뀌거나 정렬 기준이 바뀌면 생성 클라이언트의 같은 함수({@code getSurvey_1Operation} 등)가 <b>다른 경로</b>를 부른다 —
     * 요청·응답 타입이 같아 tsc 는 못 잡고, 실제 경로를 단언하는 일부 프런트 시험만 잡는다. 그래서 선언 순서로 첫 경로에 원래
     * 이름을, 그다음부터 {@code _1}·{@code _2} 를 미리 붙인다(이 사용자화가 돌 때는 아직 번호가 없다). 겹치지 않게 된 이름은
     * springdoc 이 다시 바꾸지 않는다.
     *
     * <p>다루는 꼴은 지금의 설문·첨부 컨트롤러다(클래스 경로 여럿, 메서드마다 경로·HTTP 메서드 하나). 메서드 수준 경로가 여럿이면
     * 문자열 순, HTTP 메서드가 여럿이면 enum 순으로 번호가 붙고, HTTP 메서드를 정하지 않은 매핑은 건너뛴다. 다른 핸들러가 같은
     * {@code 이름_n} 을 이미 쓰는지는 보지 않는다. 웹 서버 없이 띄우는 프로필에는 요청 매핑 빈이 없으므로 있을 때만 쓴다.
     */
    @Bean
    public GlobalOpenApiCustomizer multiPathOperationIdCustomizer(
            @org.springframework.beans.factory.annotation.Qualifier("requestMappingHandlerMapping")
            org.springframework.beans.factory.ObjectProvider<
                    org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping> handlerMappings) {
        return openApi -> {
            var handlerMapping = handlerMappings.getIfAvailable();
            if (openApi.getPaths() == null || handlerMapping == null) {
                return;
            }
            handlerMapping.getHandlerMethods().forEach((info, handler) -> {
                org.springframework.web.bind.annotation.RequestMapping type = org.springframework.core.annotation.AnnotatedElementUtils
                        .findMergedAnnotation(handler.getBeanType(), org.springframework.web.bind.annotation.RequestMapping.class);
                if (type == null || type.path().length < 2) {
                    return;
                }
                java.util.List<io.swagger.v3.oas.models.Operation> operations = info.getPatternValues().stream()
                        .sorted(java.util.Comparator.comparingInt((String pattern) -> declarationIndex(type.path(), pattern))
                                .thenComparing(java.util.Comparator.naturalOrder()))
                        .flatMap(pattern -> info.getMethodsCondition().getMethods().stream().sorted()
                                .map(method -> java.util.Optional.ofNullable(openApi.getPaths().get(pattern))
                                        .map(item -> item.readOperationsMap()
                                                .get(io.swagger.v3.oas.models.PathItem.HttpMethod.valueOf(method.name())))
                                        .orElse(null)))
                        .toList();
                // 이미 번호가 붙어 왔어도 가장 짧은 이름이 원래 이름이다(getSurvey < getSurvey_1).
                // 그룹 문서에서 앞선 경로가 빠져도 전체 선언 경로의 인덱스로 번호를 매겨 기본 문서와 operationId 를 맞춘다.
                String base = operations.stream()
                        .filter(java.util.Objects::nonNull)
                        .map(io.swagger.v3.oas.models.Operation::getOperationId)
                        .filter(java.util.Objects::nonNull)
                        .min(java.util.Comparator.comparingInt(String::length).thenComparing(java.util.Comparator.naturalOrder()))
                        .orElse(null);
                for (int i = 0; base != null && i < operations.size(); i++) {
                    var operation = operations.get(i);
                    if (operation != null) {
                        operation.setOperationId(i == 0 ? base : base + "_" + i);
                    }
                }
            });
        };
    }

    /** 패턴이 속한 클래스 경로의 선언 위치. 겹치는 접두사가 있으면 가장 긴 쪽이다. */
    private static int declarationIndex(String[] typePaths, String pattern) {
        int index = Integer.MAX_VALUE;
        int length = -1;
        for (int i = 0; i < typePaths.length; i++) {
            String prefix = typePaths[i].startsWith("/") ? typePaths[i] : "/" + typePaths[i];
            boolean matches = pattern.equals(prefix) || pattern.startsWith(prefix.endsWith("/") ? prefix : prefix + "/");
            if (matches && prefix.length() > length) {
                index = i;
                length = prefix.length();
            }
        }
        return index;
    }

    /**
     * 에러 응답을 <b>없을 때만</b> 넣는다. 컨트롤러가 이미 선언한 코드는 그쪽이 더 정확하므로 존중한다.
     */
    private static void putIfAbsent(ApiResponses responses,
            String statusCode, String description, boolean envelopeAvailable) {
        if (responses.containsKey(statusCode)) {
            return;
        }
        ApiResponse response = new ApiResponse().description(description);
        if (envelopeAvailable) {
            response.content(new Content().addMediaType(APPLICATION_JSON,
                    new MediaType().schema(new Schema<>().$ref(ERROR_ENVELOPE_REF))));
        }
        responses.addApiResponse(statusCode, response);
    }

    private static GroupedOpenApi group(String name, String... pathsToMatch) {
        return GroupedOpenApi.builder().group(name).pathsToMatch(pathsToMatch).build();
    }

    @Bean
    public GroupedOpenApi allApi() {
        return group("all", "/api/v1/**");
    }

    @Bean
    public GroupedOpenApi adminApi() {
        return group("admin", "/api/v1/admin/**");
    }

    @Bean
    public GroupedOpenApi commonCodeApi() {
        return group("common-code", "/api/v1/admin/system/codes/**", "/api/v1/codes/**");
    }

    @Bean
    public GroupedOpenApi userApi() {
        return group("user", "/api/v1/users/**");
    }

    @Bean
    public GroupedOpenApi boardApi() {
        return group("board", "/api/v1/boards/**");
    }

    @Bean
    public GroupedOpenApi foundationApi() {
        return group("1-foundation", "/api/v1/auth/**", "/api/v1/users/**", "/api/v1/codes/**");
    }

    @Bean
    public GroupedOpenApi businessApi() {
        return GroupedOpenApi.builder()
                .group("2-business-suite")
                .pathsToMatch("/api/v1/**")
                .pathsToExclude("/api/v1/auth/**", "/api/v1/users/**", "/api/v1/codes/**")
                .build();
    }

    @Bean
    public OpenAPI openAPI() {
        return new OpenAPI()
                .info(new Info()
                        .title("eGov Enterprise API")
                        .description("""
                                ### 전자정부 프레임워크 모더니제이션 API 문서
                                
                                본 API 는 Next.js 16 + Spring Boot 4.2 기반의 전자정부 표준프레임워크 공통 컴포넌트를 제공합니다.
                                
                                #### 주요 기능
                                - 시스템 관리 (공통코드, 메뉴, 권한)
                                - 협업 (게시판, 동호회, 주소록)
                                - 운영 지원 (일정, 보고서, 설문)
                                - 통계 및 분석
                                
                                #### 인증
                                - JWT 토큰 기반 인증
                                - Bearer 토큰을 Authorization 헤더에 추가
                                """)
                        .version("1.0.0")
                        .contact(new Contact()
                                .name("eGov Enterprise Team")
                                .email("support@egovframe.go.kr")
                                .url("https://www.egovframe.go.kr"))
                        .license(new License()
                                .name("Apache 2.0")
                                .url("https://www.apache.org/licenses/LICENSE-2.0")))
                // 경로가 이미 /api/v1 로 시작하므로 서버 URL 에 기본 경로를 다시 붙이지 않는다.
                // OpenAPI 는 "서버 URL + 경로" 를 호출 주소로 삼아, 붙이면 Swagger UI·API 스캐너가 /api/v1/api/v1 을 부른다.
                .addServersItem(new Server()
                        .url("/")
                        .description("Current environment"))
                .addServersItem(new Server()
                        .url("http://localhost:8080")
                        .description("Local Development"))
                .addSecurityItem(new SecurityRequirement()
                        .addList("bearerAuth"))
                .components(new Components()
                        .addSecuritySchemes("bearerAuth",
                                new SecurityScheme()
                                        .type(SecurityScheme.Type.HTTP)
                                        .scheme("bearer")
                                        .bearerFormat("JWT")
                                        .in(SecurityScheme.In.HEADER)
                                        .name("Authorization")
                                        .description("JWT 토큰을 입력하세요 (Bearer 제외)")));
    }
}
