package nuri.api.controller.business.meeting;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.service.meeting.MeetingFilter;
import nuri.business.service.meeting.MeetingProgressService;
import nuri.business.service.meeting.MeetingService;
import nuri.business.service.meeting.MeetingTodoFilter;
import nuri.business.service.meeting.dto.MeetingDto;
import nuri.business.service.meeting.dto.MeetingMyTodoDto;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingConfirmRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingReopenRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingRoundRequest;
import nuri.business.service.meeting.dto.MeetingRequests.MeetingTodoCompletionRequest;
import nuri.business.service.meeting.dto.MeetingSaveRequest;
import nuri.business.service.meeting.dto.MeetingSummaryDto;
import nuri.foundation.core.annotation.PrivacyAccess;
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

/** 회의록(ADR-0087). 작성자와 참석자가 아니면 없는 회의록과 같은 404 로 답한다. */
@Tag(name = "Meeting", description = "회의록 API")
@RestController
@RequestMapping("/api/v1/meetings")
@RequiredArgsConstructor
public class MeetingApiController {

    private final MeetingService meetings;
    private final MeetingProgressService progress;

    @Operation(summary = "회의록 목록", description = "내가 적었거나 참석한 회의의 회의록을 최근 회의부터 돌려줍니다. everyone 은 전체 조회 권한이 있어야 합니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#getMeetings')")
    public ResponseEntity<ApiResponse<PageResponse<MeetingSummaryDto>>> getMeetings(
            @Parameter(description = "내가 가지 않은 회의까지 볼지") @RequestParam(defaultValue = "false") boolean everyone,
            @Parameter(description = "상태로 거르기. DRAFT 는 작성 중, CFMTN 은 확정") @RequestParam(defaultValue = "ALL") MeetingFilter status,
            @Parameter(description = "제목에서 찾을 말") @RequestParam(required = false) @Size(max = 200) String keyword,
            @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                meetings.getMeetings(everyone, status, keyword, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "회의에서 맡은 내 할 일", description = "확정한 회의록에서 내가 맡은 할 일을 기한이 이른 순으로 돌려줍니다.")
    @GetMapping("/my-todos")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#getMyMeetingTodos')")
    public ResponseEntity<ApiResponse<PageResponse<MeetingMyTodoDto>>> getMyMeetingTodos(
            @Parameter(description = "상태로 거르기. OPEN 은 남은 일, JOB 은 부서 업무로 만든 일, DONE 은 끝냈다고 적은 일") @RequestParam(defaultValue = "ALL") MeetingTodoFilter state,
            @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(meetings.getMyTodos(state, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "회의록 상세", description = "작성자이거나 참석자이거나 전체 조회 권한이 있어야 합니다. 첨부는 작성자와 참석자에게만 싣습니다.")
    @GetMapping("/{mtgSn}")
    @PrivacyAccess("회의록 참석자(성명·부서)")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#getMeeting')")
    public ResponseEntity<ApiResponse<MeetingDto>> getMeeting(@PathVariable Long mtgSn) {
        return ResponseEntity.ok(ApiResponse.success(meetings.getMeeting(mtgSn)));
    }

    @Operation(summary = "회의록 등록", description = "작성 중으로 저장합니다. 작성자는 로그인한 사람입니다. 첨부는 다른 업무가 쓰지 않는 묶음이어야 합니다.")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#createMeeting')")
    public ResponseEntity<ApiResponse<Long>> createMeeting(@Valid @RequestBody MeetingSaveRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(meetings.createMeeting(request)));
    }

    @Operation(summary = "회의록 수정", description = "작성 중인 내 회의록을 고칩니다. 참석자·안건·할 일은 보낸 목록으로 맞춥니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 확정한 회의록이거나 업무로 만든 할 일을 뺌 (code: C014)")
    @PutMapping("/{mtgSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#updateMeeting')")
    public ResponseEntity<ApiResponse<Void>> updateMeeting(@PathVariable Long mtgSn, @Valid @RequestBody MeetingSaveRequest request) {
        meetings.updateMeeting(mtgSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "회의록 삭제", description = "한 번도 확정하지 않은 내 회의록을 지웁니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 확정한 적이 있는 회의록임 (code: C014)")
    @DeleteMapping("/{mtgSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#deleteMeeting')")
    public ResponseEntity<ApiResponse<Void>> deleteMeeting(@PathVariable Long mtgSn, @Parameter(description = "화면이 읽은 버전") @RequestParam Integer version) {
        meetings.deleteMeeting(mtgSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "회의록 확정", description = "내용과 첨부를 고정하고 참석자에게 알립니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 이미 확정한 회의록임 (code: C014)")
    @PatchMapping("/{mtgSn}/confirm")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#confirmMeeting')")
    public ResponseEntity<ApiResponse<Void>> confirmMeeting(@PathVariable Long mtgSn, @Valid @RequestBody MeetingConfirmRequest request) {
        progress.confirm(mtgSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "회의록 다시 열기", description = "확정한 회의록을 고치려고 다시 엽니다. 참석자의 확인 표시가 모두 지워집니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 작성 중인 회의록임 (code: C014)")
    @PatchMapping("/{mtgSn}/reopen")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#reopenMeeting')")
    public ResponseEntity<ApiResponse<Void>> reopenMeeting(@PathVariable Long mtgSn, @Valid @RequestBody MeetingReopenRequest request) {
        progress.reopen(mtgSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "회의록 확인", description = "참석자가 확정한 회의록을 읽었음을 남깁니다.")
    @ConflictResponse("그사이 회의록이 다시 열림 (code: C013)")
    @PatchMapping("/{mtgSn}/acknowledge")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#acknowledgeMeeting')")
    public ResponseEntity<ApiResponse<Void>> acknowledgeMeeting(@PathVariable Long mtgSn, @Valid @RequestBody MeetingRoundRequest request) {
        progress.acknowledge(mtgSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "회의 할 일 끝냄", description = "맡은 사람이 할 일을 끝냈다고 적거나 되돌립니다. 업무로 만든 할 일은 부서 업무에서 완료합니다.")
    @ConflictResponse("그사이 회의록이 다시 열림 (code: C013), 업무로 만든 할 일임 (code: C014)")
    @PatchMapping("/{mtgSn}/todos/{mtgTodoSn}/completion")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#completeMeetingTodo')")
    public ResponseEntity<ApiResponse<Void>> completeMeetingTodo(@PathVariable Long mtgSn, @PathVariable Long mtgTodoSn,
            @Valid @RequestBody MeetingTodoCompletionRequest request) {
        progress.completeTodo(mtgSn, mtgTodoSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "회의 할 일을 부서 업무로 만들기", description = "할 일의 이름·담당자·기한과 회의 제목·날짜를 부서 업무로 옮깁니다. 부서 업무 등록 권한도 있어야 합니다.")
    @ConflictResponse("그사이 회의록이 다시 열림 (code: C013), 이미 업무로 만들었거나 끝냈거나 담당자가 업무를 쓸 수 없음 (code: C014)")
    @PostMapping("/{mtgSn}/todos/{mtgTodoSn}/dept-job")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.meeting.MeetingApiController#createMeetingDeptJob')")
    public ResponseEntity<ApiResponse<Long>> createMeetingDeptJob(@PathVariable Long mtgSn, @PathVariable Long mtgTodoSn,
            @Valid @RequestBody MeetingRoundRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(progress.createDeptJob(mtgSn, mtgTodoSn, request)));
    }
}
