package nuri.api.controller.business.reservation;

import nuri.business.domain.reservation.ReservationResourceType;
import nuri.business.security.annotation.WithMockCustomUser;
import nuri.business.service.reservation.ReservationResourceService;
import nuri.business.service.reservation.ReservationService;
import nuri.business.service.reservation.dto.ReservationCancelRequest;
import nuri.business.service.reservation.dto.ReservationRequest;
import nuri.business.support.ControllerTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.time.LocalDateTime;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest({ReservationApiController.class, ReservationResourceAdminApiController.class})
@DisplayName("회의실·차량 예약 API 의 요청 계약")
class ReservationApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private ReservationService reservationService;
    @MockitoBean
    private ReservationResourceService resourceService;

    @Test
    @WithMockCustomUser
    @DisplayName("예약은 201 과 번호를 돌려주고 시간대 없는 일시를 그대로 넘긴다")
    void createsAReservation() throws Exception {
        var request = new ReservationRequest(3L, "주간 회의", LocalDateTime.of(2027, 1, 4, 10, 0), LocalDateTime.of(2027, 1, 4, 11, 30), null);
        when(reservationService.createReservation(request)).thenReturn(9L);

        mockMvc.perform(post("/api/v1/reservations").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("""
                {"rsrcSn":3,"rsvtNm":"주간 회의","rsvtBgngDt":"2027-01-04T10:00:00","rsvtEndDt":"2027-01-04T11:30:00"}"""))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data").value(9));
    }

    @ParameterizedTest
    @WithMockCustomUser
    @ValueSource(strings = {
            "{\"rsvtNm\":\"회의\",\"rsvtBgngDt\":\"2027-01-04T10:00:00\",\"rsvtEndDt\":\"2027-01-04T11:00:00\"}",
            "{\"rsrcSn\":3,\"rsvtNm\":\" \",\"rsvtBgngDt\":\"2027-01-04T10:00:00\",\"rsvtEndDt\":\"2027-01-04T11:00:00\"}",
            "{\"rsrcSn\":3,\"rsvtNm\":\"회의\",\"rsvtEndDt\":\"2027-01-04T11:00:00\"}",
            "{\"rsrcSn\":3,\"rsvtNm\":\"회의\",\"rsvtBgngDt\":\"2027-01-04T10:00:00\"}"})
    @DisplayName("자원·목적·일시가 빠진 예약과 변경은 400 이다")
    void rejectsIncompleteReservations(String body) throws Exception {
        mockMvc.perform(post("/api/v1/reservations").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        mockMvc.perform(put("/api/v1/reservations/1").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(reservationService);
    }

    @Test
    @WithMockCustomUser
    @DisplayName("취소는 읽은 버전이 있어야 한다")
    void cancelNeedsTheVersion() throws Exception {
        mockMvc.perform(patch("/api/v1/reservations/1/cancel").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{\"rtrcnRsn\":\"사유\"}"))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(reservationService);
        mockMvc.perform(patch("/api/v1/reservations/1/cancel").with(csrf()).contentType(MediaType.APPLICATION_JSON).content("{\"version\":2}"))
                .andExpect(status().isOk());
        verify(reservationService).cancelReservation(1L, new ReservationCancelRequest(2, null));
    }

    @ParameterizedTest
    @WithMockCustomUser(role = "ADMIN")
    @ValueSource(strings = {
            "{\"rsrcSeCd\":\"DESK\",\"rsrcNm\":\"대회의실\",\"useYn\":\"Y\"}", "{\"rsrcSeCd\":\"ROOM\",\"rsrcNm\":\" \",\"useYn\":\"Y\"}",
            "{\"rsrcSeCd\":\"ROOM\",\"rsrcNm\":\"대회의실\",\"useYn\":\"Y\",\"actcNope\":0}", "{\"rsrcSeCd\":\"ROOM\",\"rsrcNm\":\"대회의실\"}"})
    @DisplayName("모르는 구분, 빈 이름, 0명, 사용 여부가 빠진 자원은 400 이다")
    void rejectsUnusableResources(String body) throws Exception {
        mockMvc.perform(post("/api/v1/admin/operation/resources").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        verifyNoInteractions(resourceService);
    }

    @Test
    @WithMockCustomUser(role = "ADMIN")
    @DisplayName("내 예약과 예약 자원 목록은 구분·상태·검색어를 서비스로 전달하고 잘못된 enum·boolean 은 400 이다")
    void listEndpointsPassAndValidateFilters() throws Exception {
        when(reservationService.getMyReservations(eq(true), eq(ReservationResourceType.ROOM), eq(false), eq("회의"), any()))
                .thenReturn(new PageImpl<>(List.of()));
        when(resourceService.getResources(eq(ReservationResourceType.VHCL), eq("Y"), eq("승합"), any()))
                .thenReturn(new PageImpl<>(List.of()));

        mockMvc.perform(get("/api/v1/reservations/mine")
                        .param("past", "true")
                        .param("rsrcSeCd", "ROOM")
                        .param("cancelled", "false")
                        .param("searchKeyword", "회의"))
                .andExpect(status().isOk());
        verify(reservationService).getMyReservations(eq(true), eq(ReservationResourceType.ROOM), eq(false), eq("회의"), any());

        mockMvc.perform(get("/api/v1/admin/operation/resources")
                        .param("rsrcSeCd", "VHCL")
                        .param("useYn", "Y")
                        .param("rsrcNm", "승합"))
                .andExpect(status().isOk());
        verify(resourceService).getResources(eq(ReservationResourceType.VHCL), eq("Y"), eq("승합"), any());

        mockMvc.perform(get("/api/v1/reservations/mine").param("rsrcSeCd", "DESK")).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/reservations/mine").param("cancelled", "maybe")).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/admin/operation/resources").param("rsrcSeCd", "DESK")).andExpect(status().isBadRequest());
    }
}
