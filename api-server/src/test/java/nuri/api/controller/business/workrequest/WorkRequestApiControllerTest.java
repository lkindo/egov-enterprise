package nuri.api.controller.business.workrequest;

import java.util.List;
import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.workrequest.RequestDeskService;
import nuri.business.service.workrequest.WorkRequestRecordService;
import nuri.business.service.workrequest.WorkRequestService;
import nuri.business.service.workrequest.dto.WorkRequestCreateRequest;
import nuri.business.service.workrequest.dto.WorkRequestTalkRequest;
import nuri.business.support.ControllerTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest({WorkRequestApiController.class, RequestDeskAdminApiController.class})
@DisplayName("업무 요청 API 의 요청 계약")
class WorkRequestApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private WorkRequestService requestService;
    @MockitoBean
    private WorkRequestRecordService recordService;
    @MockitoBean
    private RequestDeskService deskService;

    @Test
    @WithMockCustomUser
    @DisplayName("요청과 대화는 201 과 번호를 돌려준다")
    void createsRequestsAndTalk() throws Exception {
        when(requestService.createRequest(new WorkRequestCreateRequest(1L, "노트북", "켜지지 않습니다.", "20270105", null))).thenReturn(9L);
        when(recordService.talk(9L, new WorkRequestTalkRequest(1L, "언제 오시나요?"))).thenReturn(4L);

        mockMvc.perform(post("/api/v1/work-requests").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("""
                {"dmndCnterSn":1,"dmndTtl":"노트북","dmndCn":"켜지지 않습니다.","hopeYmd":"20270105"}"""))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data").value(9));
        mockMvc.perform(post("/api/v1/work-requests/9/records").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("""
                {"dmndCnterSn":1,"prcsCn":"언제 오시나요?"}""")).andExpect(status().isCreated()).andExpect(jsonPath("$.data").value(4));
    }

    @ParameterizedTest
    @WithMockCustomUser
    @ValueSource(strings = {
            "{\"dmndTtl\":\"노트북\",\"dmndCn\":\"내용\"}", "{\"dmndCnterSn\":1,\"dmndTtl\":\" \",\"dmndCn\":\"내용\"}",
            "{\"dmndCnterSn\":1,\"dmndTtl\":\"노트북\"}", "{\"dmndCnterSn\":1,\"dmndTtl\":\"노트북\",\"dmndCn\":\"내용\",\"hopeYmd\":\"20270230\"}"})
    @DisplayName("창구·제목·내용이 빠지거나 없는 날짜면 400 이다")
    void rejectsIncompleteRequests(String body) throws Exception {
        mockMvc.perform(post("/api/v1/work-requests").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(requestService);
    }

    @ParameterizedTest
    @WithMockCustomUser
    @CsvSource(delimiter = '|', value = {
            "cancel|{}", "assign|{\"picId\":\"H1\"}", "assign|{\"version\":0}", "transfer|{\"version\":0,\"dmndCnterSn\":2,\"prcsCn\":\" \"}",
            "transfer|{\"version\":0,\"prcsCn\":\"사유\"}", "reject|{\"version\":0}", "complete|{\"prcsCn\":\"고침\"}", "reopen|{\"version\":0,\"prcsCn\":\"\"}"})
    @DisplayName("버전이나 사유가 빠진 저장은 400 이다")
    void savesNeedTheVersionAndTheReason(String action, String body) throws Exception {
        mockMvc.perform(patch("/api/v1/work-requests/1/" + action).with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(requestService);
    }

    @Test
    @WithMockCustomUser
    @DisplayName("말을 남길 때는 보던 창구를 함께 보내야 하고, 모르는 상태로는 거르지 못한다")
    void talkNeedsTheDesk() throws Exception {
        mockMvc.perform(post("/api/v1/work-requests/9/records").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{\"prcsCn\":\"말\"}")).andExpect(status().isBadRequest());
        mockMvc.perform(put("/api/v1/work-requests/9").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{\"dmndTtl\":\"제목\",\"dmndCn\":\"내용\"}")).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/work-requests/inbox").param("status", "HOLD")).andExpect(status().isBadRequest());
        verifyNoInteractions(requestService, recordService);
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("담당자가 없거나 스무 명을 넘는 창구는 400 이다")
    void desksHaveOneToTwentyHandlers() throws Exception {
        for (List<String> handlers : List.of(List.<String>of(), java.util.stream.IntStream.range(0, 21).mapToObj(index -> "\"H" + index + "\"").toList(), List.of("\" \""))) {
            mockMvc.perform(post("/api/v1/admin/operation/request-desks").with(csrf()).contentType(MediaType.APPLICATION_JSON)
                    .content("{\"dmndCnterNm\":\"전산 지원\",\"useYn\":\"Y\",\"handlerIds\":" + handlers + "}")).andExpect(status().isBadRequest());
        }
        verifyNoInteractions(deskService);
    }
}
