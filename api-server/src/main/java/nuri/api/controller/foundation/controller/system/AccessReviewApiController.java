package nuri.api.controller.foundation.controller.system;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import nuri.api.support.ConflictResponse;
import nuri.api.support.UnsortedPageable;
import nuri.api.support.XlsxExport;
import nuri.api.support.XlsxExport.SheetContent;
import nuri.business.domain.auth.AccessReviewDecision;
import nuri.business.domain.auth.AccessReviewStatus;
import nuri.business.domain.auth.AccessReviewType;
import nuri.business.service.auth.AccessReviewService;
import nuri.business.service.auth.dto.AccessReviewDto.*;
import nuri.foundation.core.annotation.PrivacyAccess;
import nuri.foundation.core.annotation.SensitiveOperation;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** 권한과 개인정보 조회 기록의 정기 점검(ADR-0084). 볼 수 없는 종류의 점검은 없는 점검과 같은 404 로 답한다. */
@Tag(name = "Access Review", description = "권한·개인정보 조회의 정기 점검")
@RestController
@RequestMapping("/api/v1/admin/access-reviews")
@RequiredArgsConstructor
public class AccessReviewApiController {

    private static final String CONFLICT = "읽은 버전과 다름 (code: C013), 이미 끝난 점검임 (code: C014)";

    private final AccessReviewService service;

    @Operation(operationId = "accessReviews", summary = "정기 점검 목록", description = "최근에 시작한 순입니다. 개인정보 조회 점검은 개인정보 조회 기록을 볼 수 있는 사람에게만 나옵니다.")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#accessReviews')")
    public ApiResponse<PageResponse<AccessReviewSummary>> accessReviews(@RequestParam(required = false) AccessReviewType type,
            @RequestParam(required = false) AccessReviewStatus status, @PageableDefault(size = 20) @UnsortedPageable Pageable page) {
        return ApiResponse.success(PageResponse.of(service.reviews(type, status, page.getPageNumber(), page.getPageSize())));
    }

    @Operation(operationId = "accessReviewLastCompletions", summary = "종류마다 마지막으로 완료한 점검의 때")
    @GetMapping("/last-completions")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#lastCompletions')")
    public ApiResponse<List<AccessReviewLastCompletion>> lastCompletions() {
        return ApiResponse.success(service.lastCompletions());
    }

    @Operation(operationId = "accessReviewScope", summary = "권한 점검에서 고를 그룹과 부서")
    @GetMapping("/scope")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#scope')")
    public ApiResponse<AccessReviewScope> scope() {
        return ApiResponse.success(service.scope());
    }

    @Operation(operationId = "startAuthorizationReview", summary = "권한 점검 시작", description = "고른 그룹의 지금 배정을 사본으로 담습니다. 5,000줄까지입니다.")
    @SensitiveOperation("권한 점검 시작")
    @PostMapping("/authorization")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#startAuthorizationReview')")
    public ApiResponse<AccessReviewDetail> startAuthorizationReview(@Valid @RequestBody StartAuthorizationReview request) {
        return ApiResponse.created(service.startAuthorizationReview(request));
    }

    @Operation(operationId = "startPrivacyReview", summary = "개인정보 조회 점검 시작", description = "기간의 조회 기록을 조회한 사람마다 합쳐 담습니다. 어제까지, 한 번에 3개월까지입니다.")
    @SensitiveOperation("개인정보 조회 점검 시작")
    @PostMapping("/privacy")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#startPrivacyReview')")
    public ApiResponse<AccessReviewDetail> startPrivacyReview(@Valid @RequestBody StartPrivacyReview request) {
        return ApiResponse.created(service.startPrivacyReview(request));
    }

    @Operation(operationId = "accessReview", summary = "정기 점검 상세")
    @GetMapping("/{id}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#accessReview')")
    public ApiResponse<AccessReviewDetail> accessReview(@PathVariable long id) {
        return ApiResponse.success(service.review(id));
    }

    @Operation(operationId = "accessReviewTargets", summary = "정기 점검의 줄", description = "점검을 시작한 때의 사본입니다.")
    @GetMapping("/{id}/targets")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#accessReviewTargets')")
    public ApiResponse<PageResponse<AccessReviewTargetRow>> accessReviewTargets(@PathVariable long id,
            @Parameter(description = "참이면 판정하지 않았거나 조치를 적지 않은 줄만") @RequestParam(defaultValue = "false") boolean pending,
            @RequestParam(required = false) AccessReviewDecision decision,
            @Parameter(description = "이름·로그인 ID·부서·그룹 이름의 일부") @RequestParam(required = false) String keyword,
            @PageableDefault(size = 50) @UnsortedPageable Pageable page) {
        return ApiResponse.success(PageResponse.of(service.targets(id, pending, decision, keyword, page.getPageNumber(), page.getPageSize())));
    }

