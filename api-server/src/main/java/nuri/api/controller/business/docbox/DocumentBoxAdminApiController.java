package nuri.api.controller.business.docbox;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.service.docbox.DocumentBoxAdminService;
import nuri.business.service.docbox.dto.DocumentBoxAdminDetailDto;
import nuri.business.service.docbox.dto.DocumentBoxAdminDto;
import nuri.business.service.docbox.dto.DocumentBoxSaveRequest;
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
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 문서함 관리(ADR-0088). 문서의 제목과 내용은 보이지 않는다. */
@Tag(name = "Document Box Admin", description = "문서함 관리 API")
@RestController
@RequestMapping("/api/v1/admin/operation/document-boxes")
@RequiredArgsConstructor
public class DocumentBoxAdminApiController {

    private final DocumentBoxAdminService boxes;

    @Operation(summary = "문서함 관리 목록", description = "이름 순으로 쓰는 양과 문서 수를 함께 돌려줍니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxAdminApiController#getManagedDocumentBoxes')")
    public ResponseEntity<ApiResponse<PageResponse<DocumentBoxAdminDto>>> getManagedDocumentBoxes(
            @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(boxes.getDocumentBoxes(PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "문서함 관리 상세", description = "볼 대상과 지금의 이름을 함께 돌려줍니다.")
    @GetMapping("/{docBoxSn}")
    @PrivacyAccess("문서함을 볼 대상(성명·부서)")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxAdminApiController#getManagedDocumentBox')")
    public ResponseEntity<ApiResponse<DocumentBoxAdminDetailDto>> getManagedDocumentBox(@PathVariable Long docBoxSn) {
        return ResponseEntity.ok(ApiResponse.success(boxes.getDocumentBox(docBoxSn)));
    }

    @Operation(summary = "문서함 등록", description = "쓰기 대상이 하나 이상 있어야 합니다.")
    @ConflictResponse("같은 이름의 문서함이 있음 (code: C008)")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxAdminApiController#createDocumentBox')")
    public ResponseEntity<ApiResponse<Long>> createDocumentBox(@Valid @RequestBody DocumentBoxSaveRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(boxes.createDocumentBox(request)));
    }

    @Operation(summary = "문서함 수정", description = "자기에게 새로 열리도록 대상을 바꾸지 못합니다. 바뀐 대상은 감사 원장에 남습니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 같은 이름의 문서함이 있음 (code: C008)")
    @PutMapping("/{docBoxSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxAdminApiController#updateDocumentBox')")
    public ResponseEntity<ApiResponse<Void>> updateDocumentBox(@PathVariable Long docBoxSn, @Valid @RequestBody DocumentBoxSaveRequest request) {
        boxes.updateDocumentBox(docBoxSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "문서함 삭제", description = "문서와 휴지통이 모두 비었을 때만 지웁니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 문서나 휴지통의 문서가 남아 있음 (code: C014)")
    @DeleteMapping("/{docBoxSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxAdminApiController#deleteDocumentBox')")
    public ResponseEntity<ApiResponse<Void>> deleteDocumentBox(@PathVariable Long docBoxSn, @Parameter(description = "화면이 읽은 버전") @RequestParam Integer version) {
        boxes.deleteDocumentBox(docBoxSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
