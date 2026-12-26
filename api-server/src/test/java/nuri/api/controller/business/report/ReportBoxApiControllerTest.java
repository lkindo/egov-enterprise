package nuri.api.controller.business.report;

import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.report.ReportBoxService;
import nuri.business.support.ControllerTestSupport;
import nuri.foundation.core.report.ReportBoxKind;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.data.domain.PageImpl;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(ReportBoxApiController.class)
@DisplayName("보고함 API 요청 계약")
class ReportBoxApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private ReportBoxService reportBoxService;

    @Test
    @WithMockCustomUser
    @DisplayName("보고함 목록은 종류·의견 여부·안 읽음·검색어를 서비스로 전달한다")
    void passesFiltersToService() throws Exception {
        when(reportBoxService.getReports(eq(true), eq(true), eq(ReportBoxKind.MEMO), eq(false), eq("주간"), any()))
                .thenReturn(new PageImpl<>(List.of()));

        mockMvc.perform(get("/api/v1/report-box")
                        .param("box", "RECEIVED")
                        .param("unread", "true")
                        .param("kind", "MEMO")
                        .param("answered", "false")
                        .param("searchKeyword", "주간"))
                .andExpect(status().isOk());

        verify(reportBoxService).getReports(eq(true), eq(true), eq(ReportBoxKind.MEMO), eq(false), eq("주간"), any());
    }

    @ParameterizedTest
    @WithMockCustomUser
    @CsvSource({
            "INVALID, MEMO, true",
            "RECEIVED, UNKNOWN, true",
            "RECEIVED, WORK, not-a-bool",
            "SENT, MEMO, maybe"
    })
    @DisplayName("허용되지 않은 box·kind·answered 값은 400으로 거절한다")
    void rejectsInvalidFilterParams(String box, String kind, String answered) throws Exception {
        mockMvc.perform(get("/api/v1/report-box")
                        .param("box", box)
                        .param("kind", kind)
                        .param("answered", answered))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(reportBoxService);
    }
}
