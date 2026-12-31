package nuri.api.controller.foundation.controller.system.service.survey;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import nuri.api.support.XlsxExport;
import nuri.business.service.survey.SurveyResultService;
import nuri.business.service.survey.dto.SurveyResponseSubmitDto;
import nuri.business.service.survey.dto.SurveyStatsDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/**
 * 설문 참여 API — 응답 제출과 결과 통계.
 *
 * <p>[D-4 3단계] 종전에는 설문을 <b>만들 수는 있어도 답할 수는 없었다</b>.
 * {@code tb_srvy_rslt} 를 쓰는 계층이 통째로 없었고({@code SurveyService} 는 이 리포지토리를
 * 설문 삭제 시 연쇄 정리용으로만 주입), 프론트의 {@code /survey/stats}·{@code /survey/[id]} 는
 * 존재하지 않는 엔드포인트를 호출해 404 를 받고 있었다.
 *
 * <p><b>인가는 제출 {@code SURVEY_SUBMIT}, 결과 통계·반출 {@code SURVEY_READ} 권한이다</b>(기본 그룹에
 * ROLE_USER 포함). 설문 참여와 결과 열람은 관리 기능이 아니라 일반 사용자의 행위다. 다만 익명 제출은 허용하지 않는다 — 이 테이블에는 응답자 사용자 ID 컬럼이
 * 없어 제출자 식별이 감사 컬럼({@code frst_rgtr_id}, {@code @CreatedBy})에만 의존하며,
 * 그 값이 없으면 중복 제출 차단도 성립하지 않는다.
 *
 * <p>응답 <b>목록·삭제</b>는 관리 기능이라 {@link SurveyResponseAdminApiController} 로 분리했다.
 */
@Tag(name = "SurveySubmission", description = "설문 응답 제출 및 결과 통계 API")
@RestController("surveySubmissionApiController")
@RequestMapping("/api/v1/surveys/{srvySn}")
public class SurveySubmissionApiController {

    private final SurveyResultService surveyResultService;
    private final KeyedSubmissionGate submissionGate;

    public SurveySubmissionApiController(SurveyResultService surveyResultService,
            @Value("${nuri.survey.submission-concurrency:1}") int concurrency) {
        if (concurrency < 1) throw new IllegalArgumentException("nuri.survey.submission-concurrency must be positive");
        this.surveyResultService = surveyResultService;
        this.submissionGate = new KeyedSubmissionGate(concurrency);
    }

    @Operation(summary = "설문 결과 통계",
            description = "문항 × 항목 단위의 평면 분포를 반환한다. 응답이 0건인 항목도 0% 행으로 포함한다.")
    @GetMapping("/stats")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveySubmissionApiController#getStats')")
    public ResponseEntity<ApiResponse<List<SurveyStatsDto>>> getStats(@PathVariable Long srvySn) {
        return ResponseEntity.ok(ApiResponse.success(surveyResultService.getStats(srvySn)));
    }

    /** 결과 반출의 열 — 화면 통계와 같은 값·같은 분모(문항 응답자 수)다. */
    private static final String[] STATS_EXPORT_HEADERS = {"문항", "문항 유형", "선택 항목", "응답 수", "비율(%)", "문항 응답자 수"};

