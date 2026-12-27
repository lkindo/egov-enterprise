package nuri.api.controller.business.operation;

import nuri.business.domain.event.EventApplicationStatus;
import nuri.business.service.event.EventApplicationService;
import nuri.business.service.event.dto.EventApplicationDto;
import nuri.business.service.event.dto.OpenEventDto;
import nuri.business.support.PageableTestResolvers;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageImpl;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class EventParticipationApiControllerTest {

    private EventApplicationService applicationService;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        applicationService = mock(EventApplicationService.class);
        mvc = MockMvcBuilders.standaloneSetup(new EventParticipationApiController(applicationService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setCustomArgumentResolvers(PageableTestResolvers.standard())
                .build();
    }

    @Test
    void getOpenEventsReturnsPagedEvents() throws Exception {
        OpenEventDto event = mock(OpenEventDto.class);
        when(applicationService.getOpenEvents(any(), any(), any())).thenReturn(new PageImpl<>(List.of(event)));

        mvc.perform(get("/api/v1/events"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.total").value(1));

        mvc.perform(get("/api/v1/events").param("keyword", "워크숍").param("scope", "MINE"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.total").value(1));
        verify(applicationService).getOpenEvents(eq("워크숍"), eq("MINE"), any());
    }

    @Test
    void applyReturnsOkAndMapsConflictAndDeniedErrors() throws Exception {
        EventApplicationDto dto = new EventApplicationDto(
                10L, 1L, "USR_1", "홍길동", EventApplicationStatus.APPLIED.name(), null, null, null, 0);
        when(applicationService.apply(1L)).thenReturn(dto);

        mvc.perform(post("/api/v1/events/1/applications"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.evntAplySn").value(10))
                .andExpect(jsonPath("$.data.aplySttsCd").value("APPLIED"));

        when(applicationService.apply(2L))
                .thenThrow(new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "이미 신청한 행사입니다."));
        mvc.perform(post("/api/v1/events/2/applications"))
                .andExpect(status().isConflict());

        when(applicationService.apply(3L))
                .thenThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED));
        mvc.perform(post("/api/v1/events/3/applications"))
                .andExpect(status().isForbidden());
    }

    @Test
    void cancelReturnsOkAndMapsNotFoundAndConflict() throws Exception {
        mvc.perform(delete("/api/v1/events/1/applications/me"))
                .andExpect(status().isOk());
        verify(applicationService).cancel(eq(1L));

        doThrow(new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND))
                .when(applicationService).cancel(2L);
        mvc.perform(delete("/api/v1/events/2/applications/me"))
                .andExpect(status().isNotFound());

        doThrow(new BusinessException(CommonErrorCode.RESOURCE_IN_USE))
                .when(applicationService).cancel(3L);
        mvc.perform(delete("/api/v1/events/3/applications/me"))
                .andExpect(status().isConflict());
    }
}
