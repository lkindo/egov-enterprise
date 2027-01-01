package nuri.api.controller.foundation.controller.system.template;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.mockito.Mockito.verify;
import static org.mockito.BDDMockito.willThrow;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.any;

import nuri.business.service.template.dto.TemplateDto;
import nuri.business.service.template.TmplatInfoService;
import com.querydsl.jpa.impl.JPAQueryFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import nuri.business.security.annotation.WithMockCustomUser;

import java.util.List;

import static org.mockito.BDDMockito.given;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import tools.jackson.databind.json.JsonMapper;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import nuri.business.support.ControllerTestSupport;
import nuri.business.security.authorization.PermissionPolicy;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Import;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;

@WebMvcTest(TemplateApiController.class)
@Import({PermissionPolicy.class, TemplateApiControllerTest.MethodSecurityConfiguration.class})
@DisplayName("TemplateApiController 단위 테스트")
class TemplateApiControllerTest extends ControllerTestSupport {

    /** This slice excludes ApiSecurityConfig, so exercise the real method policy explicitly. */
    @TestConfiguration(proxyBeanMethods = false)
    @EnableMethodSecurity
    static class MethodSecurityConfiguration {
    }

    @MockitoBean
    private TmplatInfoService tmplatInfoService;

    @MockitoBean
    private JPAQueryFactory jpaQueryFactory;

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("템플릿 목록 조회 테스트")
    void selectTmplatInfoListTest() throws Exception {
        given(tmplatInfoService.selectTmplatInfoList()).willReturn(List.of(TemplateDto.builder().build()));

        mockMvc.perform(get("/api/v1/admin/system/templates"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isArray());
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("템플릿 등록 테스트")
    void insertTmplatInfoTest() throws Exception {
        // [2026-08-29] tb_tmplt_info 는 다섯 컬럼이 전부 NOT NULL 이다. 종전 payload 는
        //   tmpltSeCd·tmpltPath 를 빼고도 통과했는데, 그 요청은 운영에서 DB 제약 위반으로 죽었다.
        mockMvc.perform(post("/api/v1/admin/system/templates")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"tmpltId\":\"T1\", \"tmpltNm\":\"Test Template\","
                                + " \"tmpltSeCd\":\"TMPT01\", \"tmpltPath\":\"/t.html\", \"useYn\":\"Y\"}"))
                .andExpect(status().isCreated());
    }

    @Test
    @DisplayName("CREATE만 가진 사용자는 생성만 가능하고 중복은 409, 수정은 403이다")
    void createPermissionNeverAuthorizesUpdate() throws Exception {
        var principal = CustomUserDetails.builder().userId("template-creator").esntlId("TEMPLATE_CREATOR")
                .enabled(true).permissions(List.of("TEMPLATE_CREATE")).build();
        var auth = new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities());
        String body = """
                {"tmpltId":"T_CREATE", "tmpltNm":"Template", "tmpltSeCd":"TMPT01",
                 "tmpltPath":"/template.html", "useYn":"Y"}
                """;

        mockMvc.perform(post("/api/v1/admin/system/templates").with(authentication(auth)).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated());

        willThrow(new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE))
                .given(tmplatInfoService).insertTmplatInfo(any());
        mockMvc.perform(post("/api/v1/admin/system/templates").with(authentication(auth)).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isConflict());

