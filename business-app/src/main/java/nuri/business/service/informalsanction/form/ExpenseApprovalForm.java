package nuri.business.service.informalsanction.form;

import java.util.List;
import nuri.business.service.informalsanction.form.ApprovalFormField.Option;
import org.springframework.stereotype.Component;

/** 지출 신청. 금액과 지급처를 빠뜨리지 않고 올리게 한다. 승인 뒤에 이어지는 처리는 없다. */
@Component
public class ExpenseApprovalForm implements ApprovalForm {

    private static final ApprovalFormDefinition DEFINITION = new ApprovalFormDefinition("EXPENSE", "지출 신청",
            "지출하려는 이유는 본문에 적고 견적서나 영수증은 첨부로 올려 주세요.",
            List.of(
                    ApprovalFormField.date("expenseYmd", "지출 예정일", true),
                    ApprovalFormField.number("amount", "금액", true, "1", "999999999999", "1", "원",
                            "부가가치세를 더한 금액을 적어 주세요."),
                    ApprovalFormField.text("payee", "지급처", true, 100),
                    ApprovalFormField.select("payment", "결제 방법", true, List.of(new Option("CARD", "법인카드"),
                            new Option("TRANSFER", "계좌 이체"), new Option("PERSONAL", "개인 선지출")))));

    @Override
    public ApprovalFormDefinition definition() {
        return DEFINITION;
    }
}
