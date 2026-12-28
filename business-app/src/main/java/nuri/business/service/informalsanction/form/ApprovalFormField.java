package nuri.business.service.informalsanction.form;

import io.swagger.v3.oas.annotations.media.Schema;
import java.math.BigDecimal;
import java.util.List;

/** 결재 입력 양식의 항목 하나. 화면은 이 정의로 입력칸을 그리고 서버는 같은 정의로 값을 검사한다. */
@Schema(description = "결재 입력 양식의 항목")
public record ApprovalFormField(
        @Schema(description = "항목 키. 요청의 formValues 가 이 키로 값을 보냅니다") String key,
        @Schema(description = "항목 이름") String label,
        @Schema(description = "값의 종류. DATE 는 yyyyMMdd, NUMBER 는 소수점 표기, SELECT 는 options 의 value 입니다") Type type,
        @Schema(description = "비우면 상신할 수 없는 항목인가") boolean required,
        @Schema(description = "글(TEXT)의 최대 길이") Integer maxLength,
        @Schema(description = "숫자(NUMBER)의 최솟값") BigDecimal min,
        @Schema(description = "숫자(NUMBER)의 최댓값") BigDecimal max,
        @Schema(description = "숫자(NUMBER)의 단위 간격") BigDecimal step,
        @Schema(description = "숫자 뒤에 붙는 단위(일, 원)") String unit,
        @Schema(description = "선택지(SELECT)") List<Option> options,
        @Schema(description = "이 항목의 날짜가 앞설 수 없는 날짜(DATE) 항목의 키") String notBefore,
        @Schema(description = "입력칸 아래 안내") String hint,
        @Schema(description = "표(TABLE)의 열. 화면은 이 순서로 그립니다") List<Column> columns,
        @Schema(description = "표(TABLE)의 최대 줄 수") Integer maxRows) {

    /** 화면이 자바스크립트 수로 더해도 서버의 합계와 같은 정수의 한계. */
    private static final BigDecimal MAX_EXACT_TOTAL = new BigDecimal("9007199254740991");

    /** 값의 종류. */
    public enum Type { DATE, NUMBER, SELECT, TABLE, TEXT }

    /** 선택지 하나. */
    @Schema(description = "선택지")
    public record Option(String value, String label) {
    }

    /** 표의 열 하나. */
    @Schema(name = "ApprovalFormColumn", description = "표의 열")
    public record Column(
            @Schema(description = "열 키. 표의 값이 이 키로 칸을 보냅니다") String key,
            @Schema(description = "열 이름") String label,
            @Schema(description = "칸의 종류. NUMBER 는 정수, PRODUCT 는 factors 두 열을 곱한 값이라 보내지 않습니다") ColumnType type,
            @Schema(description = "비우면 상신할 수 없는 칸인가") boolean required,
            @Schema(description = "글(TEXT)의 최대 길이") Integer maxLength,
            @Schema(description = "숫자(NUMBER)의 최솟값") Long min,
            @Schema(description = "숫자(NUMBER)의 최댓값") Long max,
            @Schema(description = "숫자 뒤에 붙는 단위(원)") String unit,
            @Schema(description = "곱하는 두 숫자 열의 키(PRODUCT)") List<String> factors) {

        public static Column text(String key, String label, boolean required, int maxLength) {
            return new Column(key, label, ColumnType.TEXT, required, maxLength, null, null, null, List.of());
        }

        public static Column number(String key, String label, long min, long max, String unit) {
            return new Column(key, label, ColumnType.NUMBER, true, null, min, max, unit, List.of());
        }

        public static Column product(String key, String label, String unit, String left, String right) {
            return new Column(key, label, ColumnType.PRODUCT, false, null, null, null, unit, List.of(left, right));
        }
    }

    /** 표의 칸의 종류. */
    public enum ColumnType { NUMBER, PRODUCT, TEXT }

    /** 줄을 늘리는 표. 계산 열은 하나까지이고, 가장 큰 합계도 화면과 서버가 똑같이 셀 수 있어야 한다. */
    public static ApprovalFormField table(String key, String label, boolean required, int maxRows, String hint,
            List<Column> columns) {
        List<Column> products = columns.stream().filter(column -> column.type() == ColumnType.PRODUCT).toList();
        if (products.size() > 1) {
            throw new IllegalArgumentException("계산 열은 하나까지 둘 수 있다: " + key);
        }
        for (Column product : products) {
            BigDecimal largest = BigDecimal.valueOf(maxRows);
            for (String factor : product.factors()) {
                largest = largest.multiply(BigDecimal.valueOf(columns.stream()
                        .filter(column -> column.key().equals(factor) && column.type() == ColumnType.NUMBER).findFirst()
                        .orElseThrow(() -> new IllegalArgumentException("곱할 숫자 열이 없다: " + factor)).max()));
            }
            if (largest.compareTo(MAX_EXACT_TOTAL) > 0) {
                throw new IllegalArgumentException("합계가 화면에서 정확히 셀 수 있는 수를 넘는다: " + key);
            }
        }
        return new ApprovalFormField(key, label, Type.TABLE, required, null, null, null, null, null, List.of(), null, hint,
                List.copyOf(columns), maxRows);
    }

    public static ApprovalFormField date(String key, String label, boolean required) {
        return date(key, label, required, null);
    }

    public static ApprovalFormField date(String key, String label, boolean required, String notBefore) {
        return new ApprovalFormField(key, label, Type.DATE, required, null, null, null, null, null, List.of(), notBefore,
                null, List.of(), null);
    }

    public static ApprovalFormField number(String key, String label, boolean required, String min, String max, String step,
            String unit, String hint) {
        return new ApprovalFormField(key, label, Type.NUMBER, required, null, new BigDecimal(min), new BigDecimal(max),
                new BigDecimal(step), unit, List.of(), null, hint, List.of(), null);
    }

    public static ApprovalFormField select(String key, String label, boolean required, List<Option> options) {
        return new ApprovalFormField(key, label, Type.SELECT, required, null, null, null, null, null, List.copyOf(options),
                null, null, List.of(), null);
    }

    public static ApprovalFormField text(String key, String label, boolean required, int maxLength) {
        return new ApprovalFormField(key, label, Type.TEXT, required, maxLength, null, null, null, null, List.of(), null,
                null, List.of(), null);
    }
}
