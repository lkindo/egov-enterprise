package nuri.api.controller.business.smarttoolkit;

import nuri.business.service.schedule.ScheduleAttendanceService;
import nuri.business.service.schedule.ScheduleService;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.business.service.schedule.dto.ScheduleInvitationDto;
import nuri.business.service.schedule.dto.ScheduleOccurrenceDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.MediaType;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import nuri.business.support.ControllerTestSupport;

@WebMvcTest(ScheduleApiController.class)
@AutoConfigureMockMvc(addFilters = false)
@DisplayName("ScheduleApiController 테스트")
class ScheduleApiControllerTest extends ControllerTestSupport {

    @MockitoBean
    private ScheduleService egovScheduleService;

    @MockitoBean
    private ScheduleAttendanceService scheduleAttendanceService;

    @Test
    @DisplayName("일정 목록 조회 성공")
    void getScheduleList_Success() throws Exception {
        // Given
        setMockUser("USER_01");
        Page<ScheduleDto> page = new PageImpl<>(List.of(ScheduleDto.builder().schdlSn(1L).schdlNm("Meeting").build()));
        given(egovScheduleService.getScheduleList(eq("USER_01"), nullable(String.class), any(PageRequest.class))).willReturn(page);

        // When & Then
        mockMvc.perform(get("/api/v1/schedules")
                .param("page", "1")
                .param("size", "10")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list[0].schdlSn").value(1));
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("인증 주체가 없으면 임의 값으로 대신하지 않고 401 로 거부한다")
    void getScheduleList_RejectsMissingPrincipal() throws Exception {
        setMockUser(null);

        mockMvc.perform(get("/api/v1/schedules")
                .param("page", "1")
                .param("size", "10")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isUnauthorized());

        org.mockito.Mockito.verifyNoInteractions(egovScheduleService);
    }

    @Test
    @DisplayName("월간 일정 조회 성공")
    void getMonthlySchedule_Success() throws Exception {
        // Given
        setMockUser("USER_01");
        given(egovScheduleService.getMonthlySchedule("USER_01", "202310"))
                .willReturn(List.of(ScheduleDto.builder().schdlSn(1L).build()));

        // When & Then
        mockMvc.perform(get("/api/v1/schedules/monthly")
                .param("yearMonth", "202310")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].schdlSn").value(1));
    }

    @Test
    @DisplayName("일정 통합 검색은 /search 로 잡혀 로그인한 사람의 ID 와 검색어를 넘기고, 검색어가 없거나 너무 길면 400 이다")
    void searchSchedules() throws Exception {
        setMockUser("USER_01");
        given(egovScheduleService.searchCalendar("USER_01", "회의")).willReturn(List.of(
                new nuri.business.service.schedule.dto.ScheduleSearchItemDto(5L, "주간 회의", "1", "20261228", null, true)));

        mockMvc.perform(get("/api/v1/schedules/search").param("keyword", "회의"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].schdlSn").value(5))
                .andExpect(jsonPath("$.data[0].repeated").value(true));
        mockMvc.perform(get("/api/v1/schedules/search")).andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/schedules/search").param("keyword", "가".repeat(201))).andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("하이픈이 들어간 월은 서비스의 실제 형식 검사를 거쳐 400으로 응답한다")
    void getMonthlySchedule_RejectsHyphenatedMonth() throws Exception {
        setMockUser("USER_01");
        given(egovScheduleService.getMonthlySchedule("USER_01", "2023-10")).willCallRealMethod();

        mockMvc.perform(get("/api/v1/schedules/monthly").param("yearMonth", "2023-10"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false));
    }

    @Test
    @DisplayName("부서 일정 목록 조회 성공")
    void getDeptScheduleList_Success() throws Exception {
        // Given
        setMockUser("USER_01");
        Page<ScheduleDto> page = new PageImpl<>(List.of(ScheduleDto.builder().schdlSn(2L).schdlNm("Dept Meeting").build()));
        given(egovScheduleService.getDeptScheduleList(
                eq("1"), eq("USER_01"), nullable(String.class), nullable(String.class), nullable(String.class),
                anyBoolean(), any(PageRequest.class))).willReturn(page);

        // When & Then
        mockMvc.perform(get("/api/v1/schedules/dept")
                .param("page", "1")
                .param("size", "10")
                .param("startDate", "2026-09-01")
                .param("endDate", "2026-09-30")
                .param("sortBy", "schdlBgngYmd")
                .param("sortDir", "desc")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list[0].schdlSn").value(2));

        verify(egovScheduleService).getDeptScheduleList(
                eq("1"), eq("USER_01"), isNull(), eq("2026-09-01"), eq("2026-09-30"), eq(true), any(PageRequest.class));

        mockMvc.perform(get("/api/v1/schedules/dept")
                .param("page", "1")
                .param("size", "10")
                .param("sortBy", "schdlBgngYmd")
                .param("sortDir", "asc")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk());

        verify(egovScheduleService).getDeptScheduleList(
                eq("1"), eq("USER_01"), isNull(), isNull(), isNull(), eq(false), any(PageRequest.class));

        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "sortBy=schdlNm&sortDir=asc",
            "sortBy=schdlSn&sortDir=desc",
            "sortDir=desc",
            "sortBy=schdlBgngYmd&sortDir=up"
    })
    @DisplayName("부서 일정 목록 조회는 허용 목록 밖 정렬 키·방향을 400 으로 거부한다")
    void getDeptScheduleList_RejectsInvalidSort(String query) throws Exception {
        setMockUser("USER_01");

        mockMvc.perform(get("/api/v1/schedules/dept?" + query).accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(egovScheduleService);
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("기간별 일정 조회 성공")
    void getScheduleByDateRange_Success() throws Exception {
        // Given
        setMockUser("USER_01");
        given(egovScheduleService.getScheduleListByDateRange(eq("USER_01"), eq("2023-10-01"), eq("2023-10-31")))
                .willReturn(List.of(ScheduleDto.builder().schdlSn(3L).build()));

        // When & Then
        mockMvc.perform(get("/api/v1/schedules/range")
                .param("startDate", "2023-10-01")
                .param("endDate", "2023-10-31")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].schdlSn").value(3));

        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("일정 상세 조회 성공")
    void getSchedule_Success() throws Exception {
        // Given
        given(egovScheduleService.getSchedule(1L)).willReturn(ScheduleDto.builder().schdlSn(1L).schdlNm("Detail").build());

        // When & Then
        mockMvc.perform(get("/api/v1/schedules/1")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.schdlSn").value(1));
    }

    @Test
    @DisplayName("일정 등록 성공")
    void createSchedule_Success() throws Exception {
        // Given
        setMockUser("USER_01");
        ScheduleDto dto = ScheduleDto.builder().schdlNm("New Schedule").schdlBgngYmd("20261020").build();
        given(egovScheduleService.createSchedule(eq("USER_01"), any(ScheduleDto.class))).willReturn(4L);

        // When & Then
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/api/v1/schedules")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto))
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data").value(4));

        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    // [H2] 제거됨: createSchedule_Anonymous — 컨트롤러의 수동 빈-401(엔벨로프 우회)을 검증하던 테스트.
    // 미인증 차단은 이제 Spring Security(anyRequest().authenticated())가 담당하며, 이는 standaloneSetup이
    // 아니라 시큐리티를 로딩하는 슬라이스 테스트에서 검증해야 한다(Phase 3 RBAC 네거티브 테스트 참조).

    @Test
    @DisplayName("일정 수정 성공")
    void updateSchedule_Success() throws Exception {
        // Given
        setMockUser("USER_01");
        ScheduleDto dto = ScheduleDto.builder().schdlNm("Update Title").schdlBgngYmd("20261020").version(0).build();

        // When & Then
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/api/v1/schedules/1")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto))
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("일정 삭제 성공")
    void deleteSchedule_Success() throws Exception {
        // Given
        setMockUser("USER_01");

        // When & Then
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete("/api/v1/schedules/1")
                .param("version", "0")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        org.mockito.Mockito.verify(egovScheduleService).deleteSchedule(1L, "USER_01", 0);
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("일정 삭제(MF-062): 음수 version 은 서비스 호출 전에 400 으로 거부한다")
    void deleteSchedule_RejectsNegativeVersion() throws Exception {
        setMockUser("USER_01");

        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete("/api/v1/schedules/1")
                .param("version", "-1")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        org.mockito.Mockito.verifyNoInteractions(egovScheduleService);
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("일정 삭제(MF-062): version 누락은 서비스의 인가 우선 판정을 위해 null 로 위임한다")
    void deleteSchedule_DelegatesMissingVersionForServiceAuthOrder() throws Exception {
        setMockUser("USER_01");

        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete("/api/v1/schedules/1")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        org.mockito.Mockito.verify(egovScheduleService).deleteSchedule(1L, "USER_01", null);
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("참석 응답은 답과 읽은 버전을 서비스에 전달한다")
    void respondAttendance_Success() throws Exception {
        mockMvc.perform(patch("/api/v1/schedules/1/attendance")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"atndRspnsCd\":\"DECLINE\",\"version\":3}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(scheduleAttendanceService).respond(1L, "DECLINE", 3);
        verifyNoInteractions(egovScheduleService);
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "{\"atndRspnsCd\":\"WAIT\",\"version\":0}", "{\"atndRspnsCd\":\"accept\",\"version\":0}",
            "{\"atndRspnsCd\":\"ACCEPT\\n\",\"version\":0}", "{\"version\":0}", "{\"atndRspnsCd\":\"ACCEPT\",\"version\":-1}"})
    @DisplayName("참석 응답은 참석·불참 밖의 값과 빠진 답, 음수 버전을 서비스 호출 전에 400 으로 거부한다")
    void respondAttendance_RejectsInvalidBody(String body) throws Exception {
        mockMvc.perform(patch("/api/v1/schedules/1/attendance")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(scheduleAttendanceService);
    }

    @Test
    @DisplayName("이후 일정 함께 수정·삭제·응답은 고른 회차와 버전을 서비스에 전달한다")
    void followingOperations_ForwardChosenOccurrences() throws Exception {
        setMockUser("USER_01");
        List<ScheduleOccurrenceDto> chosen = List.of(new ScheduleOccurrenceDto(2L, 0), new ScheduleOccurrenceDto(3L, 4));
        String following = "\"following\":[{\"schdlSn\":2,\"version\":0},{\"schdlSn\":3,\"version\":4}]";

        mockMvc.perform(put("/api/v1/schedules/1/following").contentType(MediaType.APPLICATION_JSON)
                .content("{\"schedule\":{\"schdlNm\":\"회의\",\"schdlBgngYmd\":\"20261020\",\"version\":5}," + following + "}"))
                .andExpect(status().isOk());
        mockMvc.perform(delete("/api/v1/schedules/1/following").contentType(MediaType.APPLICATION_JSON)
                .content("{\"version\":5," + following + "}")).andExpect(status().isOk());
        mockMvc.perform(patch("/api/v1/schedules/1/attendance/following").contentType(MediaType.APPLICATION_JSON)
                .content("{\"atndRspnsCd\":\"ACCEPT\",\"version\":5,\"myAtndRspnsCd\":\"WAIT\",\"following\":[{\"schdlSn\":2,\"version\":0,\"atndRspnsCd\":\"WAIT\"}]}"))
                .andExpect(status().isOk());

        ArgumentCaptor<ScheduleDto> sent = ArgumentCaptor.forClass(ScheduleDto.class);
        verify(egovScheduleService).updateFollowing(eq(1L), eq("USER_01"), sent.capture(), eq(chosen));
        assertThat(sent.getValue().getVersion()).isEqualTo(5);
        verify(egovScheduleService).deleteFollowing(1L, 5, chosen);
        verify(scheduleAttendanceService).respondFollowing(1L, "ACCEPT", 5, "WAIT", List.of(new ScheduleInvitationDto(2L, 0, null, "WAIT")));
    }

    @ParameterizedTest
    @ValueSource(strings = {"[]", "[null]", "[{\"version\":0}]", "[{\"schdlSn\":2}]", "[{\"schdlSn\":2,\"version\":-1}]"})
    @DisplayName("이후 일정 함께 바꾸기는 빈 목록과 번호·버전이 빠진 회차를 서비스 호출 전에 400 으로 거부한다")
    void followingOperations_RejectIncompleteOccurrences(String following) throws Exception {
        setMockUser("USER_01");
        mockMvc.perform(put("/api/v1/schedules/1/following").contentType(MediaType.APPLICATION_JSON)
                .content("{\"schedule\":{\"schdlNm\":\"회의\",\"schdlBgngYmd\":\"20261020\",\"version\":5},\"following\":" + following + "}"))
                .andExpect(status().isBadRequest());
        mockMvc.perform(delete("/api/v1/schedules/1/following").contentType(MediaType.APPLICATION_JSON)
                .content("{\"version\":5,\"following\":" + following + "}")).andExpect(status().isBadRequest());
        // 내 답은 갖춰, 번호와 버전을 보는지가 드러나게 한다.
        mockMvc.perform(patch("/api/v1/schedules/1/attendance/following").contentType(MediaType.APPLICATION_JSON)
                .content("{\"atndRspnsCd\":\"ACCEPT\",\"version\":5,\"myAtndRspnsCd\":\"WAIT\",\"following\":"
                        + following.replace("}", ",\"atndRspnsCd\":\"WAIT\"}") + "}")).andExpect(status().isBadRequest());

        verifyNoInteractions(egovScheduleService, scheduleAttendanceService);
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "{\"unit\":\"YEAR\",\"every\":1,\"lastYmd\":\"20270101\"}", "{\"unit\":\"DAY\",\"every\":13,\"lastYmd\":\"20270101\"}",
            "{\"unit\":\"DAY\",\"every\":0,\"lastYmd\":\"20270101\"}", "{\"unit\":\"DAY\",\"every\":1}",
            "{\"unit\":\"DAY\",\"every\":1,\"lastYmd\":\"20270230\"}", "{\"unit\":\"WEEK\",\"every\":1,\"days\":[null],\"lastYmd\":\"20270101\"}",
            "{\"unit\":\"WEEK\",\"every\":1,\"days\":[\"월\"],\"lastYmd\":\"20270101\"}"})
    @DisplayName("일정 등록은 잘못된 반복 규칙을 서비스 호출 전에 400 으로 거부한다")
    void createSchedule_RejectsInvalidRepeat(String repeat) throws Exception {
        setMockUser("USER_01");
        mockMvc.perform(post("/api/v1/schedules").contentType(MediaType.APPLICATION_JSON)
                .content("{\"schdlNm\":\"회의\",\"schdlBgngYmd\":\"20261020\",\"repeat\":" + repeat + "}")).andExpect(status().isBadRequest());
        verifyNoInteractions(egovScheduleService);
    }

    @Test
    @DisplayName("일정 등록은 시각·미리 알림·참석자를 전달하고 조회 전용 값은 받지 않는다")
    void createSchedule_ForwardsTimesReminderAndAttendees() throws Exception {
        setMockUser("USER_01");
        given(egovScheduleService.createSchedule(eq("USER_01"), any(ScheduleDto.class))).willReturn(4L);

        mockMvc.perform(post("/api/v1/schedules")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"schdlNm":"회의","schdlBgngYmd":"20261020","schdlBgngHm":"0930","schdlEndHm":"1000",
                         "bfhdNotiSeCd":"MIN10","attendeeIds":["USR_A"],"myAtndRspnsCd":"ACCEPT","attendeeCount":9}
                        """))
                .andExpect(status().isCreated());

        ArgumentCaptor<ScheduleDto> sent = ArgumentCaptor.forClass(ScheduleDto.class);
        verify(egovScheduleService).createSchedule(eq("USER_01"), sent.capture());
        assertThat(sent.getValue()).extracting(ScheduleDto::getSchdlBgngHm, ScheduleDto::getSchdlEndHm, ScheduleDto::getBfhdNotiSeCd)
                .containsExactly("0930", "1000", "MIN10");
        assertThat(sent.getValue().getAttendeeIds()).containsExactly("USR_A");
        assertThat(sent.getValue().getMyAtndRspnsCd()).isNull();
        assertThat(sent.getValue().getAttendeeCount()).isNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "\"schdlBgngHm\":\"2400\",\"schdlEndHm\":\"2430\"", "\"schdlBgngHm\":\"9:30\",\"schdlEndHm\":\"1000\"",
            "\"bfhdNotiSeCd\":\"MIN5\"", "\"attendeeIds\":[\"\"]", "\"attendeeIds\":[null]"})
    @DisplayName("일정 수정은 잘못된 시각·미리 알림·빈 참석자를 서비스 호출 전에 400 으로 거부한다")
    void updateSchedule_RejectsInvalidTimesReminderAndAttendees(String fields) throws Exception {
        setMockUser("USER_01");

        mockMvc.perform(put("/api/v1/schedules/1")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"schdlNm\":\"회의\",\"schdlBgngYmd\":\"20261020\",\"version\":0," + fields + "}"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(egovScheduleService);
    }

    private void setMockUser(String userId) {
        if (userId == null) {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
            return;
        }
        nuri.foundation.security.service.CustomUserDetails userDetails =
                org.mockito.Mockito.mock(nuri.foundation.security.service.CustomUserDetails.class);
        given(userDetails.getLoginId()).willReturn(userId); // 컨트롤러가 소유/필터/감사용 loginId 를 사용
        org.springframework.security.authentication.UsernamePasswordAuthenticationToken auth =
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                        userDetails, null, java.util.Collections.emptyList()
                );
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(auth);
    }
}
