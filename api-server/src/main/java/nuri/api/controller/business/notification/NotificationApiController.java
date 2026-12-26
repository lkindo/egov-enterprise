package nuri.api.controller.business.notification;

import jakarta.validation.Valid;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.domain.common.ServerSortWhitelist;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.notification.NotificationService;
import nuri.business.service.notification.NotificationSettingService;
import nuri.business.service.notification.dto.NotificationDto;
import nuri.business.service.notification.dto.NotificationSettingGroupDto;
import nuri.business.service.notification.dto.NotificationSettingRequest;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import java.util.List;
import java.util.Map;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.web.PageableDefault;
import nuri.business.security.annotation.LoginUser;
import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@Tag(name = "Notification", description = "알림 관리 API")
@RestController
@RequestMapping("/api/v1/notifications")
@RequiredArgsConstructor
public class NotificationApiController {

    /**
     * 알림 목록 정렬 허용 목록(DEC-OPS-433). {@code ix_tb_user_noti_rcvr_crt_dt(rcvr_id, crt_dt DESC, noti_sn DESC)}
     * 가 받치는 {@code crtDt} 만 허용한다 — 기본키 단독 정렬과 미인덱스 열은 400 으로 거부한다.
     */
    private static final ServerSortWhitelist NOTIFICATION_LIST_SORT = ServerSortWhitelist.of(
            Map.of("crtDt", "crtDt"));

    private final NotificationService notificationService;
    private final NotificationSettingService notificationSettingService;

    @Operation(summary = "알림 목록 조회", description = "로그인한 사용자의 알림 목록을 페이징하여 조회합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#getNotifications')")
    public ResponseEntity<ApiResponse<PageResponse<NotificationDto>>> getNotifications(
            @LoginUser CustomUserDetails userDetails,
            @Parameter(description = "검색어") @RequestParam(required = false) String searchWrd,
            @Parameter(description = "읽음 조건(비우면 전체, N 읽지 않음, Y 읽음)") @RequestParam(required = false) String readYn,
            @Parameter(description = "분류(수신 설정 조회가 주는 category. 비우면 전체)") @RequestParam(required = false) String category,
            @Parameter(description = "정렬 기준(인덱스 허용 목록). crtDt(발생 일시)만 허용하며 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"crtDt"}))
            @RequestParam(required = false) String sortBy,
            @Parameter(description = "정렬 방향. asc 또는 desc 이며 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"asc", "desc"}))
            @RequestParam(required = false) String sortDir,
            @PageableDefault(size = 10) @UnsortedPageable Pageable requestedPage) {
        Sort sort = NOTIFICATION_LIST_SORT.resolve(sortBy, sortDir);
        boolean oldestFirst = sort.isSorted() && sort.iterator().next().isAscending();
        PageRequest pageable = PageRequests.unsorted(requestedPage);
        Page<NotificationDto> result = notificationService.getNotificationList(
                userDetails.getUsername(), searchWrd, readYn, category, oldestFirst, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "미열람 알림 수 조회", description = "읽지 않은 알림의 총 개수를 조회합니다.")
    @GetMapping("/unread-count")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#getUnreadCount')")
    public ResponseEntity<ApiResponse<Long>> getUnreadCount(
            @LoginUser CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(notificationService.getUnreadCount(userDetails.getUsername())));
    }

    @Operation(summary = "알림 수신 설정 조회", description = "이 구성의 알림 종류를 분류별로 묶어 로그인한 사용자가 받는지와 함께 돌려줍니다.")
    @GetMapping("/settings")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#getNotificationSettings')")
    public ResponseEntity<ApiResponse<List<NotificationSettingGroupDto>>> getNotificationSettings(
            @LoginUser CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(notificationSettingService.getSettings(userDetails.getUsername())));
    }

    @Operation(summary = "알림 수신 설정 변경", description = "로그인한 사용자가 알림 한 종류를 받을지 바꿉니다. 끌 수 없는 종류를 끄면 400입니다.")
    @PutMapping("/settings")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#changeNotificationSetting')")
    public ResponseEntity<ApiResponse<Void>> changeNotificationSetting(
            @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody NotificationSettingRequest request) {
        notificationSettingService.change(userDetails.getUsername(), request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "알림 상세 조회", description = "특정 알림의 상세 내용을 조회합니다.")
    @GetMapping("/{notiSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#getNotification')")
    public ResponseEntity<ApiResponse<NotificationDto>> getNotification(
            @LoginUser CustomUserDetails userDetails,
            @PathVariable Long notiSn) {
        return ResponseEntity.ok(ApiResponse.success(
                notificationService.getNotification(notiSn, userDetails.getUsername())));
    }

    @Operation(summary = "알림 읽음 처리", description = "특정 알림을 읽음 상태로 변경합니다.")
    @PostMapping("/{notiSn}/read")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#markAsRead')")
    public ResponseEntity<ApiResponse<Void>> markAsRead(
            @LoginUser CustomUserDetails userDetails,
            @PathVariable Long notiSn) {
        notificationService.markAsRead(notiSn, userDetails.getUsername());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "받은 알림 모두 읽음", description = "로그인한 사용자가 받은 읽지 않은 알림을 모두 읽음으로 바꾸고 바꾼 건수를 돌려줍니다.")
    @PostMapping("/read-all")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#markAllAsRead')")
    public ResponseEntity<ApiResponse<Integer>> markAllAsRead(
            @LoginUser CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(notificationService.markAllAsRead(userDetails.getUsername())));
    }

    @Operation(summary = "개인 알림 등록", description = "로그인한 사용자 본인의 알림을 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#createNotification')")
    public ResponseEntity<ApiResponse<Long>> createNotification(
            @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody NotificationDto request) {
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(notificationService.createNotification(userDetails.getUsername(), request)));
    }

    @Operation(summary = "알림 삭제", description = "특정 알림을 삭제합니다.")
    @DeleteMapping("/{notiSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.notification.NotificationApiController#deleteNotification')")
    public ResponseEntity<ApiResponse<Void>> deleteNotification(
            @LoginUser CustomUserDetails userDetails,
            @PathVariable Long notiSn) {
        notificationService.deleteNotification(notiSn, userDetails.getUsername());
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
