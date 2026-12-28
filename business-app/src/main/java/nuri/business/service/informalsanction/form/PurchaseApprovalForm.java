package nuri.business.service.informalsanction.form;

import java.util.List;
import nuri.business.service.informalsanction.form.ApprovalFormField.Column;
import org.springframework.stereotype.Component;

/** 구매 신청. 품목마다 수량과 단가를 받고 금액과 합계는 계산한다. 승인 뒤에 이어지는 처리는 없다. */
@Component
public class PurchaseApprovalForm implements ApprovalForm {

    private static final ApprovalFormDefinition DEFINITION = new ApprovalFormDefinition("PURCHASE", "구매 신청",
            "구매하려는 이유는 본문에 적고 견적서는 첨부로 올려 주세요.",
            List.of(
                    ApprovalFormField.date("needYmd", "필요한 날", true),
                    ApprovalFormField.text("vendor", "구매처", false, 100),
                    ApprovalFormField.table("items", "품목", true, 10, "단가는 부가가치세를 더한 금액입니다. 금액과 합계는 자동으로 계산합니다.",
                            List.of(Column.text("item", "품목", true, 50), Column.text("spec", "규격", false, 50),
                                    Column.number("qty", "수량", 1, 99_999, null), Column.number("price", "단가", 0, 99_999_999, "원"),
                                    Column.product("amount", "금액", "원", "qty", "price")))));

    @Override
    public ApprovalFormDefinition definition() {
        return DEFINITION;
    }
}
