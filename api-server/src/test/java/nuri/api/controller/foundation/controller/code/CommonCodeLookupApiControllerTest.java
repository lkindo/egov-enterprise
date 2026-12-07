package nuri.api.controller.foundation.controller.code;

import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.code.CommonCodeService;
import nuri.business.service.code.dto.CommonCodeDto;
import nuri.business.support.ControllerTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.util.List;

import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(CommonCodeLookupApiController.class)
@DisplayName("업무 화면용 공통코드 조회 API")
class CommonCodeLookupApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private CommonCodeService commonCodeService;

    @Test
    @WithMockCustomUser(username = "plainUser", esntlId = "PLAIN_USER")
    @DisplayName("코드 관리 권한이 없는 로그인 사용자도 그룹의 사용 중인 상세 코드를 읽는다")
    void authenticatedUserWithoutCodePermissionReadsActiveCodes() throws Exception {
        // 일반 사용자(USER) 기본 권한에는 코드 관리 조회(CODE_READ)가 없다 — 관리 API 는 이 사용자에게 403 이다.
        org.assertj.core.api.Assertions.assertThat(
                org.springframework.security.core.context.SecurityContextHolder.getContext().getAuthentication().getAuthorities())
                .extracting(org.springframework.security.core.GrantedAuthority::getAuthority)
                .doesNotContain("CODE_READ");
        given(commonCodeService.getCodesByGroup("COM075")).willReturn(List.of(
                new CommonCodeDto("COM075", "01", "일반", "결재 조회 권한으로만 읽는 기안 양식", "Y"),
                new CommonCodeDto("COM075", "02", "인사", null, "Y")));

        mockMvc.perform(get("/api/v1/codes/COM075"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andExpect(jsonPath("$.data[0].dtlCd").value("01"))
                .andExpect(jsonPath("$.data[0].dtlCdNm").value("일반"))
                .andExpect(jsonPath("$.data[1].dtlCdNm").value("인사"))
                // 설명(결재 업무 구분은 기안 양식)과 관리용 칸은 싣지 않는다 — 결재 조회 권한을 우회하지 않는다.
                .andExpect(jsonPath("$.data[0].dtlCdExpln").doesNotExist())
                .andExpect(jsonPath("$.data[0].useYn").doesNotExist())
                .andExpect(jsonPath("$.data[0].cdId").doesNotExist());
    }

    @Test
    @WithMockCustomUser
    @DisplayName("이름이 비어 있는 기존 행은 상세 코드 값을 이름으로 보인다")
    void blankNameFallsBackToCode() throws Exception {
        given(commonCodeService.getCodesByGroup("COM019")).willReturn(List.of(new CommonCodeDto("COM019", "H", null, null, "Y")));

        mockMvc.perform(get("/api/v1/codes/COM019"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].dtlCd").value("H"))
                .andExpect(jsonPath("$.data[0].dtlCdNm").value("H"));
    }

    /**
     * 메서드 권한(@PreAuthorize)은 이 슬라이스에서 돌지 않으므로, 그 판정이 읽는 실제 권한 원장(operation-bindings.json)을 직접
     * 판정한다 — 코드 관리 권한이 없는 일반 사용자도 열리고 익명은 닫혀야 한다.
     */
    @Test
    @DisplayName("권한 원장은 이 조회를 코드 관리 권한 없는 로그인 사용자에게 열고 익명에게 닫는다")
    void operationBindingOpensToAuthenticatedUsersOnly() {
        var policy = new nuri.business.security.authorization.PermissionPolicy();
        String handler = CommonCodeLookupApiController.class.getName() + "#getActiveCodes";

        org.assertj.core.api.Assertions.assertThat(policy.allowed(
                nuri.business.support.AuthorizationTestPrincipal.authentication("plain", "PLAIN_USER", "USER"), handler)).isTrue();
        org.assertj.core.api.Assertions.assertThat(policy.allowed(
                new org.springframework.security.authentication.AnonymousAuthenticationToken("key", "anonymous",
                        org.springframework.security.core.authority.AuthorityUtils.createAuthorityList("ROLE_ANONYMOUS")), handler)).isFalse();
    }

    @Test
    @DisplayName("로그인하지 않은 요청은 401 이고 코드를 읽지 않는다")
    void anonymousRequestIsRejected() throws Exception {
        mockMvc.perform(get("/api/v1/codes/COM075"))
                .andExpect(status().isUnauthorized());

        verify(commonCodeService, never()).getCodesByGroup(anyString());
    }

    @Test
    @WithMockCustomUser
    @DisplayName("저장 길이(20자)를 넘는 그룹 ID 는 조회 전에 400")
    void rejectsOverlongGroupId() throws Exception {
        mockMvc.perform(get("/api/v1/codes/" + "A".repeat(CommonCodeLookupApiController.CODE_GROUP_ID_MAX + 1)))
                .andExpect(status().isBadRequest());

        verify(commonCodeService, never()).getCodesByGroup(anyString());
    }
}
