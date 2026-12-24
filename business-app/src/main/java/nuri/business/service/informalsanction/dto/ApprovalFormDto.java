package nuri.business.service.informalsanction.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;
import nuri.business.service.informalsanction.form.ApprovalFormContent;
import nuri.business.service.informalsanction.form.ApprovalForms;

/** 입력 양식으로 올린 문서의 양식 이름과 값. 이름과 보이는 글은 올릴 때의 것이다. */
@Schema(description = "입력 양식의 내용. 양식을 쓰지 않은 문서는 null 입니다")
public record ApprovalFormDto(
        @Schema(description = "양식 코드. 목록 응답에는 없습니다") String code,
        @Schema(description = "올릴 때의 양식 이름") String name,
        @Schema(description = "항목. 목록 응답에는 비어 있습니다") List<Item> items,
        @Schema(description = "지금 차수의 값을 확인했다는 표시. 상세에만 있고, 승인할 때 formToken 으로 그대로 보냅니다") String confirmToken) {

    /** 항목 하나. */
    @Schema(name = "ApprovalFormItemDto", description = "입력 양식의 항목")
    public record Item(
            @Schema(description = "항목 키") String key,
            @Schema(description = "올릴 때의 항목 이름") String label,
            @Schema(description = "값") String value,
            @Schema(description = "보이는 글") String text) {
    }

    /** 저장한 내용을 모두 옮긴다. */
    public static ApprovalFormDto of(String code, String content) {
        ApprovalFormContent saved = ApprovalForms.read(content);
        if (code == null || saved == null) {
            return null;
        }
        return new ApprovalFormDto(code, saved.name(), saved.items().stream()
                .map(item -> new Item(item.key(), item.label(), item.value(), item.text())).toList(), null);
    }

    /** 목록에는 이름만 싣는다. 목록의 응답만으로는 승인할 수 없다. */
    public ApprovalFormDto nameOnly() {
        return new ApprovalFormDto(null, name, List.of(), null);
    }

    public ApprovalFormDto withConfirmToken(String token) {
        return new ApprovalFormDto(code, name, items, token);
    }
}
