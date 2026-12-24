package nuri.business.service.informalsanction.form;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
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

    /** 항목 하나. {@code value} 는 다시 쓸 값, {@code text} 는 보이는 글이다. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Item(String key, String label, String value, String text) {
    }
}
