package nuri.business.service.informalsanction.form;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import nuri.business.domain.informalsanction.InformalSanction;
import nuri.business.domain.informalsanction.InformalSanctionHistory;
import nuri.business.service.informalsanction.dto.ApprovalFormDto;
import nuri.business.service.informalsanction.dto.ApprovalFormValueRequest;
import nuri.business.service.system.user.UserAbsencePeriodService;
import nuri.foundation.core.exception.BusinessException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

@DisplayName("결재 입력 양식")
class ApprovalFormsTest {

    private final UserAbsencePeriodService absencePeriods = mock(UserAbsencePeriodService.class);
    private final ApprovalForms forms = new ApprovalForms(
            List.of(new LeaveApprovalForm(absencePeriods), new ExpenseApprovalForm(), new TripApprovalForm(),
                    new PurchaseApprovalForm()));

    private static List<ApprovalFormValueRequest> values(String... pairs) {
        return Stream.iterate(0, i -> i < pairs.length, i -> i + 2)
                .map(i -> new ApprovalFormValueRequest(pairs[i], pairs[i + 1])).toList();
    }

    private static List<ApprovalFormValueRequest> leave(String type, String from, String to, String days) {
        return values("leaveType", type, "startYmd", from, "endYmd", to, "days", days);
    }

