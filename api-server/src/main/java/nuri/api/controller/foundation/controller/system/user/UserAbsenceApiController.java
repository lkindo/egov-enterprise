package nuri.api.controller.foundation.controller.system.user;

import nuri.business.service.system.user.UserAbsencePeriodService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import nuri.foundation.core.response.ApiResponse;
import nuri.business.domain.user.dto.UserAbsenceDto;
import nuri.business.service.system.user.UserAbsenceService;
import nuri.business.service.user.dto.AbsentTodayDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@Tag(name = "User Absence", description = "사용자 부재 관리 API (Admin)")
@RestController
@RequestMapping("/api/v1/admin/system/user-absences")
@RequiredArgsConstructor
public class UserAbsenceApiController {

    private final UserAbsenceService userAbsenceService;
    private final UserAbsencePeriodService userAbsencePeriodService;

    @Operation(summary = "사용자 부재 정보 목록 조회")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.user.UserAbsenceApiController#getAbsences')")
    public ResponseEntity<ApiResponse<List<UserAbsenceDto>>> getAbsences(
            @Parameter(description = "조회할 사용자 식별자(esntlId). 생략하면 기존 목록을 반환한다.")
            @RequestParam(required = false) @Size(min = 1, max = 100)
            List<@NotBlank @Size(max = 20) String> userIds) {
        List<UserAbsenceDto> result = userIds == null
                ? userAbsenceService.getAbsences()
                : userAbsenceService.getAbsences(userIds);
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    @Operation(summary = "오늘 부재 기간인 사용자 조회",
            description = "승인된 휴가처럼 결재로 확정된 부재 기간이 오늘(한국 날짜)을 포함하는 사용자와 판정한 날입니다. 기간의 날짜와 "
                    + "까닭은 돌려주지 않습니다.")
    @GetMapping("/periods/today")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.user.UserAbsenceApiController#getAbsentToday')")
    public ResponseEntity<ApiResponse<AbsentTodayDto>> getAbsentToday(
            @Parameter(description = "조회할 사용자 식별자(esntlId)")
            @RequestParam @Size(min = 1, max = 100) List<@NotBlank @Size(max = 20) String> userIds) {
        return ResponseEntity.ok(ApiResponse.success(userAbsencePeriodService.absentToday(userIds)));
    }

    @Operation(summary = "오늘의 부재 기간 끝내기",
            description = "결재로 확정된 부재 기간 가운데 오늘을 포함한 것을 끝내 부재로 보이지 않게 합니다. 기록은 남고 결재 문서, 관리자가 "
                    + "적은 부재, 앞으로의 기간은 바뀌지 않습니다. 끝낼 기간이 없거나 화면이 부재를 읽은 날이 오늘이 아니면 409 입니다.")
    @nuri.foundation.core.annotation.SensitiveOperation("부재 기간 끝내기")
    @DeleteMapping("/{emplyrId}/periods/today")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.user.UserAbsenceApiController#endAbsencePeriod')")
    public ResponseEntity<ApiResponse<Void>> endAbsencePeriod(@PathVariable String emplyrId,
            @Parameter(description = "오늘 부재 조회가 알려 준 날(ymd)")
            @RequestParam @Pattern(regexp = "[0-9]{8}") String seenYmd) {
        userAbsencePeriodService.endToday(emplyrId, seenYmd);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "사용자 부재 상태 상세 조회")
    @GetMapping("/{emplyrId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.user.UserAbsenceApiController#getAbsence')")
    public ResponseEntity<ApiResponse<UserAbsenceDto>> getAbsence(@PathVariable String emplyrId) {
        return ResponseEntity.ok(ApiResponse.success(userAbsenceService.getAbsence(emplyrId)));
    }

    @Operation(summary = "사용자 부재 상태 업데이트")
    @nuri.foundation.core.annotation.SensitiveOperation("부재·대리결재 지정")
    @PutMapping("/{emplyrId}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.user.UserAbsenceApiController#updateAbsence')")
    public ResponseEntity<ApiResponse<Void>> updateAbsence(
            @PathVariable String emplyrId,
            @Valid @RequestBody UserAbsenceDto dto) {
        userAbsenceService.updateAbsence(emplyrId, dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
