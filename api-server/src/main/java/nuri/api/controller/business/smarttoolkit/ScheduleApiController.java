package nuri.api.controller.business.smarttoolkit;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import nuri.api.support.ConflictResponse;
import nuri.api.support.PageRequests;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.domain.common.ServerSortWhitelist;
import nuri.business.domain.schedule.AttendanceResponse;
import nuri.business.domain.schedule.ScheduleRepeat;
import nuri.business.service.schedule.ScheduleAttendanceService;
import nuri.business.service.schedule.ScheduleService;
import nuri.business.service.schedule.dto.ScheduleDto;
import nuri.business.service.schedule.dto.ScheduleInvitationDto;
import nuri.business.service.schedule.dto.ScheduleOccurrenceDto;
import nuri.business.service.schedule.dto.ScheduleSearchItemDto;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.http.ResponseEntity;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.web.bind.annotation.*;
import java.util.List;
import java.util.Map;

@Tag(name = "Schedule", description = "일정 관리 API")
@Slf4j
@RestController
@RequestMapping("/api/v1/schedules")
@RequiredArgsConstructor
public class ScheduleApiController {

    /** 지금 일정을 뺀 이후 회차의 수. */
    private static final int MAX_FOLLOWING = ScheduleRepeat.MAX_OCCURRENCES - 1;

    /**
     * 부서 일정 목록 정렬 허용 목록(DEC-OPS-433). {@code ix_tb_schdl_info_schdl_dept_id(schdl_dept_id, schdl_bgng_ymd, schdl_sn)}
     * 가 받치는 {@code schdlBgngYmd} 만 허용한다 — 기본키 단독 정렬과 미인덱스 열은 400 으로 거부한다.
     */
    private static final ServerSortWhitelist DEPT_SCHEDULE_LIST_SORT = ServerSortWhitelist.of(
            Map.of("schdlBgngYmd", "schdlBgngYmd"));

    private final ScheduleService egovScheduleService;
    private final ScheduleAttendanceService scheduleAttendanceService;

