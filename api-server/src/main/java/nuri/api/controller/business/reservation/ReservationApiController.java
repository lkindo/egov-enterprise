package nuri.api.controller.business.reservation;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.domain.reservation.ReservationResourceType;
import nuri.business.service.reservation.ReservationService;
import nuri.business.service.reservation.dto.ReservationCancelRequest;
import nuri.business.service.reservation.dto.ReservationDto;
import nuri.business.service.reservation.dto.ReservationRequest;
import nuri.business.service.reservation.dto.ReservationTimetableDto;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 회의실·차량 예약(ADR-0072). 예약자는 로그인한 사람으로 고정하고 요청으로 받지 않는다. */
@Tag(name = "Reservation", description = "회의실·차량 예약 API")
@RestController
@RequestMapping("/api/v1/reservations")
@RequiredArgsConstructor
public class ReservationApiController {

    private final ReservationService reservationService;

    @Operation(summary = "예약 시간표 조회", description = "하루 동안의 자원별 예약입니다. 남의 예약은 시간만 싣고, 예약자와 사용 목적은 전체 조회 권한이 있을 때만 싣습니다.")
    @GetMapping("/timetable")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationApiController#getReservationTimetable')")
    public ResponseEntity<ApiResponse<ReservationTimetableDto>> getReservationTimetable(
            @Parameter(description = "조회할 날짜(yyyyMMdd, 한국 날짜)") @RequestParam String ymd) {
        return ResponseEntity.ok(ApiResponse.success(reservationService.getTimetable(ymd)));
    }

    @Operation(summary = "내 예약 목록", description = "past=false 는 끝나지 않은 예약을 이른 순으로, past=true 는 끝난 예약을 최근 순으로 돌려줍니다. 취소한 예약도 들어 있습니다.")
    @GetMapping("/mine")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationApiController#getMyReservations')")
    public ResponseEntity<ApiResponse<PageResponse<ReservationDto>>> getMyReservations(
            @RequestParam(defaultValue = "false") boolean past,
            @Parameter(description = "자원 구분(ROOM 회의실·VHCL 차량). 비우면 전체") @RequestParam(required = false) ReservationResourceType rsrcSeCd,
            @Parameter(description = "취소 여부(true 취소됨·false 유효 예약). 비우면 전체") @RequestParam(required = false) Boolean cancelled,
            @Parameter(description = "자원명 또는 사용 목적 검색어") @RequestParam(required = false) String searchKeyword,
            @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                reservationService.getMyReservations(past, rsrcSeCd, cancelled, searchKeyword, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "예약 상세 조회", description = "예약자이거나 전체 조회 권한이 있어야 합니다. 아니면 없는 예약과 같은 404 입니다.")
    @GetMapping("/{rsvtSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationApiController#getReservation')")
    public ResponseEntity<ApiResponse<ReservationDto>> getReservation(@PathVariable Long rsvtSn) {
        return ResponseEntity.ok(ApiResponse.success(reservationService.getReservation(rsvtSn)));
    }

    @Operation(summary = "예약", description = "자원을 정한 시간 동안 예약합니다. 저장되면 확정입니다. 시작은 넣고 종료는 넣지 않으므로 앞 예약이 끝나는 시각에 바로 시작할 수 있습니다.")
    @ConflictResponse("그 시간에 다른 예약이 있거나 예약을 받지 않는 자원임 (code: C014)")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationApiController#createReservation')")
    public ResponseEntity<ApiResponse<Long>> createReservation(@Valid @RequestBody ReservationRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(reservationService.createReservation(request)));
    }

    @Operation(summary = "예약 변경", description = "예약자이거나 변경 대행 권한이 있어야 합니다. 이미 시작한 예약은 종료 일시와 사용 목적만 바꿀 수 있습니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 그 시간에 다른 예약이 있거나 이미 끝났거나 취소된 예약임 (code: C014)")
    @PutMapping("/{rsvtSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationApiController#updateReservation')")
    public ResponseEntity<ApiResponse<Void>> updateReservation(@PathVariable Long rsvtSn, @Valid @RequestBody ReservationRequest request) {
        reservationService.updateReservation(rsvtSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "예약 취소", description = "끝나지 않은 예약을 취소합니다. 다른 사람의 예약을 취소할 때는 사유가 필요하고, 예약자에게 알림이 갑니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 이미 끝났거나 취소된 예약임 (code: C014)")
    @PatchMapping("/{rsvtSn}/cancel")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationApiController#cancelReservation')")
    public ResponseEntity<ApiResponse<Void>> cancelReservation(@PathVariable Long rsvtSn, @Valid @RequestBody ReservationCancelRequest request) {
        reservationService.cancelReservation(rsvtSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
