package nuri.api.controller.business.notification;

import nuri.business.test.BaseControllerTest;

import nuri.business.service.notification.NotificationService;
import nuri.business.service.notification.NotificationSettingService;
import nuri.business.service.notification.dto.NotificationSettingGroupDto;
import nuri.business.service.notification.dto.NotificationSettingItemDto;
import nuri.business.service.notification.dto.NotificationSettingRequest;
import nuri.business.service.notification.dto.NotificationDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.core.MethodParameter;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.MediaType;
import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import java.util.Collections;
import java.util.List;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class NotificationApiControllerTest extends BaseControllerTest {

    private NotificationService notificationService;
    private NotificationSettingService notificationSettingService;
    private tools.jackson.databind.ObjectMapper objectMapper = tools.jackson.databind.json.JsonMapper.builder().configureForJackson2().build();

    @Override
    protected Object getController() {
        notificationService = mock(NotificationService.class);
        notificationSettingService = mock(NotificationSettingService.class);
        return new NotificationApiController(notificationService, notificationSettingService);
    }

    @Override
    protected HandlerMethodArgumentResolver[] getCustomArgumentResolvers() {
        HandlerMethodArgumentResolver userDetailsResolver = new HandlerMethodArgumentResolver() {
            @Override
            public boolean supportsParameter(MethodParameter parameter) {
                return parameter.getParameterType().equals(CustomUserDetails.class);
            }

            @Override
            public Object resolveArgument(MethodParameter parameter, ModelAndViewContainer mavContainer,
                                         NativeWebRequest webRequest, WebDataBinderFactory binderFactory) {
                CustomUserDetails user = mock(CustomUserDetails.class);
                when(user.getUsername()).thenReturn("testUser");
                return user;
            }
        };

        return new HandlerMethodArgumentResolver[] { userDetailsResolver, nuri.business.support.PageableTestResolvers.standard() };
    }

    @Test
    @DisplayName("알림 목록 조회 - 성공")
    void getNotifications_success() throws Exception {
        when(notificationService.getNotificationList(eq("testUser"), eq("test"), eq("N"), eq("DIRECT"), eq(false), any()))
                .thenReturn(new PageImpl<>(Collections.emptyList()));

        mockMvc.perform(get("/api/v1/notifications")
                .param("searchWrd", "test")
                .param("readYn", "N")
                .param("category", "DIRECT"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));
        verify(notificationService).getNotificationList(eq("testUser"), eq("test"), eq("N"), eq("DIRECT"), eq(false), any());
    }

    @Test
    @DisplayName("알림 목록 조회는 허용된 crtDt 정렬 방향을 서비스에 전달한다")
    void getNotifications_forwardsAllowedSortDirection() throws Exception {
        when(notificationService.getNotificationList(eq("testUser"), isNull(), isNull(), isNull(), anyBoolean(), any()))
                .thenReturn(new PageImpl<>(Collections.emptyList()));

        mockMvc.perform(get("/api/v1/notifications")
                .param("sortBy", "crtDt")
                .param("sortDir", "asc"))
                .andExpect(status().isOk());
        verify(notificationService).getNotificationList(eq("testUser"), isNull(), isNull(), isNull(), eq(true), any());

        mockMvc.perform(get("/api/v1/notifications")
                .param("sortBy", "crtDt")
                .param("sortDir", "desc"))
                .andExpect(status().isOk());
        verify(notificationService).getNotificationList(eq("testUser"), isNull(), isNull(), isNull(), eq(false), any());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({
            "notiSn,asc",
            "notiTtlNm,desc",
            "crtDt,up",
            ",asc"
    })
    @DisplayName("알림 목록 조회는 허용 목록 밖 정렬 키·방향과 기준 없는 방향을 400으로 거부한다")
    void getNotifications_rejectsInvalidSort(String sortBy, String sortDir) throws Exception {
        var req = get("/api/v1/notifications");
        if (sortBy != null && !sortBy.isEmpty()) req.param("sortBy", sortBy);
        if (sortDir != null && !sortDir.isEmpty()) req.param("sortDir", sortDir);

        mockMvc.perform(req).andExpect(status().isBadRequest());
        verifyNoInteractions(notificationService);
    }

    @Test
    @DisplayName("[DIP B4 P2] 모두 읽음은 로그인한 사람의 알림만 옮기고 옮긴 건수를 돌려준다")
    void markAllAsRead_success() throws Exception {
        when(notificationService.markAllAsRead("testUser")).thenReturn(7);

        mockMvc.perform(post("/api/v1/notifications/read-all"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").value(7));
        verify(notificationService).markAllAsRead("testUser");
    }

    @Test
    @DisplayName("미열람 알림 수 조회 - 성공")
    void getUnreadCount_success() throws Exception {
        when(notificationService.getUnreadCount("testUser")).thenReturn(5L);

        mockMvc.perform(get("/api/v1/notifications/unread-count"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data").value(5));
    }

    @Test
    @DisplayName("알림 상세 조회 - 성공")
    void getNotification_success() throws Exception {
        when(notificationService.getNotification(1L, "testUser"))
                .thenReturn(NotificationDto.builder().notiSn(1L).build());

        mockMvc.perform(get("/api/v1/notifications/1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.notiSn").value(1));
        verify(notificationService).getNotification(1L, "testUser");
    }

    @Test
    @DisplayName("알림 읽음 처리 - 성공")
    void markAsRead_success() throws Exception {
        mockMvc.perform(post("/api/v1/notifications/1/read"))
                .andExpect(status().isOk());
        
        verify(notificationService).markAsRead(1L, "testUser");
    }

    @Test
    @DisplayName("수신 설정 조회는 로그인한 사람의 설정을 분류별로 준다")
    void getSettings_success() throws Exception {
        when(notificationSettingService.getSettings("testUser")).thenReturn(List.of(new NotificationSettingGroupDto("NOTE", "쪽지",
                List.of(new NotificationSettingItemDto("NOTE_ARRIVED", "새 쪽지", "쪽지를 받은 때", true, false)))));

        mockMvc.perform(get("/api/v1/notifications/settings"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].categoryNm").value("쪽지"))
                .andExpect(jsonPath("$.data[0].items[0].declinable").value(true))
                .andExpect(jsonPath("$.data[0].items[0].received").value(false));
    }

    @Test
    @DisplayName("수신 설정 변경은 본문의 종류 하나를 로그인한 사람의 설정으로 바꾼다")
    void changeSetting_success() throws Exception {
        mockMvc.perform(put("/api/v1/notifications/settings")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"notiSeCd\":\"NOTE_ARRIVED\",\"received\":false}"))
                .andExpect(status().isOk());
        verify(notificationSettingService).change("testUser", new NotificationSettingRequest("NOTE_ARRIVED", false));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {
            "{\"received\":false}", "{\"notiSeCd\":\" \",\"received\":false}", "{\"notiSeCd\":\"NOTE_ARRIVED\"}",
            "{\"notiSeCd\":\"ABCDEFGHIJKLM\",\"received\":true}"})
    @DisplayName("종류나 받을지 여부가 빠진 설정 변경은 거부한다. 빠진 값을 끄기로 읽으면 묻지 않은 알림이 꺼진다")
    void changeSettingRejectsIncompleteBody(String body) throws Exception {
        mockMvc.perform(put("/api/v1/notifications/settings").contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(notificationSettingService);
    }

    @Test
    @DisplayName("알림 등록 - 성공")
    void createNotification_success() throws Exception {
        NotificationDto dto = NotificationDto.builder().notiTtlNm("Title").build();
        when(notificationService.createNotification(eq("testUser"), any())).thenReturn(2L);

        mockMvc.perform(post("/api/v1/notifications")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data").value(2));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.NullAndEmptySource
    @org.junit.jupiter.params.provider.ValueSource(strings = {" "})
    @DisplayName("알림 등록은 비어 있는 제목을 거부한다")
    void createRejectsMissingTitle(String title) throws Exception {
        NotificationDto dto = NotificationDto.builder().notiTtlNm(title).build();
        mockMvc.perform(post("/api/v1/notifications")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(dto)))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(notificationService);
    }

    @Test
    @DisplayName("알림 등록에서 클라이언트가 보낸 서버 소유 필드는 무시한다")
    void createIgnoresServerOwnedFields() throws Exception {
        mockMvc.perform(post("/api/v1/notifications")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"notiTtlNm":"Title","notiSn":999,"rcvrId":"anotherUser",
                         "readYn":"Y","notiIvlVal":"forged","notiSeCd":"APRV_TODO","categoryNm":"결재",
                         "notiDt":"2000-01-01T00:00:00","crtDt":"2000-01-01T00:00:00"}
                        """))
                .andExpect(status().isCreated());
        verify(notificationService).createNotification(eq("testUser"), argThat(dto ->
                dto.getNotiSn() == null && dto.getRcvrId() == null && dto.getReadYn() == null
                        && dto.getNotiIvlVal() == null && dto.getNotiSeCd() == null && dto.getCategoryNm() == null && dto.getNotiDt() == null && dto.getCrtDt() == null
                        && "Title".equals(dto.getNotiTtlNm())));
    }

    @Test
    @DisplayName("알림 삭제 - 성공")
    void deleteNotification_success() throws Exception {
        mockMvc.perform(delete("/api/v1/notifications/1"))
                .andExpect(status().isOk());
        
        verify(notificationService).deleteNotification(1L, "testUser");
    }
}
