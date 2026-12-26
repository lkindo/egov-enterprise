package nuri.api.controller.business.report;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.service.report.ReportBoxService;
import nuri.business.service.report.dto.ReportOpinionRequest;
import nuri.foundation.core.report.ReportBoxDetail;
import nuri.foundation.core.report.ReportBoxItem;
import nuri.foundation.core.report.ReportBoxKind;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@Tag(name = "ReportBox", description = "보고함 API")
@RestController
@RequestMapping("/api/v1/report-box")
@RequiredArgsConstructor
public class ReportBoxApiController {

    /** 받은 보고함과 보낸 보고함. */
    public enum Box { RECEIVED, SENT }

    private final ReportBoxService reportBoxService;

    @Operation(summary = "보고함 목록", description = "내가 받거나 보낸 업무 보고와 메모 보고를 등록한 순서로 함께 돌려줍니다. 전체 조회 권한이 있어도 남의 보고는 싣지 않습니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.report.ReportBoxApiController#getReportBox')")
    public ResponseEntity<ApiResponse<PageResponse<ReportBoxItem>>> getReportBox(
            @Parameter(description = "받은 보고(RECEIVED)나 보낸 보고(SENT)") @RequestParam Box box,
            @Parameter(description = "아직 읽지 않은 받은 보고만") @RequestParam(defaultValue = "false") boolean unread,
            @Parameter(description = "보고 종류(WORK 업무 보고·MEMO 메모 보고). 비우면 전체") @RequestParam(required = false) ReportBoxKind kind,
            @Parameter(description = "의견·지시 여부(true 있음·false 없음). 비우면 전체") @RequestParam(required = false) Boolean answered,
            @Valid @ModelAttribute BaseSearchDto searchDto) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(
                reportBoxService.getReports(box == Box.RECEIVED, unread, kind, answered, searchDto.getSearchKeyword(), searchDto.toPageable()))));
    }

    @Operation(summary = "보고함 상세", description = "받은 사람이 처음 열면 읽은 때를 적습니다. 내가 보내거나 받은 보고가 아니면 404 입니다.")
    @GetMapping("/{kind}/{reportSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.report.ReportBoxApiController#getReportBoxDetail')")
    public ResponseEntity<ApiResponse<ReportBoxDetail>> getReportBoxDetail(@PathVariable ReportBoxKind kind, @PathVariable Long reportSn) {
        return ResponseEntity.ok(ApiResponse.success(reportBoxService.openReport(kind, reportSn)));
    }

    @Operation(summary = "보고에 의견 남기기", description = "받은 사람만 남깁니다. 상세에서 받은 확인값이 지금의 본문·첨부와 다르면 409 로 거절합니다.")
    @ConflictResponse("상세를 읽은 뒤 본문이나 첨부가 바뀜 (code: C013)")
    @PutMapping("/{kind}/{reportSn}/opinion")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.report.ReportBoxApiController#saveReportBoxOpinion')")
    public ResponseEntity<ApiResponse<Void>> saveReportBoxOpinion(@PathVariable ReportBoxKind kind, @PathVariable Long reportSn,
            @Valid @RequestBody ReportOpinionRequest request) {
        reportBoxService.leaveOpinion(kind, reportSn, request.opinion().trim(), request.readToken());
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
