package nuri.api.support;

import nuri.business.domain.common.BaseSearchDto;
import nuri.foundation.core.exception.BusinessException;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.time.LocalDateTime;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class XlsxExportTest {

    @Test
    @DisplayName("수식 인젝션 트리거 접두사는 탐지하고 원본 문자열은 변조하지 않는다")
    void detectsFormulaTriggerWithoutMutatingAuditValues() {
        assertThat(XlsxExport.isFormulaTrigger(null)).isFalse();
        assertThat(XlsxExport.isFormulaTrigger("")).isFalse();
        assertThat(XlsxExport.isFormulaTrigger("=SUM(A1:A2)")).isTrue();
        assertThat(XlsxExport.isFormulaTrigger("+cmd|'/C calc'!A0")).isTrue();
        assertThat(XlsxExport.isFormulaTrigger("-1+1")).isTrue();
        assertThat(XlsxExport.isFormulaTrigger("@SUM(1,2)")).isTrue();
        assertThat(XlsxExport.isFormulaTrigger("\t=1+1")).isTrue();
        assertThat(XlsxExport.isFormulaTrigger("\r=1+1")).isTrue();
        assertThat(XlsxExport.isFormulaTrigger("  =cmd")).isTrue();
        assertThat(XlsxExport.isFormulaTrigger(" \u000B +1")).isTrue();
        assertThat(XlsxExport.isFormulaTrigger("  \t")).isFalse();
        assertThat(XlsxExport.isFormulaTrigger("   ")).isFalse();
        assertThat(XlsxExport.isFormulaTrigger("2026-11-27")).isFalse();
        assertThat(XlsxExport.nullSafe("2026-11-27")).isEqualTo("2026-11-27");
        assertThat(XlsxExport.nullSafe("+user")).isEqualTo("+user");
        assertThat(XlsxExport.nullSafe(123L)).isEqualTo("123");
    }

    @Test
    @DisplayName("attachment 스트림은 수식 트리거 셀에 quotePrefixed 스타일을 부여하면서 원본 값을 보존한다")
    void attachmentPreservesOriginalValuesWithQuotePrefixedStyle() throws Exception {
        List<String> payloads = List.of("=1+1", "+user", "-100", "@SUM(1,2)", "\t=cmd", "  =cmd");
        var response = XlsxExport.attachment("test.xlsx", "sheet",
                new String[]{"사용자", "설명"},
                payloads,
                (row, value) -> {
                    row.createCell(0).setCellValue(XlsxExport.nullSafe(value));
                    row.createCell(1).setCellValue(XlsxExport.nullSafe("정상 텍스트"));
                });

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        response.getBody().writeTo(out);
        try (XSSFWorkbook workbook = new XSSFWorkbook(new ByteArrayInputStream(out.toByteArray()))) {
            Sheet sheet = workbook.getSheetAt(0);
            for (int i = 0; i < payloads.size(); i++) {
                Cell triggerCell = sheet.getRow(i + 1).getCell(0);
                Cell normalCell = sheet.getRow(i + 1).getCell(1);

                assertThat(triggerCell.getCellType()).isEqualTo(CellType.STRING);
                assertThat(triggerCell.getStringCellValue()).isEqualTo(payloads.get(i));
                assertThat(triggerCell.getCellStyle().getQuotePrefixed()).isTrue();

                assertThat(normalCell.getCellType()).isEqualTo(CellType.STRING);
                assertThat(normalCell.getStringCellValue()).isEqualTo("정상 텍스트");
                assertThat(normalCell.getCellStyle().getQuotePrefixed()).isFalse();
            }
        }
    }

    @Test
    @DisplayName("fetchAllWithinCap(Page)는 정상/0건/상한초과/int오버플로우 경계를 정확히 판정한다")
    void fetchAllWithinCapPageQueryEnforcesCapAndAvoidsNarrowingOverflow() {
        BaseSearchDto search = new BaseSearchDto();
        search.setPageIndex(3);
        search.setPageUnit(25);

        AtomicInteger calls = new AtomicInteger();
        List<String> rows = XlsxExport.fetchAllWithinCap(search, dto -> {
            int call = calls.incrementAndGet();
            if (call == 1) {
                assertThat(dto.getPageIndex()).isEqualTo(1);
                assertThat(dto.getPageUnit()).isEqualTo(1);
                return new PageImpl<>(List.of("a"), PageRequest.of(0, 1), 2);
            }
            assertThat(dto.getPageIndex()).isEqualTo(1);
            assertThat(dto.getPageUnit()).isEqualTo(XlsxExport.READ_PAGE_SIZE);
            return new PageImpl<>(List.of("a", "b"), PageRequest.of(0, XlsxExport.READ_PAGE_SIZE), 2);
        });
        assertThat(rows).containsExactly("a", "b");
        assertThat(calls.get()).isEqualTo(2);

        List<String> empty = XlsxExport.fetchAllWithinCap(new BaseSearchDto(),
                dto -> new PageImpl<>(List.of(), PageRequest.of(0, 1), 0));
        assertThat(empty).isEmpty();

        // Deliberate improvement over legacy int cast: oversized counts fail immediately before fetching page data.
        AtomicInteger overCapCalls = new AtomicInteger();
        assertThatThrownBy(() -> XlsxExport.fetchAllWithinCap(new BaseSearchDto(), dto -> {
            overCapCalls.incrementAndGet();
            return new PageImpl<>(List.of(), PageRequest.of(0, 1), (long) Integer.MAX_VALUE + 1L);
        })).isInstanceOf(BusinessException.class);
        assertThat(overCapCalls.get()).isEqualTo(1);

        AtomicInteger growthRaceCalls = new AtomicInteger();
        List<String> oversized = java.util.Collections.nCopies(XlsxExport.MAX_EXPORT_ROWS + 1, "x");
        assertThatThrownBy(() -> XlsxExport.fetchAllWithinCap(new BaseSearchDto(), dto -> {
            if (growthRaceCalls.incrementAndGet() == 1) {
                return new PageImpl<>(List.of("x"), PageRequest.of(0, 1), 1);
            }
            return new PageImpl<>(oversized, PageRequest.of(0, XlsxExport.READ_PAGE_SIZE), oversized.size());
        })).isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("fetchAllWithinCap(count+list)는 건수 초과 시 목록 조회를 생략하고 행 증가 경합도 차단한다")
    void fetchAllWithinCapCountListEnforcesCap() {
        AtomicInteger listCalls = new AtomicInteger();
        assertThatThrownBy(() -> XlsxExport.fetchAllWithinCap(
                new BaseSearchDto(),
                dto -> XlsxExport.MAX_EXPORT_ROWS + 1,
                dto -> {
                    listCalls.incrementAndGet();
                    return List.of();
                })).isInstanceOf(BusinessException.class);
        assertThat(listCalls.get()).isZero();

        List<String> oversized = java.util.Collections.nCopies(XlsxExport.MAX_EXPORT_ROWS + 1, "x");
        assertThatThrownBy(() -> XlsxExport.fetchAllWithinCap(
                new BaseSearchDto(),
                dto -> 1,
                dto -> oversized)).isInstanceOf(BusinessException.class);

        List<String> ok = XlsxExport.fetchAllWithinCap(
                new BaseSearchDto(),
                dto -> 1,
                dto -> List.of("row-1"));
        assertThat(ok).containsExactly("row-1");
    }

    @Test
    @DisplayName("textRow는 문자열·숫자·시각·null을 순서대로 쓰고 수식 트리거를 보호한다")
    void textRowWritesTypesAndNullsWithFormulaProtection() throws Exception {
        record SampleRow(Long id, LocalDateTime at, String text, String missing) {}
        LocalDateTime time = LocalDateTime.of(2026, 12, 17, 9, 30, 0);
        var response = XlsxExport.attachment("sample.xlsx", "sheet",
                new String[]{"ID", "시각", "문구", "비고"},
                List.of(new SampleRow(42L, time, "=HYPERLINK(\"x\")", null)),
                XlsxExport.textRow(item -> new Object[]{item.id(), item.at(), item.text(), item.missing()}));

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        response.getBody().writeTo(out);
        try (XSSFWorkbook workbook = new XSSFWorkbook(new ByteArrayInputStream(out.toByteArray()))) {
            Sheet sheet = workbook.getSheetAt(0);
            var row = sheet.getRow(1);
            assertThat(row.getCell(0).getStringCellValue()).isEqualTo("42");
            assertThat(row.getCell(1).getStringCellValue()).isEqualTo(time.toString());
            assertThat(row.getCell(2).getStringCellValue()).isEqualTo("=HYPERLINK(\"x\")");
            assertThat(row.getCell(2).getCellStyle().getQuotePrefixed()).isTrue();
            assertThat(row.getCell(3).getStringCellValue()).isEmpty();
        }
    }
}
