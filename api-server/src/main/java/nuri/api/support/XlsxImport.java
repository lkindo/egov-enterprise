package nuri.api.support;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import javax.xml.parsers.ParserConfigurationException;
import nuri.business.core.bulk.BulkRow;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.apache.poi.ooxml.POIXMLException;
import org.apache.poi.openxml4j.exceptions.OpenXML4JException;
import org.apache.poi.openxml4j.exceptions.OpenXML4JRuntimeException;
import org.apache.poi.openxml4j.opc.OPCPackage;
import org.apache.poi.ss.usermodel.DateUtil;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.util.XMLHelper;
import org.apache.poi.xssf.eventusermodel.ReadOnlySharedStringsTable;
import org.apache.poi.xssf.eventusermodel.XSSFReader;
import org.apache.poi.xssf.model.StylesTable;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFRelation;
import org.jspecify.annotations.Nullable;
import org.springframework.web.multipart.MultipartFile;
import org.xml.sax.Attributes;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import org.xml.sax.XMLReader;
import org.xml.sax.helpers.DefaultHandler;

/**
 * 일괄 등록용 xlsx 읽기의 공통 규칙. 업무는 열 이름만 정하고, 크기 상한·칸 종류 판정은 여기 규칙을 따른다.
 *
 * <p>첫 시트의 첫 행을 열 이름으로 읽는다. 모르는 열을 무시하지 않고 거절한다 — 열 이름을 잘못 적으면 그 열의 값이 말없이
 * 빠지기 때문이다. 칸은 텍스트만 받고 나머지(숫자·수식·날짜·참거짓·오류)는 그 칸의 문제로 돌려준다. 숫자로 저장된 아이디나
 * 전화번호는 앞의 0 이 이미 사라졌을 수 있는데 파일만 보고는 알 수 없다. 병합한 칸과 값이 든 숨은 행·열은 파일을 거절한다 —
 * 병합한 칸은 첫 칸 말고는 빈 것으로 읽히고, 숨긴 행은 등록할 뜻이 없는 자료일 수 있다.
 *
 * <p>xlsx 는 압축 파일이라 작은 파일이 풀리며 메모리를 채울 수 있다. POI 에 넘기기 전에 실제로 풀어 보며 전체 크기를 세고,
 * 시트는 문서 전체를 올리지 않고 흘려 읽다가 행 상한을 넘으면 멈춘다.
 */
public final class XlsxImport {

    /** 받는 파일 크기. 일반 요청 본문 상한(앞단 프록시·Next 2MB) 안에 둔다. */
    public static final long MAX_FILE_BYTES = 1024L * 1024;
    private static final long MAX_INFLATED_BYTES = 10L * 1024 * 1024;
    private static final int MAX_ENTRIES = 200;
    /** 한 칸의 글자 상한(엑셀 한 칸의 최대 글자 수). */
    private static final int MAX_CELL_LENGTH = 32_767;
    /**
     * 읽은 글자의 합. 한글은 한 글자가 3바이트라 이 값이면 검사한 행을 JSON 으로 다시 보내도 요청 본문 상한(2MB) 안이다. 이것을 보지
     * 않으면 잘 압축된 파일이 검사는 통과하고 등록 요청에서 막힌다.
     */
    private static final int MAX_TOTAL_CHARS = 400_000;

    private XlsxImport() {
    }

    /** @param multiline 줄바꿈이 든 값을 받는가 */
    public record Column(String name, boolean required, boolean multiline) {
        public static Column required(String name) {
            return new Column(name, true, false);
        }

        public static Column optional(String name) {
            return new Column(name, false, false);
        }
    }

    /**
     * 파일을 읽어 빈 행을 뺀 행들을 돌려준다.
     *
     * @throws BusinessException 파일 형식·크기·열 이름·행 수가 규칙과 다르면 400
     */
    public static List<BulkRow> read(MultipartFile file, List<Column> columns, int maxRows) {
        if (file == null || file.isEmpty()) {
            throw invalid("파일을 선택해 주세요.");
        }
        if (file.getSize() > MAX_FILE_BYTES) {
            throw invalid("파일은 1MB까지 올릴 수 있습니다.");
        }
        try {
            return read(file.getBytes(), columns, maxRows);
        } catch (IOException unreadable) {
            throw unreadable();
        }
    }

