package nuri.api.support;

import nuri.business.domain.common.BaseSearchDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.streaming.SXSSFWorkbook;
import org.springframework.data.domain.Page;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import java.io.IOException;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.ToIntFunction;

/**
 * 전체 결과 xlsx export 의 공통 규칙.
 *
 * <p>로그·감사 원장 컨트롤러와 설문 결과 반출이 같은 형태의 export 를 제공하므로 상한 가드·스트리밍·
 * 응답 헤더를 한 곳에 모은다. 컨트롤러는 <b>어떤 행을, 어떤 열 이름으로</b> 쓸지만 정하고 나머지는 여기 규칙을 따른다.
 *
 * <p>[왜 상한인가 — 무제한 스트리밍 금지] 이 경로는 페이지 무관 <b>전체</b> 결과를 내보낸다.
 * 상한이 없으면 검색 조건이 느슨할 때 단일 HTTP 요청 하나가 수백만 행을 조회·직렬화하며 DB
 * 커넥션과 서블릿 스레드를 무기한 점유한다(백엔드 헌법 제9조 2항 — 커넥션 점유 시간 최소화,
 * 제14조 — OOM 방어). SXSSF 가 워크북 메모리는 창 크기로 억제하지만 <b>조회 결과 List 자체는
 * 힙에 실린다</b>. 그래서 행 수를 먼저 세고, 상한 초과면 400 으로 즉시 실패시켜 기간 필터 등으로
 * 조건을 좁히도록 강제한다.
 *
 * <p>[헌법 제6조 3항 binary/stream 예외] 공통 래퍼 밖 반환은 ① {@code Content-Disposition: attachment}
 * ② 명시적 {@code produces} ③ {@code ResponseContractLinterTest} binary 허용 census 등재의 세 조건으로
 * 허용된다. 이 헬퍼는 ①을 구조적으로 보장하고, ②·③ 은 각 컨트롤러가 선언한다.
 */
public final class XlsxExport {

    /** export 미디어 타입 — OOXML 스프레드시트(.xlsx). */
    public static final String XLSX_MEDIA_TYPE =
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    /** 서버측 전체 결과 export 의 행 상한. */
    public static final int MAX_EXPORT_ROWS = 100_000;

    /**
     * 전량 export 가 한 번에 읽는 쪽 크기 — 상한보다 하나 더 읽고, 읽은 행 수로 {@link #assertWithinCap} 을 다시 본다. 미리 센
     * 건수만큼만 읽으면 세는 사이에 들어온 새 행이 최신순 첫 쪽을 채워 기간의 가장 오래된 행이 파일에서 조용히 빠진다.
     */
    public static final int READ_PAGE_SIZE = MAX_EXPORT_ROWS + 1;

    /** SXSSF 메모리 창 — 이 행 수를 넘는 행은 임시 파일로 flush 되어 힙에 남지 않는다. */
    private static final int SXSSF_ROW_WINDOW = 200;
    private static final String FORMULA_PREFIXES = "=+-@";

    private XlsxExport() {
    }

    /** 한 행을 워크북에 쓰는 방법. 컨트롤러가 자기 DTO 를 아는 유일한 지점이다. */
    @FunctionalInterface
    public interface RowWriter<T> {
        void write(Row row, T item);
    }

    /**
     * 상한을 넘는 조회는 파일을 만들기 전에 실패시킨다.
     *
     * <p>0건이어도 실패시키지 않는다 — 조건에 맞는 결과가 없다는 사실 자체가 감사 증거이며,
     * 빈 파일은 그 사실을 정확히 전달한다.
     */
    public static void assertWithinCap(int totalCount) {
        assertTotalWithinCap(totalCount);
    }

