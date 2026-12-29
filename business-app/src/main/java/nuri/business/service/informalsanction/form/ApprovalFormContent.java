package nuri.business.service.informalsanction.form;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/**
 * 문서와 차수 이력에 남는 양식의 내용 — 올릴 때의 양식 이름과 항목의 이름·값·보이는 글이다. 양식의 정의가 바뀌거나 없어져도 결재자가
 * 본 그대로 보인다.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record ApprovalFormContent(String name, List<Item> items) {

    public ApprovalFormContent {
        items = items == null ? List.of() : List.copyOf(items);
    }

    /**
     * 항목 하나. {@code value} 는 다시 쓸 값, {@code text} 는 보이는 글이다. 표 항목은 {@code value} 대신 {@code table} 을 가지고, 표를
     * 모르는 앱도 무엇이 올라왔는지 알 수 있게 줄 수와 합계를 {@code text} 로 남긴다.
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Item(String key, String label, String value, String text, Table table) {

        public Item(String key, String label, String value, String text) {
            this(key, label, value, text, null);
        }
    }

    /** 올릴 때의 표 — 열의 이름·단위 한 벌과 줄마다의 칸. 칸은 계산 열을 뺀 열의 순서이고, 계산 열은 읽을 때 곱한다. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Table(List<Column> columns, List<List<String>> rows) {
        public Table {
            columns = List.copyOf(columns);
            rows = rows.stream().map(List::copyOf).toList();
        }
    }

    /** 표의 열. {@code factors} 가 있으면 그 두 열을 곱한 값이다. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Column(String key, String label, boolean number, String unit, List<String> factors) {
    }
}