    @Operation(summary = "일정 목록 조회", description = "로그인 사용자가 담당하는 개인 주관 일정을 페이지별로 조회합니다. 부서·전사 공식 일정은 담당자여도 제외합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#getScheduleList')")
    public ResponseEntity<ApiResponse<PageResponse<ScheduleDto>>> getScheduleList(
            @org.springframework.data.web.PageableDefault(size = 10) @nuri.api.support.UnsortedPageable
            org.springframework.data.domain.Pageable requestedPage,
            @RequestParam(required = false) String schdlNm) {
        String userId = currentLoginId();
        PageRequest pageable = PageRequests.unsorted(requestedPage);
        Page<ScheduleDto> pageResult = egovScheduleService.getScheduleList(userId, schdlNm, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(pageResult)));
    }

    @Operation(summary = "부서 일정 목록 조회",
            description = "로그인 사용자와 같은 부서의 일정 목록을 페이징하여 조회합니다. schdlNm 으로 부분일치 검색하고, startDate·endDate 로 기간 겹침 필터, sortBy=schdlBgngYmd 로 시작일 정렬을 할 수 있습니다.")
    @GetMapping("/dept")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#getDeptScheduleList')")
    public ResponseEntity<ApiResponse<PageResponse<ScheduleDto>>> getDeptScheduleList(
            @org.springframework.data.web.PageableDefault(size = 10) @nuri.api.support.UnsortedPageable
            org.springframework.data.domain.Pageable requestedPage,
            @RequestParam(required = false) String schdlNm,
            @Parameter(description = "조회 시작일(yyyyMMdd 또는 yyyy-MM-dd). 종료일보다 늦을 수 없습니다.")
            @RequestParam(required = false) String startDate,
            @Parameter(description = "조회 종료일(yyyyMMdd 또는 yyyy-MM-dd). 시작일보다 빠를 수 없습니다.")
            @RequestParam(required = false) String endDate,
            @Parameter(description = "정렬 기준(인덱스 허용 목록). schdlBgngYmd(시작일)만 허용하며 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"schdlBgngYmd"}))
            @RequestParam(required = false) String sortBy,
            @Parameter(description = "정렬 방향. asc 또는 desc 이며 다른 값은 400 입니다.",
                    schema = @Schema(allowableValues = {"asc", "desc"}))
            @RequestParam(required = false) String sortDir) {
        String userId = currentLoginId();
        Sort sort = DEPT_SCHEDULE_LIST_SORT.resolve(sortBy, sortDir);
        boolean latestFirst = sort.isSorted() && sort.iterator().next().isDescending();
        PageRequest pageable = PageRequests.unsorted(requestedPage);
        // schdlSeCd = "1" is Dept in eGov. 필터축은 담당자가 아니라 부서(schdlDeptId)다.
        Page<ScheduleDto> pageResult = egovScheduleService.getDeptScheduleList(
                "1", userId, schdlNm, startDate, endDate, latestFirst, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(pageResult)));
    }

    @Operation(summary = "일정 통합 검색",
            description = "월별 캘린더에 보이는 일정(본인·소속 부서 공유·전사·내가 참석자)을 이름으로 찾습니다. 끝나지 않은 일정이 가까운 날부터 "
                    + "먼저이고 지난 일정이 뒤를 잇습니다. 반복 일정은 한 건으로 묶습니다. 검색어는 2자 이상이며(모자라면 빈 목록) 최대 10건입니다.")
    @GetMapping("/search")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#searchSchedules')")
    public ResponseEntity<ApiResponse<List<ScheduleSearchItemDto>>> searchSchedules(
            @Parameter(description = "일정 이름 검색어(2자 이상)") @RequestParam @Size(max = 200) String keyword) {
        return ResponseEntity.ok(ApiResponse.success(egovScheduleService.searchCalendar(currentLoginId(), keyword)));
    }

    @Operation(summary = "월별 일정 조회", description = "사용자의 월별 일정 목록을 조회합니다.")
    @GetMapping("/monthly")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#getMonthlySchedule')")
    public ResponseEntity<ApiResponse<List<ScheduleDto>>> getMonthlySchedule(
            @RequestParam String yearMonth) {
        String userId = currentLoginId();
        List<ScheduleDto> schedules = egovScheduleService.getMonthlySchedule(userId, yearMonth);
        return ResponseEntity.ok(ApiResponse.success(schedules));
    }

    @Operation(summary = "기간별 일정 조회", description = "특정 기간 내 조회 가능한 일정(본인·소속 부서 공유·전사·내가 참석자) 목록을 조회합니다.")
    @GetMapping("/range")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#getScheduleByDateRange')")
    public ResponseEntity<ApiResponse<List<ScheduleDto>>> getScheduleByDateRange(
            @RequestParam String startDate,
            @RequestParam String endDate) {
        String userId = currentLoginId();
        List<ScheduleDto> schedules = egovScheduleService.getScheduleListByDateRange(userId, startDate, endDate);
        return ResponseEntity.ok(ApiResponse.success(schedules));
    }

    @Operation(summary = "일정 상세 조회", description = "특정 일정의 상세 정보를 조회합니다.")
    @GetMapping("/{schdlSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#getSchedule')")
    public ResponseEntity<ApiResponse<ScheduleDto>> getSchedule(@PathVariable Long schdlSn) {
        ScheduleDto dto = egovScheduleService.getSchedule(schdlSn);
        return ResponseEntity.ok(ApiResponse.success(dto));
    }

    @Operation(summary = "일정 등록", description = "새로운 일정을 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#createSchedule')")
    public ResponseEntity<ApiResponse<Long>> createSchedule(@Valid @RequestBody ScheduleDto dto) {
        // [H2] 엔벨로프를 우회하던 수동 빈-401 제거 — 인증은 Spring Security가 이미 강제한다.
        String userId = currentLoginId();
        Long schdlSn = egovScheduleService.createSchedule(userId, dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(schdlSn));
    }

    @Operation(summary = "일정 수정", description = "기존 일정을 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{schdlSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#updateSchedule')")
    public ResponseEntity<ApiResponse<Void>> updateSchedule(@PathVariable Long schdlSn, @Valid @RequestBody ScheduleDto dto) {
        String userId = currentLoginId();
        egovScheduleService.updateSchedule(schdlSn, userId, dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "이후 일정 함께 수정", description = "일정과 같은 반복의 이후 회차를 함께 수정합니다. 상세 조회가 준 회차 가운데 내용이 같은 것만 보냅니다. "
            + "시작일을 옮기면 이후 회차도 같은 날수만큼 옮깁니다. 하나라도 읽은 버전과 다르면 409 로 전부 거절합니다.")
    @ConflictResponse("읽은 버전과 다르거나 내용이 다른 회차가 있음 (code: C013)")
    @PutMapping("/{schdlSn}/following")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#updateFollowingSchedules')")
    public ResponseEntity<ApiResponse<Void>> updateFollowingSchedules(
            @PathVariable Long schdlSn, @Valid @RequestBody ScheduleFollowingUpdateRequest request) {
        egovScheduleService.updateFollowing(schdlSn, currentLoginId(), request.schedule(), request.following());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "이후 일정 함께 삭제", description = "일정과 같은 반복의 이후 회차를 함께 삭제합니다. 상세 조회가 준 회차를 보냅니다. "
            + "하나라도 읽은 버전과 다르면 409 로 전부 거절합니다.")
    @ConflictResponse("읽은 버전과 다른 회차가 있음 (code: C013)")
    @DeleteMapping("/{schdlSn}/following")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#deleteFollowingSchedules')")
    public ResponseEntity<ApiResponse<Void>> deleteFollowingSchedules(
            @PathVariable Long schdlSn, @Valid @RequestBody ScheduleFollowingRequest request) {
        egovScheduleService.deleteFollowing(schdlSn, request.version(), request.following());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "이후 일정에도 참석 응답", description = "일정과 같은 반복의 이후 회차에 본인의 같은 답을 함께 저장합니다. 상세 조회가 준 회차를 보냅니다. "
            + "하나라도 읽은 버전과 다르거나 답이 바뀌었으면 409 로 전부 거절합니다.")
    @ConflictResponse("읽은 버전과 다르거나 답이 바뀐 회차가 있음 (code: C013)")
    @PatchMapping("/{schdlSn}/attendance/following")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#respondFollowingAttendance')")
    public ResponseEntity<ApiResponse<Void>> respondFollowingAttendance(
            @PathVariable Long schdlSn, @Valid @RequestBody ScheduleFollowingAttendanceRequest request) {
        scheduleAttendanceService.respondFollowing(schdlSn, request.atndRspnsCd(), request.version(), request.myAtndRspnsCd(), request.following());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "참석 응답", description = "참석자 본인의 참석·불참을 저장합니다. 다시 답할 수 있습니다. "
            + "읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다. 일정의 버전은 바뀌지 않습니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PatchMapping("/{schdlSn}/attendance")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#respondAttendance')")
    public ResponseEntity<ApiResponse<Void>> respondAttendance(
            @PathVariable Long schdlSn, @Valid @RequestBody ScheduleAttendanceRequest request) {
        scheduleAttendanceService.respond(schdlSn, request.atndRspnsCd(), request.version());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "일정 삭제", description = "일정을 삭제합니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{schdlSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.smarttoolkit.ScheduleApiController#deleteSchedule')")
    public ResponseEntity<ApiResponse<Void>> deleteSchedule(
            @PathVariable Long schdlSn,
            // 누락 버전은 서비스가 인가 판정 뒤 거부하므로 @NotNull 을 붙이지 않는다(음수 값은 @Min(0) 이 바인딩에서 400 거부).
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false)
            @Min(0)
            Integer version) {
        String userId = currentLoginId();
        egovScheduleService.deleteSchedule(schdlSn, userId, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /**
     * 현재 인증 주체의 loginId(일정 소유/필터/감사 frstRgtrId 저장 축). 보안 체인이 미인증을 먼저 막지만, 주체가 없으면
     * 임의 값으로 대신하지 않고 거부한다 — 소유자 조건이 빈 조회·저장으로 새지 않게 한다.
     */
    private String currentLoginId() {
        return SecurityUtil.getCurrentLoginId().orElseThrow(
                () -> new BusinessException(CommonErrorCode.UNAUTHORIZED, "로그인이 필요합니다."));
    }

    /** 참석 응답 요청 — 본인의 답과 화면이 읽은 버전을 받는다. */
    public record ScheduleAttendanceRequest(
            @NotBlank
            @Pattern(regexp = AttendanceResponse.PATTERN, message = "참석 응답은 ACCEPT, DECLINE 중 하나를 입력해 주세요.")
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, allowableValues = {"ACCEPT", "DECLINE"})
            String atndRspnsCd,
            // 누락 버전은 서비스가 인가 판정 뒤 거부하므로 @NotNull 을 붙이지 않는다.
            @Min(0)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, description = "읽은 버전(낙관적 잠금). 다르면 409 다")
            Integer version) {
    }

    /** 함께 고칠 내용과 이후 회차. 지금 일정의 버전은 내용에 들어 있다. */
    public record ScheduleFollowingUpdateRequest(
            @NotNull
            @Valid
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            ScheduleDto schedule,
            @NotEmpty
            @Size(min = 1, max = MAX_FOLLOWING)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            List<@NotNull @Valid ScheduleOccurrenceDto> following) {
    }

    /** 함께 지울 이후 회차와 지금 일정의 버전. */
    public record ScheduleFollowingRequest(
            // 누락 버전은 서비스가 인가 판정 뒤 거부하므로 @NotNull 을 붙이지 않는다.
            @Min(0)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, description = "지금 일정의 읽은 버전(낙관적 잠금)")
            Integer version,
            @NotEmpty
            @Size(min = 1, max = MAX_FOLLOWING)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            List<@NotNull @Valid ScheduleOccurrenceDto> following) {
    }

    /** 함께 답할 이후 회차와 본인의 답. */
    public record ScheduleFollowingAttendanceRequest(
            @NotBlank
            @Pattern(regexp = AttendanceResponse.PATTERN, message = "참석 응답은 ACCEPT, DECLINE 중 하나를 입력해 주세요.")
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, allowableValues = {"ACCEPT", "DECLINE"})
            String atndRspnsCd,
            // 누락 버전은 서비스가 인가 판정 뒤 거부하므로 @NotNull 을 붙이지 않는다.
            @Min(0)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, description = "지금 일정의 읽은 버전(낙관적 잠금)")
            Integer version,
            @NotBlank
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, allowableValues = {"WAIT", "ACCEPT", "DECLINE"},
                    description = "지금 일정에서 읽은 내 답. 그 사이 바뀌었으면 409 다")
            String myAtndRspnsCd,
            @NotEmpty
            @Size(min = 1, max = MAX_FOLLOWING)
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
            List<@NotNull @Valid ScheduleInvitationDto> following) {
    }
}
