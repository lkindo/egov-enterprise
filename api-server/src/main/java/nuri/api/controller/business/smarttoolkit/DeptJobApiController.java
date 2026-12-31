package nuri.api.controller.business.smarttoolkit;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.domain.common.ServerSortWhitelist;
import nuri.business.domain.deptjob.DeptJobStatus;
import nuri.business.security.annotation.LoginUser;
import nuri.business.service.deptjob.DeptJobBoxService;
import nuri.business.service.deptjob.DeptJobCommentService;
import nuri.business.service.deptjob.DeptJobDueFilter;
import nuri.business.service.deptjob.DeptJobListFilter;
import nuri.business.service.deptjob.DeptJobListStatus;
import nuri.business.service.deptjob.DeptJobService;
import nuri.business.service.deptjob.dto.DeptJobBoxDto;
import nuri.business.service.deptjob.dto.DeptJobCommentDto;
import nuri.business.service.deptjob.dto.DeptJobDto;
import nuri.business.service.deptjob.dto.DeptJobSaveRequest;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

@Tag(name = "DeptJob", description = "부서 업무함 관리 API")
@RestController
@RequestMapping("/api/v1/dept-jobs")
@RequiredArgsConstructor
public class DeptJobApiController {

    private final DeptJobBoxService egovDeptJobBoxService;
    private final DeptJobService deptJobService;
    private final DeptJobCommentService deptJobCommentService;

