package nuri.api.controller.business.approval;

import nuri.business.service.informalsanction.form.ApprovalFormDefinition;
import nuri.api.controller.business.approval.dto.ApprovalConfirmRequest;
import nuri.api.controller.business.approval.dto.ApprovalDraftRequest;
import nuri.api.controller.business.approval.dto.ApprovalResubmissionRequest;
import nuri.api.controller.business.approval.dto.ApproverCheckRequest;
import nuri.api.controller.business.approval.dto.ApproverReplaceRequest;
import nuri.api.controller.business.approval.dto.ApprovalSupplementAnswerRequest;
import nuri.api.controller.business.approval.dto.ApprovalSupplementRequest;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.domain.common.ServerSortWhitelist;
import nuri.business.security.annotation.LoginUser;
import nuri.business.service.code.dto.CommonCodeDto;
import nuri.business.service.informalsanction.ApprovalLineAssistService;
import nuri.business.service.informalsanction.ApprovalListFilter;
import nuri.business.service.informalsanction.ApprovalSavedLineService;
import nuri.business.service.informalsanction.ApprovalTemporaryDraftService;
import nuri.business.service.informalsanction.InformalSanctionService;
import nuri.business.service.informalsanction.dto.ApprovalReferenceAddRequest;
import nuri.business.service.informalsanction.dto.ApprovalSavedLineDto;
import nuri.business.service.informalsanction.dto.ApprovalSavedLineRequest;
import nuri.business.service.informalsanction.dto.ApprovalSavedLineSummaryDto;
import nuri.business.service.informalsanction.dto.ApprovalSearchItemDto;
import nuri.business.service.informalsanction.dto.ApprovalSuggestionsDto;
import nuri.business.service.informalsanction.dto.ApprovalTemporaryDraftDto;
import nuri.business.service.informalsanction.dto.ApprovalTemporaryDraftRequest;
import nuri.business.service.informalsanction.dto.ApprovalTemporaryDraftSummaryDto;
import nuri.business.service.informalsanction.dto.ApproverProfileDto;
import nuri.business.service.informalsanction.dto.InformalSanctionDto;
import nuri.foundation.core.annotation.SensitiveOperation;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Size;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;

@Tag(name = "Approval", description = "Unified Electronic Approval APIs")
@RestController
@RequestMapping("/api/v1/approvals")
@RequiredArgsConstructor
public class ApprovalApiController {

    private final InformalSanctionService approvalService;
    private final ApprovalLineAssistService lineAssistService;
    private final ApprovalTemporaryDraftService temporaryDraftService;
    private final ApprovalSavedLineService savedLineService;

