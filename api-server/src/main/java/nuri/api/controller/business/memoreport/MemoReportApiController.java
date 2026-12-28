package nuri.api.controller.business.memoreport;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.business.service.memoreport.dto.MemoInstructionRequest;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.memoreport.MemoReportService;
import nuri.business.service.memoreport.dto.MemoReportDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.http.MediaType;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.web.bind.annotation.*;

@Tag(name = "MemoReport", description = "메모보고 관리 API")
@RestController
@RequestMapping("/api/v1/memo-reports")
@RequiredArgsConstructor
public class MemoReportApiController {

    private final MemoReportService memoReportService;

    @Operation(summary = "메모보고 목록 조회", description = "전체 메모보고 목록을 페이징하여 조회합니다. (관리자 전용)")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.memoreport.MemoReportApiController#getMemoReports')")
    public ResponseEntity<ApiResponse<PageResponse<MemoReportDto>>> getMemoReports(
            @RequestParam(required = false) String searchKeyword,
            @Parameter(description = "미열람 보고만 조회") @RequestParam(required = false) Boolean unreadOnly,
            @Parameter(description = "지시 여부(true 지시 있음·false 지시 없음). 비우면 전체") @RequestParam(required = false) Boolean instructed,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<MemoReportDto> result = memoReportService.getMemoReportList(searchKeyword, unreadOnly, instructed, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "나의 메모보고 목록 조회", description = "내가 작성한 메모보고 목록을 조회합니다.")
    @GetMapping("/my")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.memoreport.MemoReportApiController#getMyReports')")
    public ResponseEntity<ApiResponse<PageResponse<MemoReportDto>>> getMyReports(
            @AuthenticationPrincipal UserDetails userDetails,
            @RequestParam(required = false) String searchKeyword,
            @Parameter(description = "미열람 보고만 조회") @RequestParam(required = false) Boolean unreadOnly,
            @Parameter(description = "지시 여부(true 지시 있음·false 지시 없음). 비우면 전체") @RequestParam(required = false) Boolean instructed,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<MemoReportDto> result = memoReportService.getMyReportList(userDetails.getUsername(), searchKeyword, unreadOnly, instructed, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "수신 메모보고 목록 조회", description = "나에게 수신된 메모보고 목록을 조회합니다.")
    @GetMapping("/received")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.memoreport.MemoReportApiController#getReceivedReports')")
    public ResponseEntity<ApiResponse<PageResponse<MemoReportDto>>> getReceivedReports(
            @AuthenticationPrincipal UserDetails userDetails,
            @RequestParam(required = false) String searchKeyword,
            @Parameter(description = "미열람 보고만 조회") @RequestParam(required = false) Boolean unreadOnly,
            @Parameter(description = "지시 여부(true 지시 있음·false 지시 없음). 비우면 전체") @RequestParam(required = false) Boolean instructed,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<MemoReportDto> result = memoReportService.getReceivedReportList(userDetails.getUsername(), searchKeyword, unreadOnly, instructed, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "메모보고 상세 조회", description = "메모보고 상세 정보를 조회합니다.")
    @GetMapping("/{memoRptSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.memoreport.MemoReportApiController#getMemoReport')")
    public ResponseEntity<ApiResponse<MemoReportDto>> getMemoReport(
            @Parameter(description = "메모보고 일련번호") @PathVariable Long memoRptSn) {
        return ResponseEntity.ok(ApiResponse.success(memoReportService.getMemoReport(memoRptSn)));
    }

    @Operation(summary = "메모보고 등록", description = "새로운 메모보고를 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.memoreport.MemoReportApiController#createMemoReport')")
    public ResponseEntity<ApiResponse<Long>> createMemoReport(
            @AuthenticationPrincipal UserDetails userDetails,
            @Valid @RequestBody MemoReportDto dto) {
        Long memoRptSn = memoReportService.createMemoReport(userDetails.getUsername(), dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(memoRptSn));
    }

    @Operation(summary = "메모보고 수정", description = "기존 메모보고를 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{memoRptSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.memoreport.MemoReportApiController#updateMemoReport')")
    public ResponseEntity<ApiResponse<Void>> updateMemoReport(
            @AuthenticationPrincipal UserDetails userDetails,
            @PathVariable Long memoRptSn,
            @Valid @RequestBody MemoReportDto dto) {
        memoReportService.updateMemoReport(
                memoRptSn, nuri.business.security.util.SecurityUtil.resolveAuditActor(userDetails), dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "지시사항 업데이트", description = "메모보고에 대한 지시사항을 업데이트합니다.")
    @PatchMapping(value = "/{memoRptSn}/instr-cn", consumes = MediaType.APPLICATION_JSON_VALUE)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.memoreport.MemoReportApiController#updateDrctMatter')")
    public ResponseEntity<ApiResponse<Void>> updateDrctMatter(
            @PathVariable Long memoRptSn,
            @Valid @RequestBody MemoInstructionRequest request) {
        memoReportService.updateDrctMatter(memoRptSn, request.getDrctnMttr(), request.getInstructionReadToken());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "메모보고 삭제", description = "지시가 달린 보고는 전체 삭제 권한이 있어야 삭제할 수 있습니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("지시가 달린 보고 (code: C014), 읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{memoRptSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.memoreport.MemoReportApiController#deleteMemoReport')")
    public ResponseEntity<ApiResponse<Void>> deleteMemoReport(
            @PathVariable Long memoRptSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        memoReportService.deleteMemoReport(memoRptSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
