package nuri.api.controller.system;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.api.support.XlsxExport;
import nuri.api.support.XlsxImport;
import nuri.api.support.XlsxImport.Column;
import nuri.api.support.XlsxTemplate;
import nuri.business.service.department.DeptBulkService;
import nuri.business.service.department.dto.DeptBulkCheckRow;
import nuri.business.service.department.dto.DeptBulkRegisterRequest;
import nuri.foundation.core.response.ApiResponse;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** 부서를 엑셀 파일로 한꺼번에 등록한다(ADR-0082). 이미 있는 부서는 건너뛰고 고치지 않는다. */
@Tag(name = "Department Bulk Registration", description = "부서 일괄 등록 API (Admin)")
@RestController
@RequestMapping("/api/v1/admin/system/departments/bulk")
@RequiredArgsConstructor
public class DeptBulkApiController {

    private static final List<Column> COLUMNS = List.of(
            Column.required(DeptBulkService.PATH_COLUMN), new Column(DeptBulkService.DESCRIPTION_COLUMN, false, true));
    private static final List<String> GUIDE = List.of(
            "맨 위 부서부터 '경영본부 > 인사팀'처럼 적습니다. 상위 부서는 이미 있거나 이 파일에 자기 행이 있어야 합니다. 이미 있는 부서는 건너뜁니다.",
            "4,000자까지.");

    private final DeptBulkService service;

    @Operation(operationId = "deptBulkTemplate", summary = "부서 일괄 등록 서식", description = "일괄 등록에 쓰는 엑셀 서식 파일을 내려받습니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200", description = "부서 등록 서식(xlsx)",
            content = @Content(mediaType = XlsxExport.XLSX_MEDIA_TYPE, schema = @Schema(type = "string", format = "binary")))
    @GetMapping(value = "/template", produces = XlsxExport.XLSX_MEDIA_TYPE)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.system.DeptBulkApiController#downloadTemplate')")
    public ResponseEntity<StreamingResponseBody> downloadTemplate() {
        return XlsxTemplate.attachment("department-registration.xlsx", COLUMNS, GUIDE);
    }

    @Operation(operationId = "checkDeptBulkFile", summary = "부서 일괄 등록 파일 검사",
            description = "파일을 저장하지 않고 행마다 등록할 수 있는지 검사합니다. xlsx 1MB, " + DeptBulkService.MAX_ROWS
                    + "행까지이며 부서 조회 권한도 필요합니다.")
    @PostMapping(value = "/check", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.system.DeptBulkApiController#checkFile')")
    public ResponseEntity<ApiResponse<List<DeptBulkCheckRow>>> checkFile(@RequestPart("file") MultipartFile file) {
        return ResponseEntity.ok(ApiResponse.success(service.check(XlsxImport.read(file, COLUMNS, DeptBulkService.MAX_ROWS))));
    }

    @Operation(operationId = "registerDeptsInBulk", summary = "부서 일괄 등록",
            description = "검사한 부서를 한 번에 등록하고 새로 만든 수를 돌려줍니다. 모두 등록되거나 하나도 등록되지 않으며 이미 있는 부서는 건너뜁니다. "
                    + "부서 조회 권한도 필요합니다.")
    @PostMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.system.DeptBulkApiController#registerDepts')")
    public ResponseEntity<ApiResponse<Integer>> registerDepts(@Valid @RequestBody DeptBulkRegisterRequest request) {
        return ResponseEntity.ok(ApiResponse.success(service.register(request.depts())));
    }
}
