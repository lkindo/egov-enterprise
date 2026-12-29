package nuri.api.support;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;
import nuri.api.support.XlsxImport.Column;
import nuri.business.core.bulk.BulkRow;
import nuri.foundation.core.exception.BusinessException;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.apache.poi.xssf.usermodel.XSSFWorkbookType;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

@DisplayName("일괄 등록 엑셀 읽기")
class XlsxImportTest {

    private static final List<Column> COLUMNS = List.of(
            Column.required("아이디"), Column.optional("사번"), new Column("설명", false, true));

    @Test
    @DisplayName("열을 순서가 아니라 이름으로 찾고 빈 행을 건너뛰며 엑셀의 행 번호를 그대로 준다")
    void readsByHeaderNameAndKeepsRowNumbers() throws IOException {
        List<BulkRow> rows = read(sheet -> {
            text(sheet, 0, "설명", " 아이디 ");
            text(sheet, 1, "첫 줄\n둘째 줄", " kim01 ");
            text(sheet, 2, "", "  ");
            text(sheet, 4, null, "lee01");
        });

        assertThat(rows).extracting(BulkRow::rowNo).containsExactly(2, 5);
        assertThat(rows.getFirst().value("아이디")).isEqualTo("kim01");
        assertThat(rows.getFirst().value("설명")).isEqualTo("첫 줄\n둘째 줄");
        assertThat(rows.getLast().value("설명")).isEmpty();
        assertThat(rows.getLast().value("사번")).isEmpty();
    }

    @Test
    @DisplayName("텍스트가 아닌 칸(숫자·수식·날짜·참거짓)은 값을 짐작하지 않고 그 칸의 문제로 돌려준다")
    void reportsUnsupportedCells() throws IOException {
        List<BulkRow> rows = read(sheet -> {
            text(sheet, 0, "아이디", "사번");
            sheet.createRow(1).createCell(1).setCellValue(20240001d);
            sheet.createRow(2).createCell(1).setCellFormula("1+1");
            CellStyle date = sheet.getWorkbook().createCellStyle();
            date.setDataFormat(sheet.getWorkbook().createDataFormat().getFormat("yyyy-mm-dd"));
            var dateCell = sheet.createRow(3).createCell(1);
            dateCell.setCellValue(LocalDate.of(2026, 1, 2));
            dateCell.setCellStyle(date);
            sheet.createRow(4).createCell(1).setCellValue(true);
            text(sheet, 5, "a\nb");
        });

        assertThat(rows.getFirst().problems().get("사번")).contains("숫자 칸");
        assertThat(rows.get(1).problems().get("사번")).contains("수식");
        assertThat(rows.get(2).problems().get("사번")).contains("날짜");
        assertThat(rows.get(3).problems().get("사번")).contains("참·거짓");
        assertThat(rows.get(4).problems().get("아이디")).contains("줄바꿈");
        assertThat(rows.stream().limit(4)).allSatisfy(row -> assertThat(row.value("사번")).isEmpty());
    }

    @Test
    @DisplayName("풀어 쓴 한글을 모아 쓴 한글로 맞춘다")
    void normalizesDecomposedHangul() throws IOException {
        String decomposed = java.text.Normalizer.normalize("홍길동", java.text.Normalizer.Form.NFD);
        List<BulkRow> rows = read(sheet -> {
            text(sheet, 0, "아이디");
            text(sheet, 1, decomposed);
        });
        assertThat(rows.getFirst().value("아이디")).isEqualTo("홍길동");
    }

    @Test
    @DisplayName("모르는 열·겹친 열·빠진 필수 열·열 이름 없는 값은 파일을 거절한다")
    void rejectsWrongHeaders() {
        assertRejected(sheet -> text(sheet, 0, "아이디", "사 번"), "알 수 없는 열");
        assertRejected(sheet -> text(sheet, 0, "아이디", "아이디"), "두 번");
        assertRejected(sheet -> text(sheet, 0, "사번"), "필수 열이 없습니다: 아이디");
        assertRejected(sheet -> {
            text(sheet, 0, "아이디");
            text(sheet, 1, "kim01", "이름 없는 열의 값");
        }, "2행에 열 이름이 없는 칸");
        assertRejected(sheet -> {
        }, "열 이름이 없습니다");
    }

