package nuri.api.support;

import java.io.IOException;
import java.io.OutputStream;
import java.util.List;
import org.apache.poi.ss.usermodel.BuiltinFormats;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.Font;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * 일괄 등록 서식 파일. {@link XlsxImport} 가 읽는 열 이름을 첫 시트에, 적는 법을 둘째 시트에 싣는다.
 *
 * <p>첫 시트의 열은 모두 텍스트 서식이다. 0 으로 시작하는 사번이나 전화번호를 적어도 엑셀이 숫자로 바꾸지 않는다.
 */
public final class XlsxTemplate {

    private static final int COLUMN_WIDTH = 22 * 256;
    private static final int GUIDE_WIDTH = 90 * 256;

    private XlsxTemplate() {
    }

    /** @param guide 열마다의 적는 법. 첫 시트의 열 순서와 같다 */
    public static ResponseEntity<StreamingResponseBody> attachment(
            String fileName, List<XlsxImport.Column> columns, List<String> guide) {
        StreamingResponseBody body = out -> write(out, columns, guide);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + fileName + "\"")
                .contentType(MediaType.parseMediaType(XlsxExport.XLSX_MEDIA_TYPE))
                .body(body);
    }

    static void write(OutputStream out, List<XlsxImport.Column> columns, List<String> guide) throws IOException {
        try (XSSFWorkbook workbook = new XSSFWorkbook()) {
            Font bold = workbook.createFont();
            bold.setBold(true);
            CellStyle text = workbook.createCellStyle();
            text.setDataFormat((short) BuiltinFormats.getBuiltinFormat("@"));
            CellStyle header = workbook.createCellStyle();
            header.cloneStyleFrom(text);
            header.setFont(bold);

            Sheet entry = workbook.createSheet("등록");
            Row names = entry.createRow(0);
            for (int i = 0; i < columns.size(); i++) {
                entry.setDefaultColumnStyle(i, text);
                entry.setColumnWidth(i, COLUMN_WIDTH);
                names.createCell(i).setCellValue(columns.get(i).name());
                names.getCell(i).setCellStyle(header);
            }
            entry.createFreezePane(0, 1);

            Sheet help = workbook.createSheet("적는 법");
            help.setColumnWidth(0, COLUMN_WIDTH);
            help.setColumnWidth(1, COLUMN_WIDTH / 2);
            help.setColumnWidth(2, GUIDE_WIDTH);
            Row titles = help.createRow(0);
            String[] titleNames = {"열", "필수", "적는 법"};
            for (int i = 0; i < titleNames.length; i++) {
                titles.createCell(i).setCellValue(titleNames[i]);
                titles.getCell(i).setCellStyle(header);
            }
            for (int i = 0; i < columns.size(); i++) {
                Row row = help.createRow(i + 1);
                row.createCell(0).setCellValue(columns.get(i).name());
                row.createCell(1).setCellValue(columns.get(i).required() ? "예" : "아니요");
                row.createCell(2).setCellValue(guide.get(i));
            }
            workbook.write(out);
        }
    }
}
