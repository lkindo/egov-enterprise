package nuri.foundation.core.exception;

import nuri.foundation.core.persistence.MariaDbSqlDialect;
import nuri.foundation.core.persistence.MySqlSqlDialect;
import nuri.foundation.core.persistence.OracleSqlDialect;
import nuri.foundation.core.persistence.SqlServerSqlDialect;
import nuri.foundation.core.persistence.VendorSqlConfig;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.response.ApiResponse;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.AuthenticationException;
import org.springframework.validation.BindingResult;
import org.springframework.validation.FieldError;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.method.annotation.HandlerMethodValidationException;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import tools.jackson.databind.exc.UnrecognizedPropertyException;

import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@DisplayName("GlobalExceptionHandler 테스트")
class GlobalExceptionHandlerTest {

    private final GlobalExceptionHandler handler = new GlobalExceptionHandler();
    // 오류 번호 표는 활성 벤더 것만 쓴다(ADR-0047). 벤더마다 그 벤더의 처리기로 대조한다.
    private final GlobalExceptionHandler oracle = new GlobalExceptionHandler(new OracleSqlDialect().errorCodes());
    private final GlobalExceptionHandler mariadb = new GlobalExceptionHandler(new MariaDbSqlDialect().errorCodes());
    private final GlobalExceptionHandler mysql = new GlobalExceptionHandler(new MySqlSqlDialect().errorCodes());
    private final GlobalExceptionHandler sqlServer = new GlobalExceptionHandler(new SqlServerSqlDialect().errorCodes());

    @Test
    @DisplayName("[W1-04] 미매핑 경로(NoHandlerFoundException)는 500 이 아니라 404")
    void testHandleNoHandlerFound() {
        var ex = new org.springframework.web.servlet.NoHandlerFoundException(
                "GET", "/api/v1/does-not-exist", new org.springframework.http.HttpHeaders());

        ResponseEntity<ApiResponse<Void>> response = handler.handleNoHandlerFound(ex);

        assertEquals(HttpStatus.NOT_FOUND, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertEquals("C007", response.getBody().code());
        // 짝이 되는 NoResourceFoundException 과 결론이 같아야 한다 —
        // 어느 예외가 던져지는지는 spring.web.resources.add-mappings 에 갈리는데,
        // 그 설정 하나로 404 가 500 으로 바뀌면 안 된다.
        assertEquals(404, response.getBody().status());
    }

    @Test
    @DisplayName("[W0-13] 커넥션 풀 고갈(CannotCreateTransactionException)은 500 이 아니라 503 + Retry-After")
    void testHandleConnectionUnavailable_transaction() {
        var cause = new java.sql.SQLTransientConnectionException(
                "Connection is not available, request timed out after 30000ms");
        var ex = new org.springframework.transaction.CannotCreateTransactionException("pool exhausted", cause);

        ResponseEntity<ApiResponse<Void>> response = handler.handleConnectionUnavailable(ex);

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.getStatusCode());
        assertEquals("5", response.getHeaders().getFirst(org.springframework.http.HttpHeaders.RETRY_AFTER));
        assertFalse(response.getBody().success());
        assertEquals("S002", response.getBody().code());
        // envelope 의 status 와 실제 전송 status 가 일치해야 한다(정합성 H5).
        assertEquals(503, response.getBody().status());
    }

