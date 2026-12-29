package nuri.business.service.informalsanction.form;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.text.DecimalFormat;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import nuri.business.domain.informalsanction.InformalSanctionHistory;
import nuri.business.service.informalsanction.dto.ApprovalFormValueRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.validation.Ymd;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * 등록된 결재 입력 양식. 요청의 값을 양식의 정의로 검사해 저장할 내용으로 바꾸고, 저장한 내용을 다시 읽는다.
 *
 * <p>항목 이름과 보이는 글은 늘 여기서 정의로 채운다 — 요청이 보낸 이름을 저장하면 결재자에게 다른 뜻으로 보이게 꾸밀 수 있다.
 */
@Component
public class ApprovalForms {

    /** 저장 열(내용V4000)의 길이. */
    static final int MAX_CONTENT = 4000;
    /** 표가 아닌 값 하나의 최대 길이. 임시저장은 덜 채운 값도 받으므로 형식 대신 길이만 본다. */
    private static final int MAX_PLAIN_VALUE = 1000;
    private static final int MAX_NUMBER_LENGTH = 20;
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final Map<String, ApprovalForm> forms;

    public ApprovalForms(List<ApprovalForm> forms) {
        this.forms = forms.stream().collect(Collectors.toMap(form -> form.definition().code(), Function.identity(),
                (first, second) -> {
                    throw new IllegalStateException("결재 양식 코드가 겹친다: " + first.definition().code());
                }, LinkedHashMap::new));
    }

    public List<ApprovalFormDefinition> definitions() {
        return forms.values().stream().filter(ApprovalForm::selectable).map(ApprovalForm::definition)
                .sorted(java.util.Comparator.comparing(ApprovalFormDefinition::name)).toList();
    }

    /** 상신·재상신의 값을 모두 검사해 저장할 내용으로 바꾼다. 양식을 고르지 않았으면 null 이다. */
    public String complete(String code, List<ApprovalFormValueRequest> values) {
        ApprovalForm form = resolve(code, values);
        if (form == null) {
            return null;
        }
        ApprovalFormDefinition definition = form.definition();
        Map<String, String> given = byKey(definition, values);
        Map<String, String> checked = new LinkedHashMap<>();
        Map<String, ApprovalFormContent.Table> tables = new HashMap<>();
        for (ApprovalFormField field : definition.fields()) {
            String value = given.get(field.key());
            if (field.type() == ApprovalFormField.Type.TABLE) {
                ApprovalFormContent.Table table = value == null ? null : ApprovalFormTables.complete(JSON, field, value);
                if (table != null && !table.rows().isEmpty()) {
                    tables.put(field.key(), table);
                } else if (field.required()) {
                    throw ApprovalFormValues.invalid(field.key(), requiredMessage(field));
                }
                continue;
            }
            if (value == null) {
                if (field.required()) {
                    throw ApprovalFormValues.invalid(field.key(), requiredMessage(field));
                }
                continue;
            }
            checked.put(field.key(), normalize(field, value));
        }
        definition.fields().forEach(field -> assertOrder(definition, field, checked));
        form.validate(new ApprovalFormValues(checked));
        return write(definition, checked, tables);
    }

    /** 임시저장의 값 — 덜 채웠거나 형식이 틀린 값도 받는다. 모르는 양식·항목과 너무 긴 값만 거절한다. */
    public String partial(String code, List<ApprovalFormValueRequest> values) {
        ApprovalForm form = resolve(code, values);
        if (form == null) {
            return null;
        }
        Map<String, String> given = byKey(form.definition(), values);
        Map<String, ApprovalFormContent.Table> tables = new HashMap<>();
        for (ApprovalFormField field : form.definition().fields()) {
            String value = given.get(field.key());
            if (value != null && field.type() == ApprovalFormField.Type.TABLE) {
                tables.put(field.key(), ApprovalFormTables.partial(JSON, field, value));
            }
        }
        return write(form.definition(), given, tables);
    }

    /**
     * 양식이 있던 문서나 임시저장을 고쳐 올리면서 양식을 말하지 않은 요청을 거절한다. 빈 글({@code ""})은 글로 쓰겠다는 뜻이다 — 양식을
     * 모르는 화면이 값을 조용히 떨어뜨리지 않게 한다.
     */
    public static void assertStated(String previousCode, String requestedCode) {
        if (previousCode != null && requestedCode == null) {
            throw invalidForm("입력 양식으로 쓴 문서입니다. 화면을 새로고침한 뒤 양식을 확인해 주세요.");
        }
    }