    static List<BulkRow> read(byte[] content, List<Column> columns, int maxRows) {
        assertBoundedArchive(content);
        try (OPCPackage pkg = OPCPackage.open(new ByteArrayInputStream(content))) {
            // 서식 파일(xltx)과 매크로 문서(xlsm)도 속은 같은 구조라 본문의 종류로 가른다.
            if (pkg.getPartsByContentType(XSSFRelation.WORKBOOK.getContentType()).isEmpty()) {
                throw unreadable();
            }
            XSSFReader reader = new XSSFReader(pkg);
            // 한자나 일본어의 발음 정보는 화면에 보이는 값이 아니다.
            ReadOnlySharedStringsTable strings = new ReadOnlySharedStringsTable(pkg, false);
            StylesTable styles = reader.getStylesTable();
            XSSFReader.SheetIterator sheets = (XSSFReader.SheetIterator) reader.getSheetsData();
            if (!sheets.hasNext()) {
                throw unreadable();
            }
            SheetHandler handler = new SheetHandler(columns, maxRows, strings, styles);
            try (InputStream sheet = sheets.next()) {
                XMLReader parser = XMLHelper.newXMLReader();
                parser.setContentHandler(handler);
                parser.parse(new InputSource(sheet));
            }
            return handler.result();
        } catch (IOException | OpenXML4JException | OpenXML4JRuntimeException | POIXMLException | SAXException
                 | ParserConfigurationException | IllegalArgumentException | IndexOutOfBoundsException malformed) {
            // 파일에서 나온 말을 사유나 로그에 싣지 않는다 — 올린 자료에 개인정보가 들어 있다.
            throw unreadable();
        }
    }

