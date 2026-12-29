package nuri.api.controller.business.docbox;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import java.io.IOException;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.api.support.PageRequests;
import nuri.api.support.UnsortedPageable;
import nuri.business.service.docbox.DocumentPurgeService;
import nuri.business.service.docbox.DocumentService;
import nuri.business.service.docbox.DocumentUploadService;
import nuri.business.service.docbox.dto.DocumentDto;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentCreateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentRestoreRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentUpdateRequest;
import nuri.business.service.docbox.dto.DocumentRequests.DocumentVersionRequest;
import nuri.business.service.docbox.dto.DocumentSummaryDto;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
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
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/** 문서함의 문서(ADR-0088). 파일은 이 API 로만 올린다 — 일반 첨부로 올려 붙이면 올린 사람의 저장 한도에 걸린다. */
@Tag(name = "Document", description = "문서함의 문서 API")
@RestController
@RequestMapping("/api/v1/documents")
@RequiredArgsConstructor
public class DocumentApiController {

    private final DocumentService documents;
    private final DocumentUploadService uploads;
    private final DocumentPurgeService purges;

    @Operation(summary = "문서 목록과 검색", description = "볼 수 있는 문서함의 문서를 제목 순으로 돌려줍니다. 휴지통은 쓰기 대상인 문서함의 것만, 나중에 지운 것부터 돌려줍니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentApiController#getDocuments')")
    public ResponseEntity<ApiResponse<PageResponse<DocumentSummaryDto>>> getDocuments(
            @Parameter(description = "문서함일련번호. 비우면 볼 수 있는 모든 문서함") @RequestParam(required = false) Long docBoxSn,
            @Parameter(description = "문서폴더일련번호. 비우면 모든 폴더") @RequestParam(required = false) Long docFldrSn,
            @Parameter(description = "휴지통을 볼지") @RequestParam(defaultValue = "false") boolean trash,
            @Parameter(description = "제목에서 찾을 말") @RequestParam(required = false) @Size(max = 200) String keyword,
            @PageableDefault(size = 20) @UnsortedPageable Pageable requestedPage) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                documents.getDocuments(docBoxSn, docFldrSn, trash, keyword, PageRequests.unsorted(requestedPage)))));
    }

    @Operation(summary = "문서 상세", description = "올린 버전을 최근 것부터 함께 돌려줍니다. 휴지통의 문서는 쓰기 대상에게만 보이고 내려받지 못합니다.")
    @GetMapping("/{kpngDocSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentApiController#getDocument')")
    public ResponseEntity<ApiResponse<DocumentDto>> getDocument(@PathVariable Long kpngDocSn) {
        return ResponseEntity.ok(ApiResponse.success(documents.getDocument(kpngDocSn)));
    }

    @Operation(summary = "문서 등록(파일 포함)", description = "파일 하나를 첫 버전으로 올립니다. 파일 형식과 크기는 첨부와 같고, 올린 사람이 아니라 문서함의 저장 한도에 셉니다.")
    @ConflictResponse("사용하지 않는 문서함임 (code: C014)")
    @PostMapping(value = "/with-file", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentApiController#createDocument')")
    public ResponseEntity<ApiResponse<Long>> createDocument(@Valid @RequestPart("document") DocumentCreateRequest request,
            @RequestPart("file") MultipartFile file) throws IOException {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(uploads.createDocument(request, file)));
    }

    @Operation(summary = "새 버전 등록(파일 포함)", description = "파일 하나를 다음 버전으로 올리고 그 버전의 번호를 돌려줍니다. 한 문서에 50개까지 올립니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 휴지통에 있는 문서임, 버전이 50개임, 사용하지 않는 문서함임 (code: C014)")
    @PostMapping(value = "/{kpngDocSn}/versions/with-file", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentApiController#createDocumentVersion')")
    public ResponseEntity<ApiResponse<Integer>> createDocumentVersion(@PathVariable Long kpngDocSn,
            @Valid @RequestPart("version") DocumentVersionRequest request, @RequestPart("file") MultipartFile file) throws IOException {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(uploads.createDocumentVersion(kpngDocSn, request, file)));
    }

    @Operation(summary = "문서 수정", description = "제목과 설명을 바꾸고 같은 문서함의 다른 폴더로 옮깁니다. 버전을 만들지 않습니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 휴지통에 있는 문서임, 사용하지 않는 문서함임 (code: C014)")
    @PutMapping("/{kpngDocSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentApiController#updateDocument')")
    public ResponseEntity<ApiResponse<Void>> updateDocument(@PathVariable Long kpngDocSn, @Valid @RequestBody DocumentUpdateRequest request) {
        documents.updateDocument(kpngDocSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "문서를 휴지통으로", description = "휴지통에 30일 두었다가 모든 버전의 파일까지 지웁니다. 그동안 되돌릴 수 있습니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 이미 휴지통에 있음, 사용하지 않는 문서함임 (code: C014)")
    @DeleteMapping("/{kpngDocSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentApiController#discardDocument')")
    public ResponseEntity<ApiResponse<Void>> discardDocument(@PathVariable Long kpngDocSn, @Parameter(description = "화면이 읽은 버전") @RequestParam Integer version) {
        documents.discardDocument(kpngDocSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "문서 되돌리기", description = "휴지통에서 되돌립니다. 있던 폴더가 지워졌으면 맨 위 폴더로 옵니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 휴지통에 없음, 사용하지 않는 문서함임 (code: C014)")
    @PatchMapping("/{kpngDocSn}/restore")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentApiController#restoreDocument')")
    public ResponseEntity<ApiResponse<Void>> restoreDocument(@PathVariable Long kpngDocSn, @Valid @RequestBody DocumentRestoreRequest request) {
        documents.restoreDocument(kpngDocSn, request.version());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "문서 영구 삭제", description = "휴지통의 문서를 기다리지 않고 모든 버전의 파일까지 지웁니다. 되돌릴 수 없습니다.")
    @ConflictResponse("읽은 버전과 다름 (code: C013), 휴지통에 없음, 사용하지 않는 문서함임 (code: C014)")
    @DeleteMapping("/{kpngDocSn}/permanent")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.docbox.DocumentApiController#purgeDocument')")
    public ResponseEntity<ApiResponse<Void>> purgeDocument(@PathVariable Long kpngDocSn, @Parameter(description = "화면이 읽은 버전") @RequestParam Integer version) {
        purges.purgeDocument(kpngDocSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