        mockMvc.perform(put("/api/v1/admin/system/templates/T_CREATE").with(authentication(auth)).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isForbidden());
        verify(tmplatInfoService, org.mockito.Mockito.never()).updateTmplatInfo(any(), any());
    }

    /**
     * 서버가 저장할 수 없는 요청은 <b>요청 단계에서</b> 거절해야 한다.
     *
     * <p>종전에는 이런 요청이 검증을 통과해 DB 제약 위반(500)까지 갔고, 화면에는 필드별 사유
     * 없이 "등록에 실패했습니다" 만 떴다. 400 + 필드 오류라야 사용자가 무엇을 고칠지 안다.
     *
     * <p>⚠ 빠뜨린 필드를 <b>하나씩</b> 검사한다. 여러 개를 한꺼번에 빼면 아무 하나 때문에 400 이
     * 나므로, 나머지 제약을 걷어도 테스트가 green 이라 red 를 증명하지 못한다(실측으로 확인).
     */
    @ParameterizedTest(name = "{0} 를 빠뜨리면 400")
    @ValueSource(strings = {"tmpltId", "tmpltNm", "tmpltSeCd", "tmpltPath", "useYn"})
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("NOT NULL 컬럼을 빠뜨린 등록은 400으로 거절한다 — 500까지 가지 않는다")
    void insertTmplatInfoRejectsIncompletePayload(String omitted) throws Exception {
        Map<String, String> payload = new LinkedHashMap<>(Map.of(
                "tmpltId", "T1",
                "tmpltNm", "Test Template",
                "tmpltSeCd", "TMPT01",
                "tmpltPath", "/t.html",
                "useYn", "Y"));
        payload.remove(omitted);

        mockMvc.perform(post("/api/v1/admin/system/templates")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JsonMapper.builder().configureForJackson2().build().writeValueAsString(payload)))
                .andExpect(status().isBadRequest());
    }

    @ParameterizedTest(name = "허용되지 않은 useYn={0} 은 400")
    @ValueSource(strings = {"X", "y", "1"})
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("템플릿 등록·수정은 Y/N 외 useYn 값을 400 으로 거절한다")
    void rejectsInvalidUseYn(String invalidUseYn) throws Exception {
        String body = "{\"tmpltId\":\"T1\", \"tmpltNm\":\"Test Template\","
                + " \"tmpltSeCd\":\"TMPT01\", \"tmpltPath\":\"/t.html\", \"useYn\":\"" + invalidUseYn + "\"}";
        mockMvc.perform(post("/api/v1/admin/system/templates").with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isBadRequest());
        mockMvc.perform(put("/api/v1/admin/system/templates/T1").with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isBadRequest());
    }

    // 수정·삭제 경로.
    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("템플릿 수정 — 경로의 ID 와 본문을 서비스에 위임한다")
    void updateTmplatInfoTest() throws Exception {
        given(tmplatInfoService.updateTmplatInfo(eq("T1"), any(TemplateDto.class)))
                .willReturn(TemplateDto.builder().tmpltId("T1").tmpltNm("Renamed").tmpltSeCd("TMPT01").tmpltPath("/t.html").useYn("Y").build());

        mockMvc.perform(put("/api/v1/admin/system/templates/T1")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"tmpltId\":\"T1\", \"tmpltNm\":\"Renamed\","
                                + " \"tmpltSeCd\":\"TMPT01\", \"tmpltPath\":\"/t.html\", \"useYn\":\"Y\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.tmpltNm").value("Renamed"));
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("템플릿 삭제")
    void deleteTmplatInfoTest() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/system/templates/T1").param("version", "2").with(csrf()))
                .andExpect(status().isOk());

        verify(tmplatInfoService).deleteTmplatInfo("T1", 2);
    }

    // [2026-09-06 감사 D11-02 후속] 참조 중 삭제는 409 — 사유 문구가 그대로 화면 토스트가 된다.
    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("게시판이 참조 중인 템플릿의 삭제는 409 와 사유로 거절한다")
    void deleteTmplatInfo_inUse() throws Exception {
        willThrow(new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "게시판 2건이 이 템플릿을 사용 중이라 삭제할 수 없습니다."))
                .given(tmplatInfoService).deleteTmplatInfo("T1", 2);

        mockMvc.perform(delete("/api/v1/admin/system/templates/T1").param("version", "2").with(csrf()))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.message").value("게시판 2건이 이 템플릿을 사용 중이라 삭제할 수 없습니다."));
    }
}
