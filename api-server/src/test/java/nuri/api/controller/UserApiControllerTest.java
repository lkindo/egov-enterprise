package nuri.api.controller;

import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import nuri.foundation.security.service.CustomUserDetails;
import nuri.business.service.user.UserService;
import nuri.business.service.user.dto.*;
import nuri.business.test.BaseControllerTest;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.core.MethodParameter;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.http.MediaType;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.stream.IntStream;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@DisplayName("UserApiController 테스트")
public class UserApiControllerTest extends BaseControllerTest {
    
    private UserService userService;
    private final ObjectMapper objectMapper = JsonMapper.builder().configureForJackson2().build();
    
    // LoginUser 어노테이션 리졸버 모킹을 위해 CustomUserDetails 생성
    private final CustomUserDetails mockUserDetails = nuri.business.support.AuthorizationTestPrincipal.principal("testuser", "testuser", "USER");

    @Override
    protected Object getController() {
        userService = mock(UserService.class);
        return new UserApiController(userService);
    }
    
    @Override
    protected org.springframework.web.method.support.HandlerMethodArgumentResolver[] getCustomArgumentResolvers() {
        return new org.springframework.web.method.support.HandlerMethodArgumentResolver[] {
            new HandlerMethodArgumentResolver() {
                @Override
                public boolean supportsParameter(MethodParameter parameter) {
                    return parameter.getParameterType().isAssignableFrom(CustomUserDetails.class);
                }
                @Override
                public Object resolveArgument(MethodParameter parameter, ModelAndViewContainer mavContainer,
                                              NativeWebRequest webRequest, WebDataBinderFactory binderFactory) {
                    return mockUserDetails;
                }
            }
        };
    }

    /**
     * 요청 본문 JSON 생성 헬퍼. UserDto 의 비밀번호 계열 필드는 응답 노출 차단(@JsonProperty WRITE_ONLY)으로
     * 직렬화 시 제거되므로, 요청(write) 검증 테스트에서는 명시적으로 다시 실어준다.
     */
    private String toUserRequestJson(UserDto dto) throws Exception {
        tools.jackson.databind.node.ObjectNode node = objectMapper.valueToTree(dto);
        if (dto.pswd() != null) node.put("pswd", dto.pswd());
        if (dto.pswdHint() != null) node.put("pswdHint", dto.pswdHint());
        if (dto.pswdCrans() != null) node.put("pswdCrans", dto.pswdCrans());
        return objectMapper.writeValueAsString(node);
    }

