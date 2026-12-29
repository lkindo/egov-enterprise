package nuri.business.service.informalsanction.form;

import java.math.BigDecimal;
import java.text.DecimalFormat;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import nuri.business.service.informalsanction.form.ApprovalFormField.ColumnType;
import tools.jackson.core.JacksonException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/** 표 항목의 값. 요청은 줄의 목록을 담은 JSON 글이고, 줄은 열 키와 칸의 짝이다. */
public final class ApprovalFormTables {

    /** 숫자 칸에 받는 글자 수. 임시저장은 형식이 틀린 값도 두므로 길이만 본다. */
    private static final int MAX_NUMBER_LENGTH = 15;
    private static final TypeReference<List<Map<String, String>>> ROWS = new TypeReference<>() { };

    private ApprovalFormTables() {
    }

    /** 상신할 표. 모두 빈 줄은 빼고 나머지를 열의 정의로 검사한다. 어긋난 칸은 화면이 보낸 줄 번호로 가리킨다. */
    static ApprovalFormContent.Table complete(JsonMapper json, ApprovalFormField field, String value) {
        List<ApprovalFormField.Column> inputs = inputs(field);
        List<List<String>> rows = new ArrayList<>();
        List<Map<String, String>> sent = read(json, field, value);
        for (int index = 0; index < sent.size(); index++) {
            Map<String, String> row = sent.get(index);
            if (row.values().stream().allMatch(String::isEmpty)) {
                continue;
            }
            List<String> cells = new ArrayList<>();
            for (ApprovalFormField.Column column : inputs) {
                cells.add(cell(field, column, index, row.getOrDefault(column.key(), "")));
            }
            rows.add(cells);
        }
        return new ApprovalFormContent.Table(columns(field), rows);
    }

    /** 임시저장할 표. 빈 줄과 형식이 틀린 칸도 그대로 두고 칸의 길이만 본다. */
    static ApprovalFormContent.Table partial(JsonMapper json, ApprovalFormField field, String value) {
        List<ApprovalFormField.Column> inputs = inputs(field);
        List<List<String>> rows = new ArrayList<>();
        List<Map<String, String>> sent = read(json, field, value);
        for (int index = 0; index < sent.size(); index++) {
            List<String> cells = new ArrayList<>();
            for (ApprovalFormField.Column column : inputs) {
                String cell = sent.get(index).getOrDefault(column.key(), "");
                assertLength(field, column, index, cell);
                cells.add(cell);
            }
            rows.add(cells);
        }
        return new ApprovalFormContent.Table(columns(field), rows);
    }

    /** 표를 짧게 말하는 글 — 줄 수와, 계산 열이 있으면 합계. */
    static String summary(ApprovalFormContent.Table table) {
        BigDecimal total = total(table);
        String unit = table.columns().stream().filter(column -> column.factors() != null).findFirst()
                .map(ApprovalFormContent.Column::unit).orElse("");
        return table.rows().size() + "줄" + (total == null ? "" : ", 합계 " + new DecimalFormat("#,##0").format(total) + unit);
    }

    /** 계산 열까지 채운 줄. 아직 숫자가 아닌 칸이 있어 곱할 수 없으면 그 칸은 빈 글이다. */
    public static List<List<String>> filledRows(ApprovalFormContent.Table table) {
        return table.rows().stream().map(row -> {
            List<String> filled = new ArrayList<>();
            int next = 0;
            for (ApprovalFormContent.Column column : table.columns()) {
                if (column.factors() == null) {
                    filled.add(row.get(next++));
                } else {
                    BigDecimal product = product(table, row, column);
                    filled.add(product == null ? "" : product.toPlainString());
                }
            }
            return filled;
        }).toList();
    }

    /** 계산 열의 합계. 계산 열이 없거나 곱할 수 없는 줄이 있으면 null 이다. */
    public static BigDecimal total(ApprovalFormContent.Table table) {
        ApprovalFormContent.Column product = table.columns().stream().filter(column -> column.factors() != null).findFirst()
                .orElse(null);
        if (product == null) {
            return null;
        }
        BigDecimal total = BigDecimal.ZERO;
        for (List<String> row : table.rows()) {
            BigDecimal amount = product(table, row, product);
            if (amount == null) {
                return null;
            }
            total = total.add(amount);
        }
        return total;
    }