    @Test
    @DisplayName("병합한 칸과 값이 든 숨은 행·숨은 열은 위치를 알리고 거절하며, 빈 숨은 행은 지나간다")
    void rejectsMergedAndHiddenCells() throws IOException {
        assertRejected(sheet -> {
            text(sheet, 0, "아이디", "사번");
            text(sheet, 1, "kim01", "A1");
            text(sheet, 2, "lee01");
            sheet.addMergedRegion(org.apache.poi.ss.util.CellRangeAddress.valueOf("B2:B3"));
        }, "B2:B3");
        assertRejected(sheet -> {
            text(sheet, 0, "아이디");
            text(sheet, 1, "kim01");
            sheet.getRow(1).setZeroHeight(true);
        }, "2행이 숨겨져");
        assertRejected(sheet -> {
            text(sheet, 0, "아이디", "사번");
            text(sheet, 1, "kim01", "A1");
            sheet.setColumnHidden(1, true);
        }, "B열이 숨겨져");
        assertThat(read(sheet -> {
            text(sheet, 0, "아이디");
            sheet.createRow(1).setZeroHeight(true);
            text(sheet, 2, "kim01");
        })).hasSize(1);
    }

    @Test
    @DisplayName("글자의 합이 상한을 넘는 파일은 등록 요청에서 막히기 전에 거절한다")
    void capsTotalCharacters() {
        assertRejected(sheet -> {
            text(sheet, 0, "아이디", "설명");
            for (int i = 1; i <= 14; i++) text(sheet, i, "user" + i, "가".repeat(30_000));
        }, "글이 너무 많습니다");
    }

    @Test
    @DisplayName("행 상한까지 받고 하나라도 넘으면 거절한다")
    void capsRows() throws IOException {
        Consumer<Sheet> three = sheet -> {
            text(sheet, 0, "아이디");
            for (int i = 1; i <= 3; i++) text(sheet, i, "user" + i);
        };
        byte[] content = workbook(three);
        assertThat(XlsxImport.read(content, COLUMNS, 3)).hasSize(3);
        assertThatThrownBy(() -> XlsxImport.read(content, COLUMNS, 2))
                .isInstanceOf(BusinessException.class).hasMessageContaining("2행까지");
    }

    @Test
    @DisplayName("xlsx 가 아니거나 비었거나 1MB 를 넘는 파일을 거절한다")
    void rejectsOtherFiles() {
        assertThatThrownBy(() -> XlsxImport.read("아이디,이름".getBytes(java.nio.charset.StandardCharsets.UTF_8), COLUMNS, 10))
                .isInstanceOf(BusinessException.class).hasMessageContaining("읽을 수 없습니다");
        assertThatThrownBy(() -> XlsxImport.read(new MockMultipartFile("file", new byte[0]), COLUMNS, 10))
                .isInstanceOf(BusinessException.class).hasMessageContaining("선택");
        assertThatThrownBy(() -> XlsxImport.read(new MockMultipartFile("file", new byte[1024 * 1024 + 1]), COLUMNS, 10))
                .isInstanceOf(BusinessException.class).hasMessageContaining("1MB");
    }

    @Test
    @DisplayName("서식표가 없는 파일의 숫자 칸도 문제로 알리고, 공유 문자열의 발음 정보와 첫 칸의 BOM 은 값에 넣지 않는다")
    void readsMinimalAndPhoneticFiles() throws IOException {
        String main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        byte[] content = rezip(workbook(sheet -> {
            text(sheet, 0, "아이디", "사번");
            text(sheet, 1, "kim01");
        }), Map.of(
                "xl/worksheets/sheet1.xml", "<worksheet xmlns=\"" + main + "\"><sheetData>"
                        + "<row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"B1\" t=\"inlineStr\"><is><t>사번</t></is></c></row>"
                        + "<row r=\"2\"><c r=\"A2\" t=\"s\"><v>1</v></c><c r=\"B2\"><v>7</v></c></row></sheetData></worksheet>",
                "xl/sharedStrings.xml", "<sst xmlns=\"" + main + "\" count=\"2\" uniqueCount=\"2\"><si><t>\uFEFF아이디</t></si>"
                        + "<si><r><t>漢</t></r><r><t>字</t></r><rPh sb=\"0\" eb=\"2\"><t>かんじ</t></rPh></si></sst>"),
                Set.of("xl/styles.xml"));

        List<BulkRow> rows = XlsxImport.read(content, COLUMNS, 10);
        assertThat(rows).hasSize(1);
        assertThat(rows.getFirst().value("아이디")).isEqualTo("漢字");
        assertThat(rows.getFirst().problems().get("사번")).contains("숫자 칸");
    }

