package nuri.api.controller.foundation.controller.code;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import nuri.api.controller.foundation.controller.code.dto.CommonCodeOptionResponse;
import nuri.business.service.code.CommonCodeService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.response.ApiResponse;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 업무 화면이 선택 목록을 만들 때 읽는 공통코드 조회. 관리 API({@link CommonCodeApiController})는 코드 관리 권한이 있어야
 * 읽히므로, 일반 사용자 화면은 이 경로로 '사용 중'인 상세 코드만 읽는다.
 *
 * <p>로그인한 사용자 누구나 읽는다 — 화면이 값과 이름을 잇는 데 필요한 두 칸만 싣고, 설명·관리 정보(등록자·변경 이력·사용 안 함
 * 코드)는 싣지 않는다({@link CommonCodeOptionResponse}). 그룹·그 분류·상세 코드가 모두 사용 중일 때만 돌려주고(관리 화면이
 * 감추는 코드를 업무가 계속 쓰지 않게), 없거나 사용 안 함인 그룹은 빈 목록이다.
 */
@Tag(name = "Common Code Lookup", description = "업무 화면용 공통코드 조회 API")
@RestController
@RequestMapping("/api/v1/codes")
@RequiredArgsConstructor
public class CommonCodeLookupApiController {

    /** 그룹 ID 의 저장 길이(tb_com_cd.cd_id). 넘는 값은 어떤 그룹도 가리킬 수 없다. */
    static final int CODE_GROUP_ID_MAX = 20;

    private final CommonCodeService commonCodeService;

    @Operation(summary = "사용 중인 공통코드 상세 목록 조회",
            description = "로그인한 사용자가 그룹의 사용 중인 상세 코드를 코드 순으로 읽습니다. 값(dtlCd)과 이름(dtlCdNm)만 싣고 설명은 "
                    + "싣지 않습니다. 이름이 없는 행은 상세 코드 값을 이름으로 줍니다. 그룹과 그 분류도 사용 중이어야 하며, "
                    + "없거나 사용 안 함인 그룹은 빈 목록입니다. 그룹 ID 가 20자를 넘으면 400 입니다. "
                    + "화면이 새 그룹을 읽으면 그 기능에 공통코드 사용처(CommonCodeUsageContributor)를 함께 둡니다 — "
                    + "그래야 관리 화면이 그 그룹을 '이 제품이 읽음'으로 보입니다.")
    @GetMapping("/{codeGroupId}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.code.CommonCodeLookupApiController#getActiveCodes')")
    public ResponseEntity<ApiResponse<List<CommonCodeOptionResponse>>> getActiveCodes(@PathVariable String codeGroupId) {
        if (codeGroupId.isBlank() || codeGroupId.length() > CODE_GROUP_ID_MAX) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "공통코드 그룹 ID 는 1~20자입니다.");
        }
        return ResponseEntity.ok(ApiResponse.success(commonCodeService.getCodesByGroup(codeGroupId).stream()
                .map(CommonCodeOptionResponse::from)
                .toList()));
    }
}
