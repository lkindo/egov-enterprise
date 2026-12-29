package nuri.api.controller.system;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.groups.Default;
import java.util.List;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import nuri.api.support.XlsxExport;
import nuri.api.support.XlsxImport;
import nuri.api.support.XlsxImport.Column;
import nuri.api.support.XlsxTemplate;
import nuri.business.service.user.UserBulkCheckService;
import nuri.business.service.user.UserService;
import nuri.business.service.user.dto.UserBulkCheckRow;
import nuri.business.service.user.dto.UserBulkRegisterRequest;
import nuri.business.service.user.dto.UserValidationGroups;
import nuri.foundation.core.annotation.SensitiveOperation;
import nuri.foundation.core.response.ApiResponse;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** 사용자를 엑셀 파일로 한꺼번에 등록한다(ADR-0082). 검사는 저장하지 않고, 등록은 검사 결과를 믿지 않고 다시 검사한다. */
@Tag(name = "User Bulk Registration", description = "사용자 일괄 등록 API (Admin)")
@RestController
@RequestMapping("/api/v1/admin/system/users/bulk")
@RequiredArgsConstructor
public class UserBulkApiController {

    private static final List<Column> COLUMNS = Stream.concat(
            UserBulkCheckService.REQUIRED_COLUMNS.stream().map(Column::required),
            UserBulkCheckService.OPTIONAL_COLUMNS.stream().map(Column::optional)).toList();
    private static final List<String> GUIDE = List.of(
            "영문·숫자·밑줄 4~20자. 이미 쓰는 아이디는 등록할 수 없습니다.",
            "한글·영문·숫자 2~50자.",
            "부서 이름을 적습니다. 이름이 같은 부서가 있으면 '경영본부 > 인사팀'처럼 전체 경로를 적습니다. 비워 두면 부서 없이 등록합니다.",
            "20자까지.",
            "300자까지.",
            "50자까지. 예: hong@example.go.kr",
            "하이픈은 있어도 됩니다. 예: 010-1234-5678",
            "하이픈은 있어도 됩니다. 예: 02-123-4567");

    private final UserBulkCheckService checkService;
    private final UserService userService;

    @Operation(operationId = "userBulkTemplate", summary = "사용자 일괄 등록 서식", description = "일괄 등록에 쓰는 엑셀 서식 파일을 내려받습니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200", description = "사용자 등록 서식(xlsx)",
            content = @Content(mediaType = XlsxExport.XLSX_MEDIA_TYPE, schema = @Schema(type = "string", format = "binary")))
    @GetMapping(value = "/template", produces = XlsxExport.XLSX_MEDIA_TYPE)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.system.UserBulkApiController#downloadTemplate')")
    public ResponseEntity<StreamingResponseBody> downloadTemplate() {
        return XlsxTemplate.attachment("user-registration.xlsx", COLUMNS, GUIDE);
    }

    @Operation(operationId = "checkUserBulkFile", summary = "사용자 일괄 등록 파일 검사",
            description = "파일을 저장하지 않고 행마다 등록할 수 있는지 검사합니다. xlsx 1MB, " + UserBulkCheckService.MAX_ROWS
                    + "행까지이며 부서를 적은 파일은 부서 조회 권한도 필요합니다.")
    @PostMapping(value = "/check", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.system.UserBulkApiController#checkFile')")
    public ResponseEntity<ApiResponse<List<UserBulkCheckRow>>> checkFile(@RequestPart("file") MultipartFile file) {
        return ResponseEntity.ok(ApiResponse.success(
                checkService.check(XlsxImport.read(file, COLUMNS, UserBulkCheckService.MAX_ROWS))));
    }

    @Operation(operationId = "registerUsersInBulk", summary = "사용자 일괄 등록",
            description = "검사한 사용자를 한 번에 " + UserService.MAX_BULK_REGISTER_USERS + "명까지 등록하고 등록한 수를 돌려줍니다. "
                    + "모두 등록되거나 하나도 등록되지 않으며, 보낸 비밀번호는 본인이 처음 로그인할 때 바꿔야 합니다.")
    @SensitiveOperation("사용자 일괄 등록")
    @PostMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.system.UserBulkApiController#registerUsers')")
    public ResponseEntity<ApiResponse<Integer>> registerUsers(
            @RequestBody @Validated({Default.class, UserValidationGroups.OnCreate.class}) UserBulkRegisterRequest request) {
        return ResponseEntity.ok(ApiResponse.success(userService.registerUsers(request.users())));
    }
}
