package nuri.api.controller.business.workrequest;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.service.workrequest.WorkRequestFilter;
import nuri.business.service.workrequest.WorkRequestRecordService;
import nuri.business.service.workrequest.WorkRequestService;
import nuri.business.service.workrequest.dto.WorkRequestAssignRequest;
import nuri.business.service.workrequest.dto.WorkRequestCreateRequest;
import nuri.business.service.workrequest.dto.WorkRequestDeskDto;
import nuri.business.service.workrequest.dto.WorkRequestDto;
import nuri.business.service.workrequest.dto.WorkRequestReasonRequest;
import nuri.business.service.workrequest.dto.WorkRequestRecordDto;
import nuri.business.service.workrequest.dto.WorkRequestSummaryDto;
import nuri.business.service.workrequest.dto.WorkRequestTalkRequest;
import nuri.business.service.workrequest.dto.WorkRequestTransferRequest;
import nuri.business.service.workrequest.dto.WorkRequestUpdateRequest;
import nuri.business.service.workrequest.dto.WorkRequestVersionRequest;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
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

/** 창구로 보내는 업무 요청(ADR-0078). 볼 수 없는 요청은 없는 요청과 같은 404 로 답한다. */
@Tag(name = "Work Request", description = "업무 요청 API")
@RestController
@RequestMapping("/api/v1/work-requests")
@RequiredArgsConstructor
public class WorkRequestApiController {

    private final WorkRequestService requestService;
    private final WorkRequestRecordService recordService;

    @Operation(summary = "요청 창구 목록", description = "지금 요청을 받는 창구와 내 접수함에서 보는 창구입니다.")
    @GetMapping("/desks")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#getWorkRequestDesks')")
    public ResponseEntity<ApiResponse<List<WorkRequestDeskDto>>> getWorkRequestDesks() {
        return ResponseEntity.ok(ApiResponse.success(requestService.getDesks()));
    }