    @Operation(summary = "부서 업무함 목록 조회",
            description = "부서 업무함 목록을 페이징하여 조회합니다. 일반 사용자는 본인 소속 부서의 업무함만 조회되며, assignableOnly=true 는 실제 업무 배정 가능 범위(전체 수정 권한자 외 본인 부서)만 반환합니다. deptId 와 searchWrd 는 함께 적용됩니다.")
    @GetMapping("/boxes")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#getDeptJobBoxList')")
    public ResponseEntity<ApiResponse<PageResponse<DeptJobBoxDto>>> getDeptJobBoxList(
            @RequestParam(defaultValue = "") String searchWrd,
            @RequestParam(defaultValue = "") String deptId,
            @RequestParam(defaultValue = "false") boolean assignableOnly,
            @PageableDefault(size = 10) @UnsortedPageable Pageable requestedPage) {

        PageRequest pageable = PageRequests.unsorted(requestedPage);
        Page<DeptJobBoxDto> pageResult = (deptId != null && !deptId.isEmpty())
                ? egovDeptJobBoxService.getDeptJobBoxListByDept(deptId, searchWrd, assignableOnly, pageable)
                : egovDeptJobBoxService.getDeptJobBoxList(searchWrd, assignableOnly, pageable);

        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(pageResult)));
    }

    @Operation(summary = "부서 업무함 상세 조회",
            description = "특정 부서 업무함의 상세 정보를 조회합니다. assignableOnly=true 는 실제 업무 배정 가능 범위(전체 수정 권한자 외 본인 부서)로 제한합니다.")
    @GetMapping("/boxes/{deptTaskBoxSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#getDeptJobBox')")
    public ResponseEntity<ApiResponse<DeptJobBoxDto>> getDeptJobBox(
            @PathVariable Long deptTaskBoxSn,
            @RequestParam(defaultValue = "false") boolean assignableOnly) {
        DeptJobBoxDto dto = egovDeptJobBoxService.getDeptJobBox(deptTaskBoxSn, assignableOnly);
        return ResponseEntity.ok(ApiResponse.success(dto));
    }

    @Operation(summary = "부서 업무함 등록", description = "새로운 부서 업무함을 등록합니다.")
    @PostMapping("/boxes")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#createDeptJobBox')")
    public ResponseEntity<ApiResponse<Long>> createDeptJobBox(
            @LoginUser CustomUserDetails userDetails,
            @Valid @RequestBody DeptJobBoxDto dto) {
        Long newSn = egovDeptJobBoxService.createDeptJobBox(userDetails.getEsntlId(), dto);
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(newSn));
    }

    @Operation(summary = "부서 업무함 수정", description = "기존 부서 업무함 정보를 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/boxes/{deptTaskBoxSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#updateDeptJobBox')")
    public ResponseEntity<ApiResponse<Void>> updateDeptJobBox(
            @LoginUser CustomUserDetails userDetails,
            @PathVariable Long deptTaskBoxSn,
            @Valid @RequestBody DeptJobBoxDto dto) {
        egovDeptJobBoxService.updateDeptJobBox(deptTaskBoxSn, userDetails.getEsntlId(), dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "부서 업무함 삭제", description = "부서 업무함을 삭제합니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("소속 업무가 남아 있거나 다른 요청이 먼저 변경한 경우(C014/C013)")
    @DeleteMapping("/boxes/{deptTaskBoxSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#deleteDeptJobBox')")
    public ResponseEntity<ApiResponse<Void>> deleteDeptJobBox(
            @PathVariable Long deptTaskBoxSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        egovDeptJobBoxService.deleteDeptJobBox(deptTaskBoxSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 부서 업무(DeptJob) — 업무'함'(box)과 별개 엔티티다.
    //
    // 인가: 업무 워크플로우 메뉴는 ROLE_USER 에게도 열려 있으므로 쓰기를 관리자로 제한하지 않는다.
    //   대신 수정·삭제는 서비스 계층에서 담당자(picId) 본인 또는 전체 수정·삭제 권한자만 가능하도록
    //   검증한다(IDOR 방어). 아래 @PreAuthorize 는 DEPT_JOB_READ/CREATE/UPDATE/DELETE 기능 권한
    //   (기본 그룹에 ROLE_USER 포함)까지만 보는 1차 관문이고, 실제 소유 판정은
    //   DeptJobService.assertPicOrAdmin 이 DEPT_JOB_UPDATE_ALL/DELETE_ALL 을 대체 권한으로 삼아 한다
    //   (백엔드 헌법 제8조 이중 검증). 업무'함'(위 /boxes)의 쓰기가 DEPT_BOX_CREATE/UPDATE/DELETE
    //   (기본 그룹 ROLE_ADMIN·ROLE_SYSTEM)인 것과 대비된다 — 함은 부서 단위 구조물이고
    //   업무는 개인에게 배정되는 항목이라 인가 수준이 다르다.
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * 부서 업무 목록 정렬 허용 목록(DEC-OPS-433). {@code ddlnYmd ASC NULLS LAST} 는
     * {@code ix_tb_dept_task_info_ddln_ymd} 와 정렬 방향이 맞고, {@code DESC NULLS LAST} 는 범위가 좁혀진 작업 집합
     * 정렬용으로 허용한다. 기본키({@code deptTaskSn}) 외 인덱스가 없는 우선순위 등은 400 으로 거부한다.
     */
    private static final ServerSortWhitelist DEPT_JOB_LIST_SORT = ServerSortWhitelist.of(
            Map.of("ddlnYmd", "ddlnYmd", "deptTaskSn", "deptTaskSn"));

    private static Sort resolveJobSort(String sortBy, String sortDir) {
        Sort sort = DEPT_JOB_LIST_SORT.resolve(sortBy, sortDir);
        if (!sort.isSorted()) {
            return sort;
        }
        Sort.Order primary = sort.iterator().next();
        if ("ddlnYmd".equals(primary.getProperty())) {
            return Sort.by(primary.nullsLast(), Sort.Order.desc("deptTaskSn"));
        }
        return sort;
    }

    @Operation(summary = "부서 업무 목록 조회",
            description = "부서 업무 목록을 페이징하여 조회합니다. 기본값은 '내가 담당자인 업무'이며, "
                    + "scope=dept 는 내 소속 부서 업무함의 업무와 내 업무를 조회합니다(전체 수정 권한자는 모든 부서). "
                    + "sortBy 는 인덱스가 있는 ddlnYmd(마감일)와 deptTaskSn(등록번호)만 허용합니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#getDeptJobList')")
    public ResponseEntity<ApiResponse<PageResponse<DeptJobDto>>> getDeptJobList(
            @RequestParam(required = false) String deptId,
            @RequestParam(required = false) Long deptTaskBoxSn,
            @Parameter(description = "true 이면 업무함이 지정되지 않은 업무만 조회합니다. deptTaskBoxSn·deptId 와 함께 지정하면 400 입니다.")
            @RequestParam(defaultValue = "false") boolean unassignedBox,
            @Parameter(description = "검색 기준. 0(업무명, 기본)·1(업무 내용)·2(담당자 이름·로그인 ID·고유 ID).",
                    schema = @Schema(allowableValues = {"0", "1", "2"}))
            @RequestParam(required = false) String searchCondition,
            // 파라미터명은 형제 엔드포인트(/boxes)와 동일하게 searchWrd 로 맞춘다.
            // 프론트 ApiService 가 만들어 보내는 이름과 어긋나면 검색이 조용히 무력화된다.
            @RequestParam(required = false) String searchWrd,
            // [소유 스코프] 'mine'(기본) = 내가 담당자인 업무만, 'dept' = 내 소속 부서(관리자는 전체).
            //   기본값을 mine 으로 두는 것이 이 파라미터의 핵심이다. 미지정 시 전체가 나오면
            //   토글을 달아도 실제 기본 노출은 전체라 스코프가 이름만 남는다.
            @RequestParam(defaultValue = "mine") String scope,
            @Parameter(description = "상태 구분. open(미완료, 마감 빠른 순)·done(완료, 최근 완료 순)·all(전체, 최근 등록 순). 생략하면 all 과 같고 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"open", "done", "all"}))
            @RequestParam(required = false) String status,
            @Parameter(description = "기한 필터(한국 날짜 기준, 완료 업무 제외). urgent(기한 지남·오늘·내일)·OVERDUE·TODAY·TOMORROW 중 하나입니다. "
                    + "다른 값을 보내거나 status=done 또는 taskStatus=DONE과 함께 보내면 400입니다.",
                    schema = @Schema(allowableValues = {"urgent", "OVERDUE", "TODAY", "TOMORROW"}))
            @RequestParam(required = false) String dueState,
            @Parameter(description = "우선순위 필터. 1(높음)·2(보통)·3(낮음) 중 하나이며 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"1", "2", "3"}))
            @RequestParam(required = false) String priority,
            @Parameter(description = "세부 상태 필터. TODO(할 일)·DOING(진행 중)·DONE(완료) 중 하나이며 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"TODO", "DOING", "DONE"}))
            @RequestParam(required = false) String taskStatus,
            @Parameter(description = "정렬 기준(인덱스 허용 목록). ddlnYmd(마감일)·deptTaskSn(등록번호)만 허용하며 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"ddlnYmd", "deptTaskSn"}))
            @RequestParam(required = false) String sortBy,
            @Parameter(description = "정렬 방향. asc 또는 desc 이며 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"asc", "desc"}))
            @RequestParam(required = false) String sortDir,
            @PageableDefault(size = 10) @UnsortedPageable Pageable requestedPage) {

        // DeptJobService 는 searchCondition 이 "0"(업무명)/"1"(내용)/"2"(담당자) 중 하나일 때만
        // 검색 조건을 붙인다. null 이면 키워드를 받고도 아무 조건 없이 전체를 돌려준다 —
        // 사용자에겐 "검색이 먹지 않는" 것으로 보이므로, 조건 미지정 시 업무명 검색을 기본으로 둔다.
        String condition = (searchCondition == null || searchCondition.isBlank()) ? "0" : searchCondition;

        // 'dept' 만 전체 열람으로 해석하고 그 외(오타·미지정 포함)는 전부 '내 업무만'으로 닫는다.
        //   반대로("mine 일 때만 좁힌다") 쓰면 오타 한 글자가 조용히 전체 공개로 떨어진다.
        boolean mineOnly = !"dept".equalsIgnoreCase(scope);

        PageRequest pageable = PageRequests.unsorted(requestedPage).withSort(resolveJobSort(sortBy, sortDir));
        DeptJobListFilter filter = DeptJobListFilter.of(
                deptId, deptTaskBoxSn, unassignedBox, condition, searchWrd, mineOnly,
                DeptJobListStatus.from(status), DeptJobDueFilter.from(dueState), priority, taskStatus);
        Page<DeptJobDto> pageResult = deptJobService.getDeptJobList(filter, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(pageResult)));
    }

    @Operation(summary = "부서 업무 상세 조회",
            description = "특정 부서 업무의 상세 정보를 조회합니다. 담당자·같은 부서 구성원·전체 수정 권한자만 조회할 수 있습니다.")
    @GetMapping("/{deptTaskSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#getDeptJob')")
    public ResponseEntity<ApiResponse<DeptJobDto>> getDeptJob(@PathVariable Long deptTaskSn) {
        return ResponseEntity.ok(ApiResponse.success(deptJobService.getDeptJob(deptTaskSn)));
    }

    @Operation(summary = "부서 업무 등록", description = "새로운 부서 업무를 등록합니다. 식별자는 서버가 채번합니다.")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#createDeptJob')")
    public ResponseEntity<ApiResponse<Long>> createDeptJob(@Valid @RequestBody DeptJobSaveRequest dto) {
        Long newSn = deptJobService.createDeptJob(dto.toDto());
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(newSn));
    }

    @Operation(summary = "부서 업무 수정", description = "부서 업무를 수정합니다. 담당자 본인 또는 관리자만 가능합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{deptTaskSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#updateDeptJob')")
    public ResponseEntity<ApiResponse<Void>> updateDeptJob(
            @PathVariable Long deptTaskSn,
            @Valid @RequestBody DeptJobSaveRequest dto) {
        deptJobService.updateDeptJob(deptTaskSn, dto.toDto());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "부서 업무 담당자 재지정",
            description = "담당자만 바꿉니다. 담당자·등록자·전체 수정 권한자가 할 수 있고, 새 담당자는 사용 중 계정이어야 합니다.")
    @nuri.api.support.ConflictResponse("다른 요청이 먼저 변경한 경우(C013)")
    @PatchMapping("/{deptTaskSn}/assignee")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#reassignDeptJob')")
    public ResponseEntity<ApiResponse<Void>> reassignDeptJob(
            @PathVariable Long deptTaskSn,
            @Valid @RequestBody DeptJobAssigneeRequest request) {
        deptJobService.reassignDeptJob(deptTaskSn, request.picId(), request.version());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** 담당자 재지정 요청 — 새 담당자의 esntlId와 화면이 읽은 버전을 받는다. */
    public record DeptJobAssigneeRequest(
            @NotBlank
            @Size(max = 20)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            String picId,
            // 누락 버전은 서비스가 인가 판정 뒤 거부하므로 @NotNull을 붙이지 않는다.
            @Min(0)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            Integer version) {
    }

    @Operation(summary = "부서 업무 상태 변경",
            description = "할 일·진행 중·완료를 바꿉니다. 담당자(공석이면 등록자)와 전체 수정 권한자가 할 수 있습니다. 완료하면 완료일시를 남기고 다른 상태로 바꾸면 비웁니다.")
    @nuri.api.support.ConflictResponse("다른 요청이 먼저 변경한 경우(C013)")
    @PatchMapping("/{deptTaskSn}/status")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#changeDeptJobStatus')")
    public ResponseEntity<ApiResponse<Void>> changeDeptJobStatus(
            @PathVariable Long deptTaskSn,
            @Valid @RequestBody DeptJobStatusRequest request) {
        deptJobService.changeDeptJobStatus(deptTaskSn, request.deptTaskSttsCd(), request.version());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** 상태 변경 요청 — 바꿀 상태와 화면이 읽은 버전을 받는다. */
    public record DeptJobStatusRequest(
            @NotBlank
            @Pattern(regexp = DeptJobStatus.PATTERN, message = "상태는 TODO, DOING, DONE 중 하나를 입력해 주세요.")
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, allowableValues = {"TODO", "DOING", "DONE"})
            String deptTaskSttsCd,
            // 누락 버전은 서비스가 인가 판정 뒤 거부하므로 @NotNull을 붙이지 않는다.
            @Min(0)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            Integer version) {
    }

    @Operation(summary = "부서 업무 삭제", description = "부서 업무를 삭제합니다. 담당자 본인 또는 관리자만 가능하며, 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{deptTaskSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#deleteDeptJob')")
    public ResponseEntity<ApiResponse<Void>> deleteDeptJob(
            @PathVariable Long deptTaskSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        deptJobService.deleteDeptJob(deptTaskSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "부서 업무 댓글 조회", description = "업무를 볼 수 있는 사람이 댓글을 최근에 쓴 것부터 조회합니다.")
    @GetMapping("/{deptTaskSn}/comments")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#getDeptJobComments')")
    public ResponseEntity<ApiResponse<PageResponse<DeptJobCommentDto>>> getDeptJobComments(
            @PathVariable Long deptTaskSn,
            @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                deptJobCommentService.getComments(deptTaskSn, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "부서 업무 댓글 등록",
            description = "업무를 볼 수 있고 업무 수정 기능 권한이 있는 사람이 댓글을 씁니다. 등록자와 담당자 가운데 쓴 사람이 아닌 쪽에 알립니다(댓글 알림을 끈 사람 제외).")
    @PostMapping("/{deptTaskSn}/comments")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#createDeptJobComment')")
    public ResponseEntity<ApiResponse<Long>> createDeptJobComment(
            @PathVariable Long deptTaskSn,
            @Valid @RequestBody DeptJobCommentRequest request) {
        Long newSn = deptJobCommentService.createComment(deptTaskSn, request.cmntCn());
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(newSn));
    }

    /** 댓글 등록 요청. 쓴 사람은 서버가 인증 주체로 정한다. */
    public record DeptJobCommentRequest(
            @NotBlank
            @Size(max = DeptJobCommentService.MAX_LENGTH)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            String cmntCn) {
    }

    @Operation(summary = "부서 업무 댓글 삭제", description = "쓴 사람 본인과 전체 삭제 권한자만 지울 수 있습니다.")
    @DeleteMapping("/{deptTaskSn}/comments/{deptTaskCmntSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.DeptJobApiController#deleteDeptJobComment')")
    public ResponseEntity<ApiResponse<Void>> deleteDeptJobComment(
            @PathVariable Long deptTaskSn,
            @PathVariable Long deptTaskCmntSn) {
        deptJobCommentService.deleteComment(deptTaskSn, deptTaskCmntSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
