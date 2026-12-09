package nuri.api.controller.business.main;

import nuri.business.service.board.BoardService;
import nuri.business.service.board.BoardDashboardProvider;
import org.springframework.context.annotation.Import;
import nuri.foundation.security.jwt.JwtTokenProvider;
import nuri.business.support.ControllerTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.data.domain.PageImpl;
import nuri.business.security.annotation.WithMockCustomUser;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.util.Collections;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(DashboardApiController.class)
// 대시보드 위젯은 DashboardItemProvider 포트로만 수집(§2.B) → 슬라이스 테스트에 실 provider 로드(mock 서비스 주입).
// board(할 일/공지)도 BoardDashboardProvider 로 역전됐으므로 함께 import 해야 taskList/notiList 가 채워진다.
// BoardIdProperties 는 provider 가 소비하는 게시판 ID 설정 — 슬라이스에 nuri.boards.* 미설정이므로
// 기본값(=종전 리터럴)이 쓰이고, 아래 BBSMSTR_* 리터럴 stub 매칭이 그 불변을 그대로 검증한다.
// [2026-10-20] 결재 대기 수 공급자는 걷었다 — 읽는 화면이 없었고, 업무 홈의 결재 대기 카드는 결재 API 로 센다.
@Import({BoardDashboardProvider.class, nuri.business.core.config.BoardIdProperties.class})
class DashboardApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private BoardService boardService;

    @MockitoBean
    private JwtTokenProvider jwtTokenProvider;

    @Test
    @DisplayName("대시보드 조회 - 인증 실패 (401은 Security 필터 레벨에서 처리됨을 가정하거나 standalone이 아닐 때의 동작 확인)")
    void getDashboardData_unauthorized() throws Exception {
        // WithMockUser가 없는 상태에서 호출 시 Security 상주 시 401 혹은 403 리턴 기대
        mockMvc.perform(get("/api/v1/dashboard"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    @WithMockCustomUser(username = "testUser", esntlId = "testUser")
    @DisplayName("대시보드 조회 - 성공 (전체 데이터)")
    void getDashboardData_success() throws Exception {
        // given
        when(boardService.getBoardPosts(anyString(), any())).thenReturn(new PageImpl<>(Collections.emptyList()));

        // when & then
        mockMvc.perform(get("/api/v1/dashboard"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.taskList").isArray())
                .andExpect(jsonPath("$.data.taskListTotal").value(0))
                .andExpect(jsonPath("$.data.notiListTotal").value(0))
                // [2026-10-20] 결재 대기 수는 읽는 화면이 없어 계약에서 걷었다 — 결재 화면이 자기 API 로 센다.
                .andExpect(jsonPath("$.data.pendingApprovalCount").doesNotExist());
    }

    @Test
    @WithMockCustomUser(username = "testUser", esntlId = "testUser")
    @DisplayName("대시보드 조회 - 일부 서비스 예외 발생 시 회복성 검증")
    void getDashboardData_partialFailures() throws Exception {
        // given
        // When task board service fails
        when(boardService.getBoardPosts(eq("BBSMSTR_CCCCCCCCCCCC"), any())).thenThrow(new RuntimeException("Task DB Down"));
        // When notice board service works
        when(boardService.getBoardPosts(eq("BBSMSTR_AAAAAAAAAAAA"), any())).thenReturn(new PageImpl<>(Collections.emptyList()));

        // when & then
        mockMvc.perform(get("/api/v1/dashboard"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.taskList").isEmpty())
                // [2026-09-26 DIP V1] 목록 조회 실패는 "글 없음(0)" 이 아니다 — 전체 글 수는 null 로 싣는다.
                .andExpect(jsonPath("$.data.taskListTotal").value(nullValue()))
                .andExpect(jsonPath("$.data.notiListTotal").value(0))
                // [2026-10-26 ADR-0043, SET-07] 조회 실패는 '운영하지 않음' 이 아니다.
                .andExpect(jsonPath("$.data.taskListUnavailable").value(false))
                .andExpect(jsonPath("$.data.notiListUnavailable").value(false));

        verify(boardService, times(2)).getBoardPosts(anyString(), any());
    }

    @Test
    @WithMockCustomUser(username = "testUser", esntlId = "testUser")
    @DisplayName("🚨 최근 글 카드는 목록 길이(5 이하)가 아니라 게시판 전체 글 수를 싣는다 (DIP V1)")
    void getDashboardData_totalsAreBoardTotalsNotListLength() throws Exception {
        when(boardService.getBoardPosts(anyString(), any())).thenReturn(new PageImpl<>(
                Collections.emptyList(), org.springframework.data.domain.PageRequest.of(0, 5), 37));

        mockMvc.perform(get("/api/v1/dashboard"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.taskListTotal").value(37))
                .andExpect(jsonPath("$.data.notiListTotal").value(37));
    }

    @Test
    @DisplayName("🔒 게시글 조회 권한(BOARD_READ)이 없으면 대시보드 권한만으로 최근 글·글 수를 싣지 않고 게시판을 읽지도 않는다(H3)")
    void getDashboardData_withholdsBoardPostsWithoutBoardRead() throws Exception {
        nuri.foundation.security.service.CustomUserDetails dashboardOnly = nuri.foundation.security.service.CustomUserDetails.builder()
                .userId("dashonly").esntlId("ESNTL_DASHONLY").userNm("대시보드만").password("test").enabled(true).lockAt("N")
                .groups(java.util.List.of("ROLE_CUSTOM")).permissions(java.util.List.of("DASHBOARD_READ"))
                .authorizationVersion(nuri.business.security.authorization.PermissionCodes.CATALOG_VERSION).build();
        when(boardService.getBoardPosts(anyString(), any())).thenReturn(new PageImpl<>(
                Collections.emptyList(), org.springframework.data.domain.PageRequest.of(0, 5), 37));

        mockMvc.perform(get("/api/v1/dashboard")
                        .with(org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user(dashboardOnly)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.taskList").isEmpty())
                .andExpect(jsonPath("$.data.notiList").isEmpty())
                // 글 수도 비운다 — 권한 없는 사람에게 37 은 게시판의 규모를 알려 준다.
                .andExpect(jsonPath("$.data.taskListTotal").value(nullValue()))
                .andExpect(jsonPath("$.data.notiListTotal").value(nullValue()))
                // 다시 시도해도 달라지지 않으므로 조회 실패가 아니라 '이용할 수 없음' 이다.
                .andExpect(jsonPath("$.data.taskListUnavailable").value(true))
                .andExpect(jsonPath("$.data.notiListUnavailable").value(true));

        verify(boardService, never()).getBoardPosts(anyString(), any());
    }

    @Test
    @DisplayName("확장 provider 값은 extensions 속성이 아니라 응답 루트에 펼쳐진다")
    void dashboardExtensions_areFlattenedAtTheWireBoundary() {
        DashboardResponse response = DashboardResponse.from(Map.of("customWidget", "value"));

        tools.jackson.databind.JsonNode json = objectMapper.valueToTree(response);

        assertThat(json.has("extensions")).isFalse();
        assertThat(json.path("customWidget").asString()).isEqualTo("value");
    }

    @Test
    @WithMockCustomUser(username = "testUser", esntlId = "testUser")
    @DisplayName("[2026-10-26 ADR-0043, SET-07] 지정 게시판이 사용 안 함(BOARD_NOT_FOUND)이면 조회 실패가 아니라 '이용할 수 없음' 으로 싣는다")
    void getDashboardData_inactiveDesignatedBoardIsUnavailableNotFailure() throws Exception {
        when(boardService.getBoardPosts(eq("BBSMSTR_AAAAAAAAAAAA"), any())).thenThrow(new nuri.foundation.core.exception.BusinessException(
                nuri.business.domain.board.exception.BoardErrorCode.BOARD_NOT_FOUND));
        when(boardService.getBoardPosts(eq("BBSMSTR_CCCCCCCCCCCC"), any())).thenReturn(new PageImpl<>(Collections.emptyList()));

        mockMvc.perform(get("/api/v1/dashboard"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.notiList").isEmpty())
                // 글 수는 비운다 — 0 은 '글이 없다' 는 사실 주장이다.
                .andExpect(jsonPath("$.data.notiListTotal").value(nullValue()))
                .andExpect(jsonPath("$.data.notiListUnavailable").value(true))
                .andExpect(jsonPath("$.data.taskListUnavailable").value(false))
                .andExpect(jsonPath("$.data.taskListTotal").value(0));
    }

    @Test
    @DisplayName("[2026-10-26 ADR-0043, SET-07] 공급자가 표지를 싣지 않으면 false 이고, 불리언이 아니면 계약 위반이다")
    void dashboardUnavailableFlagsDefaultToFalse() {
        DashboardResponse response = DashboardResponse.from(Map.of());
        assertThat(response.isTaskListUnavailable()).isFalse();
        assertThat(response.isNotiListUnavailable()).isFalse();
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> DashboardResponse.from(Map.of("notiListUnavailable", "Y")))
                .isInstanceOf(IllegalStateException.class);
    }
}