    @Test
    @DisplayName("속 구조가 같은 서식 파일과 매크로 문서는 거절한다")
    void rejectsTemplatesAndMacroWorkbooks() throws IOException {
        try (XSSFWorkbook workbook = new XSSFWorkbook(XSSFWorkbookType.XLSM); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            text(workbook.createSheet("등록"), 0, "아이디");
            workbook.write(out);
            assertThatThrownBy(() -> XlsxImport.read(out.toByteArray(), COLUMNS, 10))
                    .isInstanceOf(BusinessException.class).hasMessageContaining("읽을 수 없습니다");
        }
        byte[] plain = workbook(sheet -> text(sheet, 0, "아이디"));
        String types = entry(plain, "[Content_Types].xml");
        byte[] template = rezip(plain, Map.of("[Content_Types].xml",
                types.replace("spreadsheetml.sheet.main+xml", "spreadsheetml.template.main+xml")), Set.of());
        assertThatThrownBy(() -> XlsxImport.read(template, COLUMNS, 10))
                .isInstanceOf(BusinessException.class).hasMessageContaining("읽을 수 없습니다");
    }

    @Test
    @DisplayName("내려받는 서식은 열 이름과 적는 법만 담고, 그대로 올려도 읽힌다")
    void templateHoldsNothingButHeadersAndGuide() throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        XlsxTemplate.write(out, COLUMNS, List.of("안내 1", "안내 2", "안내 3"));

