package nuri.api.controller.business.operation;

import nuri.business.domain.event.EventApplicationStatus;
import nuri.business.service.event.EventApplicationService;
import nuri.business.service.event.dto.EventApplicationDto;
import nuri.business.support.PageableTestResolvers;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class EventApplicationAdminApiControllerTest {

    private EventApplicationService applicationService;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        applicationService = mock(EventApplicationService.class);
        mvc = MockMvcBuilders.standaloneSetup(new EventApplicationAdminApiController(applicationService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setCustomArgumentResolvers(PageableTestResolvers.standard())
                .build();
    }

    @Test
    void getApplicationsFiltersByStatusAndMapsForbidden() throws Exception {
        EventApplicationDto dto = new EventApplicationDto(
                10L, 1L, "USR_1", "홍길동", EventApplicationStatus.APPLIED.name(), null, null, null, 0);
        when(applicationService.getApplications(eq(1L), eq(EventApplicationStatus.APPLIED), any()))
                .thenReturn(new PageImpl<>(List.of(dto)));

        mvc.perform(get("/api/v1/admin/operation/events/1/applications").param("status", "APPLIED"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.total").value(1));

        when(applicationService.getApplications(eq(2L), eq(null), any()))
                .thenThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED));
        mvc.perform(get("/api/v1/admin/operation/events/2/applications"))
                .andExpect(status().isForbidden());
    }

    @Test
    void approveAndRejectValidateVersionAndForwardDecisions() throws Exception {
        mvc.perform(put("/api/v1/admin/operation/events/1/applications/10/approval")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":2}"))
                .andExpect(status().isOk());
        verify(applicationService).approve(1L, 10L, 2);

        mvc.perform(put("/api/v1/admin/operation/events/1/applications/10/rejection")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":3}"))
                .andExpect(status().isOk());
        verify(applicationService).reject(1L, 10L, 3);

        doThrow(new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION))
                .when(applicationService).reject(1L, 11L, 0);
        mvc.perform(put("/api/v1/admin/operation/events/1/applications/11/rejection")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":0}"))
                .andExpect(status().isConflict());
    }

    @Test
    void approveAndRejectRejectMissingOrNegativeVersion() throws Exception {
        mvc.perform(put("/api/v1/admin/operation/events/1/applications/10/approval")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest());

        mvc.perform(put("/api/v1/admin/operation/events/1/applications/10/rejection")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"version\":-1}"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(applicationService);
    }
}