    @Operation(summary = "내 업무 요청 목록", description = "내가 한 요청을 최근 순으로 돌려줍니다.")
    @GetMapping("/mine")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#getMyWorkRequests')")
    public ResponseEntity<ApiResponse<PageResponse<WorkRequestSummaryDto>>> getMyWorkRequests(
            @Parameter(description = "상태로 거르기. OPEN 은 끝나지 않은 요청, CLOSED 는 완료·반려·취소") @RequestParam(defaultValue = "ALL") WorkRequestFilter status,
            @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                requestService.getMine(status, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "업무 요청 접수함", description = "내가 담당하는 창구의 요청입니다. 끝나지 않은 요청은 오래된 순, 끝난 요청을 함께 보면 최근 순입니다. 전체 조회 권한이 있으면 모든 창구의 요청이 보입니다.")
    @GetMapping("/inbox")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#getWorkRequestInbox')")
    public ResponseEntity<ApiResponse<PageResponse<WorkRequestSummaryDto>>> getWorkRequestInbox(
            @Parameter(description = "창구로 거르기") @RequestParam(required = false) Long dmndCnterSn,
            @Parameter(description = "상태로 거르기. OPEN 은 끝나지 않은 요청, CLOSED 는 완료·반려·취소") @RequestParam(defaultValue = "OPEN") WorkRequestFilter status,
            @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                requestService.getInbox(dmndCnterSn, status, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "업무 요청 상세", description = "요청자이거나 지금 그 창구의 담당자이거나 전체 조회 권한이 있어야 합니다. 아니면 없는 요청과 같은 404 입니다. 첨부는 요청자와 담당자에게만 싣습니다.")
    @GetMapping("/{taskDmndSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#getWorkRequest')")
    public ResponseEntity<ApiResponse<WorkRequestDto>> getWorkRequest(@PathVariable Long taskDmndSn) {
        return ResponseEntity.ok(ApiResponse.success(requestService.getRequest(taskDmndSn)));
    }

    @Operation(summary = "업무 요청", description = "창구를 골라 요청합니다. 요청자는 로그인한 사람입니다. 첨부는 다른 업무가 쓰지 않는 묶음이어야 합니다.")
    @ConflictResponse("요청을 받지 않는 창구임 (code: C014)")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#createWorkRequest')")
    public ResponseEntity<ApiResponse<Long>> createWorkRequest(@Valid @RequestBody WorkRequestCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(requestService.createRequest(request)));
    }

    @Operation(summary = "업무 요청 수정", description = "아무도 맡은 적이 없는 내 요청의 제목·내용·희망일·첨부를 고칩니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 이미 담당자가 맡은 적이 있거나 끝난 요청임 (code: C014)")
    @PutMapping("/{taskDmndSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#updateWorkRequest')")
    public ResponseEntity<ApiResponse<Void>> updateWorkRequest(@PathVariable Long taskDmndSn, @Valid @RequestBody WorkRequestUpdateRequest request) {
        requestService.updateRequest(taskDmndSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "업무 요청 취소", description = "아무도 맡은 적이 없는 내 요청을 취소합니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 이미 담당자가 맡은 적이 있거나 끝난 요청임 (code: C014)")
    @PatchMapping("/{taskDmndSn}/cancel")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#cancelWorkRequest')")
    public ResponseEntity<ApiResponse<Void>> cancelWorkRequest(@PathVariable Long taskDmndSn, @Valid @RequestBody WorkRequestVersionRequest request) {
        requestService.cancelRequest(taskDmndSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "업무 요청 맡기", description = "창구 담당자가 요청을 맡거나 같은 창구의 다른 담당자에게 맡깁니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 이미 맡고 있는 담당자이거나 끝난 요청임 (code: C014)")
    @PatchMapping("/{taskDmndSn}/assign")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#assignWorkRequest')")
    public ResponseEntity<ApiResponse<Void>> assignWorkRequest(@PathVariable Long taskDmndSn, @Valid @RequestBody WorkRequestAssignRequest request) {
        requestService.assignRequest(taskDmndSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "업무 요청 넘기기", description = "창구 담당자가 요청을 다른 창구로 넘깁니다. 넘긴 뒤에는 앞 창구의 담당자가 볼 수 없습니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 요청을 받지 않는 창구이거나 끝난 요청임 (code: C014)")
    @PatchMapping("/{taskDmndSn}/transfer")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#transferWorkRequest')")
    public ResponseEntity<ApiResponse<Void>> transferWorkRequest(@PathVariable Long taskDmndSn, @Valid @RequestBody WorkRequestTransferRequest request) {
        requestService.transferRequest(taskDmndSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "업무 요청 반려", description = "창구 담당자가 사유를 적어 반려합니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 이미 끝난 요청임 (code: C014)")
    @PatchMapping("/{taskDmndSn}/reject")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#rejectWorkRequest')")
    public ResponseEntity<ApiResponse<Void>> rejectWorkRequest(@PathVariable Long taskDmndSn, @Valid @RequestBody WorkRequestReasonRequest request) {
        requestService.rejectRequest(taskDmndSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "업무 요청 완료", description = "창구 담당자가 처리한 내용을 적어 완료합니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 아직 맡은 담당자가 없거나 끝난 요청임 (code: C014)")
    @PatchMapping("/{taskDmndSn}/complete")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#completeWorkRequest')")
    public ResponseEntity<ApiResponse<Void>> completeWorkRequest(@PathVariable Long taskDmndSn, @Valid @RequestBody WorkRequestReasonRequest request) {
        requestService.completeRequest(taskDmndSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "업무 요청 다시 열기", description = "완료한 날부터 7일 안에 요청자가 사유를 적어 다시 엽니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 완료한 요청이 아니거나, 7일이 지났거나, 처리할 담당자가 없음 (code: C014)")
    @PatchMapping("/{taskDmndSn}/reopen")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#reopenWorkRequest')")
    public ResponseEntity<ApiResponse<Void>> reopenWorkRequest(@PathVariable Long taskDmndSn, @Valid @RequestBody WorkRequestReasonRequest request) {
        requestService.reopenRequest(taskDmndSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "업무 요청의 대화와 처리 기록", description = "최근 순입니다. 볼 수 있는 조건은 상세와 같습니다.")
    @GetMapping("/{taskDmndSn}/records")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#getWorkRequestRecords')")
    public ResponseEntity<ApiResponse<PageResponse<WorkRequestRecordDto>>> getWorkRequestRecords(
            @PathVariable Long taskDmndSn, @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                recordService.getRecords(taskDmndSn, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "업무 요청에 말 남기기", description = "요청자와 창구 담당자가 씁니다. 쓰기 시작할 때 보던 창구를 함께 보냅니다.")
    @ConflictResponse("그 사이 요청이 다른 창구로 넘어감 (code: C013)")
    @PostMapping("/{taskDmndSn}/records")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#createWorkRequestTalk')")
    public ResponseEntity<ApiResponse<Long>> createWorkRequestTalk(@PathVariable Long taskDmndSn, @Valid @RequestBody WorkRequestTalkRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(recordService.talk(taskDmndSn, request)));
    }

    @Operation(summary = "업무 요청에 남긴 말 지우기", description = "자기가 쓴 말만 지웁니다. 내용은 저장소에서도 지우고, 지웠다는 사실만 남깁니다.")
    @DeleteMapping("/{taskDmndSn}/records/{recordSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.workrequest.WorkRequestApiController#deleteWorkRequestTalk')")
    public ResponseEntity<ApiResponse<Void>> deleteWorkRequestTalk(@PathVariable Long taskDmndSn, @PathVariable Long recordSn) {
        recordService.eraseTalk(taskDmndSn, recordSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
