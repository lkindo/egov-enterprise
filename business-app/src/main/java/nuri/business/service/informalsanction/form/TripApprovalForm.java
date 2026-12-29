package nuri.business.service.informalsanction.form;

import java.time.temporal.ChronoUnit;
import java.util.List;
import nuri.business.service.informalsanction.form.ApprovalFormField.Option;
import org.springframework.stereotype.Component;

/**
 * 출장 신청. 승인 뒤에 이어지는 처리는 없다 — 출장 중에도 결재하는 기관이 많아 부재로 잇지 않는다. 다녀온 뒤 올리는 기관이 있어 지난 날짜도
 * 받는다.
 */
@Component
public class TripApprovalForm implements ApprovalForm {

    private static final String FROM = "startYmd";
    private static final String TO = "endYmd";
    private static final int MAX_PERIOD_DAYS = 366;

    private static final ApprovalFormDefinition DEFINITION = new ApprovalFormDefinition("TRIP", "출장 신청",
            "일정과 하는 일은 본문에 적어 주세요. 승인되어도 부재 중으로 표시되지 않습니다.",
            List.of(
                    ApprovalFormField.text("purpose", "출장 목적", true, 100),
                    ApprovalFormField.date(FROM, "시작일", true),
                    ApprovalFormField.date(TO, "종료일", true, FROM),
                    ApprovalFormField.text("place", "출장지", true, 100),
                    ApprovalFormField.select("transport", "이동 수단", true, List.of(new Option("PUBLIC", "대중교통"),
                            new Option("COMPANY_CAR", "업무 차량"), new Option("OWN_CAR", "개인 차량"), new Option("AIR", "항공"),
                            new Option("OTHER", "기타"))),
                    ApprovalFormField.number("cost", "예상 비용", false, "0", "999999999999", "1", "원",
                            "교통비·숙박비·일비를 더한 금액을 적어 주세요.")));

    @Override
    public ApprovalFormDefinition definition() {
        return DEFINITION;
    }

    @Override
    public void validate(ApprovalFormValues values) {
        if (ChronoUnit.DAYS.between(values.date(FROM), values.date(TO)) + 1 > MAX_PERIOD_DAYS) {
            throw ApprovalFormValues.invalid(TO, "출장은 한 번에 " + MAX_PERIOD_DAYS + "일까지 신청할 수 있습니다.");
        }
    }
}
