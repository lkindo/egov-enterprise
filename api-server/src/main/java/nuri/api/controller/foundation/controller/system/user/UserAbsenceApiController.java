package nuri.api.controller.foundation.controller.system.user;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import nuri.foundation.core.response.ApiResponse;
import nuri.business.domain.user.dto.UserAbsenceDto;
import nuri.business.service.system.user.UserAbsenceService;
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