    /** 압축 안내에 적힌 크기는 믿지 않고 실제로 풀며 센다. */
    private static void assertBoundedArchive(byte[] content) {
        long total = 0;
        int entries = 0;
        boolean workbook = false;
        byte[] buffer = new byte[8192];
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(content))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                workbook |= "xl/workbook.xml".equals(entry.getName());
                if (++entries > MAX_ENTRIES) {
                    throw invalid("파일 안에 든 내용이 너무 많습니다. 서식 파일에 옮겨 적어 다시 올려 주세요.");
                }
                int read;
                while ((read = zip.read(buffer)) > 0) {
                    total += read;
                    if (total > MAX_INFLATED_BYTES) {
                        throw invalid("파일 안에 든 내용이 너무 많습니다. 서식 파일에 옮겨 적어 다시 올려 주세요.");
                    }
                }
            }
        } catch (IOException | IllegalArgumentException malformed) {
            throw unreadable();
        }
        if (!workbook) {
            throw unreadable();
        }
    }

    private static BusinessException unreadable() {
        return invalid("엑셀 파일(.xlsx)을 읽을 수 없습니다. 암호를 걸지 않은 .xlsx 파일인지 확인해 주세요.");
    }

    private static BusinessException invalid(String message) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message);
    }

    /** 한 칸에서 읽은 값. {@code problem} 이 있으면 받을 수 없는 칸이고 {@code text} 는 빈 글이다. */
    private record CellValue(String text, @Nullable String problem) {
        private static final CellValue EMPTY = new CellValue("", null);

        private boolean blank() {
            return text.isEmpty() && problem == null;
        }
    }

    /** 시트 XML 을 흘려 읽는다. 문서 전체를 올리는 {@code XSSFWorkbook} 은 풀린 크기의 열 배쯤 메모리를 쓴다. */
    private static final class SheetHandler extends DefaultHandler {
        private static final String NUMBER_CELL = "숫자 칸입니다. 앞의 0이 사라졌을 수 있으니 텍스트 서식으로 바꿔 다시 적어 주세요.";
        private static final String DATE_CELL = "날짜 칸입니다. 텍스트 서식으로 바꿔 다시 적어 주세요.";
        /** xlsx 의 마지막 열(XFD). */
        private static final int LAST_COLUMN = 16_384;

        private final Map<String, Column> columns;
        private final int maxRows;
        private final ReadOnlySharedStringsTable strings;
        /** 서식을 하나도 쓰지 않은 파일에는 없다. */
        private final @Nullable StylesTable styles;

        private final Map<Integer, String> headers = new HashMap<>();
        private final List<BulkRow> rows = new ArrayList<>();
        private boolean headerRead;

        private int rowNo;
        private int nextColumn;
        private int column;
        private boolean hiddenRow;
        private int totalChars;
        private final BitSet hiddenColumns = new BitSet();
        private Map<Integer, CellValue> cells = new HashMap<>();
        private String type = "";
        private int style;
        private boolean formula;
        private boolean inValue;
        private boolean inPhonetic;
        private final StringBuilder value = new StringBuilder();

        SheetHandler(List<Column> columns, int maxRows, ReadOnlySharedStringsTable strings, @Nullable StylesTable styles) {
            this.columns = columns.stream().collect(Collectors.toMap(Column::name, column -> column,
                    (first, second) -> first, LinkedHashMap::new));
            this.maxRows = maxRows;
            this.strings = strings;
            this.styles = styles;
        }

        List<BulkRow> result() {
            if (!headerRead) {
                throw invalid("첫 행에 열 이름이 없습니다. 서식 파일을 내려받아 사용해 주세요.");
            }
            return List.copyOf(rows);
        }

        @Override
        public void startElement(String uri, String localName, String qName, Attributes attributes) {
            switch (localName) {
                case "row" -> {
                    String declared = attributes.getValue("r");
                    rowNo = declared == null ? rowNo + 1 : Integer.parseInt(declared);
                    if (rowNo < 1) {
                        throw unreadable();
                    }
                    nextColumn = 0;
                    hiddenRow = isTrue(attributes.getValue("hidden"));
                    cells = new HashMap<>();
                }
                case "col" -> {
                    if (isTrue(attributes.getValue("hidden"))) {
                        String minAttr = attributes.getValue("min");
                        String maxAttr = attributes.getValue("max");
                        if (minAttr == null || maxAttr == null) {
                            throw unreadable();
                        }
                        int min = Integer.parseInt(minAttr);
                        int max = Integer.parseInt(maxAttr);
                        if (min < 1 || max < min || min > LAST_COLUMN) {
                            throw unreadable();
                        }
                        hiddenColumns.set(min - 1, Math.min(max, LAST_COLUMN));
                    }
                }
                case "mergeCell" -> throw invalid("병합한 칸(" + attributes.getValue("ref") + ")이 있습니다. 병합을 풀고 칸마다 값을 적어 주세요.");
                case "c" -> {
                    String reference = attributes.getValue("r");
                    column = reference == null ? nextColumn : new CellReference(reference).getCol();
                    if (column < 0 || column >= LAST_COLUMN) {
                        throw unreadable();
                    }
                    nextColumn = column + 1;
                    type = Objects.toString(attributes.getValue("t"), "n");
                    String styleIndex = attributes.getValue("s");
                    style = styleIndex == null ? 0 : Integer.parseInt(styleIndex);
                    formula = false;
                    value.setLength(0);
                }
                case "f" -> formula = true;
                case "rPh" -> inPhonetic = true;
                case "v", "t" -> inValue = !inPhonetic;
                default -> {
                    // 그 밖의 요소(인쇄 설정·조건부 서식)는 값이 아니다.
                }
            }
        }

        @Override
        public void characters(char[] text, int start, int length) {
            if (inValue && value.length() <= MAX_CELL_LENGTH) {
                value.append(text, start, length);
            }
        }

        @Override
        public void endElement(String uri, String localName, String qName) {
            switch (localName) {
                case "v", "t" -> inValue = false;
                case "rPh" -> inPhonetic = false;
                case "c" -> cells.put(column, cellValue());
                case "row" -> endRow();
                default -> {
                    // startElement 와 같다.
                }
            }
        }

        private void endRow() {
            cells.values().removeIf(CellValue::blank);
            if (cells.isEmpty()) {
                return;
            }
            if (hiddenRow) {
                throw invalid(rowNo + "행이 숨겨져 있습니다. 숨기기나 필터를 풀고, 등록하지 않을 행은 지워 주세요.");
            }
            cells.keySet().stream().filter(hiddenColumns::get).findFirst().ifPresent(index -> {
                throw invalid(CellReference.convertNumToColString(index) + "열이 숨겨져 있습니다. 숨기기를 풀고, 쓰지 않을 열은 지워 주세요.");
            });
            totalChars += cells.values().stream().mapToInt(cell -> cell.text().length()).sum();
            if (totalChars > MAX_TOTAL_CHARS) {
                throw invalid("파일에 적힌 글이 너무 많습니다. 파일을 나눠 올려 주세요.");
            }
            if (!headerRead) {
                readHeader();
                return;
            }
            Map<String, String> values = new LinkedHashMap<>();
            Map<String, String> problems = new LinkedHashMap<>();
            cells.forEach((index, read) -> {
                String name = headers.get(index);
                if (name == null) {
                    throw invalid(rowNo + "행에 열 이름이 없는 칸의 값이 있습니다. 지우거나 서식 파일의 열에 옮겨 주세요.");
                }
                CellValue cell = checked(columns.get(name), read);
                if (cell.problem() != null) {
                    problems.put(name, cell.problem());
                } else {
                    values.put(name, cell.text());
                }
            });
            if (rows.size() == maxRows) {
                throw invalid("한 번에 " + maxRows + "행까지 올릴 수 있습니다. 파일을 나눠 올려 주세요.");
            }
            rows.add(new BulkRow(rowNo, Map.copyOf(values), Map.copyOf(problems)));
        }

        private void readHeader() {
            headerRead = true;
            Set<String> seen = new HashSet<>();
            cells.forEach((index, cell) -> {
                // 다른 프로그램이 만든 CSV 에서 옮긴 첫 칸에는 보이지 않는 글자(BOM)가 붙어 있곤 한다.
                String name = cell.text().startsWith("\uFEFF") ? cell.text().substring(1) : cell.text();
                if (!columns.containsKey(name)) {
                    throw invalid("알 수 없는 열이 있습니다. 서식 파일의 열 이름(" + String.join(", ", columns.keySet()) + ")만 쓸 수 있습니다.");
                }
                if (!seen.add(name)) {
                    throw invalid("'" + name + "' 열이 두 번 있습니다.");
                }
                headers.put(index, name);
            });
            String missing = columns.values().stream().filter(Column::required).map(Column::name)
                    .filter(name -> !seen.contains(name)).collect(Collectors.joining(", "));
            if (!missing.isEmpty()) {
                throw invalid("필수 열이 없습니다: " + missing);
            }
        }

        private CellValue checked(Column column, CellValue cell) {
            if (cell.problem() != null || column.multiline()) {
                return cell;
            }
            return cell.text().chars().anyMatch(Character::isISOControl)
                    ? problem("줄바꿈이나 탭이 들어 있습니다. 한 줄로 적어 주세요.") : cell;
        }

        private CellValue cellValue() {
            if (formula) {
                return problem("수식은 받지 않습니다. 값으로 붙여 넣어 주세요.");
            }
            if (value.length() > MAX_CELL_LENGTH) {
                return problem("내용이 너무 깁니다.");
            }
            String raw = value.toString();
            return switch (type) {
                case "s" -> {
                    if (raw.isEmpty()) {
                        yield CellValue.EMPTY;
                    }
                    int idx = Integer.parseInt(raw.trim());
                    if (idx < 0) {
                        throw unreadable();
                    }
                    try {
                        var item = strings.getItemAt(idx);
                        if (item == null) {
                            throw unreadable();
                        }
                        yield text(item.getString());
                    } catch (IndexOutOfBoundsException | NullPointerException | IllegalStateException missing) {
                        throw unreadable();
                    }
                }
                case "inlineStr", "str" -> text(raw);
                case "n" -> raw.isBlank() ? CellValue.EMPTY : problem(isDateStyled() ? DATE_CELL : NUMBER_CELL);
                case "b" -> problem("참·거짓 칸입니다. 글로 적어 주세요.");
                case "d" -> problem(DATE_CELL);
                default -> problem("오류가 난 칸입니다. 값을 다시 적어 주세요.");
            };
        }

        private static CellValue text(String raw) {
            // 맥에서 만든 파일의 풀어 쓴 한글을 모아 쓴 한글로 맞춘다. 줄바꿈 없는 공백도 보통 공백으로 본다.
            return new CellValue(Normalizer.normalize(raw.replace('\u00A0', ' '), Normalizer.Form.NFC).strip(), null);
        }

        private static boolean isTrue(@Nullable String value) {
            return "1".equals(value) || "true".equals(value);
        }

        private boolean isDateStyled() {
            if (styles == null || style < 0 || style >= styles.getNumCellStyles()) {
                return false;
            }
            XSSFCellStyle cellStyle = styles.getStyleAt(style);
            return DateUtil.isADateFormat(cellStyle.getDataFormat(), cellStyle.getDataFormatString());
        }

        private static CellValue problem(String reason) {
            return new CellValue("", reason);
        }
    }
}
