package nuri.api.controller.business.community;

import nuri.business.domain.community.CommunityMemberStatus;
import nuri.business.service.community.CommunityService;
import nuri.business.service.community.dto.CommunityMemberDto;
import nuri.business.support.ControllerTestSupport;
import nuri.foundation.security.jwt.JwtTokenProvider;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(CommunityOperatorApiController.class)
@AutoConfigureMockMvc(addFilters = false)
@DisplayName("CommunityOperatorApiController 테스트")
class CommunityOperatorApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private CommunityService communityService;

    @MockitoBean
    private JwtTokenProvider jwtTokenProvider;

    @ParameterizedTest
    @CsvSource({
            "REQUESTED,REQUESTED",
            "APPROVED,APPROVED",
            "WITHDRAWN,WITHDRAWN",
            "A,REQUESTED",
            "P,APPROVED",
            "W,WITHDRAWN",
            "requested,REQUESTED",
            "a,REQUESTED"
    })
    @DisplayName("운영자 회원 목록(MF-029): enum 이름과 하위 호환 코드(A/P/W) 모두 대소문자 무관하게 매핑된다")
    void getOperatorMembers_acceptsEnumAndLegacyCodes(String rawStatus, CommunityMemberStatus expected) throws Exception {
        given(communityService.getMembersAsOperator(eq(101L), eq(expected), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(new CommunityMemberDto(
                        101L, "USR01", "회원", expected, expected.code(), "N", "20261201", "Y"))));

        mockMvc.perform(get("/api/v1/communities/101/operator/members")
                        .param("status", rawStatus)
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list[0].status").value(expected.name()));

        verify(communityService).getMembersAsOperator(eq(101L), eq(expected), any(Pageable.class));
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    @DisplayName("운영자 회원 목록(MF-029): status 를 생략하거나 공백이면 전체(null) 로 조회한다")
    void getOperatorMembers_blankStatusQueriesAll(String rawStatus) throws Exception {
        given(communityService.getMembersAsOperator(eq(101L), isNull(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));

        var req = get("/api/v1/communities/101/operator/members").accept(MediaType.APPLICATION_JSON);
        if (rawStatus != null) {
            req.param("status", rawStatus);
        }

        mockMvc.perform(req)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(communityService).getMembersAsOperator(eq(101L), isNull(), any(Pageable.class));
    }

    @Test
    @DisplayName("운영자 회원 목록(MF-029): 알 수 없는 status 는 서비스 호출 전에 400 으로 거부한다")
    void getOperatorMembers_rejectsUnknownStatus() throws Exception {
        mockMvc.perform(get("/api/v1/communities/101/operator/members")
                        .param("status", "UNKNOWN")
                        .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false));

        verifyNoInteractions(communityService);
    }
}