    @Test
    @DisplayName("[W0-13] 쿼리 중 커넥션 유실(DataAccessResourceFailureException)도 503")
    void testHandleConnectionUnavailable_dataAccess() {
        var ex = new org.springframework.dao.DataAccessResourceFailureException("db down");

        ResponseEntity<ApiResponse<Void>> response = handler.handleConnectionUnavailable(ex);

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.getStatusCode());
        assertEquals("5", response.getHeaders().getFirst(org.springframework.http.HttpHeaders.RETRY_AFTER));
    }

    @Test
    @DisplayName("BusinessException 처리 테스트")
    void testHandleBusinessException() {
        BusinessException ex = new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        ResponseEntity<ApiResponse<Void>> response = handler.handleBusinessException(ex);
        assertEquals(HttpStatus.NOT_FOUND, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertEquals("C007", response.getBody().code());
        assertNull(response.getBody().errors(), "필드를 가리키지 않는 사유에는 errors 를 싣지 않는다");
    }

    @Test
    @DisplayName("BusinessException 이 요청 필드를 가리키면 코드·상태·문구는 그대로 두고 errors 에 그 필드를 싣는다")
    void businessExceptionFieldIsReported() {
        BusinessException ex = new BusinessException(CommonErrorCode.ACCESS_DENIED, "시작일을 바꿀 수 없습니다.")
                .forField("pstBgngYmd");
        ResponseEntity<ApiResponse<Void>> response = handler.handleBusinessException(ex);
        assertEquals(HttpStatus.FORBIDDEN, response.getStatusCode());
        assertEquals("C010", response.getBody().code());
        assertEquals("시작일을 바꿀 수 없습니다.", response.getBody().message());
        assertEquals(List.of(new nuri.foundation.core.response.FieldErrorItem("pstBgngYmd", "시작일을 바꿀 수 없습니다.")),
                response.getBody().errors());
    }

    @Test
    @DisplayName("MethodArgumentNotValidException 처리 테스트")
    void testHandleMethodArgumentNotValidException() {
        MethodArgumentNotValidException ex = mock(MethodArgumentNotValidException.class);
        BindingResult bindingResult = mock(BindingResult.class);
        FieldError fieldError = new FieldError("objectName", "field", "defaultMessage");
        
        when(ex.getBindingResult()).thenReturn(bindingResult);
        when(bindingResult.getObjectName()).thenReturn("objectName");
        when(bindingResult.getFieldErrors()).thenReturn(List.of(fieldError));
        
        ResponseEntity<ApiResponse<Object>> response = handler.handleMethodArgumentNotValidException(ex);
        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertEquals("defaultMessage", response.getBody().message());
    }

    @Test
    @DisplayName("[2026-09-25] 검증 오류는 위반 순서와 무관하게 필드 → 제약 코드 → 문구 순으로 내려간다")
    void validationErrorsAreOrderedIndependentlyOfViolationOrder() {
        // 제약 코드 순서(NotBlank < Size)와 문구의 사전 순서('길…' < '제…')를 반대로 두어,
        // 코드가 문구보다 먼저 비교된다는 것까지 고정한다. 코드는 언어와 무관하다.
        FieldError titleBlank = constraint("title", "NotBlank", "제목을 입력하세요");
        FieldError titleSize = constraint("title", "Size", "길이는 100자 이하입니다");
        FieldError content = constraint("content", "NotBlank", "내용을 입력하세요");

        ApiResponse<Object> first = validationBody(List.of(titleSize, content, titleBlank));
        ApiResponse<Object> second = validationBody(List.of(titleBlank, titleSize, content));

        List<nuri.foundation.core.response.FieldErrorItem> expected = List.of(
                new nuri.foundation.core.response.FieldErrorItem("content", "내용을 입력하세요"),
                new nuri.foundation.core.response.FieldErrorItem("title", "제목을 입력하세요"),
                new nuri.foundation.core.response.FieldErrorItem("title", "길이는 100자 이하입니다"));
        assertEquals(expected, first.errors());
        assertEquals(expected, second.errors());
        assertEquals("내용을 입력하세요, 제목을 입력하세요, 길이는 100자 이하입니다", first.message());
        assertEquals(first.message(), second.message());
    }

    private ApiResponse<Object> validationBody(List<FieldError> fieldErrors) {
        MethodArgumentNotValidException ex = mock(MethodArgumentNotValidException.class);
        BindingResult bindingResult = mock(BindingResult.class);
        when(ex.getBindingResult()).thenReturn(bindingResult);
        when(bindingResult.getObjectName()).thenReturn("request");
        when(bindingResult.getFieldErrors()).thenReturn(fieldErrors);
        return handler.handleMethodArgumentNotValidException(ex).getBody();
    }

    private static FieldError constraint(String field, String code, String message) {
        // Bean Validation 은 codes 끝에 제약 이름을 둔다 — FieldError#getCode 는 그 마지막 값을 돌려준다.
        return new FieldError("request", field, null, false,
                new String[] {code + ".request." + field, code + "." + field, code}, null, message);
    }

    @Test
    @DisplayName("HandlerMethodValidationException 처리 테스트")
    void testHandleHandlerMethodValidationException() {
        HandlerMethodValidationException ex = mock(HandlerMethodValidationException.class);
        java.lang.reflect.Method method = mock(java.lang.reflect.Method.class);
        when(ex.getMethod()).thenReturn(method);
        when(method.getName()).thenReturn("validatedMethod");

        ResponseEntity<ApiResponse<Object>> response =
                handler.handleHandlerMethodValidationException(ex);

        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertEquals(400, response.getBody().status());
    }

    @Test
    @DisplayName("AccessDeniedException 처리 테스트")
    void testHandleAccessDeniedException() {
        AccessDeniedException ex = new AccessDeniedException("Access Denied");
        ResponseEntity<ApiResponse<Void>> response = handler.handleAccessDeniedException(ex);
        assertEquals(HttpStatus.FORBIDDEN, response.getStatusCode());
        assertFalse(response.getBody().success());
    }

    @Test
    @DisplayName("AuthenticationException 처리 테스트")
    void testHandleAuthenticationException() {
        AuthenticationException ex = new org.springframework.security.authentication.BadCredentialsException("Auth Failed");
        ResponseEntity<ApiResponse<Void>> response = handler.handleAuthenticationException(ex);
        assertEquals(HttpStatus.UNAUTHORIZED, response.getStatusCode());
        assertFalse(response.getBody().success());
    }

    /**
     * [2026-09-14] 인증 제공자는 비밀번호 확인 전에 계정 상태를 검사한다. 예외 메시지가 응답에 실리면
     * 비밀번호 없이 없는 계정·잠긴 계정·비활성 계정을 구분할 수 있다. 세 경우의 응답이 같아야 한다.
     */
    @Test
    @DisplayName("인증 실패 응답은 계정 없음·잠김·비활성을 구분해 드러내지 않는다")
    void authenticationFailureResponseDoesNotRevealAccountState() {
        AuthenticationException unknown = new org.springframework.security.authentication.BadCredentialsException("Invalid User ID or Password");
        AuthenticationException disabled = new org.springframework.security.authentication.DisabledException("User account is not active");
        AuthenticationException locked = new org.springframework.security.authentication.LockedException("User account is locked.");

        ApiResponse<Void> unknownBody = handler.handleAuthenticationException(unknown).getBody();
        ApiResponse<Void> disabledBody = handler.handleAuthenticationException(disabled).getBody();
        ApiResponse<Void> lockedBody = handler.handleAuthenticationException(locked).getBody();

        assertEquals(unknownBody.message(), disabledBody.message());
        assertEquals(unknownBody.message(), lockedBody.message());
        assertEquals(unknownBody.code(), lockedBody.code());
        assertFalse(lockedBody.message().contains("lock"), "잠김 사유가 응답에 실리면 안 된다: " + lockedBody.message());
        assertFalse(disabledBody.message().contains("active"), "비활성 사유가 응답에 실리면 안 된다: " + disabledBody.message());
    }

    @Test
    @DisplayName("인증 서비스·내부 계약 장애는 실제 HTTP 경계에서 401이 아닌 안전한 500이다")
    void authenticationServiceFailuresAreServerErrorsThroughMvc() throws Exception {
        for (AuthenticationException failure : List.of(
                new org.springframework.security.authentication.AuthenticationServiceException("internal-auth-detail"),
                new org.springframework.security.authentication.InternalAuthenticationServiceException("internal-auth-detail"))) {
            var response = authenticationFailureThroughMvc(failure);

            assertEquals(500, response.getStatus(), failure.getClass().getSimpleName());
            var body = tools.jackson.databind.json.JsonMapper.builder().build().readTree(response.getContentAsString());
            assertEquals(500, body.path("status").asInt());
            assertEquals("C004", body.path("code").asString());
            assertFalse(body.path("success").asBoolean());
            assertEquals(CommonErrorCode.INTERNAL_SERVER_ERROR.getMessage(), body.path("message").asString());
            assertFalse(response.getContentAsString().contains("internal-auth-detail"));
        }
    }

    @Test
    @DisplayName("인증 제공자가 감싼 DB 연결 장애도 기존 503·Retry-After 분류를 유지한다")
    void wrappedAuthenticationConnectionFailuresAreUnavailableThroughMvc() throws Exception {
        for (RuntimeException unavailable : List.of(
                new org.springframework.transaction.CannotCreateTransactionException("internal-db-detail"),
                new org.springframework.dao.DataAccessResourceFailureException("internal-db-detail"))) {
            AuthenticationException failure = new org.springframework.security.authentication.AuthenticationServiceException(
                    "internal-auth-detail", new IllegalStateException("adapter failure", unavailable));
            var response = authenticationFailureThroughMvc(failure);

            assertEquals(503, response.getStatus(), unavailable.getClass().getSimpleName());
            assertEquals("5", response.getHeader(org.springframework.http.HttpHeaders.RETRY_AFTER));
            var body = tools.jackson.databind.json.JsonMapper.builder().build().readTree(response.getContentAsString());
            assertEquals(503, body.path("status").asInt());
            assertEquals("S002", body.path("code").asString());
            assertFalse(body.path("success").asBoolean());
            assertFalse(response.getContentAsString().contains("internal-auth-detail"));
            assertFalse(response.getContentAsString().contains("internal-db-detail"));
        }
    }

    @Test
    @DisplayName("자격 증명·계정 거부는 실제 HTTP 경계에서도 동일한 401 응답을 유지한다")
    void rejectedCredentialsAndAccountsRemainUniformThroughMvc() throws Exception {
        for (AuthenticationException failure : List.of(
                new org.springframework.security.authentication.BadCredentialsException("bad-credentials-detail"),
                new org.springframework.security.authentication.DisabledException("disabled-account-detail"),
                new org.springframework.security.authentication.LockedException("locked-account-detail"),
                new org.springframework.security.authentication.AccountExpiredException("expired-account-detail"),
                new org.springframework.security.authentication.CredentialsExpiredException("expired-credentials-detail"),
                new org.springframework.security.core.userdetails.UsernameNotFoundException("unknown-account-detail"))) {
            var response = authenticationFailureThroughMvc(failure);

            assertEquals(401, response.getStatus(), failure.getClass().getSimpleName());
            var body = tools.jackson.databind.json.JsonMapper.builder().build().readTree(response.getContentAsString());
            assertEquals(401, body.path("status").asInt());
            assertEquals("A001", body.path("code").asString());
            assertFalse(body.path("success").asBoolean());
            assertEquals(CommonErrorCode.UNAUTHORIZED.getMessage(), body.path("message").asString());
            assertFalse(response.getContentAsString().contains("-detail"));
        }
    }

    private org.springframework.mock.web.MockHttpServletResponse authenticationFailureThroughMvc(
            AuthenticationException failure) throws Exception {
        var mockMvc = org.springframework.test.web.servlet.setup.MockMvcBuilders
                .standaloneSetup(new AuthenticationFailureProbeController(failure))
                .setControllerAdvice(handler)
                .build();
        return mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/authentication-probe"))
                .andReturn().getResponse();
    }

    @org.springframework.web.bind.annotation.RestController
    static class AuthenticationFailureProbeController {
        private final AuthenticationException failure;

        AuthenticationFailureProbeController(AuthenticationException failure) {
            this.failure = failure;
        }

        @org.springframework.web.bind.annotation.PostMapping("/authentication-probe")
        void authenticate() {
            throw failure;
        }
    }

    @Test
    @DisplayName("OptimisticLockingFailureException 처리 테스트")
    void testHandleOptimisticLockingFailureException() {
        OptimisticLockingFailureException ex = new OptimisticLockingFailureException("Lock Failed");
        ResponseEntity<ApiResponse<Void>> response = handler.handleOptimisticLockingFailureException(ex);
        assertEquals(HttpStatus.CONFLICT, response.getStatusCode());
        assertFalse(response.getBody().success());
    }

    @Test
    @DisplayName("낙관 잠금 충돌은 스택 없이 경고로 남긴다 — 두 저장이 겹친 정상 흐름이라 오류 경보를 울리지 않는다")
    void optimisticLockConflictIsLoggedAsWarningWithoutStackTrace() {
        ch.qos.logback.classic.Logger logger =
                (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(GlobalExceptionHandler.class);
        ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender =
                new ch.qos.logback.core.read.ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            handler.handleOptimisticLockingFailureException(new OptimisticLockingFailureException("Lock Failed"));
        } finally {
            logger.detachAppender(appender);
        }

        assertEquals(1, appender.list.size());
        ch.qos.logback.classic.spi.ILoggingEvent event = appender.list.get(0);
        assertEquals(ch.qos.logback.classic.Level.WARN, event.getLevel());
        assertNull(event.getThrowableProxy(), "스택을 싣지 않는다");
        assertTrue(event.getFormattedMessage().contains("OptimisticLockingFailureException"));
    }

    @Test
    @DisplayName("IllegalArgumentException 은 예외 문구를 응답에 싣지 않는다")
    void testHandleIllegalArgumentException() {
        IllegalArgumentException ex = new IllegalArgumentException("No enum constant nuri.business.domain.Example.X");
        ResponseEntity<ApiResponse<Void>> response = handler.handleIllegalArgumentException(ex);
        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertEquals("Invalid Input Value", response.getBody().message());
    }

    @Test
    @DisplayName("HttpMessageNotReadableException 처리 테스트 (일반)")
    void testHandleHttpMessageNotReadableException_Normal() {
        org.springframework.http.HttpInputMessage inputMessage = mock(org.springframework.http.HttpInputMessage.class);
        HttpMessageNotReadableException ex = new HttpMessageNotReadableException("Not Readable", inputMessage);
        ResponseEntity<ApiResponse<Void>> response = handler.handleHttpMessageNotReadableException(ex);
        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertFalse(response.getBody().success());
    }

    @Test
    @DisplayName("HttpMessageNotReadableException 처리 테스트 (UnrecognizedProperty)")
    void testHandleHttpMessageNotReadableException_Unrecognized() {
        UnrecognizedPropertyException cause = mock(UnrecognizedPropertyException.class);
        when(cause.getPropertyName()).thenReturn("unknownField");
        org.springframework.http.HttpInputMessage inputMessage = mock(org.springframework.http.HttpInputMessage.class);
        HttpMessageNotReadableException ex = new HttpMessageNotReadableException("Not Readable", cause, inputMessage);
        
        ResponseEntity<ApiResponse<Void>> response = handler.handleHttpMessageNotReadableException(ex);
        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertTrue(response.getBody().message().contains("unknownField"));
    }

    /**
     * 위 테스트는 원인 예외를 직접 만들어 넣으므로 실제 변환기가 어떤 타입을 던지는지는 보지 못한다.
     * Jackson 3 변환기의 원인 예외는 tools.jackson 타입이며, 핸들러가 다른 버전 타입으로 판별하면 필드 이름이 없는
     * 일반 메시지로 조용히 떨어진다(ADR-0024 2단계). 실제 변환기를 거쳐 확인한다.
     */
    @Test
    @DisplayName("실제 Jackson 3 변환기의 알 수 없는 필드 오류도 필드 이름을 알린다")
    void unknownFieldThroughRealConverterNamesTheField() throws Exception {
        tools.jackson.databind.json.JsonMapper mapper = tools.jackson.databind.json.JsonMapper.builder()
                .configureForJackson2()
                .enable(tools.jackson.databind.DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .build();
        org.springframework.test.web.servlet.MockMvc mockMvc = org.springframework.test.web.servlet.setup.MockMvcBuilders
                .standaloneSetup(new ProbeController())
                .setControllerAdvice(handler)
                .setMessageConverters(new org.springframework.http.converter.json.JacksonJsonHttpMessageConverter(mapper))
                .build();

        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/probe")
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"a\",\"strayField\":1}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isBadRequest())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.message")
                        .value(org.hamcrest.Matchers.containsString("strayField")));
    }

    @org.springframework.web.bind.annotation.RestController
    static class ProbeController {
        record Probe(String name) {
        }

        @org.springframework.web.bind.annotation.PostMapping("/probe")
        String accept(@org.springframework.web.bind.annotation.RequestBody Probe probe) {
            return probe.name();
        }
    }

    @Test
    @DisplayName("HttpRequestMethodNotSupportedException 처리 테스트")
    void testHandleHttpRequestMethodNotSupportedException() {
        HttpRequestMethodNotSupportedException ex = new HttpRequestMethodNotSupportedException("POST");
        ResponseEntity<ApiResponse<Void>> response = handler.handleHttpRequestMethodNotSupportedException(ex);
        assertEquals(HttpStatus.METHOD_NOT_ALLOWED, response.getStatusCode());
        assertFalse(response.getBody().success());
    }

    @Test
    @DisplayName("HttpMediaTypeNotSupportedException 처리 테스트")
    void testHandleHttpMediaTypeNotSupportedException() {
        HttpMediaTypeNotSupportedException ex = new HttpMediaTypeNotSupportedException("application/json");
        ResponseEntity<ApiResponse<Void>> response = handler.handleHttpMediaTypeNotSupportedException(ex);
        assertEquals(HttpStatus.UNSUPPORTED_MEDIA_TYPE, response.getStatusCode());
        assertFalse(response.getBody().success());
    }

    @Test
    @DisplayName("일반 Exception 처리 테스트")
    void testHandleException() {
        Exception ex = new Exception("unexpected error");
        ResponseEntity<ApiResponse<Void>> response = handler.handleException(ex);
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, response.getStatusCode());
        assertNotNull(response.getBody());
    }

    @Test
    @DisplayName("DataIntegrityViolationException 처리 테스트 (409 Conflict, 중복 자원)")
    void testHandleDataIntegrityViolation() {
        org.springframework.dao.DataIntegrityViolationException ex =
                new org.springframework.dao.DataIntegrityViolationException("duplicate key value violates unique constraint \"uk_x\"");
        ResponseEntity<ApiResponse<Void>> response = handler.handleDataIntegrityViolation(ex);
        assertEquals(HttpStatus.CONFLICT, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertEquals("C008", response.getBody().code());
    }

    // ── §2.D 불변식 전파: DB 제약의 **종류**가 API 응답 의미로 이어져야 한다 ──────────────
    // V2_24 로 `_yn` 컬럼 60개에 CHECK 가 생겼는데, 종전에는 모든 무결성 위반이 409 "이미 존재하거나
    // 사용 중인 값" 으로 뭉개졌다. 허용되지 않는 **값**을 보낸 클라이언트에게 "중복" 이라 답하는 것은
    // 의미가 틀리다. SQLState 로 갈라 CHECK/NOT NULL 은 400 으로 돌려준다.

    private static org.springframework.dao.DataIntegrityViolationException dive(String sqlState, String msg) {
        return new org.springframework.dao.DataIntegrityViolationException(
                msg, new java.sql.SQLException(msg, sqlState));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"22001", "22003", "22007", "22008", "22P02"})
    @DisplayName("길이·숫자·날짜·형식 SQLState는 중복이 아닌 안전한 입력 오류다")
    void inputDataSqlStatesAreBadRequestsThroughMvc(String state) throws Exception {
        assertDatabaseResponse(dive(state, "private-database-detail"), 400, "C001", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"22012", "2200H", "XX000"})
    @DisplayName("SQLState 22 전체를 입력 오류로 간주하지 않고 계산·시퀀스·내부 결함은 500으로 남긴다")
    void serverDataSqlStatesRemainServerErrorsThroughMvc(String state) throws Exception {
        assertDatabaseResponse(dive(state, "private-database-detail"), 500, "C004", null);
    }

    private static org.springframework.dao.DataIntegrityViolationException oracleViolation(int code) {
        return new org.springframework.dao.DataIntegrityViolationException(
                "private-database-detail", new java.sql.SQLException("private-database-detail", "23000", code));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(ints = {2290, 1400, 1407, 12899, 1438, 1722, 1858, 1861})
    @DisplayName("Oracle 은 SQLState 가 23000 으로 같아 오류 번호로 입력 오류를 가른다")
    void oracleInvalidValuesAreBadRequestsThroughMvc(int code) throws Exception {
        assertDatabaseResponse(oracle, oracleViolation(code), 400, "C001", null);
    }

    @Test
    @DisplayName("Oracle 길이 초과는 드라이버가 72000 으로 올려 일반 데이터 접근 예외로 오지만 입력 오류다")
    void oracleValueTooLargeThroughTheGenericPathIsABadRequest() throws Exception {
        assertDatabaseResponse(oracle, new org.springframework.orm.jpa.JpaSystemException(new RuntimeException(
                new java.sql.SQLException("private-database-detail", "72000", 12899))), 400, "C001", null);
    }

    @Test
    @DisplayName("Oracle 숫자 변환 실패는 문법 오류 계열(42000)로 오지만 입력 오류다")
    void oracleInvalidNumberThroughTheGrammarPathIsABadRequest() throws Exception {
        assertDatabaseResponse(oracle, new org.springframework.jdbc.BadSqlGrammarException("private-database-detail",
                "SELECT 1", new java.sql.SQLSyntaxErrorException("private-database-detail", "42000", 1722)),
                400, "C001", null);
    }

    @Test
    @DisplayName("Oracle 의 진짜 문법 오류는 입력 오류로 가리지 않는다")
    void oracleBadSqlRemainsAServerError() throws Exception {
        assertDatabaseResponse(oracle, new org.springframework.jdbc.BadSqlGrammarException("private-database-detail",
                "SELECT 1", new java.sql.SQLSyntaxErrorException("private-database-detail", "42000", 904)),
                500, "C004", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(ints = {1, 2291, 2292})
    @DisplayName("Oracle 의 중복·FK 위반은 409 다")
    void oracleDuplicatesAreConflictsThroughMvc(int code) throws Exception {
        assertDatabaseResponse(oracle, oracleViolation(code), 409, "C008", null);
    }

    @Test
    @DisplayName("SQLState 가 무결성 계열이 아닌 Oracle 중복도 500 으로 빠지지 않는다")
    void oracleDuplicateWithoutIntegrityStateIsAConflictThroughMvc() throws Exception {
        assertDatabaseResponse(oracle, new org.springframework.dao.DataIntegrityViolationException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "72000", 1)), 409, "C008", null);
    }

    @Test
    @DisplayName("Oracle 의 다른 내부 오류는 입력 오류로 가리지 않는다")
    void oracleInternalFailureRemainsAServerErrorThroughMvc() throws Exception {
        assertDatabaseResponse(oracle, new org.springframework.dao.DataIntegrityViolationException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "72000", 600)), 500, "C004", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(ints = {54, 30006, 60, 8177})
    @DisplayName("Oracle 의 대기 초과·교착·직렬화 실패는 재시도를 안내하는 409 다")
    void oracleLockFailuresAreConflictsThroughMvc(int code) throws Exception {
        assertDatabaseResponse(oracle, new org.springframework.jdbc.UncategorizedSQLException("private-database-detail", null,
                new java.sql.SQLException("private-database-detail", "61000", code)), 409, "C013", null);
    }

    @Test
    @DisplayName("Oracle 의 문장 취소는 일시 불가다")
    void oracleCancelledStatementIsUnavailableThroughMvc() throws Exception {
        assertDatabaseResponse(oracle, new org.springframework.jdbc.UncategorizedSQLException("private-database-detail", null,
                new java.sql.SQLException("private-database-detail", "72000", 1013)), 503, "S002", "5");
    }

    // ── 벤더 오류 번호는 그 벤더에서만 뜻이 있다(ADR-0047) ──────────────────────────────────────────
    // 아래 SQLState·번호는 MariaDB 11.4·MySQL 8.4 드라이버가 실제로 올린 값이다(단계 3 실측). 드라이버가 SQLState 를 바꾸는
    // MySQL(1205→40001, 1264→22001)과 HY000 으로 오는 CHECK·잠금 대기 때문에 SQLState 만으로는 PostgreSQL 과 같은 응답이 안 나온다.

    private static java.sql.SQLException vendorFailure(String sqlState, int code) {
        return new java.sql.SQLException("private-database-detail", sqlState, code);
    }

    /** JPA 경로 — Hibernate 가 무결성 위반으로 번역한다. */
    private static org.springframework.dao.DataIntegrityViolationException violation(String sqlState, int code) {
        return new org.springframework.dao.DataIntegrityViolationException("private-database-detail", vendorFailure(sqlState, code));
    }

    /** JdbcTemplate 경로 — 기본 변환기가 분류하지 못한 SQLState(HY000 등)는 이 예외로 온다. */
    private static org.springframework.jdbc.UncategorizedSQLException uncategorized(String sqlState, int code) {
        return new org.springframework.jdbc.UncategorizedSQLException("private-database-detail", null, vendorFailure(sqlState, code));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"23000,4025", "23000,1048", "HY000,1364"})
    @DisplayName("MariaDB 의 CHECK·NOT NULL·기본값 없음은 409·500 이 아니라 입력 오류다")
    void mariaDbConstraintViolationsAreBadRequests(String state, int code) throws Exception {
        assertDatabaseResponse(mariadb, violation(state, code), 400, "C001", null);
        assertDatabaseResponse(mariadb, uncategorized(state, code), 400, "C001", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"HY000,3819", "23000,1048", "HY000,1364", "HY000,1366"})
    @DisplayName("MySQL 의 CHECK·NOT NULL·기본값 없음·형식은 입력 오류다 — CHECK 는 HY000 이라 SQLState 로는 500 이었다")
    void mySqlConstraintViolationsAreBadRequests(String state, int code) throws Exception {
        assertDatabaseResponse(mysql, violation(state, code), 400, "C001", null);
        assertDatabaseResponse(mysql, uncategorized(state, code), 400, "C001", null);
    }

    @Test
    @DisplayName("MySQL 의 0 나누기(1365)는 Connector/J 가 22001 로 올려도 입력 오류가 아니라 서버 결함(500)이다 — 진짜 길이 초과는 400 이다")
    void mySqlDivisionByZeroIsAServerFaultDespiteTheTruncationState() throws Exception {
        assertDatabaseResponse(mysql, violation("22001", 1365), 500, "C004", null);
        assertDatabaseResponse(mysql, violation("22001", 1406), 400, "C001", null);
        assertDatabaseResponse(handler, violation("22001", 1365), 400, "C001", null);
    }

    @Test
    @DisplayName("MariaDB 의 형식 오류(1366)는 문법 오류 계열(22007)로 오지만 입력 오류다")
    void mariaDbIncorrectValueThroughTheGrammarPathIsABadRequest() throws Exception {
        assertDatabaseResponse(mariadb, new org.springframework.jdbc.BadSqlGrammarException("private-database-detail",
                "INSERT 1", new java.sql.SQLSyntaxErrorException("private-database-detail", "22007", 1366)), 400, "C001", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"mariadb", "mysql"})
    @DisplayName("MySQL·MariaDB 의 잠금 대기 초과(1205 HY000)는 JdbcTemplate 이 분류하지 못해도 500 이 아니라 409 다")
    void innoDbLockWaitTimeoutThroughJdbcTemplateIsAConflict(String vendor) throws Exception {
        GlobalExceptionHandler innoDb = "mysql".equals(vendor) ? mysql : mariadb;
        assertDatabaseResponse(innoDb, uncategorized("HY000", 1205), 409, "C013", null);
        assertDatabaseResponse(innoDb, uncategorized("HY000", 1213), 409, "C013", null);
        assertDatabaseResponse(handler, uncategorized("HY000", 1205), 500, "C004", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(ints = {3572, 3024})
    @DisplayName("MySQL 의 NOWAIT 거부와 잠금 문장의 실행 시간 상한은 409 다")
    void mySqlNoWaitAndLockStatementDeadlineAreConflicts(int code) throws Exception {
        assertDatabaseResponse(mysql, uncategorized("HY000", code), 409, "C013", null);
        assertDatabaseResponse(mariadb, uncategorized("HY000", code), 500, "C004", null);
    }

    @Test
    @DisplayName("MariaDB 의 문장 시간 초과(1969)는 일시 불가다")
    void mariaDbStatementTimeoutIsUnavailable() throws Exception {
        assertDatabaseResponse(mariadb, uncategorized("70100", 1969), 503, "S002", "5");
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"1062", "1451", "1452"})
    @DisplayName("MySQL·MariaDB 의 중복·FK 위반은 SQLState 23000 이 그대로 409 로 가른다")
    void innoDbDuplicatesAndForeignKeysStayConflicts(int code) throws Exception {
        assertDatabaseResponse(mariadb, violation("23000", code), 409, "C008", null);
        assertDatabaseResponse(mysql, violation("23000", code), 409, "C008", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"mariadb", "mysql", "postgresql"})
    @DisplayName("Oracle 의 번호는 다른 벤더에서 입력 오류·잠금·취소로 읽지 않는다 — MySQL·MariaDB 의 1400·1722·1013 은 XA·바이너리 로그·통계 오류다")
    void oracleNumbersDoNotApplyToOtherVendors(String vendor) throws Exception {
        GlobalExceptionHandler other = switch (vendor) {
            case "mariadb" -> mariadb;
            case "mysql" -> mysql;
            default -> handler;
        };
        assertDatabaseResponse(other, oracleViolation(1400), 409, "C008", null);
        assertDatabaseResponse(other, new org.springframework.jdbc.BadSqlGrammarException("private-database-detail",
                "SELECT 1", new java.sql.SQLSyntaxErrorException("private-database-detail", "42000", 1722)), 500, "C004", null);
        assertDatabaseResponse(other, uncategorized("HY000", 1013), 500, "C004", null);
        assertDatabaseResponse(other, uncategorized("HY000", 60), 500, "C004", null);
        assertDatabaseResponse(other, violation("72000", 1), 500, "C004", null);
    }

    // 아래 SQLState·번호·메시지는 SQL Server 2022·mssql-jdbc 13.6 이 실제로 올린 값이다(단계 4 실측). CHECK 와 FK 위반이 같은 547 이다.

    private static org.springframework.dao.DataIntegrityViolationException sqlServerViolation(String sqlState, int code, String message) {
        return new org.springframework.dao.DataIntegrityViolationException("private-database-detail",
                new java.sql.SQLException(message, sqlState, code));
    }

    @Test
    @DisplayName("SQL Server 의 547 은 CHECK 위반이면 400, FK·참조 위반이면 409 다 — 메시지가 한국어여도 제약 종류 낱말로 가른다")
    void sqlServerCheckAndForeignKeyShareOneNumber() throws Exception {
        assertDatabaseResponse(sqlServer, sqlServerViolation("23000", 547,
                "The INSERT statement conflicted with the CHECK constraint \"ck_tb_a_b\"."), 400, "C001", null);
        assertDatabaseResponse(sqlServer, sqlServerViolation("23000", 547,
                "INSERT 문이 CHECK 제약 조건 \"ck_tb_a_b\"과(와) 충돌했습니다."), 400, "C001", null);
        assertDatabaseResponse(sqlServer, sqlServerViolation("23000", 547,
                "The INSERT statement conflicted with the FOREIGN KEY constraint \"fk_tb_a_b\"."), 409, "C008", null);
        assertDatabaseResponse(sqlServer, sqlServerViolation("23000", 547,
                "The DELETE statement conflicted with the REFERENCE constraint \"fk_tb_a_b\"."), 409, "C008", null);
        assertDatabaseResponse(sqlServer, sqlServerViolation("23000", 547,
                "The INSERT statement conflicted with the FOREIGN KEY constraint \"fk_tb_a_b\". The conflict occurred in database"
                        + " \"agency CHECK archive\", table \"dbo.tb_a\"."), 409, "C008", null);
        assertDatabaseResponse(mysql, sqlServerViolation("23000", 547,
                "The INSERT statement conflicted with the CHECK constraint \"ck_tb_a_b\"."), 409, "C008", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"23000,515", "S0001,2628", "S0001,241", "S0001,245", "S0002,8115"})
    @DisplayName("SQL Server 의 NOT NULL·길이 초과·형식·범위는 입력 오류다 — 길이·형식은 SQLState 가 S0001 이라 번호로 가른다")
    void sqlServerInvalidValuesAreBadRequests(String state, int code) throws Exception {
        assertDatabaseResponse(sqlServer, violation(state, code), 400, "C001", null);
        assertDatabaseResponse(sqlServer, uncategorized(state, code), 400, "C001", null);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"S0051,1222", "40001,1205", "S0002,3960", "S0001,51002"})
    @DisplayName("SQL Server 의 잠금 대기 초과·교착·스냅숏 갱신 충돌과 잡지 못한 응용 잠금은 409 다")
    void sqlServerLockFailuresAreConflicts(String state, int code) throws Exception {
        assertDatabaseResponse(sqlServer, uncategorized(state, code), 409, "C013", null);
        assertDatabaseResponse(sqlServer, uncategorized("S0001", 51003), 500, "C004", null);
    }

    @Test
    @DisplayName("SQL Server 의 0 나누기(8134)는 입력 오류가 아니라 서버 결함이다")
    void sqlServerDivisionByZeroIsAServerFault() throws Exception {
        assertDatabaseResponse(sqlServer, uncategorized("S0001", 8134), 500, "C004", null);
    }

    @Test
    @DisplayName("MySQL 의 번호는 MariaDB 에서, MariaDB 의 번호는 MySQL 에서 쓰지 않는다")
    void innoDbVendorsDoNotShareTheirOwnNumbers() throws Exception {
        assertDatabaseResponse(mariadb, violation("HY000", 3819), 500, "C004", null);
        assertDatabaseResponse(mysql, uncategorized("70100", 1969), 500, "C004", null);
    }

    @Test
    @DisplayName("스프링이 만든 처리기는 활성 벤더 포트의 표를 쓰고, 포트가 없는 조각 컨텍스트는 SQLState 로만 가른다")
    void springWiresTheActiveVendorTable() {
        new org.springframework.boot.test.context.runner.ApplicationContextRunner()
                .withUserConfiguration(VendorSqlConfig.class)
                .withBean(GlobalExceptionHandler.class)
                .withPropertyValues("app.database.vendor=mysql")
                .run(context -> assertEquals(HttpStatus.BAD_REQUEST, context.getBean(GlobalExceptionHandler.class)
                        .handleDataIntegrityViolation(violation("HY000", 3819)).getStatusCode()));
        new org.springframework.boot.test.context.runner.ApplicationContextRunner()
                .withBean(GlobalExceptionHandler.class)
                .run(context -> assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, context.getBean(GlobalExceptionHandler.class)
                        .handleDataIntegrityViolation(violation("HY000", 3819)).getStatusCode()));

        var factory = new org.springframework.beans.factory.support.DefaultListableBeanFactory();
        factory.registerSingleton("vendorSqlDialect", new MariaDbSqlDialect());
        var wired = new GlobalExceptionHandler(null, factory.getBeanProvider(VendorSqlDialect.class));
        assertEquals(HttpStatus.BAD_REQUEST, wired.handleDataIntegrityViolation(violation("23000", 4025)).getStatusCode());
    }

    @Test
    @DisplayName("잠금 경합은 409이며 자동 재시도를 지시하지 않는다")
    void pessimisticLockFailuresAreConflictsThroughMvc() throws Exception {
        for (RuntimeException failure : List.of(
                new org.springframework.dao.CannotAcquireLockException("private-database-detail"),
                new org.springframework.dao.PessimisticLockingFailureException("private-database-detail"))) {
            assertDatabaseResponse(failure, 409, "C013", null);
        }
    }

    @Test
    @DisplayName("쿼리 시간초과는 기존 일시 불가 계약으로 분류한다")
    void queryTimeoutIsUnavailableThroughMvc() throws Exception {
        assertDatabaseResponse(new org.springframework.dao.QueryTimeoutException("private-database-detail"),
                503, "S002", "5");
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"55P03,409,C013", "40001,409,C013", "40P01,409,C013", "42601,500,C004"})
    @DisplayName("미분류 DB 예외도 잠금·직렬화 충돌만 409로 변환하고 잘못된 SQL은 500을 유지한다")
    void unclassifiedSqlFailurePreservesConflictAndServerErrorMeaning(String state, int status, String code)
            throws Exception {
        var failure = new org.springframework.dao.DataAccessException("private-database-detail",
                new java.sql.SQLException("private-database-detail", state)) { };
        assertDatabaseResponse(failure, status, code, null);
    }

    private void assertDatabaseResponse(RuntimeException failure, int status, String code, String retryAfter)
            throws Exception {
        assertDatabaseResponse(handler, failure, status, code, retryAfter);
    }

    private void assertDatabaseResponse(GlobalExceptionHandler advice, RuntimeException failure, int status, String code,
            String retryAfter) throws Exception {
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders
                .standaloneSetup(new DatabaseFailureProbeController(failure)).setControllerAdvice(advice).build();
        var response = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                .post("/database-probe")).andReturn().getResponse();
        assertEquals(status, response.getStatus());
        var body = tools.jackson.databind.json.JsonMapper.builder().build().readTree(response.getContentAsString());
        assertEquals(status, body.path("status").asInt());
        assertEquals(code, body.path("code").asString());
        assertFalse(body.path("success").asBoolean());
        assertEquals(retryAfter, response.getHeader(org.springframework.http.HttpHeaders.RETRY_AFTER));
        assertFalse(response.getContentAsString().contains("private-database-detail"));
    }

    @org.springframework.web.bind.annotation.RestController
    static class DatabaseFailureProbeController {
        private final RuntimeException failure;

        DatabaseFailureProbeController(RuntimeException failure) {
            this.failure = failure;
        }

        @org.springframework.web.bind.annotation.PostMapping("/database-probe")
        void fail() {
            throw failure;
        }
    }

    @Test
    @DisplayName("CHECK 제약 위반(23514)은 409 가 아니라 400 이다 — '중복' 이 아니라 '허용되지 않는 값'")
    void testCheckViolationMapsToBadRequest() {
        ResponseEntity<ApiResponse<Void>> response = handler.handleDataIntegrityViolation(
                dive("23514", "new row violates check constraint \"ck_tb_x_dlt_yn\""));
        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertEquals("C001", response.getBody().code());
    }

    @Test
    @DisplayName("NOT NULL 제약 위반(23502)도 400 이다")
    void testNotNullViolationMapsToBadRequest() {
        ResponseEntity<ApiResponse<Void>> response = handler.handleDataIntegrityViolation(
                dive("23502", "null value in column \"x\" violates not-null constraint"));
        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertEquals("C001", response.getBody().code());
    }

    @Test
    @DisplayName("UNIQUE 위반(23505)은 종전대로 409 를 유지한다 — 이 경우엔 '중복' 이 맞는 의미다")
    void testUniqueViolationStaysConflict() {
        ResponseEntity<ApiResponse<Void>> response = handler.handleDataIntegrityViolation(
                dive("23505", "duplicate key value violates unique constraint \"uk_x\""));
        assertEquals(HttpStatus.CONFLICT, response.getStatusCode());
        assertEquals("C008", response.getBody().code());
    }

    @Test
    @DisplayName("FK 위반(23503)은 409 를 유지한다 — 참조 무결성 충돌은 '충돌' 이 맞다")
    void testForeignKeyViolationStaysConflict() {
        ResponseEntity<ApiResponse<Void>> response = handler.handleDataIntegrityViolation(
                dive("23503", "violates foreign key constraint \"fk_x\""));
        assertEquals(HttpStatus.CONFLICT, response.getStatusCode());
        assertEquals("C008", response.getBody().code());
    }

    @Test
    @DisplayName("[2026-09-24 ZAP] 필수 요청 값 누락은 500 이 아니라 400 이고, 빠진 이름을 알려 준다")
    void testMissingRequestInputIsBadRequest() {
        ResponseEntity<ApiResponse<Void>> parameter = handler.handleMissingRequestInput(
                new org.springframework.web.bind.MissingServletRequestParameterException("pstSn", "Long"));
        assertEquals(HttpStatus.BAD_REQUEST, parameter.getStatusCode());
        assertEquals("C001", parameter.getBody().code());
        assertTrue(parameter.getBody().message().contains("pstSn"), parameter.getBody().message());

        ResponseEntity<ApiResponse<Void>> part = handler.handleMissingRequestInput(
                new org.springframework.web.multipart.support.MissingServletRequestPartException("files"));
        assertEquals(HttpStatus.BAD_REQUEST, part.getStatusCode());
        assertTrue(part.getBody().message().contains("files"), part.getBody().message());
    }

    @Test
    @DisplayName("[2026-09-24 ZAP] 없는 필드로 정렬하면 400 이고, 입력값을 응답에 되비추지 않는다")
    void testUnknownSortPropertyIsBadRequest() {
        var ex = mock(org.springframework.data.core.PropertyReferenceException.class);
        when(ex.getMessage()).thenReturn("No property '<script>' found for type 'Popup'");

        ResponseEntity<ApiResponse<Void>> response = handler.handleUnknownSortProperty(ex);

        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertEquals("C001", response.getBody().code());
        assertFalse(response.getBody().message().contains("<script>"));
    }

    @Test
    @DisplayName("[2026-09-24 ZAP] Spring Data 정렬 검사가 거부한 식만 400 이고, 같은 예외의 다른 원인은 500 을 유지한다")
    void testRejectedSortExpressionIsBadRequestOnlyFromSortCheck() {
        var rejected = new org.springframework.dao.InvalidDataAccessApiUsageException("Sort expression '[crtDt: ASC' must only contain property references");
        rejected.setStackTrace(new StackTraceElement[] {
                new StackTraceElement("org.springframework.data.jpa.repository.query.QueryUtils", "checkSortExpression", "QueryUtils.java", 804),
                new StackTraceElement("org.springframework.data.jpa.repository.query.JpaQueryCreator", "buildQuery", "JpaQueryCreator.java", 242)});
        var request = new org.springframework.mock.web.MockHttpServletRequest();
        ResponseEntity<ApiResponse<Void>> sort = handler.handleInvalidDataAccessApiUsage(rejected, request);
        assertEquals(HttpStatus.BAD_REQUEST, sort.getStatusCode());
        assertEquals("C001", sort.getBody().code());

        var misuse = new org.springframework.dao.InvalidDataAccessApiUsageException("Executing an update/delete query");
        misuse.setStackTrace(new StackTraceElement[] {
                new StackTraceElement("org.springframework.data.jpa.repository.query.JpaQueryExecution", "doExecute", "JpaQueryExecution.java", 300)});
        ResponseEntity<ApiResponse<Void>> other = handler.handleInvalidDataAccessApiUsage(misuse, request);
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, other.getStatusCode());
        assertEquals("C004", other.getBody().code());
    }

    @Test
    @DisplayName("[2026-09-24 ZAP] @Query 정렬에서 해석하지 못한 속성은 요청의 sort 값일 때만 400 이다 — JPQL 오타는 500 을 유지한다")
    void testUnknownSortPathIsBadRequestOnlyWhenRequested() {
        var unknown = new org.springframework.dao.InvalidDataAccessApiUsageException("wrapped",
                new org.hibernate.query.sqm.UnknownPathException("Could not resolve attribute 'nope' of 'nuri.Note'"));

        var sortedByIt = new org.springframework.mock.web.MockHttpServletRequest();
        sortedByIt.addParameter("sort", "nope,DESC");
        assertEquals(HttpStatus.BAD_REQUEST, handler.handleInvalidDataAccessApiUsage(unknown, sortedByIt).getStatusCode());

        var sortedByOther = new org.springframework.mock.web.MockHttpServletRequest();
        sortedByOther.addParameter("sort", "noteSn,DESC");
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR,
                handler.handleInvalidDataAccessApiUsage(unknown, sortedByOther).getStatusCode());

        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR,
                handler.handleInvalidDataAccessApiUsage(unknown, new org.springframework.mock.web.MockHttpServletRequest())
                        .getStatusCode());

        // 점 경로는 처음 해석하지 못한 조각만 보고된다.
        var dotted = new org.springframework.dao.InvalidDataAccessApiUsageException("wrapped",
                new org.hibernate.query.sqm.UnknownPathException("Could not resolve attribute 'www' of 'nuri.Note'"));
        var sortedByDotted = new org.springframework.mock.web.MockHttpServletRequest();
        sortedByDotted.addParameter("sort", "www.google.com");
        assertEquals(HttpStatus.BAD_REQUEST, handler.handleInvalidDataAccessApiUsage(dotted, sortedByDotted).getStatusCode());
    }

    @Test
    @DisplayName("[2026-09-24 ZAP] 형식이 아닌 sort 값과 이름 없는 쿼리 파라미터는 400 이다")
    void testMalformedSortAndInvalidParameterAreBadRequest() {
        ResponseEntity<ApiResponse<Void>> sort = handler.handleInvalidSortParameter(new InvalidSortParameterException());
        assertEquals(HttpStatus.BAD_REQUEST, sort.getStatusCode());
        assertEquals("C001", sort.getBody().code());

        ResponseEntity<ApiResponse<Void>> parameter = handler.handleException(
                new org.apache.tomcat.util.http.InvalidParameterException("Invalid chunk ... with a value of [=] ignored"));
        assertEquals(HttpStatus.BAD_REQUEST, parameter.getStatusCode());
        assertEquals("C001", parameter.getBody().code());

        // 같은 IllegalStateException 계열이라도 다른 원인은 500 을 유지한다.
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR,
                handler.handleException(new IllegalStateException("unexpected")).getStatusCode());
    }

    @Test
    @DisplayName("요청 바인딩 실패는 400, 경로 변수 이름 불일치는 서버 결함이라 500 이다")
    void requestBindingFailuresAreBadRequestExceptPathVariableMismatch() throws Exception {
        var parameter = new org.springframework.core.MethodParameter(
                GlobalExceptionHandlerTest.class.getDeclaredMethod("bindingTarget", String.class), 0);
        ResponseEntity<ApiResponse<Void>> header = handler.handleRequestBinding(
                new org.springframework.web.bind.MissingRequestHeaderException("X-Request-Id", parameter));
        assertEquals(HttpStatus.BAD_REQUEST, header.getStatusCode());
        assertEquals("C001", header.getBody().code());
        ResponseEntity<ApiResponse<Void>> cookie = handler.handleRequestBinding(
                new org.springframework.web.bind.MissingRequestCookieException("refreshToken", parameter));
        assertEquals(HttpStatus.BAD_REQUEST, cookie.getStatusCode());

        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, handler.handleRequestBinding(
                new org.springframework.web.bind.MissingPathVariableException("relationSn", parameter)).getStatusCode());
        // 값이 왔는데 변환 뒤 비었으면 요청 탓이다.
        assertEquals(HttpStatus.BAD_REQUEST, handler.handleRequestBinding(
                new org.springframework.web.bind.MissingPathVariableException("relationSn", parameter, true)).getStatusCode());
    }

    @SuppressWarnings("unused")
    private static void bindingTarget(String value) {
    }

    @Test
    @DisplayName("받을 수 없는 응답 형식은 본문 없는 406, 비동기 시간 초과는 503 이다")
    void notAcceptableAndAsyncTimeoutAreNotServerErrors() {
        ResponseEntity<ApiResponse<Void>> notAcceptable = handler.handleHttpMediaTypeNotAcceptable(
                new org.springframework.web.HttpMediaTypeNotAcceptableException(
                        List.of(org.springframework.http.MediaType.APPLICATION_JSON)));
        assertEquals(HttpStatus.NOT_ACCEPTABLE, notAcceptable.getStatusCode());
        assertNull(notAcceptable.getBody());

        var response = new org.springframework.mock.web.MockHttpServletResponse();
        ResponseEntity<ApiResponse<Void>> timeout = handler.handleAsyncRequestTimeout(
                new org.springframework.web.context.request.async.AsyncRequestTimeoutException(), response);
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, timeout.getStatusCode());
        assertEquals("5", timeout.getHeaders().getFirst(org.springframework.http.HttpHeaders.RETRY_AFTER));

        // 이미 내려보내기 시작한 응답은 상태를 바꿀 수 없다 — 덧쓰지 않는다.
        response.setCommitted(true);
        assertNull(handler.handleAsyncRequestTimeout(
                new org.springframework.web.context.request.async.AsyncRequestTimeoutException(), response));
    }

    @Test
    @DisplayName("클라이언트가 연결을 끊은 실패는 응답을 쓰지 않고 500 으로 남기지 않는다")
    void clientDisconnectIsNotAServerError() {
        assertNull(handler.handleException(
                new org.springframework.web.context.request.async.AsyncRequestNotUsableException("Response not usable")));
        assertNull(handler.handleException(new org.apache.catalina.connector.ClientAbortException(
                new java.io.IOException("Connection reset by peer"))));
        assertNull(handler.handleException(new IllegalStateException("write failed",
                new org.apache.catalina.connector.ClientAbortException(new java.io.IOException("Broken pipe")))));
        // 응답 쓰기가 아닌 입출력 실패는 서버 오류로 남는다 — 저장소 스트림의 EOF·연결 재설정도 클라이언트 탓이 아니다.
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR,
                handler.handleException(new java.io.IOException("disk full")).getStatusCode());
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR,
                handler.handleException(new java.io.EOFException("storage stream ended early")).getStatusCode());
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR,
                handler.handleException(new java.io.UncheckedIOException(
                        new java.io.IOException("Connection reset by peer"))).getStatusCode());
    }

    @Test
    @DisplayName("보안 체인의 401 본문은 컨트롤러 인증 예외와 같은 코드다")
    void securityChainUnauthenticatedUsesAuthenticationCode() {
        ApiResponse<Void> body = handler.securityChainUnauthenticated(java.util.Locale.KOREAN);
        assertEquals("A001", body.code());
        assertEquals(401, body.status());
        assertFalse(body.success());
    }

    @Test
    @DisplayName("[2026-09-24 ZAP] multipart 는 가장 안쪽 원인으로 가른다 — 형식 오류 400, 크기 초과 413, 서버 IO 실패 500")
    void testMultipartFailuresAreClassifiedByRootCause() {
        String parseFailure = "Failed to parse multipart servlet request";
        var truncated = new org.springframework.web.multipart.MultipartException(parseFailure,
                new org.apache.tomcat.util.http.fileupload.impl.IOFileUploadException("Stream ended unexpectedly",
                        new org.apache.tomcat.util.http.fileupload.MultipartStream.MalformedStreamException(
                                "Stream ended unexpectedly")));
        var noBoundary = new org.springframework.web.multipart.MultipartException(parseFailure,
                new org.apache.tomcat.util.http.fileupload.FileUploadException(
                        "the request was rejected because no multipart boundary was found"));
        var notFormData = new org.springframework.web.multipart.MultipartException(parseFailure,
                new org.apache.tomcat.util.http.fileupload.impl.InvalidContentTypeException("multipart/related"));
        for (var malformed : java.util.List.of(truncated, noBoundary, notFormData)) {
            ResponseEntity<ApiResponse<Void>> response = handler.handleMultipart(malformed);
            assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode(), malformed.getCause().getMessage());
            assertEquals("C001", response.getBody().code());
        }

        // 임시 파일을 쓰지 못한 서버 쪽 실패는 같은 예외 타입이어도 500 이다.
        var diskFull = new org.springframework.web.multipart.MultipartException(parseFailure,
                new org.apache.tomcat.util.http.fileupload.impl.IOFileUploadException("write failed",
                        new java.io.IOException("No space left on device")));
        var wrappedIo = new org.springframework.web.multipart.MultipartException(parseFailure,
                new org.apache.tomcat.util.http.fileupload.FileUploadException("write failed",
                        new java.io.IOException("No space left on device")));
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, handler.handleMultipart(diskFull).getStatusCode());
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, handler.handleMultipart(wrappedIo).getStatusCode());

        ResponseEntity<ApiResponse<Void>> tooLarge = handler.handleMaxUploadSizeExceeded(
                new org.springframework.web.multipart.MaxUploadSizeExceededException(-1));
        assertEquals(HttpStatus.CONTENT_TOO_LARGE, tooLarge.getStatusCode());
        assertEquals(413, tooLarge.getBody().status());
        assertEquals("C001", tooLarge.getBody().code());
    }

    @Test
    @DisplayName("HandlerMethodValidationException 도 FieldErrorItem 목록과 결정적 정렬로 400 을 내려준다")
    void testHandleHandlerMethodValidationExceptionExtractsSortedFieldErrors() {
        HandlerMethodValidationException ex = mock(HandlerMethodValidationException.class);
        java.lang.reflect.Method method = mock(java.lang.reflect.Method.class);
        when(ex.getMethod()).thenReturn(method);
        when(method.getName()).thenReturn("batchSave");

        org.springframework.core.MethodParameter bodyParam = mock(org.springframework.core.MethodParameter.class);
        when(bodyParam.getParameterName()).thenReturn("items");
        org.springframework.validation.FieldError second =
                new org.springframework.validation.FieldError("item", "title", "제목은 필수입니다");
        org.springframework.validation.FieldError first =
                new org.springframework.validation.FieldError("item", "code", "코드는 필수입니다");
        org.springframework.context.MessageSourceResolvable paramErr =
                new org.springframework.context.support.DefaultMessageSourceResolvable(
                        new String[]{"Min"}, null, "1 이상이어야 합니다");

        org.springframework.core.MethodParameter queryParam = mock(org.springframework.core.MethodParameter.class);
        when(queryParam.getParameterName()).thenReturn("limit");

        org.springframework.validation.method.ParameterValidationResult bodyResult =
                mock(org.springframework.validation.method.ParameterValidationResult.class);
        when(bodyResult.getMethodParameter()).thenReturn(bodyParam);
        when(bodyResult.getResolvableErrors()).thenReturn(List.of(second, first));

        org.springframework.validation.method.ParameterValidationResult queryResult =
                mock(org.springframework.validation.method.ParameterValidationResult.class);
        when(queryResult.getMethodParameter()).thenReturn(queryParam);
        when(queryResult.getResolvableErrors()).thenReturn(List.of(paramErr));

        when(ex.getParameterValidationResults()).thenReturn(List.of(bodyResult, queryResult));

        ResponseEntity<ApiResponse<Object>> response = handler.handleHandlerMethodValidationException(ex);

        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertEquals("C001", response.getBody().code());
        assertEquals(List.of(
                        new nuri.foundation.core.response.FieldErrorItem("code", "코드는 필수입니다"),
                        new nuri.foundation.core.response.FieldErrorItem("limit", "1 이상이어야 합니다"),
                        new nuri.foundation.core.response.FieldErrorItem("title", "제목은 필수입니다")),
                response.getBody().errors());
        assertEquals("코드는 필수입니다, 1 이상이어야 합니다, 제목은 필수입니다", response.getBody().message());
    }

    @Test
    @DisplayName("MessageSource 생성자와 폴백·resolveMessage·HandlerMethodValidation 빈 이름/빈 메시지 분기를 처리한다")
    void testMessageSourceAndValidationFallbacks() {
        org.springframework.context.MessageSource ms = mock(org.springframework.context.MessageSource.class);
        when(ms.getMessage(
                org.mockito.ArgumentMatchers.eq(CommonErrorCode.INVALID_INPUT_VALUE.getCode()),
                org.mockito.ArgumentMatchers.isNull(),
                org.mockito.ArgumentMatchers.eq(CommonErrorCode.INVALID_INPUT_VALUE.getMessage()),
                org.mockito.ArgumentMatchers.any()))
                .thenReturn("Localized Input Error");
        when(ms.getMessage(
                org.mockito.ArgumentMatchers.eq(CommonErrorCode.RESOURCE_NOT_FOUND.getCode()),
                org.mockito.ArgumentMatchers.isNull(),
                org.mockito.ArgumentMatchers.eq(CommonErrorCode.RESOURCE_NOT_FOUND.getMessage()),
                org.mockito.ArgumentMatchers.any()))
                .thenReturn("Localized Not Found");
        var localized = new GlobalExceptionHandler(ms);

        // custom rawMessage overrides MessageSource; default message triggers resolve(errorCode)
        assertEquals("Custom Message",
                localized.handleBusinessException(new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "Custom Message"))
                        .getBody().message());
        assertEquals("Localized Input Error",
                localized.handleBusinessException(new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE))
                        .getBody().message());
        assertEquals("Localized Not Found",
                localized.handleNoResourceFound(new org.springframework.web.servlet.resource.NoResourceFoundException(
                        org.springframework.http.HttpMethod.GET, "/missing", "/missing"))
                        .getBody().message());

        // MethodArgumentTypeMismatch -> 400 C005
        var mismatch = new org.springframework.web.method.annotation.MethodArgumentTypeMismatchException(
                "abc", Long.class, "id", null, new NumberFormatException("abc"));
        ResponseEntity<ApiResponse<Void>> mismatchRes = localized.handleMethodArgumentTypeMismatch(mismatch);
        assertEquals(HttpStatus.BAD_REQUEST, mismatchRes.getStatusCode());
        assertEquals("C005", mismatchRes.getBody().code());

        // UnsatisfiedServletRequestParameterException -> name == null fallback
        var unsatisfied = new org.springframework.web.bind.UnsatisfiedServletRequestParameterException(
                new String[] { "mode=edit" }, java.util.Map.of());
        ResponseEntity<ApiResponse<Void>> missingRes = localized.handleMissingRequestInput(unsatisfied);
        assertEquals(HttpStatus.BAD_REQUEST, missingRes.getStatusCode());
        assertEquals("Localized Input Error", missingRes.getBody().message());

        // MissingServletRequestParameterException & MissingServletRequestPartException
        var missingPart = new org.springframework.web.multipart.support.MissingServletRequestPartException("file");
        assertEquals("필수 요청 값 'file'이(가) 없습니다.",
                handler.handleMissingRequestInput(missingPart).getBody().message());

        // HandlerMethodValidationException with blank paramName, null/empty codes, and blank default message
        HandlerMethodValidationException ex = mock(HandlerMethodValidationException.class);
        java.lang.reflect.Method method = mock(java.lang.reflect.Method.class);
        when(ex.getMethod()).thenReturn(method);
        when(method.getName()).thenReturn("blankCase");
        org.springframework.core.MethodParameter blankParam = mock(org.springframework.core.MethodParameter.class);
        when(blankParam.getParameterName()).thenReturn("  ");
        when(blankParam.getParameterIndex()).thenReturn(2);
        var blankMsgErr = new org.springframework.context.support.DefaultMessageSourceResolvable(
                new String[0], null, "   ");
        var nullCodesErr = new org.springframework.context.support.DefaultMessageSourceResolvable(
                null, null, "");
        var pResult = mock(org.springframework.validation.method.ParameterValidationResult.class);
        when(pResult.getMethodParameter()).thenReturn(blankParam);
        when(pResult.getResolvableErrors()).thenReturn(List.of(blankMsgErr, nullCodesErr));
        when(ex.getParameterValidationResults()).thenReturn(List.of(pResult));
        ResponseEntity<ApiResponse<Object>> valRes = localized.handleHandlerMethodValidationException(ex);
        assertEquals(HttpStatus.BAD_REQUEST, valRes.getStatusCode());
        assertEquals("Localized Input Error", valRes.getBody().message());
        assertEquals("parameter2", ((List<nuri.foundation.core.response.FieldErrorItem>) valRes.getBody().errors()).getFirst().field());
    }

    @Test
    @DisplayName("PostgreSQL 57014 취소와 순환 원인 체인·속성 누락 정렬 예외를 안전하게 분류한다")
    void testSqlState57014CyclicCausesAndUnknownSortWithoutAttribute() throws Exception {
        // 57014 -> 503 SERVICE_UNAVAILABLE
        assertDatabaseResponse(handler, new org.springframework.jdbc.UncategorizedSQLException(
                "cancelled", null, new java.sql.SQLException("cancelled", "57014")), 503, "S002", "5");

        // PostgreSQL lock SQLStates -> 409
        for (String lockState : List.of("55P03", "40001", "40P01")) {
            assertDatabaseResponse(handler, new org.springframework.jdbc.UncategorizedSQLException(
                    "lock", null, new java.sql.SQLException("lock", lockState)), 409, "C013", null);
        }

        // Cyclic cause chain terminates cleanly in AuthenticationServiceException and DataIntegrityViolation
        RuntimeException c1 = new IllegalStateException("a");
        RuntimeException c2 = new IllegalStateException("b", c1);
        c1.initCause(c2);
        var authCycle = new org.springframework.security.authentication.AuthenticationServiceException("cycle", c1);
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, handler.handleAuthenticationServiceException(authCycle).getStatusCode());
        var dataCycle = new org.springframework.dao.DataIntegrityViolationException("cycle", c1);
        assertEquals(HttpStatus.CONFLICT, handler.handleDataIntegrityViolation(dataCycle).getStatusCode());

        // unknownSortProperty without `attribute '...'` returns 500
        var weirdSort = new org.springframework.dao.InvalidDataAccessApiUsageException("wrapped",
                new org.hibernate.query.sqm.UnknownPathException("Unexpected path without pattern"));
        var req = new org.springframework.mock.web.MockHttpServletRequest();
        req.addParameter("sort", "name,ASC");
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, handler.handleInvalidDataAccessApiUsage(weirdSort, req).getStatusCode());
    }

    @Test
    @DisplayName("BusinessException SERVER_OVERLOAD(503)와 TOO_MANY_REQUESTS(429)는 Retry-After 헤더를 포함한다")
    void businessExceptionRetryAfterHeaders() {
        ResponseEntity<ApiResponse<Void>> overload = handler.handleBusinessException(
                new BusinessException(CommonErrorCode.SERVER_OVERLOAD, "과부하"));
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, overload.getStatusCode());
        assertEquals("5", overload.getHeaders().getFirst(org.springframework.http.HttpHeaders.RETRY_AFTER));

        ResponseEntity<ApiResponse<Void>> rateLimited = handler.handleBusinessException(
                new BusinessException(CommonErrorCode.TOO_MANY_REQUESTS, "한도 초과"));
        assertEquals(HttpStatus.TOO_MANY_REQUESTS, rateLimited.getStatusCode());
        assertEquals("60", rateLimited.getHeaders().getFirst(org.springframework.http.HttpHeaders.RETRY_AFTER));

        ResponseEntity<ApiResponse<Void>> notFound = handler.handleBusinessException(
                new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        assertEquals(HttpStatus.NOT_FOUND, notFound.getStatusCode());
        assertNull(notFound.getHeaders().getFirst(org.springframework.http.HttpHeaders.RETRY_AFTER));
    }

    @Test
    @DisplayName("raw jakarta.persistence.* 예외도 Spring 번역기와 동일한 상태·코드·Retry-After 계약을 따른다")
    void rawJakartaPersistenceExceptionsFollowContract() throws Exception {
        assertDatabaseResponse(new jakarta.persistence.OptimisticLockException("private-database-detail"),
                409, "C013", null);
        assertDatabaseResponse(new jakarta.persistence.PessimisticLockException("private-database-detail"),
                409, "C013", null);
        assertDatabaseResponse(new jakarta.persistence.LockTimeoutException("private-database-detail"),
                409, "C013", null);
        assertDatabaseResponse(new jakarta.persistence.QueryTimeoutException("private-database-detail"),
                503, "S002", "5");

        assertDatabaseResponse(new jakarta.persistence.PersistenceException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "55P03")), 409, "C013", null);
        assertDatabaseResponse(new jakarta.persistence.PersistenceException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "40001")), 409, "C013", null);
        assertDatabaseResponse(new jakarta.persistence.PersistenceException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "40P01")), 409, "C013", null);
        assertDatabaseResponse(new jakarta.persistence.PersistenceException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "57014")), 503, "S002", "5");
        assertDatabaseResponse(new jakarta.persistence.PersistenceException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "23505")), 409, "C008", null);
        assertDatabaseResponse(new jakarta.persistence.PersistenceException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "23514")), 400, "C001", null);
        assertDatabaseResponse(new jakarta.persistence.PersistenceException("private-database-detail",
                new java.sql.SQLException("private-database-detail", "42601")), 500, "C004", null);
    }

    @Test
    @DisplayName("입력한 값이 드러나는 사유는 응답에만 싣고 로그에는 칸 이름만 남기며, 그 밖의 사유는 로그에 남는다")
    void privateReasonsStayOutOfTheLog() {
        var logger = (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(GlobalExceptionHandler.class);
        var appender = new ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>();
        appender.start();
        logger.addAppender(appender);
        try {
            ResponseEntity<ApiResponse<Void>> response = handler.handleBusinessException(
                    new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "사용 일수는 휴가 기간(3일)을 넘을 수 없습니다.")
                            .withPrivateReason().forField("formValues.days"));

            assertEquals("사용 일수는 휴가 기간(3일)을 넘을 수 없습니다.", response.getBody().message());
            assertEquals(1, appender.list.size());
            String logged = appender.list.get(0).getFormattedMessage();
            assertTrue(logged.contains("formValues.days"));
            assertFalse(logged.contains("3일"));

            handler.handleBusinessException(new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "게시 종료일은 시작일보다 앞설 수 없습니다.")
                    .forField("pstEndYmd"));
            assertTrue(appender.list.get(1).getFormattedMessage().contains("게시 종료일은 시작일보다 앞설 수 없습니다."));
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("MethodArgumentNotValidException 의 전역 오류는 가짜 필드 없이 message 에 정렬 합산하고 errors 는 null 로 둔다")
    void methodArgumentNotValidGlobalErrorsAreIncludedWithoutFakeFields() {
        MethodArgumentNotValidException ex = mock(MethodArgumentNotValidException.class);
        BindingResult bindingResult = mock(BindingResult.class);
        when(ex.getBindingResult()).thenReturn(bindingResult);
        when(bindingResult.getObjectName()).thenReturn("dateRange");
        when(bindingResult.getFieldErrors()).thenReturn(List.of());
        when(bindingResult.getGlobalErrors()).thenReturn(List.of(
                new org.springframework.validation.ObjectError("dateRange", new String[]{"RangeB"}, null, "종료일은 시작일 이후여야 합니다"),
                new org.springframework.validation.ObjectError("dateRange", new String[]{"RangeA"}, null, "기간이 올바르지 않습니다"),
                new org.springframework.validation.ObjectError("dateRange", new String[]{"RangeC"}, null, "   ")));

        ResponseEntity<ApiResponse<Object>> response = handler.handleMethodArgumentNotValidException(ex);

        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertEquals("C001", response.getBody().code());
        assertEquals("기간이 올바르지 않습니다, 종료일은 시작일 이후여야 합니다", response.getBody().message());
        assertNull(response.getBody().errors());

        FieldError fieldError = constraint("title", "NotBlank", "제목을 입력하세요");
        when(bindingResult.getFieldErrors()).thenReturn(List.of(fieldError));
        ResponseEntity<ApiResponse<Object>> mixed = handler.handleMethodArgumentNotValidException(ex);
        assertEquals("제목을 입력하세요, 기간이 올바르지 않습니다, 종료일은 시작일 이후여야 합니다", mixed.getBody().message());
        assertEquals(List.of(new nuri.foundation.core.response.FieldErrorItem("title", "제목을 입력하세요")),
                mixed.getBody().errors());

        when(bindingResult.getFieldErrors()).thenReturn(List.of());
        when(bindingResult.getGlobalErrors()).thenReturn(List.of(
                new org.springframework.validation.ObjectError("dateRange", new String[]{"RangeBlank"}, null, " ")));
        ResponseEntity<ApiResponse<Object>> blankOnly = handler.handleMethodArgumentNotValidException(ex);
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE.getMessage(), blankOnly.getBody().message());
        assertNull(blankOnly.getBody().errors());
    }

    @Test
    @DisplayName("ConstraintViolationException 은 단일 PROPERTY 만 errors 에 싣고 매개변수·중첩·null 집합·반환값 위반을 안전하게 처리한다")
    void handleConstraintViolationExceptionMapsFieldsAndFallbacks() {
        jakarta.validation.Path paramPath = mockPath(
                mockNode(jakarta.validation.ElementKind.METHOD, "send"),
                mockNode(jakarta.validation.ElementKind.PARAMETER, "phone"));
        jakarta.validation.Path propPath = mockPath(
                mockNode(jakarta.validation.ElementKind.BEAN, null),
                mockNode(jakarta.validation.ElementKind.PROPERTY, "message"));
        jakarta.validation.Path nestedPropPath = mockPath(
                mockNode(jakarta.validation.ElementKind.PROPERTY, "items"),
                mockNode(jakarta.validation.ElementKind.PROPERTY, "name"));
        jakarta.validation.Path beanOnlyPath = mockPath(
                mockNode(jakarta.validation.ElementKind.BEAN, "request"));
        jakarta.validation.Path returnPath = mockPath(
                mockNode(jakarta.validation.ElementKind.METHOD, "find"),
                mockNode(jakarta.validation.ElementKind.RETURN_VALUE, "<return value>"));

        jakarta.validation.ConstraintViolation<?> v1 = mockViolation(paramPath, jakarta.validation.constraints.NotBlank.class, "번호를 입력하세요");
        jakarta.validation.ConstraintViolation<?> v2 = mockViolation(propPath, jakarta.validation.constraints.Size.class, "내용은 100자 이하입니다");
        org.mockito.Mockito.doReturn(String.class).when(v2).getRootBeanClass();
        jakarta.validation.ConstraintViolation<?> v3 = mockViolation(nestedPropPath, jakarta.validation.constraints.NotBlank.class, "항목 이름을 입력하세요");
        jakarta.validation.ConstraintViolation<?> v4 = mockViolation(beanOnlyPath, null, "요청 규칙 위반");
        jakarta.validation.ConstraintViolation<?> v5 = mockViolation(null, null, " ");

        ResponseEntity<ApiResponse<Object>> response = handler.handleConstraintViolationException(
                new jakarta.validation.ConstraintViolationException(Set.of(v1, v2, v3, v4, v5)));

        assertEquals(HttpStatus.BAD_REQUEST, response.getStatusCode());
        assertFalse(response.getBody().success());
        assertEquals("C001", response.getBody().code());
        assertEquals("내용은 100자 이하입니다, 번호를 입력하세요, 항목 이름을 입력하세요, 요청 규칙 위반", response.getBody().message());
        assertEquals(List.of(new nuri.foundation.core.response.FieldErrorItem("message", "내용은 100자 이하입니다")),
                response.getBody().errors());

        ResponseEntity<ApiResponse<Object>> paramOnly = handler.handleConstraintViolationException(
                new jakarta.validation.ConstraintViolationException(Set.of(v1)));
        assertEquals(HttpStatus.BAD_REQUEST, paramOnly.getStatusCode());
        assertEquals("번호를 입력하세요", paramOnly.getBody().message());
        assertNull(paramOnly.getBody().errors());

        ResponseEntity<ApiResponse<Object>> nestedOnly = handler.handleConstraintViolationException(
                new jakarta.validation.ConstraintViolationException(Set.of(v3)));
        assertEquals(HttpStatus.BAD_REQUEST, nestedOnly.getStatusCode());
        assertEquals("항목 이름을 입력하세요", nestedOnly.getBody().message());
        assertNull(nestedOnly.getBody().errors());

        ResponseEntity<ApiResponse<Object>> returnViolation = handler.handleConstraintViolationException(
                new jakarta.validation.ConstraintViolationException(Set.of(
                        mockViolation(returnPath, jakarta.validation.constraints.NotNull.class, "internal-return-detail"))));
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, returnViolation.getStatusCode());
        assertEquals("C004", returnViolation.getBody().code());
        assertEquals(CommonErrorCode.INTERNAL_SERVER_ERROR.getMessage(), returnViolation.getBody().message());
        assertFalse(returnViolation.getBody().message().contains("internal-return-detail"));

        jakarta.validation.ConstraintViolation<?> entityViolation = mockViolation(
                propPath, jakarta.validation.constraints.Pattern.class, "internal-entity-detail");
        org.mockito.Mockito.doReturn(SampleEntity.class).when(entityViolation).getRootBeanClass();
        ResponseEntity<ApiResponse<Object>> entityFailure = handler.handleConstraintViolationException(
                new jakarta.validation.ConstraintViolationException(Set.of(entityViolation)));
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, entityFailure.getStatusCode());
        assertEquals("C004", entityFailure.getBody().code());
        assertEquals(CommonErrorCode.INTERNAL_SERVER_ERROR.getMessage(), entityFailure.getBody().message());
        assertFalse(entityFailure.getBody().message().contains("internal-entity-detail"));

        ResponseEntity<ApiResponse<Object>> nullSet = handler.handleConstraintViolationException(
                new jakarta.validation.ConstraintViolationException("msg", null));
        assertEquals(HttpStatus.BAD_REQUEST, nullSet.getStatusCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE.getMessage(), nullSet.getBody().message());
        assertNull(nullSet.getBody().errors());

        ResponseEntity<ApiResponse<Object>> empty = handler.handleConstraintViolationException(
                new jakarta.validation.ConstraintViolationException(Set.of()));
        assertEquals(HttpStatus.BAD_REQUEST, empty.getStatusCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE.getMessage(), empty.getBody().message());
        assertNull(empty.getBody().errors());

        ResponseEntity<ApiResponse<Object>> noFieldBlank = handler.handleConstraintViolationException(
                new jakarta.validation.ConstraintViolationException(Set.of(mockViolation(beanOnlyPath, null, "   "))));
        assertEquals(HttpStatus.BAD_REQUEST, noFieldBlank.getStatusCode());
        assertEquals(CommonErrorCode.INVALID_INPUT_VALUE.getMessage(), noFieldBlank.getBody().message());
        assertNull(noFieldBlank.getBody().errors());
    }

    @jakarta.persistence.Entity
    private static class SampleEntity {
    }

    private static jakarta.validation.Path.Node mockNode(jakarta.validation.ElementKind kind, String name) {
        jakarta.validation.Path.Node node = mock(jakarta.validation.Path.Node.class);
        when(node.getKind()).thenReturn(kind);
        when(node.getName()).thenReturn(name);
        return node;
    }

    private static jakarta.validation.Path mockPath(jakarta.validation.Path.Node... nodes) {
        jakarta.validation.Path path = mock(jakarta.validation.Path.class);
        when(path.iterator()).thenAnswer(ignored -> List.of(nodes).iterator());
        return path;
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private static jakarta.validation.ConstraintViolation<?> mockViolation(
            jakarta.validation.Path path,
            Class<? extends java.lang.annotation.Annotation> annotationType,
            String message) {
        jakarta.validation.ConstraintViolation violation = mock(jakarta.validation.ConstraintViolation.class);
        when(violation.getPropertyPath()).thenReturn(path);
        when(violation.getMessage()).thenReturn(message);
        if (annotationType != null) {
            jakarta.validation.metadata.ConstraintDescriptor descriptor = mock(jakarta.validation.metadata.ConstraintDescriptor.class);
            java.lang.annotation.Annotation annotation = mock(annotationType);
            when(annotation.annotationType()).thenReturn((Class) annotationType);
            when(descriptor.getAnnotation()).thenReturn(annotation);
            when(violation.getConstraintDescriptor()).thenReturn(descriptor);
        }
        return violation;
    }
}