    @Operation(summary = "설문 결과 통계 xlsx 반출",
            description = "결과 통계와 같은 문항 × 항목 행을 xlsx 로 내려받는다. 응답자 이름·기타 답은 싣지 않는다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200",
            description = "xlsx 바이너리 스트림",
            content = @Content(mediaType = XlsxExport.XLSX_MEDIA_TYPE,
                    schema = @Schema(type = "string", format = "binary")))
    @GetMapping(value = "/stats/export.xlsx", produces = XlsxExport.XLSX_MEDIA_TYPE)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveySubmissionApiController#exportStats')")
    public ResponseEntity<StreamingResponseBody> exportStats(@PathVariable Long srvySn) {
        // 조회는 요청 스레드에서 끝낸다 — 스트리밍 람다 안에는 트랜잭션·보안 컨텍스트가 없다(XlsxExport 계약).
        List<SurveyStatsDto> rows = surveyResultService.getStats(srvySn);
        XlsxExport.assertWithinCap(rows.size());
        String fileName = "survey-" + srvySn + "-stats-"
                + LocalDate.now(ServiceTime.ZONE).format(DateTimeFormatter.BASIC_ISO_DATE) + ".xlsx";
        return XlsxExport.attachment(fileName, "설문 결과", STATS_EXPORT_HEADERS, rows, (row, stat) -> {
            row.createCell(0).setCellValue(XlsxExport.nullSafe(stat.qstnCn()));
            row.createCell(1).setCellValue(questionTypeLabel(stat.qstnTypeCd()));
            row.createCell(2).setCellValue(XlsxExport.nullSafe(stat.artclCn()));
            row.createCell(3).setCellValue(stat.count());
            row.createCell(4).setCellValue(stat.percentage());
            row.createCell(5).setCellValue(stat.respondentCount());
        });
    }

    private static String questionTypeLabel(String qstnTypeCd) {
        if ("2".equals(qstnTypeCd)) return "주관식";
        if ("1".equals(qstnTypeCd)) return "객관식";
        return XlsxExport.nullSafe(qstnTypeCd);
    }

    @Operation(summary = "설문 응답 제출",
            description = "문항 조회 시 받은 srvyVersion이 다르면 409입니다. 같은 사용자의 재제출은 거부합니다.")
    @nuri.api.support.ConflictResponse("문항 조회 때 받은 설문 버전과 다름")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200",
                    description = "설문 응답 제출 성공", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "503",
                    description = "설문 제출 대기 시간 초과 또는 대기 중단 (S002)",
                    content = @Content(mediaType = "application/json",
                            schema = @Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @PostMapping("/responses")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.foundation.controller.system.service.survey.SurveySubmissionApiController#submit')")
    public ResponseEntity<ApiResponse<Integer>> submit(
            @PathVariable Long srvySn,
            @Valid @RequestBody SurveyResponseSubmitDto dto) {
        // DB 연결을 얻기 전에 기다린다. 노드 간 중복 방지와 편집 충돌 판정은 서비스 트랜잭션이 맡는다.
        return ResponseEntity.ok(ApiResponse.success(
                submissionGate.runBounded(srvySn, () -> surveyResultService.submitResponse(srvySn, dto))));
    }

    private static final class KeyedSubmissionGate {
        private static final long WAIT_SECONDS = 3;
        private final int concurrency;
        private final ConcurrentHashMap<Long, SubmissionQueue> submissions = new ConcurrentHashMap<>();

        KeyedSubmissionGate(int concurrency) {
            this.concurrency = concurrency;
        }

        // 대기자까지 세어 같은 설문에 두 대기열이 생기지 않게 한다.
        private final class SubmissionQueue {
            final Semaphore slots = new Semaphore(concurrency, true);
            int references;
        }

        <T> T runBounded(Long srvySn, Supplier<T> action) {
            SubmissionQueue queue = submissions.compute(srvySn, (key, existing) -> {
                SubmissionQueue current = existing == null ? new SubmissionQueue() : existing;
                current.references++;
                return current;
            });
            boolean acquired = false;
            try {
                acquired = queue.slots.tryAcquire(WAIT_SECONDS, TimeUnit.SECONDS);
                if (!acquired) {
                    throw new BusinessException(CommonErrorCode.SERVER_OVERLOAD);
                }
                return action.get();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new BusinessException(CommonErrorCode.SERVER_OVERLOAD);
            } finally {
                if (acquired) {
                    queue.slots.release();
                }
                submissions.compute(srvySn, (key, current) -> --current.references == 0 ? null : current);
            }
        }
    }
}