    @Test
    @DisplayName("내 프로필 조회 성공")
    void getMe() throws Exception {
        UserDto mockDto = UserDto.builder()
                .userId("testuser")
                .userNm("테스트")
                .pswd("ValidPass123!")
                .build();
        when(userService.getUserById("testuser")).thenReturn(mockDto);

        mockMvc.perform(get("/api/v1/users/me"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.esntlId").doesNotExist())
                .andExpect(jsonPath("$.data.emlAddr").doesNotExist());
    }

    @Test
    @DisplayName("내 프로필 수정 성공")
    void updateMe() throws Exception {
        doNothing().when(userService).updateUser(eq("testuser"), any(UserDto.class));

        mockMvc.perform(put("/api/v1/users/me")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userNm\":\"홍길동\",\"version\":0}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));
    }

    @Test
    @DisplayName("내 프로필 수정으로 관리자 소유 조직 필드를 변경할 수 없다")
    void updateMe_doesNotAcceptAdministratorOwnedOrganizationFields() throws Exception {
        mockMvc.perform(put("/api/v1/users/me")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {
                          "userNm": "홍길동",
                          "version": 0,
                          "groupId": "FORGED_GROUP",
                          "ognzId": "FORGED_ORG",
                          "pstinstCd": "FORGED_INST"
                        }
                        """))
                .andExpect(status().isOk());

        ArgumentCaptor<UserDto> profile = ArgumentCaptor.forClass(UserDto.class);
        verify(userService).updateUser(eq("testuser"), profile.capture());
        assertNull(profile.getValue().groupId());
        assertNull(profile.getValue().ognzId());
        assertNull(profile.getValue().pstinstCd());
    }

    @Test
    @DisplayName("비밀번호 변경 성공")
    void changePassword() throws Exception {
        PasswordChangeRequest request = new PasswordChangeRequest("oldPassword123!", "newPassword123!");
        
        doNothing().when(userService).changePassword("testuser", "oldPassword123!", "newPassword123!");

        mockMvc.perform(put("/api/v1/users/me/password")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));
    }

    @Test
    @DisplayName("현재 비밀번호 오답은 401 이 아니라 400 U003 이다 — 401 이면 화면 공통 재발급 재시도가 같은 오답을 한 번 더 보내 실패가 두 번 세어진다")
    void changePassword_currentPasswordMismatch_isBadRequestNotUnauthorized() throws Exception {
        PasswordChangeRequest request = new PasswordChangeRequest("wrongPassword1!", "newPassword123!");
        doThrow(new nuri.business.domain.user.exception.CurrentPasswordMismatchException())
                .when(userService).changePassword("testuser", "wrongPassword1!", "newPassword123!");

        mockMvc.perform(put("/api/v1/users/me/password")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.code").value("U003"));
    }

    @Test
    @DisplayName("회원가입 성공")
    void signup() throws Exception {
        UserSignupRequest request = UserSignupRequest.builder()
                .userId("newUser")
                .pswd("ValidPass123!")
                .userNm("Name")
                .pswdHint("hint")
                .pswdCrans("ValidPass123!")
                .build();

        UserResponse response = UserResponse.builder().userId("newUser").build();
        when(userService.signup(any(UserSignupRequest.class))).thenReturn(response);

        mockMvc.perform(post("/api/v1/users/signup")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
                .andExpect(status().isCreated());
    }

    @Test
    @DisplayName("회원가입: 비밀번호 힌트·정답이 컬럼(300자)을 넘으면 저장 전에 400 으로 거부한다")
    void signupRejectsHintLongerThanColumn() throws Exception {
        // 공개 API 다. 종전에는 제한이 없어 301자 힌트가 DB 오류(500)로 끝났다.
        for (String field : List.of("pswdHint", "pswdCrans")) {
            UserSignupRequest request = UserSignupRequest.builder()
                    .userId("newUser")
                    .pswd("ValidPass123!")
                    .userNm("Name")
                    .pswdHint("pswdHint".equals(field) ? "가".repeat(301) : "hint")
                    .pswdCrans("pswdCrans".equals(field) ? "가".repeat(301) : "answer")
                    .build();

            mockMvc.perform(post("/api/v1/users/signup")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(objectMapper.writeValueAsString(request)))
                    .andExpect(status().isBadRequest());
        }
        verify(userService, never()).signup(any(UserSignupRequest.class));
    }

    @Test
    @DisplayName("아이디 중복 확인 성공")
    void checkIdDplct() throws Exception {
        when(userService.checkIdDplct("testuser")).thenReturn(false);
        when(userService.checkIdDplct("takenuser")).thenReturn(true);

        mockMvc.perform(get("/api/v1/users/check-id").param("userId", "testuser"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").value(false));
        // 이미 쓰는 ID 는 true — 컨트롤러가 늘 false 를 돌려도 위 단언만으로는 통과한다(옛 nuri/web 사례).
        mockMvc.perform(get("/api/v1/users/check-id").param("userId", "takenuser"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").value(true));
    }

    @Test
    @DisplayName("관리자: 사용자 목록 조회 성공")
    void getUsers() throws Exception {
        UserDto mockDto = UserDto.builder()
                .userId("targetUser")
                .userNm("홍길동")
                .build();
        Page<UserDto> page = new PageImpl<>(List.of(mockDto));
        when(userService.getPagedUserList(any(), any(), any(Pageable.class))).thenReturn(page);

        mockMvc.perform(get("/api/v1/admin/system/users"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.list[0].userId").value("targetUser"))
                .andExpect(jsonPath("$.data.list[0].esntlId").doesNotExist())
                .andExpect(jsonPath("$.data.list[0].emlAddr").doesNotExist());
    }

    @Test
    @DisplayName("관리자: 사용자 목록 조건(상태·부서·잠금)을 서비스로 넘기고, 어휘 밖 값은 400 이다")
    void getUsersPassesListFilters() throws Exception {
        when(userService.getPagedUserList(any(), any(), any(Pageable.class))).thenReturn(new PageImpl<>(List.of()));

        mockMvc.perform(get("/api/v1/admin/system/users")
                        .param("userSttsCd", "A").param("ognzId", "ORG_B").param("lckYn", "Y"))
                .andExpect(status().isOk());
        verify(userService).getPagedUserList(any(),
                eq(new nuri.business.domain.user.repository.UserListFilter("A", "ORG_B", "Y")), any(Pageable.class));

        mockMvc.perform(get("/api/v1/admin/system/users").param("userSttsCd", "Z"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/admin/system/users").param("lckYn", "maybe"))
                .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("[DIP B5 F5] 관리자: 부서 소속 수신자는 부서 ID 를 서비스로 넘기고 최소 필드와 절단 여부만 싣는다")
    void getDepartmentRecipients() throws Exception {
        when(userService.getDepartmentRecipients("ORG_A")).thenReturn(new nuri.business.service.user.dto.DepartmentRecipientsDto(
                List.of(new nuri.business.service.user.dto.UserSearchDto("E1", "홍길동", "기획팀", false)), true));

        mockMvc.perform(get("/api/v1/admin/system/users/by-department/ORG_A"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.members[0].esntlId").value("E1"))
                .andExpect(jsonPath("$.data.members[0].userNm").value("홍길동"))
                .andExpect(jsonPath("$.data.members[0].emlAddr").doesNotExist())
                .andExpect(jsonPath("$.data.truncated").value(true));
        verify(userService).getDepartmentRecipients("ORG_A");
    }

    @Test
    @DisplayName("관리자: 특정 사용자 조회 성공")
    void getUser() throws Exception {
        // 서비스는 경로 값으로 esntlId 도 찾으므로 응답의 userId 는 경로 값이 아니라 서비스가 돌려준 값이어야 한다.
        UserDto mockDto = UserDto.builder()
                .userId("resolvedUser")
                .userNm("홍길동")
                .pswd("ValidPass123!")
                .build();
        when(userService.getUserById("targetUser")).thenReturn(mockDto);

        mockMvc.perform(get("/api/v1/admin/system/users/targetUser"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.userId").value("resolvedUser"))
                .andExpect(jsonPath("$.data.esntlId").doesNotExist())
                .andExpect(jsonPath("$.data.emlAddr").doesNotExist());
    }

    @Test
    @DisplayName("관리자: 사용자 등록 성공")
    void insertUser() throws Exception {
        UserDto dto = UserDto.builder()
                .userId("newUser")
                .userNm("홍길동")
                .pswd("ValidPass123!")
                .build();
        
        when(userService.registerUser(any(UserDto.class))).thenReturn("newUser");

        mockMvc.perform(post("/api/v1/admin/system/users")
                .contentType(MediaType.APPLICATION_JSON)
                .content(toUserRequestJson(dto)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data").value("newUser"));
    }

    @Test
    @DisplayName("관리자: 사용자 정보 수정 성공")
    void updateUser() throws Exception {
        doNothing().when(userService).updateUser(eq("targetUser"), any(UserDto.class));

        mockMvc.perform(put("/api/v1/admin/system/users/targetUser")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userNm\":\"홍길동\",\"version\":0}"))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("[V2_156] 프로필 수정은 읽은 편집 버전이 필수다 — 없으면 400 이고 서비스에 닿지 않는다(관리자·본인)")
    void profileUpdatesRequireTheEditVersion() throws Exception {
        mockMvc.perform(put("/api/v1/admin/system/users/targetUser")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userNm\":\"홍길동\"}"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(put("/api/v1/users/me")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userNm\":\"홍길동\"}"))
                .andExpect(status().isBadRequest());
        verify(userService, org.mockito.Mockito.never()).updateUser(anyString(), any(UserDto.class));
    }

    @Test
    @DisplayName("[2026-10-18] 목록이 가린 휴대전화('010****5678')를 그대로 되돌려 보내면 저장하지 않고 400 이다")
    void updateUser_rejectsMaskedMobileNumber() throws Exception {
        mockMvc.perform(put("/api/v1/admin/system/users/targetUser")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userNm\":\"홍길동\",\"version\":0,\"mblTelno\":\"010****5678\"}"))
                .andExpect(status().isBadRequest())
                // 버전은 실었으므로 이 400 은 가린 휴대전화 때문이어야 한다(버전 누락 400 에 가려지지 않게, Codex 검토).
                .andExpect(jsonPath("$.errors[*].field").value(org.hamcrest.Matchers.contains("mblTelno")));
        mockMvc.perform(put("/api/v1/admin/system/users/targetUser")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userNm\":\"홍길동\",\"version\":0,\"emlAddr\":\"ho***@example.com\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors[*].field").value(org.hamcrest.Matchers.contains("emlAddr")));

        verify(userService, org.mockito.Mockito.never()).updateUser(anyString(), any(UserDto.class));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // [2026-08-11 회귀 방어] 비밀번호 제약의 그룹 한정 (UserValidationGroups.OnCreate)
    //
    // 종전에는 UserDto.pswd 의 @NotBlank 가 기본 그룹이라 **수정 요청에도 적용**됐다.
    // 수정 폼은 비밀번호를 보내지 않는 것이 옳은 설계이므로(변경은 전용 경로 책임),
    // 관리자 사용자 수정은 화면에서 **항상 400** 이었다.
    //
    // ⚠ 위 updateUser() 테스트가 이것을 잡지 못한 이유: `pswd("ValidPass123!")` 를 실어
    //   검증기를 만족시켰다 — 화면이 실제로 보내는 것과 무관한 페이로드였다.
    //   아래 두 테스트는 **화면이 실제로 보내는 형태(pswd: "")** 를 그대로 쓴다.
    //
    // 양방향으로 고정한다 — 완화(수정 통과)만 확인하면 등록의 비밀번호 검증이 통째로
    // 꺼져도 그린이 된다(그것이 이 변경의 유일한 위험이다).
    // ─────────────────────────────────────────────────────────────────────────

    /** 관리자 수정 화면이 실제로 보내는 페이로드. userId·pswd 를 포함하되 pswd 는 빈 문자열이다. */
    private static final String UPDATE_PAYLOAD_AS_SENT_BY_UI = """
            {"userId":"targetUser","userNm":"홍길동","emlAddr":"target@egov.kr","mblTelno":"01012345678","ognzId":"","pswd":"","version":0}
            """;

    @Test
    @DisplayName("관리자: 비밀번호 없이도 사용자 정보를 수정할 수 있다 (그룹 한정 회귀 방어)")
    void updateUser_withoutPassword_succeeds() throws Exception {
        doNothing().when(userService).updateUser(eq("targetUser"), any(UserDto.class));

        mockMvc.perform(put("/api/v1/admin/system/users/targetUser")
                .contentType(MediaType.APPLICATION_JSON)
                .content(UPDATE_PAYLOAD_AS_SENT_BY_UI))
                .andExpect(status().isOk());

        // 서비스까지 실제로 도달해야 한다 — 400 이던 시절에는 여기에 닿지 못했다.
        verify(userService).updateUser(eq("targetUser"), any(UserDto.class));
    }

    @Test
    @DisplayName("내 프로필: 비밀번호 없이도 수정할 수 있다 (같은 결함이 /users/me 에도 있었다)")
    void updateMe_withoutPassword_succeeds() throws Exception {
        doNothing().when(userService).updateUser(eq("testuser"), any(UserDto.class));

        mockMvc.perform(put("/api/v1/users/me")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"userId":"testuser","userNm":"테스트","emlAddr":"me@egov.kr","pswd":"","version":0}
                        """))
                .andExpect(status().isOk());

        verify(userService).updateUser(eq("testuser"), any(UserDto.class));
    }

    @Test
    @DisplayName("내 프로필 수정은 경로 소유 ID와 비밀번호 없이 최소 프로필만 받는다")
    void updateMe_minimalProfileRequest_succeeds() throws Exception {
        doNothing().when(userService).updateUser(eq("testuser"), any(UserDto.class));

        mockMvc.perform(put("/api/v1/users/me")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"userNm":"테스트","emlAddr":"me@egov.kr","version":2}
                        """))
                .andExpect(status().isOk());

        verify(userService).updateUser(eq("testuser"), argThat(dto ->
                "테스트".equals(dto.userNm())
                        && "me@egov.kr".equals(dto.emlAddr())
                        && dto.userId() == null
                        && dto.pswd() == null
                        && Integer.valueOf(2).equals(dto.version())));
    }

    @Test
    @DisplayName("등록은 여전히 비밀번호를 요구한다 (그룹 한정이 등록까지 풀지 않았는지)")
    void insertUser_withoutPassword_isStillRejected() throws Exception {
        mockMvc.perform(post("/api/v1/admin/system/users")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"userId":"newuser1","userNm":"신규","emlAddr":"new@egov.kr","pswd":""}
                        """))
                .andExpect(status().isBadRequest());

        verify(userService, never()).registerUser(any(UserDto.class));
    }

