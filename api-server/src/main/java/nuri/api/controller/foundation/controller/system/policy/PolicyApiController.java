package nuri.api.controller.foundation.controller.system.policy;

import jakarta.validation.Valid;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.response.ApiResponse;
import nuri.business.service.system.policy.PolicyService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@Tag(name = "Policy Management", description = "시스템 정책/약관 관리 API (Admin)")
@Slf4j
@RestController
@RequestMapping("/api/v1/admin/system/policies")
@RequiredArgsConstructor
public class PolicyApiController {

    private final PolicyService policyService;

    @Operation(summary = "정책 목록 조회", description = "시스템의 모든 정책 목록을 조회합니다.")
    @GetMapping("")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.policy.PolicyApiController#getPolicies')")
    public ResponseEntity<ApiResponse<List<PolicyService.Policy>>> getPolicies() {
        return ResponseEntity.ok(ApiResponse.success(policyService.getPolicies()));
    }

    /**
     * 정책 본문 조회. 미등록 유형은 본문을 지어내지 않고 404 다 — 법적 효력을 갖는 문서(특히 개인정보 처리방침)는
     * 없으면 없다고 해야 하고, 편집 화면이 이 응답을 그대로 읽으므로 지어낸 본문은 관리자도 저장된 것과 구분하지 못한다.
     */
    @Operation(summary = "정책 내용 조회", description = "저작권(copyright) 또는 개인정보보호정책(privacy) 내용을 조회합니다. 등록된 정책이 없으면 404 입니다.")
    @GetMapping("/{type}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.policy.PolicyApiController#getPolicy')")
    public ResponseEntity<ApiResponse<PolicyService.Policy>> getPolicy(@PathVariable String type) {
        // 목록 조회(getPolicies)와 동일한 필드명(plcyTypeCd/plcyTtl/plcyCn)으로 응답한다.
        PolicyService.Policy result = policyService.getPolicy(type)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND,
                        "등록된 정책이 없습니다."));

        return ResponseEntity.ok(ApiResponse.success(result));
    }

    @Operation(summary = "정책 내용 수정")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200",
                    description = "저장 성공", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "409",
                    description = "조회한 버전과 다르거나 해당 유형의 정책이 없는데 버전을 전달함",
                    content = @io.swagger.v3.oas.annotations.media.Content(mediaType = "application/json",
                            schema = @io.swagger.v3.oas.annotations.media.Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @nuri.foundation.core.annotation.SensitiveOperation("시스템 정책 수정")
    @PutMapping("/{type}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.policy.PolicyApiController#updatePolicy')")
    public ResponseEntity<ApiResponse<Void>> updatePolicy(
            @PathVariable String type,
            @Valid @RequestBody PolicyUpdateRequest request) {

        log.info("Updating policy: type={}, content length={}",
                nuri.foundation.security.util.SafeLog.text(type), request.plcyCn().length());

        policyService.updatePolicy(type, request.plcyTtl(), request.plcyCn(), request.version());

        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "시스템 정책 신규 등록", description = "기존 정책 쓰기 권한으로 새 유형을 등록한다. 기존 유형은 덮어쓰지 않으며 공개 범위는 변경하지 않는다.")
    @nuri.api.support.ConflictResponse("동일 유형의 정책이 이미 등록된 경우(C008)")
    @nuri.foundation.core.annotation.SensitiveOperation("시스템 정책 등록")
    @PostMapping("/{type}")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.policy.PolicyApiController#createPolicy')")
    public ResponseEntity<ApiResponse<String>> createPolicy(
            @PathVariable String type, @Valid @RequestBody PolicyUpdateRequest request) {
        policyService.createPolicy(type, request.plcyTtl(), request.plcyCn());
        // 정책은 유형 코드로 식별한다(경로의 {type}).
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(type));
    }
}