    private static BigDecimal product(ApprovalFormContent.Table table, List<String> row, ApprovalFormContent.Column product) {
        List<String> keys = table.columns().stream().filter(column -> column.factors() == null)
                .map(ApprovalFormContent.Column::key).toList();
        BigDecimal result = BigDecimal.ONE;
        for (String factor : product.factors()) {
            String cell = row.get(keys.indexOf(factor));
            if (!isWholeNumber(cell)) {
                return null;
            }
            result = result.multiply(new BigDecimal(cell));
        }
        return result;
    }

    private static List<ApprovalFormField.Column> inputs(ApprovalFormField field) {
        return field.columns().stream().filter(column -> column.type() != ColumnType.PRODUCT).toList();
    }

    private static List<ApprovalFormContent.Column> columns(ApprovalFormField field) {
        return field.columns().stream().map(column -> new ApprovalFormContent.Column(column.key(), column.label(),
                column.type() != ColumnType.TEXT, column.unit(),
                column.type() == ColumnType.PRODUCT ? column.factors() : null)).toList();
    }

    /** 보낸 줄. 정의에 없는 열과 계산 열의 값은 거절한다 — 계산은 서버가 한다. */
    private static List<Map<String, String>> read(JsonMapper json, ApprovalFormField field, String value) {
        List<Map<String, String>> rows;
        try {
            rows = json.readValue(value, ROWS);
        } catch (JacksonException e) {
            throw unreadable(field);
        }
        if (rows == null || rows.contains(null)) {
            throw unreadable(field);
        }
        if (rows.size() > field.maxRows()) {
            throw ApprovalFormValues.invalid(field.key(),
                    field.label() + " 항목은 " + field.maxRows() + "줄까지 입력할 수 있습니다.");
        }
        List<String> keys = inputs(field).stream().map(ApprovalFormField.Column::key).toList();
        return rows.stream().map(row -> {
            if (!keys.containsAll(row.keySet())) {
                throw unreadable(field);
            }
            return row.entrySet().stream().collect(Collectors.toMap(Map.Entry::getKey,
                    cell -> cell.getValue() == null ? "" : cell.getValue().strip()));
        }).toList();
    }

    private static RuntimeException unreadable(ApprovalFormField field) {
        return ApprovalFormValues.invalid(field.key(), field.label() + " 항목을 읽을 수 없습니다. 화면을 새로고침한 뒤 다시 입력해 주세요.");
    }

    private static String cell(ApprovalFormField field, ApprovalFormField.Column column, int index, String value) {
        String name = (index + 1) + "번째 줄의 " + column.label() + " 항목";
        if (value.isEmpty()) {
            if (column.required()) {
                throw invalid(field, column, index, name + "을 입력해 주세요.");
            }
            return value;
        }
        assertLength(field, column, index, value);
        if (column.type() == ColumnType.TEXT) {
            return value;
        }
        BigDecimal number = isWholeNumber(value) ? new BigDecimal(value) : null;
        if (number == null || number.compareTo(BigDecimal.valueOf(column.min())) < 0
                || number.compareTo(BigDecimal.valueOf(column.max())) > 0) {
            DecimalFormat grouped = new DecimalFormat("#,##0");
            throw invalid(field, column, index, name + "은 " + grouped.format(column.min()) + " 이상 "
                    + grouped.format(column.max()) + " 이하의 정수로 입력해 주세요.");
        }
        return number.toPlainString();
    }

    private static void assertLength(ApprovalFormField field, ApprovalFormField.Column column, int index, String value) {
        int limit = column.type() == ColumnType.TEXT ? column.maxLength() : MAX_NUMBER_LENGTH;
        if (value.length() > limit) {
            throw invalid(field, column, index,
                    (index + 1) + "번째 줄의 " + column.label() + " 항목은 " + limit + "자 이내로 입력해 주세요.");
        }
    }

    private static RuntimeException invalid(ApprovalFormField field, ApprovalFormField.Column column, int index, String message) {
        return ApprovalFormValues.invalid(field.key() + "." + index + "." + column.key(), message);
    }

    private static boolean isWholeNumber(String value) {
        return value.matches("[0-9]{1," + MAX_NUMBER_LENGTH + "}");
    }
}
