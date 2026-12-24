package nuri.business.service.informalsanction.form;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import nuri.business.service.informalsanction.form.ApprovalFormField.Option;
import nuri.business.service.system.user.UserAbsencePeriodService;
import org.springframework.stereotype.Component;

/**
 * 휴가 신청. 최종 승인되면 그 기간을 부재 기간에 더한다.
 *
 * <p>사용 일수는 신청자가 적는다 — 주말과 공휴일을 빼는 규칙이 기관마다 다르다. 기간의 날수를 넘지 못한다는 것만 본다. 반차는 하루의
 * 절반이라 부재로 잇지 않는다(부재는 날짜 단위다).
 */
@Component
@RequiredArgsConstructor
public class LeaveApprovalForm implements ApprovalForm {

    public static final String CODE = "LEAVE";
    static final String TYPE = "leaveType";
    static final String FROM = "startYmd";
    static final String TO = "endYmd";
    static final String DAYS = "days";

    private static final int MAX_PERIOD_DAYS = 366;
    private static final BigDecimal HALF = new BigDecimal("0.5");
    private static final Set<String> HALF_DAYS = Set.of("HALF_AM", "HALF_PM");
    private static final ApprovalFormDefinition DEFINITION = new ApprovalFormDefinition(CODE, "휴가 신청",
            "사유는 본문에 적어 주세요. 최종 승인되면 휴가 기간에 부재 중으로 표시됩니다(반차 제외). 다른 사람의 대리결재자로 "
                    + "지정된 기간이면 부재 관리자에게 미리 알려 주세요.",
            List.of(
                    ApprovalFormField.select(TYPE, "휴가 종류", true, List.of(
                            new Option("ANNUAL", "연차"), new Option("HALF_AM", "오전 반차"), new Option("HALF_PM", "오후 반차"),
                            new Option("SICK", "병가"), new Option("FAMILY", "경조사"), new Option("OFFICIAL", "공가"),
                            new Option("OTHER", "기타"))),
                    ApprovalFormField.date(FROM, "시작일", true),
                    ApprovalFormField.date(TO, "종료일", true, FROM),
                    ApprovalFormField.number(DAYS, "사용 일수", true, "0.5", String.valueOf(MAX_PERIOD_DAYS), "0.5", "일",
                            "주말과 공휴일을 뺀 일수를 적어 주세요. 반차는 0.5일이고, 그 밖의 휴가는 하루 단위입니다.")));

    private final UserAbsencePeriodService absencePeriods;

    @Override
    public ApprovalFormDefinition definition() {
        return DEFINITION;
    }

    @Override
    public void validate(ApprovalFormValues values) {
        LocalDate from = values.date(FROM);
        LocalDate to = values.date(TO);
        long period = ChronoUnit.DAYS.between(from, to) + 1;
        if (period > MAX_PERIOD_DAYS) {
            throw ApprovalFormValues.invalid(TO, "휴가는 한 번에 " + MAX_PERIOD_DAYS + "일까지 신청할 수 있습니다.");
        }
        BigDecimal days = values.number(DAYS);
        if (HALF_DAYS.contains(values.text(TYPE))) {
            if (period != 1) {
                throw ApprovalFormValues.invalid(TO, "반차는 시작일과 종료일이 같아야 합니다.");
            }
            if (days.compareTo(HALF) != 0) {
                throw ApprovalFormValues.invalid(DAYS, "반차의 사용 일수는 0.5일입니다.");
            }
        } else if (days.stripTrailingZeros().scale() > 0) {
            // 이틀에 1.5일이면 어느 날이 반일인지 알 수 없어 날짜 단위의 부재로 이을 수 없다.
            throw ApprovalFormValues.invalid(DAYS, "반차가 아닌 휴가는 하루 단위로 적어 주세요. 반차는 따로 올려 주세요.");
        } else if (days.compareTo(BigDecimal.valueOf(period)) > 0) {
            throw ApprovalFormValues.invalid(DAYS, "사용 일수는 휴가 기간(" + period + "일)을 넘을 수 없습니다.");
        }
    }

    @Override
    public void onApproved(long documentSn, String applicantId, ApprovalFormValues values) {
        if (!HALF_DAYS.contains(values.text(TYPE))) {
            absencePeriods.register(applicantId, values.date(FROM), values.date(TO), documentNo(documentSn));
        }
    }

    /** 부재 기간에 근거로 적는 문서번호. */
    public static String documentNo(long documentSn) {
        return "APPROVAL-" + documentSn;
    }
}