    /**
     * 이 차수의 값을 읽었다는 확인값. 상세에만 싣고 승인할 때 대조한다. 값에서 만들므로 상세를 읽지 않은 요청은 맞는 값을 보낼 수 없고,
     * 다른 문서나 앞 차수에서 읽은 것도 맞지 않는다. 양식 문서가 아니면 null 이다.
     */
    public static String confirmToken(InformalSanctionHistory revision) {
        if (revision.getFormSeCd() == null) {
            return null;
        }
        String seen = String.join("\n", "nuri.approval.form-read.v1", String.valueOf(revision.getId().getIfmlAtrzSn()),
                revision.getId().getAtrzCycl().toPlainString(), revision.getFormSeCd(), revision.getInptCn());
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(seen.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256을 사용할 수 없습니다.", ex);
        }
    }

    /** 저장한 내용. 양식 문서가 아니면 null 이다. */
    public static ApprovalFormContent read(String content) {
        return content == null ? null : JSON.readValue(content, ApprovalFormContent.class);
    }

    /** 최종 승인된 문서의 양식에 할 일이 있으면 한다. 지금은 등록되지 않은 양식이면 아무것도 하지 않는다. */
    public void approved(String code, String content, long documentSn, String applicantId) {
        ApprovalForm form = code == null ? null : forms.get(code);
        if (form == null) {
            return;
        }
        ApprovalFormContent saved = read(content);
        form.onApproved(documentSn, applicantId, new ApprovalFormValues(saved.items().stream()
                .filter(item -> item.value() != null).collect(Collectors.toMap(ApprovalFormContent.Item::key, ApprovalFormContent.Item::value))));
    }

    private ApprovalForm resolve(String code, List<ApprovalFormValueRequest> values) {
        if (code == null || code.isBlank()) {
            if (values != null && !values.isEmpty()) {
                throw invalidForm("입력 양식을 고르지 않고 양식의 값을 보낼 수 없습니다.");
            }
            return null;
        }
        ApprovalForm form = forms.get(code);
        if (form == null || !form.selectable()) {
            throw invalidForm("사용할 수 없는 입력 양식입니다. 양식을 다시 골라 주세요.");
        }
        return form;
    }

