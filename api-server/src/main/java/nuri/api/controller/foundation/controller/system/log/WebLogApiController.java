package nuri.api.controller.foundation.controller.system.log;

import nuri.api.support.XlsxExport;
import jakarta.validation.Valid;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.common.BaseSearchDto;
import nuri.business.domain.common.ServerSortWhitelist;
import nuri.business.service.log.WebLogManageService;
import nuri.business.service.log.dto.WebLogDto;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Page;
import org.springframework.http.ResponseEntity;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 웹 로그 조회 API (Admin).
 *
 * <p>[D-1 이행] 관리 화면 {@code /admin/system/logs/web} 은 이미 존재했고
 * {@code systemLogAdminService.getWebLogs()} 를 호출하고 있었으나 <b>대응 엔드포인트가 없었다</b>.
 * 그 사이 {@code tb_web_log} 에는 28,104행이 쌓여 있었다(2026-08-05 실측) — 수집은 되는데
 * 볼 수 없는 상태였다.
 *
 * <p><b>조회만 노출한다.</b> 적재는 {@code WebAuditLogListener}, 삭제는 보존기간 정책
 * ({@code LogRetentionScheduler})이 담당한다. 감사 로그를 관리자가 임의로 수정·삭제할 수 있으면
 * 증적으로서의 가치가 사라지므로 쓰기 엔드포인트를 두지 않는다.
 *
 * <p>인가는 조회 {@code WEB_LOG_READ}, 반출 {@code WEB_LOG_EXPORT} 권한이다(기본 그룹 ROLE_ADMIN·ROLE_SYSTEM).
 * 각 핸들러의 operation binding 을 HTTP 계층({@code OperationAuthorizationManager})과 메서드 계층
 * ({@code @PreAuthorize("@permissionPolicy.allowed(...)")})이 이중 집행한다(백엔드 헌법 제8조 이중 검증).
 */
@Slf4j
@Tag(name = "WebLog", description = "웹 로그 조회 API (Admin)")
@RestController("systemWebLogApiController")
@RequestMapping("/api/v1/admin/system/logs/web")
@RequiredArgsConstructor
public class WebLogApiController {

    private final WebLogManageService webLogManageService;

    /** 웹 로그 정렬 허용 목록 — 인덱스 컬럼({@code ix_tb_web_log_occr_ymd_url}, {@code pk_tb_web_log})만 허용한다. */
    private static final ServerSortWhitelist WEB_LOG_SORT =
            ServerSortWhitelist.of(Map.of("occrYmd", "occrYmd", "webLogSn", "webLogSn"));

    @Operation(summary = "웹 로그 목록 조회",
            description = "URL 부분일치 검색과 페이징을 지원합니다. 정렬은 sortBy=occrYmd|webLogSn 과 sortDir(asc·desc)로 목록 전체에 걸리며 비우면 발생일자 최신순이고 그 밖의 값은 400 입니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.log.WebLogApiController#getWebLogList')")
    public ResponseEntity<ApiResponse<PageResponse<WebLogDto>>> getWebLogList(
            @Valid @ModelAttribute BaseSearchDto searchDto,
            @RequestParam(required = false) String sortBy,
            @RequestParam(required = false) String sortDir) {
        Page<WebLogDto> page = webLogManageService.selectWebLogList(searchDto, WEB_LOG_SORT.resolve(sortBy, sortDir));
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    /**
     * 웹 로그 전체 결과 xlsx export.
     *
     * <p>[검색 조건 동일 바인딩] 목록 API 와 같은 {@link BaseSearchDto} 를 같은 서비스 메서드에 그대로
     * 전달하므로 화면에서 보던 필터(검색어·기간)와 정확히 같은 모집단이 내려간다. 페이지 파라미터만
     * 전체 결과로 덮어써 페이지와 무관하게 조건 일치 전량을 내보낸다.
     *
     * <p>[상한 판정] 이 서비스는 {@code Page} 를 돌려주므로 1건만 조회해 총 건수를 먼저 읽고,
     * 상한을 넘지 않을 때만 전량을 다시 조회한다 — 상한 초과 요청이 힙에 전량을 올리지 않게 한다.
     *
     * <p>[인가 — H3] 반출 전용 권한 {@code WEB_LOG_EXPORT} 다(목록은 {@code WEB_LOG_READ}, 기본 그룹은 둘 다
     * ROLE_ADMIN·ROLE_SYSTEM). HTTP·메서드 계층이 같은 operation binding 을 이중 집행한다.
     *
     * <p>[헌법 제6조 3항] binary/stream 예외의 세 조건(attachment · 명시 produces · 허용 census)을 따른다.
     */
    @Operation(summary = "웹 로그 전체 결과 xlsx export",
            description = "검색 조건(검색어·기간)은 목록 API 와 동일하게 바인딩하되 페이지 파라미터는 무시하고 "
                    + "조건 일치 전체 결과를 xlsx 로 스트리밍한다. 행 수가 상한을 초과하면 400 을 반환한다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200",
            description = "xlsx 바이너리 스트림",
            content = @Content(mediaType = XlsxExport.XLSX_MEDIA_TYPE,
                    schema = @Schema(type = "string", format = "binary")))
    @nuri.foundation.core.annotation.PrivacyAccess(value = "운영 로그 내보내기(사용자 식별자·접속 정보)", reasonParameter = "reason")
    @GetMapping(value = "/export.xlsx", produces = XlsxExport.XLSX_MEDIA_TYPE)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.log.WebLogApiController#exportWebLogs')")
    public ResponseEntity<StreamingResponseBody> exportWebLogs(
            @Valid @ModelAttribute BaseSearchDto searchDto,
            @io.swagger.v3.oas.annotations.Parameter(description = "내보내기 사유(2~200자). 감사 원장의 내보내기 기록에 함께 남는다.")
            @org.springframework.web.bind.annotation.RequestParam String reason) {

        searchDto.setPageIndex(1);
        searchDto.setPageUnit(1);
        int totalCount = (int) webLogManageService.selectWebLogList(searchDto).getTotalElements();
        XlsxExport.assertWithinCap(totalCount);

        searchDto.setPageUnit(Math.max(totalCount, 1));
        List<WebLogDto> rows = webLogManageService.selectWebLogList(searchDto).getContent();

        return XlsxExport.attachment("web-logs.xlsx", "web-logs",
                new String[]{"웹 로그 일련번호", "URL", "요청자 ID", "요청 IP", "발생일자", "처리시간(ms)"},
                rows,
                (row, dto) -> {
                    row.createCell(0).setCellValue(XlsxExport.nullSafe(dto.webLogSn()));
                    row.createCell(1).setCellValue(XlsxExport.nullSafe(dto.url()));
                    row.createCell(2).setCellValue(XlsxExport.nullSafe(dto.dmndUserId()));
                    row.createCell(3).setCellValue(XlsxExport.nullSafe(dto.dmndUserIpAddr()));
                    row.createCell(4).setCellValue(XlsxExport.nullSafe(dto.occrYmd()));
                    row.createCell(5).setCellValue(XlsxExport.nullSafe(dto.prcsTm()));
                });
    }
}
