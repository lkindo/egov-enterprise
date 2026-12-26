package nuri.api.controller.business.workrequest;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.service.workrequest.RequestDeskService;
import nuri.business.service.workrequest.dto.RequestDeskDetailDto;
import nuri.business.service.workrequest.dto.RequestDeskDto;
import nuri.business.service.workrequest.dto.RequestDeskRequest;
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
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 요청 창구 관리(ADR-0078). 요청의 내용은 보이지 않고 끝나지 않은 건수만 보인다. */
@Tag(name = "Request Desk Admin", description = "요청 창구 관리 API")
@RestController
@RequestMapping("/api/v1/admin/operation/request-desks")
@RequiredArgsConstructor
public class RequestDeskAdminApiController {

    private final RequestDeskService deskService;

    @Operation(summary = "요청 창구 관리 목록", description = "사용 중인 창구를 먼저, 이름 순으로 돌려줍니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.RequestDeskAdminApiController#getRequestDesks')")
    public ResponseEntity<ApiResponse<PageResponse<RequestDeskDto>>> getRequestDesks(
            @PageableDefault(size = 10) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(deskService.getDesks(PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "요청 창구 관리 상세", description = "담당자 명단과 담당자를 넣고 뺀 최근 기록 50건을 함께 돌려줍니다.")
    @GetMapping("/{dmndCnterSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.RequestDeskAdminApiController#getRequestDesk')")
    public ResponseEntity<ApiResponse<RequestDeskDetailDto>> getRequestDesk(@PathVariable Long dmndCnterSn) {
        return ResponseEntity.ok(ApiResponse.success(deskService.getDesk(dmndCnterSn)));
    }

    @Operation(summary = "요청 창구 등록", description = "자기 자신은 담당자로 넣지 못합니다.")
    @ConflictResponse("같은 이름의 창구가 있음 (code: C008)")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.RequestDeskAdminApiController#createRequestDesk')")
    public ResponseEntity<ApiResponse<Long>> createRequestDesk(@Valid @RequestBody RequestDeskRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(deskService.createDesk(request)));
    }

    @Operation(summary = "요청 창구 수정", description = "자기 자신은 담당자로 새로 넣지 못하고, 진행 중인 요청을 맡은 담당자는 빼지 못합니다. 사용 안 함으로 바꾸면 새 요청과 넘기기를 막고 이미 받은 요청은 끝까지 처리합니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 같은 이름의 창구가 있음 (code: C008), 빼려는 담당자가 진행 중인 요청을 맡고 있음 (code: C014)")
    @PutMapping("/{dmndCnterSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.RequestDeskAdminApiController#updateRequestDesk')")
    public ResponseEntity<ApiResponse<Void>> updateRequestDesk(@PathVariable Long dmndCnterSn, @Valid @RequestBody RequestDeskRequest request) {
        deskService.updateDesk(dmndCnterSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