    private static BusinessException invalidForm(String message) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message).forField("formSeCd");
    }

    /** 빈 값은 보내지 않은 것과 같다. 모르는 항목, 두 번 보낸 항목, 표가 아닌데 너무 긴 값은 거절한다(길이는 앞뒤 공백까지 센다). */
    private static Map<String, String> byKey(ApprovalFormDefinition definition, List<ApprovalFormValueRequest> values) {
        Map<String, String> given = new LinkedHashMap<>();
        Set<String> sent = new HashSet<>();
        for (ApprovalFormValueRequest value : values == null ? List.<ApprovalFormValueRequest>of() : values) {
            ApprovalFormField field = definition.field(value.key()).orElse(null);
            if (field == null || !sent.add(value.key())) {
                throw invalidForm("입력 양식의 항목이 바뀌었습니다. 양식을 다시 골라 주세요.");
            }
            String raw = value.value() == null ? "" : value.value();
            if (field.type() != ApprovalFormField.Type.TABLE && raw.length() > MAX_PLAIN_VALUE) {
                throw ApprovalFormValues.invalid(field.key(), "입력한 내용이 너무 깁니다.");
            }
            String text = raw.strip();
            if (!text.isEmpty()) {
                given.put(value.key(), text);
            }
        }
        return given;
    }

    private static void assertOrder(ApprovalFormDefinition definition, ApprovalFormField field, Map<String, String> checked) {
        String earlier = field.notBefore() == null ? null : checked.get(field.notBefore());
        String value = checked.get(field.key());
        if (earlier != null && value != null && value.compareTo(earlier) < 0) {
            throw ApprovalFormValues.invalid(field.key(), field.label() + " 항목은 "
                    + definition.field(field.notBefore()).orElseThrow().label() + "과 같거나 그 뒤여야 합니다.");
        }
    }

    private static String requiredMessage(ApprovalFormField field) {
        return switch (field.type()) {
            case DATE, SELECT -> field.label() + " 항목을 선택해 주세요.";
            case NUMBER, TEXT -> field.label() + " 항목을 입력해 주세요.";
            case TABLE -> field.label() + " 항목을 한 줄 이상 입력해 주세요.";
        };
    }

    private static String normalize(ApprovalFormField field, String value) {
        return switch (field.type()) {
            case DATE -> date(field, value);
            case NUMBER -> number(field, value);
            case SELECT -> field.options().stream().map(ApprovalFormField.Option::value).filter(value::equals).findFirst()
                    .orElseThrow(() -> ApprovalFormValues.invalid(field.key(), field.label() + " 항목을 목록에서 선택해 주세요."));
            case TEXT -> {
                if (value.length() > field.maxLength()) {
                    throw ApprovalFormValues.invalid(field.key(),
                            field.label() + " 항목은 " + field.maxLength() + "자 이내로 입력해 주세요.");
                }
                yield value;
            }
            case TABLE -> throw new IllegalStateException("표는 줄마다 검사한다: " + field.key());
        };
    }

    private static String date(ApprovalFormField field, String value) {
        try {
            return Ymd.compact(value);
        } catch (BusinessException e) {
            throw ApprovalFormValues.invalid(field.key(), field.label() + " 항목을 확인해 주세요.");
        }
    }

    private static String number(ApprovalFormField field, String value) {
        BigDecimal number;
        try {
            if (value.length() > MAX_NUMBER_LENGTH) {
                throw new NumberFormatException();
            }
            number = new BigDecimal(value);
        } catch (NumberFormatException e) {
            throw ApprovalFormValues.invalid(field.key(), field.label() + " 항목은 숫자로 입력해 주세요.");
        }
        if (number.compareTo(field.min()) < 0 || number.compareTo(field.max()) > 0) {
            throw ApprovalFormValues.invalid(field.key(), field.label() + " 항목은 " + display(field.min()) + field.unit()
                    + " 이상 " + display(field.max()) + field.unit() + " 이하로 입력해 주세요.");
        }
        if (number.remainder(field.step()).signum() != 0) {
            throw ApprovalFormValues.invalid(field.key(),
                    field.label() + " 항목은 " + display(field.step()) + field.unit() + " 단위로 입력해 주세요.");
        }
        return number.signum() == 0 ? "0" : number.stripTrailingZeros().toPlainString();
    }

    private static String write(ApprovalFormDefinition definition, Map<String, String> values,
            Map<String, ApprovalFormContent.Table> tables) {
        List<ApprovalFormContent.Item> items = new ArrayList<>();
        for (ApprovalFormField field : definition.fields()) {
            String value = values.get(field.key());
            ApprovalFormContent.Table table = tables.get(field.key());
            if (table != null) {
                items.add(new ApprovalFormContent.Item(field.key(), field.label(), null, ApprovalFormTables.summary(table), table));
            } else if (value != null) {
                items.add(new ApprovalFormContent.Item(field.key(), field.label(), value, text(field, value)));
            }
        }
        String content = JSON.writeValueAsString(new ApprovalFormContent(definition.name(), items));
        if (content.length() > MAX_CONTENT) {
            throw invalidForm("양식에 입력한 내용이 너무 깁니다. 자세한 설명은 본문이나 첨부로 올려 주세요.");
        }
        return content;
    }

    /** 결재자에게 보이는 글. 임시저장처럼 형식이 틀린 값은 그대로 보인다. */
    private static String text(ApprovalFormField field, String value) {
        return switch (field.type()) {
            case DATE -> value.matches("[0-9]{8}")
                    ? value.substring(0, 4) + "-" + value.substring(4, 6) + "-" + value.substring(6) : value;
            case NUMBER -> value.matches("-?[0-9]{1,15}(\\.[0-9]{1,4})?") ? display(new BigDecimal(value)) + field.unit() : value;
            case SELECT -> field.options().stream().filter(option -> option.value().equals(value))
                    .map(ApprovalFormField.Option::label).findFirst().orElse(value);
            case TEXT, TABLE -> value;
        };
    }

    private static String display(BigDecimal number) {
        return new DecimalFormat("#,##0.####").format(number);
    }
}