    @Operation(summary = "Get Approval Detail", description = "참여한 결재의 내용·단계·처리 이력을 조회합니다. 결재자는 참여한 차수만 보고, "
            + "기안자와 참조자는 모든 차수를 봅니다(참조자는 한 번 지정되면 반려·회수·승인 뒤에도, 재상신에서 빠져도 계속 읽습니다). "
            + "참조자 목록(references)은 보는 사람이 볼 수 있는 가장 높은 차수까지 지정된 사람을 사람마다 한 줄(그 사람에게 보이는 "
            + "가장 최근 지정)로 싣고, 참조자에게는 처리 힌트가 모두 거짓입니다. "
            + "신청자·결재선·참조자가 아니면 404 입니다.")
    @GetMapping("/{id}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getApprovalDetail')")
    public ResponseEntity<ApiResponse<InformalSanctionDto>> getApprovalDetail(
            @PathVariable Long id, @LoginUser CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(approvalService.getInformalSanction(id, userDetails.getEsntlId())));
    }

    /**
     * 결재 목록 정렬 허용 목록(GAP-UI-001). 결재 표는 기본키 인덱스만 있어 그 밖의 열 정렬은 전체 정렬이다 — 결재번호(ifmlAtrzSn)만
     * 받고, 비우면 최신 결재번호 순이다. 그 밖은 400 이다.
     */
    private static final ServerSortWhitelist APPROVAL_LIST_SORT =
            ServerSortWhitelist.of(Map.of("ifmlAtrzSn", "ifmlAtrzSn"));

    private static Sort approvalSort(String sortBy, String sortDir) {
        var sort = APPROVAL_LIST_SORT.resolve(sortBy, sortDir);
        return sort.isSorted() ? sort : Sort.by(Sort.Direction.DESC, "ifmlAtrzSn");
    }

    @Operation(summary = "Get Pending Approvals (Inbox)",
            description = "결재자 본인에게 온 결재 중 **대기(신청) 상태**만 조회합니다. 처리 완료 건은 제외됩니다. "
                    + "제목 검색어(keyword)와 요청일 기간(fromYmd·toYmd, yyyyMMdd 또는 yyyy-MM-dd)으로 좁힐 수 있고, 형식이 틀리거나 역순이면 400 입니다.")
    @GetMapping("/pending")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getPending')")
    public ResponseEntity<ApiResponse<PageResponse<InformalSanctionDto>>> getPending(
            @LoginUser CustomUserDetails userDetails,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String fromYmd,
            @RequestParam(required = false) String toYmd,
            @RequestParam(required = false) String sortBy,
            @RequestParam(required = false) String sortDir,
            @PageableDefault @UnsortedPageable Pageable pageable) {
        Page<InformalSanctionDto> result = approvalService.getPendingApprovalList(userDetails.getEsntlId(),
                ApprovalListFilter.of(keyword, fromYmd, toYmd, null),
                PageRequests.unsorted(pageable).withSort(approvalSort(sortBy, sortDir)));
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    /**
     * 내가 <b>올린</b> 결재(신청자 기준). 이름이 'history' 인 것은 종전 계약의 잔재이며,
     * 결재자로서 처리한 이력이 아니다 — 그 목록은 {@link #getProcessed} 다.
     */
    @Operation(summary = "Get My Submitted Approvals",
            description = "내가 신청자인 결재 목록입니다(대기·승인·반려 전부). 결재자로서 처리한 이력은 /processed 입니다. "
                    + "제목 검색어·요청일 기간·문서 상태(status: A 대기·C 승인·R 반려·W 회수)로 좁힐 수 있습니다.")
    @GetMapping("/my")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getMyHistory')")
    public ResponseEntity<ApiResponse<PageResponse<InformalSanctionDto>>> getMyHistory(
            @LoginUser CustomUserDetails userDetails,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String fromYmd,
            @RequestParam(required = false) String toYmd,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String sortBy,
            @RequestParam(required = false) String sortDir,
            @PageableDefault @UnsortedPageable Pageable pageable) {
        Page<InformalSanctionDto> result = approvalService.getInformalSanctionList(userDetails.getEsntlId(),
                ApprovalListFilter.of(keyword, fromYmd, toYmd, status),
                PageRequests.unsorted(pageable).withSort(approvalSort(sortBy, sortDir)));
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "Get Approvals I Processed",
            description = "결재자 본인이 이미 **승인·반려한** 결재만 조회합니다. 대기 건은 /pending 입니다. "
                    + "제목 검색어·요청일 기간·문서의 지금 상태(status)로 좁힐 수 있습니다.")
    @GetMapping("/processed")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getProcessed')")
    public ResponseEntity<ApiResponse<PageResponse<InformalSanctionDto>>> getProcessed(
            @LoginUser CustomUserDetails userDetails,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String fromYmd,
            @RequestParam(required = false) String toYmd,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String sortBy,
            @RequestParam(required = false) String sortDir,
            @PageableDefault @UnsortedPageable Pageable pageable) {
        Page<InformalSanctionDto> result = approvalService.getProcessedApprovalList(userDetails.getEsntlId(),
                ApprovalListFilter.of(keyword, fromYmd, toYmd, status),
                PageRequests.unsorted(pageable).withSort(approvalSort(sortBy, sortDir)));
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "Search My Approvals",
            description = "내가 올린·처리할(오늘의 대리결재 포함)·처리한·참조된 결재를 제목과 문서 번호로 찾습니다. 아직 내 차례가 오지 않은 "
                    + "문서는 나오지 않습니다. 검색어는 2자 이상이며(모자라면 빈 목록) 최근 요청일 순으로 최대 10건입니다.")
    @GetMapping("/search")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#searchApprovals')")
    public ResponseEntity<ApiResponse<List<ApprovalSearchItemDto>>> searchApprovals(
            @LoginUser CustomUserDetails userDetails,
            @RequestParam @Size(max = 200) String keyword) {
        return ResponseEntity.ok(ApiResponse.success(approvalService.searchApprovals(userDetails.getEsntlId(), keyword)));
    }

    /**
     * 참조된 결재 — 내가 참조자로 지정된 문서. 참조는 추가만 하므로 문서가 반려·회수·승인돼도, 재상신에서
     * 빠져도 남는다. 참조자는 결재하지 않으므로 대기함·처리함·대기 건수에 섞이지 않는다.
     */
    @Operation(summary = "Get Approvals I Was Referenced On",
            description = "내가 참조자로 지정된 결재를 조회합니다(모든 상태). 참조자는 읽기만 하며 처리 힌트는 모두 거짓입니다. "
                    + "제목 검색어·요청일 기간·문서의 지금 상태(status: A 대기·C 승인·R 반려·W 회수)로 좁힐 수 있습니다.")
    @GetMapping("/referenced")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getReferenced')")
    public ResponseEntity<ApiResponse<PageResponse<InformalSanctionDto>>> getReferenced(
            @LoginUser CustomUserDetails userDetails,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String fromYmd,
            @RequestParam(required = false) String toYmd,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String sortBy,
            @RequestParam(required = false) String sortDir,
            @PageableDefault @UnsortedPageable Pageable pageable) {
        Page<InformalSanctionDto> result = approvalService.getReferencedApprovalList(userDetails.getEsntlId(),
                ApprovalListFilter.of(keyword, fromYmd, toYmd, status),
                PageRequests.unsorted(pageable).withSort(approvalSort(sortBy, sortDir)));
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "Get Approval Task Types",
            description = "기안 시 고르는 업무 구분(공통코드 COM075 의 사용 중 상세코드)입니다. 등록된 코드가 없으면 빈 목록입니다.")
    @GetMapping("/task-types")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getTaskTypes')")
    public ResponseEntity<ApiResponse<List<CommonCodeDto>>> getTaskTypes() {
        return ResponseEntity.ok(ApiResponse.success(approvalService.getTaskTypes()));
    }

    @Operation(summary = "Get Approval Input Forms",
            description = "기안할 때 고를 수 있는 입력 양식과 항목의 정의입니다(휴가 신청, 지출 신청). 화면은 이 정의로 입력칸을 그리고, "
                    + "상신할 때 formSeCd 와 formValues 로 보냅니다. 양식을 고르지 않으면 제목과 본문으로 쓰는 문서입니다.")
    @GetMapping("/forms")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getForms')")
    public ResponseEntity<ApiResponse<List<ApprovalFormDefinition>>> getForms() {
        return ResponseEntity.ok(ApiResponse.success(approvalService.getForms()));
    }

    @Operation(summary = "End Leave Absence",
            description = "신청자가 승인된 휴가의 부재 표시를 거둡니다(휴가를 미루거나 나와서 일하는 경우). 결재 문서와 승인 기록은 바뀌지 않습니다. "
                    + "본인이 올린 문서가 아니면 404, 거둘 부재 표시가 없으면 409 입니다.")
    @DeleteMapping("/{id}/absence")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#endLeaveAbsence')")
    public ResponseEntity<ApiResponse<Void>> endLeaveAbsence(@PathVariable Long id) {
        approvalService.endAbsence(id);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** 결재 기안(상신). 신청자는 요청 본문이 아니라 인증 주체다. */
    @Operation(summary = "Create Approval Draft",
            description = "현재 사용자를 신청자로 결재를 상신합니다. 업무 구분은 /task-types 의 코드여야 하고 결재자는 사용자 검색의 esntlId 입니다. "
                    + "임시저장을 이어 써서 올리면 temporaryDraftSn·temporaryDraftVersion 을 함께 보냅니다 — 상신과 같은 트랜잭션에서 "
                    + "그 임시저장을 지우며, 이미 상신했거나 버전이 다르면 409, 둘 중 하나만 보내면 400 입니다. 상신이 실패하면 임시저장은 남습니다. "
                    + "참조자(references)를 함께 지정할 수 있습니다 — 사용 중이고 결재 조회 권한이 있는 사람만, 결재선과 겹치지 않게 20명까지이며 "
                    + "지정된 사람은 그 문서를 계속 읽고(되돌릴 수 없습니다), 참조 알림을 끄지 않았으면 알림을 받습니다.")
    @nuri.api.support.ConflictResponse("함께 보낸 임시저장을 이미 상신했거나 그 버전이 다름")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#createApproval')")
    public ResponseEntity<ApiResponse<Long>> createApproval(
            @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody ApprovalDraftRequest request,
            @RequestParam(required = false) Long temporaryDraftSn,
            @RequestParam(required = false) Integer temporaryDraftVersion) {
        InformalSanctionDto draft = draftDto(request, userDetails.getEsntlId());
        // 임시저장 참조는 상신 요청 본문에 두지 않는다 — 본문을 상속하는 재상신 요청에 새지 않게 쿼리로 받는다.
        //   둘 중 하나라도 오면 임시저장 서비스가 둘 다 있는지·값이 맞는지 보고, 같은 트랜잭션에서 소비한 뒤 상신한다.
        //   ⚠ 이 두 파라미터에 제약 어노테이션(@Positive 등)을 달지 않는다 — 하나라도 달리면 Spring 7 이 메서드 검증을 켜고
        //   본문의 @Valid 검증까지 HandlerMethodValidationException 으로 옮겨, 상신 폼이 받는 필드별 오류(errors[].field)가
        //   사라진다. 값 검사는 서비스가 한다.
        Long id = temporaryDraftSn == null && temporaryDraftVersion == null
                ? approvalService.registerInformalSanction(draft, request.getStages(), request.getReferences())
                : temporaryDraftService.submitWithTemporaryDraft(draft, request.getStages(), request.getReferences(),
                        temporaryDraftSn, temporaryDraftVersion);
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(id));
    }

    @Operation(summary = "Resubmit Approval", description = "기안자 본인이 반려·회수된 문서를 수정하여 다시 상신합니다. 이전 차수의 내용과 처리는 보존됩니다. "
            + "참조자(references)를 지정할 수 있습니다 — 보낸 사람은 새 차수의 참조자가 되고(이전 차수 참조자를 다시 보내면 알림 없이 이 "
            + "차수의 지정이 됩니다), 빼도 그 사람은 이전 차수의 지정으로 계속 읽습니다(참조는 추가만 합니다).")
    @PostMapping("/{id}/resubmissions")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#resubmitApproval')")
    public ResponseEntity<ApiResponse<Long>> resubmitApproval(
            @PathVariable Long id, @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody ApprovalResubmissionRequest request) {
        approvalService.resubmitInformalSanction(id, draftDto(request, userDetails.getEsntlId()),
                request.getVersion(), request.getStages(), request.getReferences());
        return ResponseEntity.ok(ApiResponse.success(id));
    }

    /**
     * 지금 차례인 결재자가 참조자를 더한다. 기안자가 이 차수에 참조자를 지정하지 않았을 때만이며, 되돌릴 수
     * 없으므로 읽은 버전이 필수다. 경로 변수에 제약 어노테이션을 달지 않는다 — 본문 필드 오류(errors[].field)가 메서드 검증으로
     * 옮겨 사라진다(Spring 7, 상신 핸들러의 주석과 같은 이유).
     */
    @Operation(summary = "Add Approval References",
            description = "지금 차례인 결재자가 참조자를 더합니다. 아직 차례가 아니면 403, 이미 처리했거나 기안자가 이 차수에 참조자를 지정했거나 "
                    + "문서가 진행 중이 아니거나 버전이 다르면 409 입니다. 사용 중이고 결재 조회 권한이 있는 사람만, 결재선과 겹치지 않게 한 문서에 "
                    + "서로 다른 사람 20명까지이며 이 차수에 이미 참조자인 사람은 무시합니다. 지금 차수에 새로 지정한 사람 수를 돌려주고, 이 "
                    + "문서에 처음 참조되는 사람에게 알림이 갑니다(참조 알림을 끈 사람 제외). 되돌릴 수 없습니다.")
    @nuri.api.support.ConflictResponse("이미 처리했거나, 기안자가 이 차수에 참조자를 지정했거나, 문서가 진행 중이 아니거나, 버전이 다름")
    @PostMapping("/{id}/references")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#addReferences')")
    public ResponseEntity<ApiResponse<Integer>> addReferences(@PathVariable Long id,
            @Valid @RequestBody ApprovalReferenceAddRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                approvalService.addReferences(id, request.getReferences(), request.getVersion())));
    }

    @Operation(summary = "Confirm Approval (Approve/Reject)",
            description = "지금 차례인 결재자가 승인·반려합니다. 차례인 결재자가 오늘 부재 기간에 결재를 맡긴 대리결재자는 그 줄을 대신 "
                    + "결정합니다(onBehalfOf 로 원결재자를 고릅니다). 대신 결정한 줄에는 원결재자와 결정한 사람이 따로 남고, 민감 작업 감사 "
                    + "원장에 기록되며 원결재자에게 알림이 갑니다. 기안자이거나 같은 차수 결재선에 있는 사람은 대신 결정할 수 없고, 기간이 "
                    + "끝났거나 맡기지 않은 사람은 403 입니다.")
    @SensitiveOperation("결재 처리(승인·반려)")
    @nuri.api.support.ConflictResponse("이미 처리한 결재이거나 문서 버전이 다름 (code: C013)")
    @PutMapping("/{id}/confirm")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#confirm')")
    public ResponseEntity<ApiResponse<Void>> confirm(
            @PathVariable Long id,
            @Valid @RequestBody ApprovalConfirmRequest request) {
        approvalService.confirmInformalSanction(id, request.getStatus(), request.getReason(), request.getVersion(),
                request.getOnBehalfOf(), request.getFormToken());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** The service checks ownership and retains the document and completed decisions on withdrawal. */
    @Operation(summary = "Cancel My Approval Draft",
            description = "신청자 본인이 상신한 결재 중 대기(신청) 상태인 건을 취소(철회)합니다. "
                    + "내용과 처리 이력은 보존됩니다. 신청자 본인만 가능하며 관리자도 대리 회수할 수 없습니다. "
                    + "상세·목록에서 받은 버전(version)이 필수이며 없으면 400, 다르면 409 입니다.")
    @nuri.api.support.ConflictResponse("상세·목록에서 받은 버전과 다름")
    @DeleteMapping("/{id}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#cancelApproval')")
    public ResponseEntity<ApiResponse<Void>> cancelApproval(@PathVariable Long id,
            // 다른 결재 쓰기(승인·재상신·보완·결재자 교체·참조자 추가)처럼 읽은 버전을 필수로 받는다 —
            //   선택이면 버전 없이 보낸 회수가 그 사이 바뀐 문서를 대조 없이 닫는다.
            @RequestParam @Min(0) Integer version) {
        approvalService.deleteInformalSanction(id, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** 내가 올린 결재에서 다시 쓴 결재선과 최근 결재자를 제안한다. */
    @Operation(summary = "Get Approval Line Suggestions",
            description = "내가 올린 결재에서 업무 구분(taskSeCd)별로 다시 쓴 결재선(많이 쓴 순 최대 3개), 다른 업무 구분의 결재선, "
                    + "최근 결재자(최대 8명)를 돌려줍니다. 사람마다 결재자로 고를 수 있는지(본인·사용 중·결재 권한)와 부재 여부를 싣습니다.")
    @GetMapping("/line-suggestions")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getLineSuggestions')")
    public ResponseEntity<ApiResponse<ApprovalSuggestionsDto>> getLineSuggestions(
            @LoginUser CustomUserDetails userDetails,
            @RequestParam(required = false) @Size(max = 12) String taskSeCd) {
        return ResponseEntity.ok(ApiResponse.success(lineAssistService.getSuggestions(userDetails.getEsntlId(), taskSeCd)));
    }

    /** 고르려는 사람이 결재자가 될 수 있는지 상신 전에 알려 준다. 판정은 상신 때 서버 검사와 같다. */
    @Operation(summary = "Check Approver Eligibility",
            description = "사람마다 결재자로 고를 수 있는지 돌려줍니다(SELF·INACTIVE·NO_PERMISSION·NOT_FOUND). "
                    + "사용 중이 아니거나 없는 계정은 이름을 싣지 않습니다. 최대 50명입니다.")
    @PostMapping("/approver-checks")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#checkApprovers')")
    public ResponseEntity<ApiResponse<List<ApproverProfileDto>>> checkApprovers(
            @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody ApproverCheckRequest request) {
        return ResponseEntity.ok(ApiResponse.success(lineAssistService.checkApprovers(userDetails.getEsntlId(),
                request.getApproverIds())));
    }

    /**
     * 상신하지 않은 기안의 서버 임시저장. 기안자 본인만 읽고 고치며(관리자 열람 없음),
     * 남의 번호는 없는 번호와 같이 404 다. 결재 표에 들어가지 않으므로 대기함·알림·통계·결재선 제안에 섞이지 않는다.
     */
    @Operation(summary = "List Approval Temporary Drafts",
            description = "내가 임시저장한 기안 목록입니다(최근에 고친 순, 최대 20건). 본문과 결재선은 싣지 않으며 결재선에 든 사람 수만 돌려줍니다.")
    @GetMapping("/temporary-drafts")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getApprovalTemporaryDrafts')")
    public ResponseEntity<ApiResponse<List<ApprovalTemporaryDraftSummaryDto>>> getApprovalTemporaryDrafts(
            @LoginUser CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(temporaryDraftService.getTemporaryDrafts(userDetails.getEsntlId())));
    }

    @Operation(summary = "Get Approval Temporary Draft",
            description = "임시저장한 기안 하나를 이어 쓰려고 엽니다. 결재선의 사람마다 지금 결재자로 고를 수 있는지(SELF·INACTIVE·NO_PERMISSION·NOT_FOUND)를 "
                    + "싣고, 사용 중이 아니거나 없는 계정은 이름을 싣지 않습니다. 내 임시저장이 아니면 404 입니다.")
    @GetMapping("/temporary-drafts/{temporaryDraftSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getApprovalTemporaryDraft')")
    public ResponseEntity<ApiResponse<ApprovalTemporaryDraftDto>> getApprovalTemporaryDraft(
            @PathVariable Long temporaryDraftSn, @LoginUser CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(
                temporaryDraftService.getTemporaryDraft(userDetails.getEsntlId(), temporaryDraftSn)));
    }

    @Operation(summary = "Create Approval Temporary Draft",
            description = "작성 중인 기안을 임시저장합니다. 업무 구분·제목·본문·결재선 중 하나는 있어야 하고, 결재자가 없는 단계는 받지 않습니다. "
                    + "결재자 자격은 저장할 때 보지 않습니다. 한 사람이 20건까지 둘 수 있으며 넘으면 409(C014) 입니다. 알림은 나가지 않습니다.")
    @nuri.api.support.ConflictResponse("한 사람당 임시저장 20건을 넘음 (code: C014)")
    @PostMapping("/temporary-drafts")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#createApprovalTemporaryDraft')")
    public ResponseEntity<ApiResponse<ApprovalTemporaryDraftSummaryDto>> createApprovalTemporaryDraft(
            @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody ApprovalTemporaryDraftRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(
                temporaryDraftService.createTemporaryDraft(userDetails.getEsntlId(), request)));
    }

    @Operation(summary = "Update Approval Temporary Draft",
            description = "임시저장한 기안의 내용과 결재선을 통째로 바꿉니다. 읽은 버전(version)이 필수이며 다르면 409(C013) 입니다. "
                    + "저장할 때마다 버전이 오르고, 응답의 버전으로 다음 저장·상신을 합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/temporary-drafts/{temporaryDraftSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#updateApprovalTemporaryDraft')")
    public ResponseEntity<ApiResponse<ApprovalTemporaryDraftSummaryDto>> updateApprovalTemporaryDraft(
            @PathVariable Long temporaryDraftSn, @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody ApprovalTemporaryDraftRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                temporaryDraftService.updateTemporaryDraft(userDetails.getEsntlId(), temporaryDraftSn, request)));
    }

    @Operation(summary = "Delete Approval Temporary Draft",
            description = "임시저장한 기안을 지웁니다. 되살릴 수 없습니다. 내 임시저장이 아니면 404 입니다.")
    @DeleteMapping("/temporary-drafts/{temporaryDraftSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#deleteApprovalTemporaryDraft')")
    public ResponseEntity<ApiResponse<Void>> deleteApprovalTemporaryDraft(
            @PathVariable Long temporaryDraftSn, @LoginUser CustomUserDetails userDetails) {
        temporaryDraftService.deleteTemporaryDraft(userDetails.getEsntlId(), temporaryDraftSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /**
     * 나의 결재선. 주인 본인만 읽고 고치며(관리자 열람 없음), 남의 번호는 없는 번호와 같이 404 다.
     * 결재자 자격(본인 아님·사용 중·결재 권한)은 저장할 때와 불러올 때 모두 판정한다. 결재 표에 들어가지 않으므로 대기함·알림·
     * 통계·결재선 제안에 섞이지 않는다.
     */
    @Operation(summary = "List Approval Saved Lines",
            description = "내가 저장한 결재선 목록입니다(이름 순, 최대 20개). 결재자는 싣지 않고 단계·결재자 수만 돌려줍니다.")
    @GetMapping("/saved-lines")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getApprovalSavedLines')")
    public ResponseEntity<ApiResponse<List<ApprovalSavedLineSummaryDto>>> getApprovalSavedLines(
            @LoginUser CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(savedLineService.getSavedLines(userDetails.getEsntlId())));
    }

    @Operation(summary = "Get Approval Saved Line",
            description = "저장한 결재선 하나를 불러옵니다. 지금 결재자로 지정할 수 있는 사람만 싣고, 그사이 사용 중지됐거나 결재 권한을 잃은 "
                    + "사람은 이름 없이 빼서 그 수(droppedApproverCount)와 사람이 모두 빠진 단계 수(droppedStageCount)를 돌려줍니다. "
                    + "내 결재선이 아니면 404 입니다.")
    @GetMapping("/saved-lines/{savedLineSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#getApprovalSavedLine')")
    public ResponseEntity<ApiResponse<ApprovalSavedLineDto>> getApprovalSavedLine(
            @PathVariable Long savedLineSn, @LoginUser CustomUserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(savedLineService.getSavedLine(userDetails.getEsntlId(), savedLineSn)));
    }

    @Operation(summary = "Create Approval Saved Line",
            description = "지금 결재선을 이름을 붙여 저장합니다. 결재자가 모두 지금 결재자로 지정할 수 있는 사람(본인 아님·사용 중·결재 권한)이어야 하며, "
                    + "아니면 400 입니다. 한 사람이 20개까지 둘 수 있으며 넘으면 409(C014), 같은 이름이 있으면 409(C008) 입니다.")
    @nuri.api.support.ConflictResponse("한 사람당 결재선 20개를 넘음 (code: C014) 또는 같은 이름이 있음 (code: C008)")
    @PostMapping("/saved-lines")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#createApprovalSavedLine')")
    public ResponseEntity<ApiResponse<ApprovalSavedLineSummaryDto>> createApprovalSavedLine(
            @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody ApprovalSavedLineRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(savedLineService.createSavedLine(userDetails.getEsntlId(), request)));
    }

    @Operation(summary = "Update Approval Saved Line",
            description = "저장한 결재선의 이름과 결재선을 통째로 바꿉니다(덮어쓰기). 저장과 같은 자격 검사를 지나야 하며, 다른 결재선과 이름이 "
                    + "겹치면 409(C008) 입니다. 내 결재선이 아니면 404 입니다.")
    @nuri.api.support.ConflictResponse("다른 결재선과 이름이 겹침 (code: C008)")
    @PutMapping("/saved-lines/{savedLineSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#updateApprovalSavedLine')")
    public ResponseEntity<ApiResponse<ApprovalSavedLineSummaryDto>> updateApprovalSavedLine(
            @PathVariable Long savedLineSn, @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody ApprovalSavedLineRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                savedLineService.updateSavedLine(userDetails.getEsntlId(), savedLineSn, request)));
    }

    @Operation(summary = "Delete Approval Saved Line",
            description = "저장한 결재선을 지웁니다. 되살릴 수 없습니다. 내 결재선이 아니면 404 입니다.")
    @DeleteMapping("/saved-lines/{savedLineSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#deleteApprovalSavedLine')")
    public ResponseEntity<ApiResponse<Void>> deleteApprovalSavedLine(
            @PathVariable Long savedLineSn, @LoginUser CustomUserDetails userDetails) {
        savedLineService.deleteSavedLine(userDetails.getEsntlId(), savedLineSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "Remind Current Approvers",
            description = "기안자가 지금 차례인 결재자에게 재알림을 보냅니다. 같은 차수에서 하루에 한 번이며, 오늘 이미 보냈으면 409 입니다. "
                    + "알림을 받은 사람 수를 돌려줍니다.")
    @nuri.api.support.ConflictResponse("오늘 이 차수에 이미 알림을 보냄")
    @PostMapping("/{id}/reminders")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#remindApprovers')")
    public ResponseEntity<ApiResponse<Integer>> remindApprovers(@PathVariable Long id) {
        return ResponseEntity.ok(ApiResponse.success(approvalService.remindApprovers(id)));
    }

    @Operation(summary = "Replace Approver",
            description = "기안자가 아직 처리하지 않은 결재자를 다른 사람으로 바꿉니다. 앞 단계 승인은 그대로이고, 새 결재자는 상신 때와 같은 "
                    + "검사(본인·사용 중·결재 권한·중복)를 지나야 합니다. 이미 처리한 결재자이거나 버전이 다르면 409 입니다.")
    @nuri.api.support.ConflictResponse("이미 처리한 결재자이거나 버전이 다름")
    @PutMapping("/{id}/approvers")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#replaceApprover')")
    public ResponseEntity<ApiResponse<Void>> replaceApprover(@PathVariable Long id,
            @Valid @RequestBody ApproverReplaceRequest request) {
        approvalService.replaceApprover(id, request.getFromUserId(), request.getToUserId(), request.getVersion());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "Request Supplement",
            description = "결재자가 반려하지 않고 기안자에게 보완을 요청합니다. 문서는 진행 중으로 남고 요청한 결재자의 차례도 그대로입니다. "
                    + "기안자가 결재자를 바꿔 결재선에서 빠졌거나, 이미 처리한 결재이거나, 읽은 버전과 다르거나, 이미 열린 보완 요청이 있으면 409 입니다.")
    @nuri.api.support.ConflictResponse("결재자 교체로 결재선에서 빠졌거나 이미 처리한 결재이거나 읽은 버전과 다르거나 이미 열린 보완 요청이 있음 (code: C013)")
    @PostMapping("/{id}/supplement-requests")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#requestSupplement')")
    public ResponseEntity<ApiResponse<Void>> requestSupplement(@PathVariable Long id,
            @Valid @RequestBody ApprovalSupplementRequest request) {
        approvalService.requestSupplement(id, request.getQuestion(), request.getVersion());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "Answer Supplement",
            description = "기안자가 열린 보완 요청에 답합니다. 본문을 보내면 함께 고치며, 고치기 전 본문은 처리 이력에 남고 앞서 승인한 "
                    + "사람에게 알림이 갑니다(승인은 유지). 제목은 고칠 수 없습니다(바꾸려면 회수 후 재상신). "
                    + "답한 뒤 요청한 결재자 차례로 돌아갑니다.")
    @PostMapping("/{id}/supplement-answers")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.approval.ApprovalApiController#answerSupplement')")
    public ResponseEntity<ApiResponse<Void>> answerSupplement(@PathVariable Long id,
            @Valid @RequestBody ApprovalSupplementAnswerRequest request) {
        approvalService.answerSupplement(id, request.getAnswer(), request.getDocCn(), request.getVersion());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    private static InformalSanctionDto draftDto(ApprovalDraftRequest request, String applicantId) {
        String reqYmd = request.getReqYmd() == null || request.getReqYmd().isBlank()
                ? LocalDate.now(ServiceTime.ZONE).format(DateTimeFormatter.BASIC_ISO_DATE)
                : request.getReqYmd();
        return InformalSanctionDto.builder()
                .taskSeCd(request.getTaskSeCd()).aprvrId(request.getAprvrId())
                .reqYmd(reqYmd).aplcntId(applicantId)
                .docTtl(request.getDocTtl()).docCn(request.getDocCn())
                .atchFileSn(request.getAtchFileSn())
                .formSeCd(request.getFormSeCd()).formValues(request.getFormValues()).build();
    }
}