    @Operation(operationId = "decideAccessReview", summary = "정기 점검 판정", description = "고른 줄을 같은 판정으로 적습니다. 회수(REVOKE)는 실제 배정을 거두며 한 줄이라도 거둘 수 없으면 모두 저장하지 않습니다.")
    @ConflictResponse(CONFLICT + ", 점검을 시작한 뒤 바뀐 배정을 회수하려 함 (code: C013), 이미 회수한 줄임 (code: C014)")
    @SensitiveOperation("정기 점검 판정")
    @PatchMapping("/{id}/targets")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#decideAccessReview')")
    public ApiResponse<AccessReviewDetail> decideAccessReview(@PathVariable long id, @Valid @RequestBody DecideAccessReview request) {
        return ApiResponse.success(service.decide(id, request));
    }

    @Operation(operationId = "recordAccessReviewAction", summary = "확인 필요에 대한 조치 기록")
    @ConflictResponse(CONFLICT)
    @SensitiveOperation("정기 점검 조치 기록")
    @PatchMapping("/{id}/targets/{targetId}/action")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#recordAccessReviewAction')")
    public ApiResponse<AccessReviewDetail> recordAccessReviewAction(@PathVariable long id, @PathVariable long targetId,
            @Valid @RequestBody RecordAccessReviewAction request) {
        return ApiResponse.success(service.recordAction(id, targetId, request));
    }

    @Operation(operationId = "completeAccessReview", summary = "정기 점검 완료", description = "모든 줄을 판정하고 확인 필요마다 조치를 적어야 합니다. 완료하면 더 바꿀 수 없습니다.")
    @ConflictResponse(CONFLICT)
    @SensitiveOperation("정기 점검 완료")
    @PatchMapping("/{id}/complete")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#completeAccessReview')")
    public ApiResponse<AccessReviewDetail> completeAccessReview(@PathVariable long id, @Valid @RequestBody CompleteAccessReview request) {
        return ApiResponse.success(service.complete(id, request));
    }

    @Operation(operationId = "cancelAccessReview", summary = "정기 점검 취소", description = "이미 거둔 권한은 되돌리지 않습니다.")
    @ConflictResponse(CONFLICT)
    @SensitiveOperation("정기 점검 취소")
    @PatchMapping("/{id}/cancel")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#cancelAccessReview')")
    public ApiResponse<AccessReviewDetail> cancelAccessReview(@PathVariable long id, @Valid @RequestBody CancelAccessReview request) {
        return ApiResponse.success(service.cancel(id, request));
    }

    /**
     * 완료한 점검의 증적 파일. 이름과 개인정보 조회 건수가 들어 있어 다른 내보내기와 같이 사유를 받고 응답 전에 기록을 남긴다.
     */
    @Operation(operationId = "exportAccessReview", summary = "정기 점검 증적 받기", description = "완료한 점검만 받을 수 있습니다. 받는 사유가 감사 원장에 남습니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200", description = "xlsx 바이너리 스트림",
            content = @Content(mediaType = XlsxExport.XLSX_MEDIA_TYPE, schema = @Schema(type = "string", format = "binary")))
    @PrivacyAccess(value = "정기 점검 증적(이름·로그인 ID·부서·판정)", reasonParameter = "reason", download = true)
    @GetMapping(value = "/{id}/evidence.xlsx", produces = XlsxExport.XLSX_MEDIA_TYPE)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.AccessReviewApiController#exportAccessReview')")
    public ResponseEntity<StreamingResponseBody> exportAccessReview(@PathVariable long id,
            @Parameter(description = "받는 사유(2~200자)") @RequestParam String reason) {
        AccessReviewEvidence evidence = service.evidence(id);
        boolean privacy = evidence.review().summary().type() == AccessReviewType.PRIVACY;
        return XlsxExport.attachment("access-review-" + id + ".xlsx", List.of(
                new SheetContent<>("점검", new String[]{"항목", "내용"}, summaryRows(evidence, privacy), XlsxExport.textRow(row -> row)),
                new SheetContent<>("대상", privacy ? PRIVACY_HEADERS : AUTHORIZATION_HEADERS, evidence.targets(),
                        XlsxExport.textRow(row -> privacy ? privacyRow(row) : authorizationRow(row)))));
    }