    @Test
    @DisplayName("등록은 여전히 비밀번호 형식을 검사한다 (@Pattern 이 그룹과 함께 살아 있는지)")
    void insertUser_withWeakPassword_isStillRejected() throws Exception {
        mockMvc.perform(post("/api/v1/admin/system/users")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"userId":"newuser2","userNm":"신규","emlAddr":"new2@egov.kr","pswd":"weakpass"}
                        """))
                .andExpect(status().isBadRequest());

        verify(userService, never()).registerUser(any(UserDto.class));
    }

    @Test
    @DisplayName("등록에서 기본 그룹 제약(@Size)도 여전히 살아 있다 (Default 누락 회귀 방어)")
    void insertUser_withOversizedField_isStillRejected() throws Exception {
        // userId 는 @Size(min=4, max=20). `@Validated(OnCreate.class)` 를 Default 없이 쓰면
        // 이 제약이 통째로 꺼진다 — 그 실수를 정면으로 잡는다.
        mockMvc.perform(post("/api/v1/admin/system/users")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"userId":"u","userNm":"신규","emlAddr":"new3@egov.kr","pswd":"ValidPass123!"}
                        """))
                .andExpect(status().isBadRequest());

        verify(userService, never()).registerUser(any(UserDto.class));
    }

    @Test
    @DisplayName("관리자: 사용자 삭제 성공")
    void deleteUser() throws Exception {
        doNothing().when(userService).deleteUser("targetUser");

        mockMvc.perform(delete("/api/v1/admin/system/users/targetUser"))
                .andExpect(status().isOk());

        verify(userService).deleteUser("targetUser");
    }

    @Test
    @DisplayName("관리자: 사용자 다중 삭제 성공")
    void deleteUsers() throws Exception {
        doNothing().when(userService).deleteUserList(any());

        mockMvc.perform(delete("/api/v1/admin/system/users")
                .contentType(MediaType.APPLICATION_JSON)
                .content("[\"user1\", \"user2\"]"))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("관리자: 사용자 다중 삭제는 최대 100개 ID를 허용한다")
    void deleteUsers_acceptsMaximumBatchSize() throws Exception {
        List<String> userIds = IntStream.range(0, 100).mapToObj(i -> "user" + i).toList();

        mockMvc.perform(delete("/api/v1/admin/system/users")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(userIds)))
                .andExpect(status().isOk());

        verify(userService).deleteUserList(userIds);
    }

    @Test
    @DisplayName("관리자: 사용자 다중 삭제 101개 ID는 서비스 호출 전에 거부한다")
    void deleteUsers_rejectsOversizedBatchBeforeServiceCall() throws Exception {
        List<String> userIds = IntStream.range(0, 101).mapToObj(i -> "user" + i).toList();

        mockMvc.perform(delete("/api/v1/admin/system/users")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(userIds)))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(userService);
    }

    @Test
    @DisplayName("관리자: 빈 사용자 다중 삭제 요청은 기존 성공 계약을 유지한다")
    void deleteUsers_acceptsEmptyBatch() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/system/users")
                .contentType(MediaType.APPLICATION_JSON)
                .content("[]"))
                .andExpect(status().isOk());

        verify(userService).deleteUserList(List.of());
    }

    @Test
    @DisplayName("관리자: 비밀번호 강제 변경 성공")
    void updatePasswordByAdmin() throws Exception {
        AdminPasswordChangeRequest req = new AdminPasswordChangeRequest("newPassword123!");
        doNothing().when(userService).updatePasswordByAdmin("targetUser", "newPassword123!");

        mockMvc.perform(patch("/api/v1/admin/system/users/targetUser/password")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("관리자: 상태 일괄 변경 성공")
    void updateUsersStatus() throws Exception {
        BulkStatusRequest req = new BulkStatusRequest();
        req.setUserIds(List.of("user1"));
        req.setStatus("P");
        doNothing().when(userService).updateUsersStatus(any(), eq("P"));

        mockMvc.perform(patch("/api/v1/admin/system/users/status")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("관리자: 상태 일괄 변경은 화면 어휘(P·A·D) 밖 코드를 400 으로 거부한다")
    void updateUsersStatusRejectsUnknownCode() throws Exception {
        // 로그인은 P 만 통과시키므로 어휘 밖 코드도 계정을 막지만, 화면은 그 코드를 배지로 그리지 못한다.
        for (String status : List.of("X", "p", "PA", "")) {
            BulkStatusRequest req = new BulkStatusRequest();
            req.setUserIds(List.of("user1"));
            req.setStatus(status);

            mockMvc.perform(patch("/api/v1/admin/system/users/status")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(objectMapper.writeValueAsString(req)))
                    .andExpect(status().isBadRequest());
        }
        verify(userService, never()).updateUsersStatus(any(), any());
    }

    @Test
    @DisplayName("관리자: 부서 일괄 이동 성공")
    void moveUsersToDept() throws Exception {
        BulkDeptMoveRequest req = new BulkDeptMoveRequest();
        req.setUserIds(List.of("user1"));
        req.setOgnzId("ORG1");
        doNothing().when(userService).moveUsersToDept(any(), eq("ORG1"));

        mockMvc.perform(patch("/api/v1/admin/system/users/dept")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("관리자: 권한 일괄 변경 성공")
    void updateUsersRole() throws Exception {
        BulkRoleRequest req = new BulkRoleRequest();
        req.setUserIds(List.of("user1"));
        req.setRole(nuri.business.domain.user.entity.Role.ADMIN);
        doNothing().when(userService).updateUsersRole(any(), eq(nuri.business.domain.user.entity.Role.ADMIN));

        mockMvc.perform(patch("/api/v1/admin/system/users/role")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("관리자: 사용자 상태·부서·권한 일괄 변경은 101개 이상 ID를 서비스 호출 전에 400으로 거부한다")
    void bulkUserMutationsRejectOversizedBatchBeforeServiceCall() throws Exception {
        List<String> oversizedIds = IntStream.range(0, 101).mapToObj(i -> "user" + i).toList();

        BulkStatusRequest statusReq = new BulkStatusRequest();
        statusReq.setUserIds(oversizedIds);
        statusReq.setStatus("P");
        mockMvc.perform(patch("/api/v1/admin/system/users/status")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(statusReq)))
                .andExpect(status().isBadRequest());

        BulkDeptMoveRequest deptReq = new BulkDeptMoveRequest();
        deptReq.setUserIds(oversizedIds);
        deptReq.setOgnzId("ORG1");
        mockMvc.perform(patch("/api/v1/admin/system/users/dept")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(deptReq)))
                .andExpect(status().isBadRequest());

        BulkRoleRequest roleReq = new BulkRoleRequest();
        roleReq.setUserIds(oversizedIds);
        roleReq.setRole(nuri.business.domain.user.entity.Role.ADMIN);
        mockMvc.perform(patch("/api/v1/admin/system/users/role")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(roleReq)))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(userService);
    }
}
