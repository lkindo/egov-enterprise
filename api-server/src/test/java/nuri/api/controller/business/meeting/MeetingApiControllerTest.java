package nuri.api.controller.business.meeting;

import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.meeting.MeetingProgressService;
import nuri.business.service.meeting.MeetingService;
import nuri.business.support.ControllerTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(MeetingApiController.class)
@DisplayName("회의록 API 의 요청 계약")
class MeetingApiControllerTest extends ControllerTestSupport {

    private static final String VALID = """
            {"mtgNm":"주간","mtgYmd":"20270105","mtgBgngHm":"1000","mtgEndHm":"1100","attendeeIds":["A"],"agendas":[{"agndNm":"일정"}],"todos":[{"todoNm":"견적"}]}""";

    @MockitoBean
    private MeetingService meetings;
    @MockitoBean
    private MeetingProgressService progress;

    @Test
    @WithMockCustomUser
    @DisplayName("회의록은 201 과 번호를 돌려준다")
    void createsMeetings() throws Exception {
        when(meetings.createMeeting(any())).thenReturn(9L);
        mockMvc.perform(post("/api/v1/meetings").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(VALID)).andExpect(status().isCreated()).andExpect(jsonPath("$.data").value(9));
    }

    @ParameterizedTest
    @WithMockCustomUser
    @CsvSource(delimiter = '|', quoteCharacter = '`', value = {
            "\"주간\"|\" \"", "20270105|20270230", "\"1000\"|\"2460\"", "\"attendeeIds\":[\"A\"],|", "[\"A\"]|[\" \"]", "\"일정\"|\"\"", "{\"agndNm\":\"일정\"}|null", "\"견적\"|\" \"",
            "{\"todoNm\":\"견적\"}|{\"todoNm\":\"견적\",\"ddlnYmd\":\"20271301\"}"})
    @DisplayName("빠졌거나 없는 날짜·시각이 든 저장은 400 이다")
    void rejectsIncompleteMeetings(String part, String replacement) throws Exception {
        String body = VALID.replace(part, replacement == null ? "" : replacement);
        org.assertj.core.api.Assertions.assertThat(body).isNotEqualTo(VALID);
        mockMvc.perform(post("/api/v1/meetings").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(meetings);
    }

    @ParameterizedTest
    @WithMockCustomUser
    @CsvSource(delimiter = '|', quoteCharacter = '`', value = {"confirm|{}", "reopen|{\"version\":1}", "reopen|{\"version\":1,\"chgRsn\":\" \"}", "acknowledge|{}", "acknowledge|{\"cfmtnCycl\":0}",
            "todos/1/completion|{\"cfmtnCycl\":1}"})
    @DisplayName("버전·차수·사유가 빠진 요청은 400 이다")
    void marksNeedWhatTheScreenSaw(String action, String body) throws Exception {
        mockMvc.perform(patch("/api/v1/meetings/1/" + action).with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(progress);
    }

    @Test
    @WithMockCustomUser
    @DisplayName("지울 때는 버전을 함께 보내야 하고, 모르는 상태로는 거르지 못한다")
    void deletionNeedsTheVersion() throws Exception {
        mockMvc.perform(delete("/api/v1/meetings/1").with(csrf())).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/meetings").param("status", "OPEN")).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/meetings").param("keyword", "가".repeat(201))).andExpect(status().isBadRequest());
        verifyNoInteractions(meetings);
    }
}
