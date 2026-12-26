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
import nuri.business.service.reservation.ReservationResourceService;
import nuri.business.service.reservation.dto.ReservationResourceDto;
import nuri.business.service.reservation.dto.ReservationResourceRequest;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 예약 자원 관리(ADR-0072). */
@Tag(name = "Reservation Resource Admin", description = "예약 자원 관리 API")
@RestController
@RequestMapping("/api/v1/admin/operation/resources")
@RequiredArgsConstructor
public class ReservationResourceAdminApiController {

    private final ReservationResourceService resourceService;

    @Operation(summary = "예약 자원 목록", description = "구분과 이름 순입니다. 이름의 일부로 찾을 수 있습니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationResourceAdminApiController#getReservationResources')")
    public ResponseEntity<ApiResponse<PageResponse<ReservationResourceDto>>> getReservationResources(
            @Parameter(description = "자원 구분(ROOM 회의실·VHCL 차량). 비우면 전체") @RequestParam(required = false) ReservationResourceType rsrcSeCd,
            @Parameter(description = "사용 여부(Y 사용·N 사용 안 함). 비우면 전체") @RequestParam(required = false) String useYn,
            @RequestParam(required = false) String rsrcNm,
            @PageableDefault(size = 10) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                resourceService.getResources(rsrcSeCd, useYn, rsrcNm, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "예약 자원 등록")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationResourceAdminApiController#createReservationResource')")
    public ResponseEntity<ApiResponse<Long>> createReservationResource(@Valid @RequestBody ReservationResourceRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(resourceService.createResource(request)));
    }

    @Operation(summary = "예약 자원 수정", description = "사용 안 함으로 바꾸면 새 예약과 일시 변경을 막습니다. 이미 있는 예약은 그대로 남습니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{rsrcSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.reservation.ReservationResourceAdminApiController#updateReservationResource')")
    public ResponseEntity<ApiResponse<Void>> updateReservationResource(
            @PathVariable Long rsrcSn, @Valid @RequestBody ReservationResourceRequest request) {
        resourceService.updateResource(rsrcSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
