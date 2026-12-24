package nuri.business.service.informalsanction.form;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Map;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

/** 항목별 검사를 지난 양식의 값. 없는 항목은 null 이다. */
public final class ApprovalFormValues {

    /** 응답의 {@code errors[].field} 앞부분 — 화면이 이 이름으로 입력칸을 찾는다. */
    static final String FIELD_PREFIX = "formValues.";

    private final Map<String, String> values;

    ApprovalFormValues(Map<String, String> values) {
        this.values = Map.copyOf(values);
    }

    public String text(String key) {
        return values.get(key);
    }

    public LocalDate date(String key) {
        String value = values.get(key);
        return value == null ? null : LocalDate.parse(value, DateTimeFormatter.BASIC_ISO_DATE);
    }

    public BigDecimal number(String key) {
        String value = values.get(key);
        return value == null ? null : new BigDecimal(value);
    }

    /** 그 항목의 값이 규칙에 맞지 않는다는 400. 사유에 휴가 일수나 반차인지가 드러나 로그에는 남기지 않는다. */
    public static BusinessException invalid(String key, String message) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message).withPrivateReason().forField(FIELD_PREFIX + key);
    }
}