        assertThat(XlsxImport.read(out.toByteArray(), COLUMNS, 10)).isEmpty();
        try (XSSFWorkbook workbook = new XSSFWorkbook(new java.io.ByteArrayInputStream(out.toByteArray()))) {
            assertThat(workbook.getNumberOfSheets()).isEqualTo(2);
            assertThat(texts(workbook.getSheetAt(0))).containsExactly("아이디", "사번", "설명");
            assertThat(texts(workbook.getSheetAt(1))).containsExactly("열", "필수", "적는 법",
                    "아이디", "예", "안내 1", "사번", "아니요", "안내 2", "설명", "아니요", "안내 3");
        }
    }

    @Test
    @DisplayName("작아 보여도 풀면 커지는 압축 파일은 POI 에 넘기기 전에 거절한다")
    void rejectsInflatedArchive() throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            zip.putNextEntry(new ZipEntry("xl/workbook.xml"));
            byte[] zeros = new byte[1024 * 1024];
            for (int i = 0; i < 11; i++) zip.write(zeros);
            zip.closeEntry();
        }
        assertThat(out.size()).isLessThan((int) XlsxImport.MAX_FILE_BYTES);
        assertThatThrownBy(() -> XlsxImport.read(out.toByteArray(), COLUMNS, 10))
                .isInstanceOf(BusinessException.class).hasMessageContaining("너무 많습니다");
    }

    @Test
    @DisplayName("기형 OOXML 인덱스·범위(<col>, <c>, <row>, 공유 문자열)는 500 대신 400(읽을 수 없습니다)으로 거절한다")
    void rejectsMalformedOoxmlIndicesAndRangesAsInvalidInput() throws IOException {
        String main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        byte[] base = workbook(sheet -> {
            text(sheet, 0, "아이디");
            text(sheet, 1, "kim01");
        });
        String validStrings = "<sst xmlns=\"" + main + "\" count=\"2\" uniqueCount=\"2\"><si><t>아이디</t></si><si><t>kim01</t></si></sst>";
        String forgedStrings = "<sst xmlns=\"" + main + "\" count=\"100\" uniqueCount=\"100\"><si><t>아이디</t></si><si><t>kim01</t></si></sst>";
        List<Map<String, String>> malformedCases = List.of(
                Map.of("xl/worksheets/sheet1.xml", "<worksheet xmlns=\"" + main + "\"><cols><col min=\"0\" max=\"1\" hidden=\"1\"/></cols><sheetData/></worksheet>"),
                Map.of("xl/worksheets/sheet1.xml", "<worksheet xmlns=\"" + main + "\"><cols><col min=\"5\" max=\"2\" hidden=\"1\"/></cols><sheetData/></worksheet>"),
                Map.of("xl/worksheets/sheet1.xml", "<worksheet xmlns=\"" + main + "\"><cols><col min=\"20000\" max=\"20001\" hidden=\"1\"/></cols><sheetData/></worksheet>"),
                Map.of("xl/worksheets/sheet1.xml", "<worksheet xmlns=\"" + main + "\"><sheetData><row r=\"1\"><c r=\"1\" t=\"inlineStr\"><is><t>아이디</t></is></c></row></sheetData></worksheet>"),
                Map.of("xl/worksheets/sheet1.xml", "<worksheet xmlns=\"" + main + "\"><sheetData><row r=\"0\"><c r=\"A1\" t=\"inlineStr\"><is><t>아이디</t></is></c></row></sheetData></worksheet>"),
                Map.of("xl/worksheets/sheet1.xml", "<worksheet xmlns=\"" + main + "\"><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>99</v></c></row></sheetData></worksheet>",
                        "xl/sharedStrings.xml", validStrings),
                Map.of("xl/worksheets/sheet1.xml", "<worksheet xmlns=\"" + main + "\"><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>99</v></c></row></sheetData></worksheet>",
                        "xl/sharedStrings.xml", forgedStrings));
        for (Map<String, String> replacement : malformedCases) {
            byte[] corrupted = rezip(base, replacement, Set.of());
            assertThatThrownBy(() -> XlsxImport.read(corrupted, COLUMNS, 10))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("읽을 수 없습니다");
        }

        // 선택 속성 uniqueCount가 없는 정상 공유 문자열표는 그대로 읽혀야 한다.
        byte[] withoutUniqueCount = rezip(base, Map.of(
                "xl/sharedStrings.xml", "<sst xmlns=\"" + main + "\"><si><t>아이디</t></si><si><t>kim01</t></si></sst>"),
                Set.of());
        assertThat(XlsxImport.read(withoutUniqueCount, COLUMNS, 10))
                .extracting(row -> row.value("아이디"))
                .containsExactly("kim01");
    }

    private static void assertRejected(Consumer<Sheet> content, String reason) {
        assertThatThrownBy(() -> read(content)).isInstanceOf(BusinessException.class).hasMessageContaining(reason);
    }

    private static List<BulkRow> read(Consumer<Sheet> content) throws IOException {
        return XlsxImport.read(workbook(content), COLUMNS, 100);
    }

    private static byte[] workbook(Consumer<Sheet> content) throws IOException {
        try (XSSFWorkbook workbook = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            content.accept(workbook.createSheet("등록"));
            workbook.write(out);
            return out.toByteArray();
        }
    }

    private static List<String> texts(Sheet sheet) {
        List<String> found = new ArrayList<>();
        sheet.forEach(row -> row.forEach(cell -> found.add(cell.getStringCellValue())));
        return found;
    }

    private static String entry(byte[] archive, String name) throws IOException {
        try (ZipInputStream zip = new ZipInputStream(new java.io.ByteArrayInputStream(archive))) {
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
                if (entry.getName().equals(name)) return new String(zip.readAllBytes(), StandardCharsets.UTF_8);
            }
        }
        throw new IllegalArgumentException(name);
    }

    /** 파일 안의 조각을 바꾸거나 뺀다. 뺀 조각은 종류 목록과 관계에서도 지운다. */
    private static byte[] rezip(byte[] archive, Map<String, String> replaced, Set<String> removed) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipInputStream zip = new ZipInputStream(new java.io.ByteArrayInputStream(archive)); ZipOutputStream target = new ZipOutputStream(out)) {
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
                byte[] content = zip.readAllBytes();
                if (removed.contains(entry.getName())) continue;
                if (replaced.containsKey(entry.getName())) content = replaced.get(entry.getName()).getBytes(StandardCharsets.UTF_8);
                else if (entry.getName().endsWith(".rels") || entry.getName().equals("[Content_Types].xml")) {
                    String text = new String(content, StandardCharsets.UTF_8);
                    for (String name : removed) {
                        text = text.replaceAll("<(Override|Relationship) [^>]*" + name.substring(name.lastIndexOf('/') + 1) + "[^>]*/>", "");
                    }
                    content = text.getBytes(StandardCharsets.UTF_8);
                }
                target.putNextEntry(new ZipEntry(entry.getName()));
                target.write(content);
                target.closeEntry();
            }
        }
        return out.toByteArray();
    }

    private static void text(Sheet sheet, int rowIndex, String... values) {
        Row row = sheet.createRow(rowIndex);
        for (int i = 0; i < values.length; i++) {
            if (values[i] != null) row.createCell(i).setCellValue(values[i]);
        }
    }
}
