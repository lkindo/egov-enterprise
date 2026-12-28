package nuri.api.controller.business.docbox;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.business.service.docbox.DocumentFolderService;
import nuri.business.service.docbox.DocumentService;
import nuri.business.service.docbox.dto.DocumentBoxDto;
import nuri.business.service.docbox.dto.DocumentBoxViewDto;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentFolderCreateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentFolderRenameRequest;
import nuri.foundation.core.response.ApiResponse;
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

/** 문서함과 그 폴더(ADR-0088). 볼 수 없는 문서함은 없는 문서함과 같은 404 로 답한다. */
@Tag(name = "Document Box", description = "문서함 API")
@RestController
@RequestMapping("/api/v1/document-boxes")
@RequiredArgsConstructor
public class DocumentBoxApiController {

    private final DocumentService documents;
    private final DocumentFolderService folders;

    @Operation(summary = "볼 수 있는 문서함", description = "전 직원, 내가 바로 속한 부서, 나를 대상으로 정한 문서함을 이름 순으로 돌려줍니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxApiController#getDocumentBoxes')")
    public ResponseEntity<ApiResponse<List<DocumentBoxDto>>> getDocumentBoxes() {
        return ResponseEntity.ok(ApiResponse.success(documents.getDocumentBoxes()));
    }

    @Operation(summary = "문서함과 폴더", description = "문서함의 쓰는 양과 폴더 전체를 돌려줍니다.")
    @GetMapping("/{docBoxSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxApiController#getDocumentBox')")
    public ResponseEntity<ApiResponse<DocumentBoxViewDto>> getDocumentBox(@PathVariable Long docBoxSn) {
        return ResponseEntity.ok(ApiResponse.success(documents.getDocumentBox(docBoxSn)));
    }

    @Operation(summary = "폴더 만들기", description = "쓰기 대상이 맨 위 폴더 아래로 3단계까지 만듭니다. 한 폴더 안에서 이름은 겹치지 않습니다.")
    @ConflictResponse("사용하지 않는 문서함이거나 폴더가 200개를 넘음 (code: C014)")
    @PostMapping("/{docBoxSn}/folders")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxApiController#createDocumentFolder')")
    public ResponseEntity<ApiResponse<Long>> createDocumentFolder(@PathVariable Long docBoxSn, @Valid @RequestBody DocumentFolderCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(folders.createDocumentFolder(docBoxSn, request)));
    }

    @Operation(summary = "폴더 이름 바꾸기", description = "맨 위 폴더는 바꾸지 못합니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 맨 위 폴더이거나 사용하지 않는 문서함임 (code: C014)")
    @PutMapping("/{docBoxSn}/folders/{docFldrSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxApiController#renameDocumentFolder')")
    public ResponseEntity<ApiResponse<Void>> renameDocumentFolder(@PathVariable Long docBoxSn, @PathVariable Long docFldrSn,
            @Valid @RequestBody DocumentFolderRenameRequest request) {
        folders.renameDocumentFolder(docBoxSn, docFldrSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "폴더 지우기", description = "안에 문서와 폴더가 없을 때만 지웁니다. 여기서 휴지통으로 간 문서는 맨 위 폴더로 옮겨 둡니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 폴더 안에 문서나 폴더가 있음, 맨 위 폴더임, 사용하지 않는 문서함임 (code: C014)")
    @DeleteMapping("/{docBoxSn}/folders/{docFldrSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentBoxApiController#deleteDocumentFolder')")
    public ResponseEntity<ApiResponse<Void>> deleteDocumentFolder(@PathVariable Long docBoxSn, @PathVariable Long docFldrSn,
            @Parameter(description = "화면이 읽은 버전") @RequestParam Integer version) {
        folders.deleteDocumentFolder(docBoxSn, docFldrSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