    private static void assertTotalWithinCap(long totalCount) {
        if (totalCount > MAX_EXPORT_ROWS) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "export 대상이 " + totalCount + "행으로 상한(" + MAX_EXPORT_ROWS
                            + "행)을 초과합니다. 검색 기간이나 조건을 좁혀 다시 시도해 주세요.");
        }
    }

    /** 페이지 기반 검색 서비스에서 총 건수 확인 후 조건 일치 전량을 상한 내에서 조회한다. */
    public static <T> List<T> fetchAllWithinCap(
            BaseSearchDto searchDto, Function<BaseSearchDto, Page<T>> pageQuery) {
        searchDto.setPageIndex(1);
        searchDto.setPageUnit(1);
        assertTotalWithinCap(pageQuery.apply(searchDto).getTotalElements());
        searchDto.setPageUnit(READ_PAGE_SIZE);
        List<T> rows = pageQuery.apply(searchDto).getContent();
        assertWithinCap(rows.size());
        return rows;
    }

    /** 건수/목록 분리 서비스에서 총 건수 확인 후 조건 일치 전량을 상한 내에서 조회한다. */
    public static <T> List<T> fetchAllWithinCap(
            BaseSearchDto searchDto, ToIntFunction<BaseSearchDto> countQuery, Function<BaseSearchDto, List<T>> listQuery) {
        assertWithinCap(countQuery.applyAsInt(searchDto));
        searchDto.setPageIndex(1);
        searchDto.setPageUnit(READ_PAGE_SIZE);
        List<T> rows = listQuery.apply(searchDto);
        assertWithinCap(rows.size());
        return rows;
    }

    /** 문자열 셀 배열을 열 순서대로 쓰는 기본 행 작성기. */
    public static <T> RowWriter<T> textRow(Function<T, Object[]> values) {
        return (row, item) -> {
            Object[] cells = values.apply(item);
            for (int i = 0; i < cells.length; i++) {
                row.createCell(i).setCellValue(cells[i] != null ? String.valueOf(cells[i]) : "");
            }
        };
    }

    /** 한 파일에 담을 시트 하나. */
    public record SheetContent<T>(String name, String[] headers, List<T> rows, RowWriter<T> writer) {
    }

    /**
     * 확보된 행을 xlsx 첨부 응답으로 만든다.
     *
     * <p>⚠ {@code rows} 는 <b>호출 시점에 이미 조회가 끝난</b> 목록이어야 한다. 스트리밍 람다는
     * 요청 스레드 밖에서 실행되므로 그 안에서 조회하면 트랜잭션·보안 컨텍스트가 없다.
     */
    public static <T> ResponseEntity<StreamingResponseBody> attachment(
            String fileName, String sheetName, String[] headers, List<T> rows, RowWriter<T> writer) {

        return attachment(fileName, List.of(new SheetContent<>(sheetName, headers, rows, writer)));
    }

    /** 시트 여럿을 한 파일에 담는다. 차례가 파일의 시트 차례다. */
    public static ResponseEntity<StreamingResponseBody> attachment(String fileName, List<SheetContent<?>> sheets) {

        StreamingResponseBody body = out -> writeXlsx(out, sheets);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + fileName + "\"")
                .contentType(MediaType.parseMediaType(XLSX_MEDIA_TYPE))
                .body(body);
    }

    /** try-with-resources 가 SXSSF 임시 파일까지 정리한다. */
    private static void writeXlsx(OutputStream out, List<SheetContent<?>> sheets) throws IOException {
        try (SXSSFWorkbook workbook = new SXSSFWorkbook(SXSSF_ROW_WINDOW)) {
            Map<Short, CellStyle> quotePrefixedStyles = new HashMap<>();
            for (SheetContent<?> sheet : sheets) {
                writeSheet(workbook, sheet, quotePrefixedStyles);
            }
            workbook.write(out);
        }
    }

    private static <T> void writeSheet(SXSSFWorkbook workbook, SheetContent<T> content, Map<Short, CellStyle> quotePrefixedStyles) {
        Sheet sheet = workbook.createSheet(content.name());
        Row headerRow = sheet.createRow(0);
        for (int i = 0; i < content.headers().length; i++) {
            headerRow.createCell(i).setCellValue(content.headers()[i]);
        }
        protectFormulaCells(workbook, headerRow, quotePrefixedStyles);
        int rowIndex = 1;
        for (T item : content.rows()) {
            Row row = sheet.createRow(rowIndex++);
            content.writer().write(row, item);
            protectFormulaCells(workbook, row, quotePrefixedStyles);
        }
    }

    /**
     * 수식 트리거 문자({@code = + - @ \t \r} 및 선행 공백 뒤 {@code = + - @})로 시작하는
     * 문자열 셀에 OOXML {@code quotePrefixed} 스타일을 부여한다.
     *
     * <p>문자열 앞에 따옴표를 직접 붙이지 않고 셀 스타일 메타데이터만 설정해
     * 감사 원장 등 원본 문자열 값을 변조하지 않으면서 스프레드시트 수식 해석을 차단한다.
     */
    private static void protectFormulaCells(
            SXSSFWorkbook workbook, Row row, Map<Short, CellStyle> quotePrefixedStyles) {

        for (Cell cell : row) {
            if (cell.getCellType() != CellType.STRING || !isFormulaTrigger(cell.getStringCellValue())) {
                continue;
            }
            CellStyle baseStyle = cell.getCellStyle();
            short key = baseStyle != null ? baseStyle.getIndex() : 0;
            CellStyle protectedStyle = quotePrefixedStyles.computeIfAbsent(key, ignored -> {
                CellStyle next = workbook.createCellStyle();
                if (baseStyle != null && key != 0) {
                    next.cloneStyleFrom(baseStyle);
                }
                next.setQuotePrefixed(true);
                return next;
            });
            cell.setCellStyle(protectedStyle);
        }
    }

    /** 수식 인젝션 트리거 접두사 여부를 판별한다. */
    public static boolean isFormulaTrigger(String value) {
        if (value == null || value.isEmpty()) {
            return false;
        }
        char first = value.charAt(0);
        if (first == '\t' || first == '\r') {
            return true;
        }
        int index = 0;
        while (index < value.length() && Character.isWhitespace(value.charAt(index))) {
            index++;
        }
        return index < value.length() && FORMULA_PREFIXES.indexOf(value.charAt(index)) >= 0;
    }

    /** 빈 셀과 {@code "null"} 문자열을 구분하며 원본 문자열을 그대로 유지한다. */
    public static String nullSafe(String value) {
        return value != null ? value : "";
    }

    /** 숫자형 식별자·카운트를 문자열 셀로 쓴다(엑셀 자동 서식으로 값이 변형되지 않게). */
    public static String nullSafe(Number value) {
        return value != null ? String.valueOf(value) : "";
    }
}