    @Test
    @DisplayName("항목 이름과 보이는 글은 정의에서 채워 저장하고 그대로 다시 읽는다")
    void storesLabelsFromDefinition() {
        String content = forms.complete("LEAVE", leave("ANNUAL", "20261228", "20261230", "2.0"));

        ApprovalFormDto form = ApprovalFormDto.of("LEAVE", content);
        assertThat(form.name()).isEqualTo("휴가 신청");
        assertThat(form.items()).extracting(ApprovalFormDto.Item::label, ApprovalFormDto.Item::value, ApprovalFormDto.Item::text)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("휴가 종류", "ANNUAL", "연차"),
                        org.assertj.core.groups.Tuple.tuple("시작일", "20261228", "2026-12-28"),
                        org.assertj.core.groups.Tuple.tuple("종료일", "20261230", "2026-12-30"),
                        org.assertj.core.groups.Tuple.tuple("사용 일수", "2", "2일"));
        assertThat(form.nameOnly()).as("목록에는 이름만 간다").isEqualTo(new ApprovalFormDto(null, "휴가 신청", List.of(), null));
    }

    @Test
    @DisplayName("확인값은 문서·차수·값이 하나라도 다르면 다르고, 글로 쓴 차수에는 없다")
    void confirmTokenFollowsTheValues() {
        String content = forms.complete("LEAVE", leave("ANNUAL", "20261228", "20261230", "2"));
        String changed = forms.complete("LEAVE", leave("ANNUAL", "20261228", "20261230", "3"));

        assertThat(token(1, 1, "LEAVE", content)).hasSize(64).isEqualTo(token(1, 1, "LEAVE", content));
        assertThat(List.of(token(1, 1, "LEAVE", content), token(2, 1, "LEAVE", content), token(1, 2, "LEAVE", content), token(1, 1, "LEAVE", changed)))
                .doesNotHaveDuplicates();
        assertThat(token(1, 1, null, null)).isNull();
    }

    private static String token(long documentSn, int cycle, String code, String content) {
        InformalSanction document = InformalSanction.builder().ifmlAtrzSn(documentSn).aplcntId("USER_A").aprvYn("A").atrzCycl(java.math.BigDecimal.valueOf(cycle)).build();
        return ApprovalForms.confirmToken(InformalSanctionHistory.create(document).withForm(code, content));
    }

    @Test
    @DisplayName("같은 항목을 두 번 보내면 빈 값이 앞에 와도 거절한다")
    void refusesRepeatedFields() {
        for (List<ApprovalFormValueRequest> repeated : List.of(values("days", "", "days", "1"), values("days", "1", "days", ""))) {
            assertThatThrownBy(() -> forms.partial("LEAVE", repeated))
                    .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formSeCd"));
        }
    }

    @Test
    @DisplayName("금액은 천 단위로 보이고 값은 숫자 그대로 남는다")
    void showsAmountWithSeparators() {
        ApprovalFormDto form = ApprovalFormDto.of("EXPENSE", forms.complete("EXPENSE",
                values("expenseYmd", "20270105", "amount", "1500000", "payee", " 한빛 문구 ", "payment", "CARD")));

        Map<String, ApprovalFormDto.Item> items = form.items().stream()
                .collect(Collectors.toMap(ApprovalFormDto.Item::key, item -> item));
        assertThat(items.get("amount").value()).isEqualTo("1500000");
        assertThat(items.get("amount").text()).isEqualTo("1,500,000원");
        assertThat(items.get("payee").text()).isEqualTo("한빛 문구");
        assertThat(items.get("payment").text()).isEqualTo("법인카드");
    }

    @Test
    @DisplayName("양식을 고르지 않으면 저장할 내용이 없고, 값만 보내면 거절한다")
    void freeTextHasNoContent() {
        assertThat(forms.complete(null, null)).isNull();
        assertThat(forms.complete(" ", List.of())).isNull();
        assertThat(ApprovalFormDto.of(null, null)).isNull();
        assertThatThrownBy(() -> forms.complete(null, values("days", "1")))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formSeCd"));
    }

    @ParameterizedTest(name = "{0} {1}~{2} {3}일 → {4}")
    @CsvSource({
            "ANNUAL, 20261230, 20261228, 1, formValues.endYmd",
            "ANNUAL, 20261228, 20261230, 4, formValues.days",
            "ANNUAL, 20261228, 20261230, 2.5, formValues.days",
            "ANNUAL, 20261228, 20261230, 0.3, formValues.days",
            "ANNUAL, 20261228, 20261230, 0, formValues.days",
            "ANNUAL, 20260101, 20270102, 200, formValues.endYmd",
            "HALF_AM, 20261228, 20261229, 0.5, formValues.endYmd",
            "HALF_PM, 20261228, 20261228, 1, formValues.days",
            "UNKNOWN, 20261228, 20261228, 1, formValues.leaveType",
            "ANNUAL, 20260231, 20260301, 1, formValues.startYmd",
            "ANNUAL, , 20260301, 1, formValues.startYmd",
            "ANNUAL, 20261228, 20261228, 하루, formValues.days",
            "ANNUAL, 20261228, 20261228, 1e-1, formValues.days",
    })
    @DisplayName("규칙에 맞지 않는 값은 그 항목을 가리켜 거절한다")
    void rejectsInvalidLeave(String type, String from, String to, String days, String field) {
        assertThatThrownBy(() -> forms.complete("LEAVE", leave(type, from, to, days)))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo(field));
    }

    @Test
    @DisplayName("모르는 양식, 모르는 항목, 두 번 보낸 항목은 거절한다")
    void rejectsUnknownFormAndItems() {
        assertThatThrownBy(() -> forms.complete("NONE", List.of())).isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> forms.partial("LEAVE", values("approved", "Y"))).isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> forms.partial("LEAVE", values("days", "1", "days", "2"))).isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("임시저장은 덜 채우거나 형식이 틀린 값도 그대로 둔다")
    void draftKeepsPartialValues() {
        ApprovalFormDto form = ApprovalFormDto.of("LEAVE",
                forms.partial("LEAVE", values("startYmd", "2026", "days", "세 시간", "endYmd", "")));

        assertThat(form.items()).extracting(ApprovalFormDto.Item::key, ApprovalFormDto.Item::text)
                .containsExactly(org.assertj.core.groups.Tuple.tuple("startYmd", "2026"),
                        org.assertj.core.groups.Tuple.tuple("days", "세 시간"));
    }

    @Test
    @DisplayName("저장 열보다 긴 내용은 저장하기 전에 거절한다")
    void rejectsContentLongerThanColumn() {
        ApprovalForm wide = () -> new ApprovalFormDefinition("WIDE", "긴 양식", "", Stream.iterate(0, i -> i < 5, i -> i + 1)
                .map(i -> ApprovalFormField.text("text" + i, "글" + i, false, 1000)).toList());
        ApprovalForms wideForms = new ApprovalForms(List.of(wide));

        assertThatThrownBy(() -> wideForms.complete("WIDE", values("text0", "가".repeat(1000), "text1", "가".repeat(1000),
                "text2", "가".repeat(1000), "text3", "가".repeat(1000))))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formSeCd"));
    }

    @Test
    @DisplayName("그만 쓰는 양식은 목록과 새 상신에서 빠지지만 이미 올린 문서의 승인은 이어진다")
    void retiredFormStillFinishes() {
        ApprovalForm retired = mock(ApprovalForm.class);
        given(retired.definition()).willReturn(new ApprovalFormDefinition("OLD", "옛 양식", "",
                List.of(ApprovalFormField.text("note", "메모", true, 10))));
        given(retired.selectable()).willReturn(true, false);
        ApprovalForms withRetired = new ApprovalForms(List.of(retired, new ExpenseApprovalForm()));
        String saved = withRetired.complete("OLD", values("note", "가"));

        assertThat(withRetired.definitions()).extracting(ApprovalFormDefinition::code).containsExactly("EXPENSE");
        assertThatThrownBy(() -> withRetired.complete("OLD", values("note", "가")))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formSeCd"));
        withRetired.approved("OLD", saved, 9L, "USER_A");
        verify(retired).onApproved(eq(9L), eq("USER_A"), any());
    }

    private static List<ApprovalFormValueRequest> purchase(String rows) {
        return values("needYmd", "20270110", "items", rows);
    }

    private static String row(String item, String spec, String qty, String price) {
        return "{\"item\":\"" + item + "\",\"spec\":\"" + spec + "\",\"qty\":\"" + qty + "\",\"price\":\"" + price + "\"}";
    }

    @Test
    @DisplayName("구매 품목은 빈 줄을 빼고 금액과 합계를 계산해 저장하며, 올릴 때의 열 이름과 단위로 보인다")
    void purchaseItemsAreCalculated() {
        String saved = forms.complete("PURCHASE", purchase("[" + row("모니터", "27형", "2", "0350000") + ",{},"
                + row("케이블", "", "10", "0") + "]"));
        ApprovalFormDto.Item items = ApprovalFormDto.of("PURCHASE", saved).items().getLast();

        assertThat(items.value()).isNull();
        assertThat(items.text()).isEqualTo("2줄, 합계 700,000원");
        assertThat(items.table().total()).isEqualTo("700000");
        assertThat(items.table().rows()).containsExactly(List.of("모니터", "27형", "2", "350000", "700000"),
                List.of("케이블", "", "10", "0", "0"));
        assertThat(items.table().columns()).extracting(ApprovalFormDto.Column::label, ApprovalFormDto.Column::unit,
                ApprovalFormDto.Column::calculated).contains(org.assertj.core.groups.Tuple.tuple("금액", "원", true),
                org.assertj.core.groups.Tuple.tuple("수량", null, false));
        forms.approved("PURCHASE", saved, 5L, "USER_A");
    }

    @ParameterizedTest(name = "{2} × {3} → {4}")
    @CsvSource({
            "'', 규격, 1, 100, item", "모니터, '', '', 100, qty", "모니터, '', 0, 100, qty", "모니터, '', -1, 100, qty",
            "모니터, '', 1.5, 100, qty", "모니터, '', 100000, 100, qty", "모니터, '', 1e3, 100, qty", "모니터, '', 1, '', price",
            "모니터, '', 1, 100000000, price"})
    @DisplayName("어긋난 칸은 앞의 빈 줄까지 센, 화면이 보낸 줄 번호로 알려 준다")
    void purchaseErrorsPointToTheSentRow(String item, String spec, String qty, String price, String column) {
        assertThatThrownBy(() -> forms.complete("PURCHASE", purchase("[{}," + row(item, spec, qty, price) + "]")))
                .isInstanceOfSatisfying(BusinessException.class, e -> {
                    assertThat(e.getField()).isEqualTo("formValues.items.1." + column);
                    assertThat(e.getMessage()).startsWith("2번째 줄의 ");
                });
    }

    @Test
    @DisplayName("빈 표, 열한 줄, 모르는 열, 계산 열의 값, 깨진 글은 거절한다")
    void refusesUnusableTables() {
        String filled = row("가", "", "1", "1");
        for (String rows : List.of("[]", "[{}]", "[" + "x,".repeat(10).replace("x", filled) + filled + "]",
                "[{\"item\":\"가\",\"qty\":\"1\",\"price\":\"1\",\"amount\":\"1\"}]", "[{\"other\":\"1\"}]", "[null]", "null", "글")) {
            assertThatThrownBy(() -> forms.complete("PURCHASE", purchase(rows))).as(rows)
                    .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formValues.items"));
        }
        assertThatThrownBy(() -> forms.complete("PURCHASE", values("needYmd", "20270110")))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formValues.items"));
    }

    @Test
    @DisplayName("가장 긴 값으로 채운 열 줄도 저장 열에 들어간다")
    void longestPurchaseFitsTheColumn() {
        String longest = row("\\\"".repeat(50), "나".repeat(50), "99999", "99999999");
        String saved = forms.complete("PURCHASE", values("needYmd", "20270110", "vendor", "다".repeat(100),
                "items", "[" + java.util.Collections.nCopies(10, longest).stream().collect(Collectors.joining(",")) + "]"));

        assertThat(saved.length()).isLessThanOrEqualTo(ApprovalForms.MAX_CONTENT);
        assertThat(ApprovalFormDto.of("PURCHASE", saved).items().getLast().table().total()).isEqualTo("99998999000010");
    }

    @Test
    @DisplayName("임시저장은 빈 줄과 덜 채운 줄을 그대로 두고 계산할 수 없는 금액은 비운다")
    void draftKeepsPartialRows() {
        ApprovalFormDto.Item items = ApprovalFormDto.of("PURCHASE",
                forms.partial("PURCHASE", values("items", "[{},{\"item\":\"의자\",\"qty\":\"둘\"}]"))).items().getFirst();

        assertThat(items.table().rows()).containsExactly(List.of("", "", "", "", ""), List.of("의자", "", "둘", "", ""));
        assertThat(items.table().total()).isNull();
        assertThat(items.text()).isEqualTo("2줄");
        assertThatThrownBy(() -> forms.partial("PURCHASE", values("items", "[{\"item\":\"" + "가".repeat(51) + "\"}]")))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formValues.items.0.item"));
        for (String tooLong : List.of("가".repeat(1001), " ".repeat(1000) + "가")) {
            assertThatThrownBy(() -> forms.partial("PURCHASE", values("vendor", tooLong)))
                    .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formValues.vendor"));
        }
        assertThat(ApprovalFormDto.of("PURCHASE", forms.partial("PURCHASE", values("items", "[{},{},{}]"))).items().getFirst().table().rows())
                .as("늘려 둔 빈 줄").hasSize(3);
    }

    @Test
    @DisplayName("화면이 정확히 셀 수 없는 합계가 나올 수 있는 표는 양식으로 등록할 수 없다")
    void refusesTablesTheScreenCannotAdd() {
        assertThatThrownBy(() -> ApprovalFormField.table("rows", "줄", true, 10, null, List.of(
                ApprovalFormField.Column.number("a", "가", 0, 99_999_999, null), ApprovalFormField.Column.number("b", "나", 0, 99_999_999, null),
                ApprovalFormField.Column.product("c", "다", null, "a", "b")))).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> ApprovalFormField.table("rows", "줄", true, 1, null, List.of(
                ApprovalFormField.Column.text("a", "가", true, 10), ApprovalFormField.Column.product("c", "다", null, "a", "a"))))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest(name = "{0}~{1}")
    @CsvSource({"20250101, 20250103, ''", "20270105, 20270104, formValues.endYmd", "20270101, 20280102, formValues.endYmd"})
    @DisplayName("출장은 지난 날짜도 받고, 종료일이 앞서거나 366일을 넘으면 거절한다")
    void tripPeriod(String from, String to, String field) {
        List<ApprovalFormValueRequest> trip = values("purpose", "점검", "startYmd", from, "endYmd", to, "place", "부산",
                "transport", "PUBLIC");
        if (field.isEmpty()) {
            assertThat(ApprovalFormDto.of("TRIP", forms.complete("TRIP", trip)).items()).hasSize(5);
        } else {
            assertThatThrownBy(() -> forms.complete("TRIP", trip))
                    .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo(field));
        }
    }

    @Test
    @DisplayName("양식으로 쓴 문서를 고칠 때 양식을 말하지 않으면 거절하고, 빈 글은 글로 쓰겠다는 뜻으로 받는다")
    void changingFormMustBeStated() {
        assertThatThrownBy(() -> ApprovalForms.assertStated("LEAVE", null))
                .isInstanceOfSatisfying(BusinessException.class, e -> assertThat(e.getField()).isEqualTo("formSeCd"));
        assertThatCode(() -> {
            ApprovalForms.assertStated("LEAVE", "");
            ApprovalForms.assertStated("LEAVE", "EXPENSE");
            ApprovalForms.assertStated(null, null);
        }).doesNotThrowAnyException();
    }

    @Test
    @DisplayName("코드가 겹치는 양식은 기동할 때 막는다")
    void rejectsDuplicateCodes() {
        assertThatThrownBy(() -> new ApprovalForms(List.of(new ExpenseApprovalForm(), new ExpenseApprovalForm())))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("EXPENSE");
    }

    @Test
    @DisplayName("휴가가 최종 승인되면 그 기간을 문서 번호와 함께 부재 기간에 더한다")
    void approvedLeaveBecomesAbsence() {
        forms.approved("LEAVE", forms.complete("LEAVE", leave("SICK", "20261228", "20261230", "3")), 41L, "USER_A");

        verify(absencePeriods).register("USER_A", LocalDate.of(2026, 12, 28), LocalDate.of(2026, 12, 30), "APPROVAL-41");
    }

    @Test
    @DisplayName("반차, 지출 신청, 글로 쓴 문서, 없어진 양식은 부재로 잇지 않는다")
    void otherDocumentsDoNotBecomeAbsence() {
        forms.approved("LEAVE", forms.complete("LEAVE", leave("HALF_AM", "20261228", "20261228", "0.5")), 1L, "USER_A");
        forms.approved("EXPENSE", forms.complete("EXPENSE",
                values("expenseYmd", "20270105", "amount", "1", "payee", "가게", "payment", "CARD")), 2L, "USER_A");
        forms.approved(null, null, 3L, "USER_A");
        forms.approved("RETIRED", "{\"name\":\"옛 양식\",\"items\":[]}", 4L, "USER_A");

        verify(absencePeriods, never()).register(any(), any(), any(), any());
    }
}
