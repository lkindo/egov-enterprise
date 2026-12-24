package nuri.business.service.informalsanction.form;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;
import java.util.Optional;

/** 결재 입력 양식의 정의 — 코드·이름·설명과 항목 목록. */
@Schema(description = "결재 입력 양식")
public record ApprovalFormDefinition(
        @Schema(description = "양식 코드. 상신 요청의 formSeCd 로 보냅니다") String code,
        @Schema(description = "양식 이름") String name,
        @Schema(description = "양식을 고르면 보이는 안내") String description,
        @Schema(description = "항목. 화면은 이 순서로 그립니다") List<ApprovalFormField> fields) {

    public ApprovalFormDefinition {
        fields = List.copyOf(fields);
    }

    Optional<ApprovalFormField> field(String key) {
        return fields.stream().filter(field -> field.key().equals(key)).findFirst();
    }
}
