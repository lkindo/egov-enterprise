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
        @Schema(description = "입력칸 아래 안내") String hint) {

    /** 값의 종류. */
    public enum Type { DATE, NUMBER, SELECT, TEXT }

    /** 선택지 하나. */
    @Schema(description = "선택지")
    public record Option(String value, String label) {
    }

    public static ApprovalFormField date(String key, String label, boolean required) {
        return date(key, label, required, null);
    }

    public static ApprovalFormField date(String key, String label, boolean required, String notBefore) {
        return new ApprovalFormField(key, label, Type.DATE, required, null, null, null, null, null, List.of(), notBefore,
                null);
    }

    public static ApprovalFormField number(String key, String label, boolean required, String min, String max, String step,
            String unit, String hint) {
        return new ApprovalFormField(key, label, Type.NUMBER, required, null, new BigDecimal(min), new BigDecimal(max),
                new BigDecimal(step), unit, List.of(), null, hint);
    }

    public static ApprovalFormField select(String key, String label, boolean required, List<Option> options) {
        return new ApprovalFormField(key, label, Type.SELECT, required, null, null, null, null, null, List.copyOf(options),
                null, null);
    }

    public static ApprovalFormField text(String key, String label, boolean required, int maxLength) {
        return new ApprovalFormField(key, label, Type.TEXT, required, maxLength, null, null, null, null, List.of(), null,
                null);
    }
}