    private static List<Object[]> summaryRows(AccessReviewEvidence evidence, boolean privacy) {
        AccessReviewDetail review = evidence.review();
        AccessReviewSummary summary = review.summary();
        AccessReviewCounts counts = summary.counts();
        List<Object[]> rows = new ArrayList<>();
        rows.add(new Object[]{"점검 이름", summary.name()});
        rows.add(new Object[]{"점검 번호", summary.id()});
        rows.add(new Object[]{"종류", privacy ? "개인정보 조회 점검" : "권한 점검"});
        rows.add(new Object[]{privacy ? "기간" : "대상", summary.scope()});
        rows.add(new Object[]{"시작", summary.startedAt() + " " + evidence.startedBy()});
        rows.add(new Object[]{"완료", summary.completedAt() + " " + summary.manager()});
        rows.add(new Object[]{"점검한 줄", summary.targets()});
        if (privacy) {
            rows.add(new Object[]{"이상 없음", counts.clear()});
            rows.add(new Object[]{"확인 필요", counts.check()});
        } else {
            rows.add(new Object[]{"유지", counts.keep()});
            rows.add(new Object[]{"회수", counts.revoke()});
            rows.add(new Object[]{"이미 회수됨", counts.gone()});
        }
        rows.add(new Object[]{"본인 판정", counts.self()});
        rows.add(new Object[]{"종합 의견", review.opinion()});
        rows.add(new Object[]{"확인값(SHA-256)", review.hash()});
        rows.add(new Object[]{"확인값 대조", evidence.intact() ? "점검 기록에 적어 둔 값과 같습니다. 감사 원장에 남은 값과는 따로 견주어 주세요." : "다릅니다. 완료한 뒤 점검 기록이 바뀌었습니다."});
        if (privacy) {
            rows.add(new Object[]{"읽는 법", "개인정보를 담은 응답을 준비한 때의 기록입니다. 상대가 받았는지는 알 수 없고 거절된 시도는 들어 있지 않습니다. "
                    + "업무 시간 밖은 토·일요일과 평일 20시~다음 날 7시(한국 시간)이며 공휴일은 가리지 못합니다."});
        }
        return rows;
    }

    private static final String[] AUTHORIZATION_HEADERS = {"이름", "로그인 ID", "부서", "계정 상태", "마지막 로그인", "그룹", "그룹 코드", "종료일",
            "판정", "사유", "판정한 때", "판정한 사람", "본인 판정", "시작 뒤 바뀜"};
    private static final String[] PRIVACY_HEADERS = {"이름", "로그인 ID", "부서", "계정 상태", "마지막 로그인", "조회", "내려받기", "구분 전", "업무 시간 밖",
            "판정", "사유", "판정한 때", "판정한 사람", "본인 판정", "조치"};

    private static Object[] authorizationRow(AccessReviewTargetRow row) {
        return new Object[]{row.userName(), row.loginId(), row.departmentName(), status(row), row.lastLoginAt(), row.groupName(), row.groupCode(),
                row.endYmd(), decision(row.decision()), row.reason(), row.decidedAt(), row.decidedBy(), yes(row.self()), yes(row.changed())};
    }

    private static Object[] privacyRow(AccessReviewTargetRow row) {
        return new Object[]{row.userName(), row.loginId(), row.departmentName(), status(row), row.lastLoginAt(), row.views(), row.downloads(),
                row.unclassified(), row.outOfHours(), decision(row.decision()), row.reason(), row.decidedAt(), row.decidedBy(), yes(row.self()), row.action()};
    }

    private static String status(AccessReviewTargetRow row) {
        if (row.userName() == null) return "지워진 계정";
        return switch (row.userStatus() == null ? "" : row.userStatus()) {
            case "P" -> "정상";
            case "A" -> "승인 대기";
            case "D" -> "비활성";
            default -> "";
        };
    }

    private static String decision(AccessReviewDecision decision) {
        return switch (decision) {
            case KEEP -> "유지";
            case REVOKE -> "회수";
            case GONE -> "이미 회수됨";
            case CLEAR -> "이상 없음";
            case CHECK -> "확인 필요";
        };
    }

    private static String yes(boolean value) {
        return value ? "예" : "";
    }
}
