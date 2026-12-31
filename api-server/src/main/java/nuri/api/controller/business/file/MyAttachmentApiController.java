package nuri.api.controller.business.file;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import nuri.business.service.file.FileService;
import nuri.business.service.file.dto.MyAttachmentUsage;
import nuri.foundation.core.response.ApiResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@Tag(name = "File", description = "파일 관리 API")
@RestController
@RequestMapping("/api/v1/me/attachments")
@RequiredArgsConstructor
public class MyAttachmentApiController {
    private final FileService fileService;

    @Operation(summary = "내 첨부 사용량", description = "업무에 연결된 파일은 크기만 표시합니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.file.MyAttachmentApiController#getMyAttachmentUsage')")
    public ResponseEntity<ApiResponse<MyAttachmentUsage>> getMyAttachmentUsage(@PageableDefault(size = 10) Pageable pageable) {
        return ResponseEntity.ok().cacheControl(org.springframework.http.CacheControl.noStore())
                .body(ApiResponse.success(fileService.getMyAttachmentUsage(pageable)));
    }

    @Operation(summary = "내 미사용 첨부 삭제", description = "내가 올린 파일 중 어떤 업무에도 연결되지 않은 한 건만 삭제합니다.")
    @nuri.api.support.ConflictResponse("동시 변경으로 첨부 정리가 충돌한 경우(C013)")
    @DeleteMapping("/{detailId}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.file.MyAttachmentApiController#reclaimUnusedFile')")
    public ResponseEntity<ApiResponse<Void>> reclaimUnusedFile(@PathVariable UUID detailId) {
        fileService.reclaimUnusedFile(detailId);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
