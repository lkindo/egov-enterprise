package nuri.foundation.core.report;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDateTime;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("보고함 계약")
class ReportBoxContractTest {

    private static final LocalDateTime MORNING = LocalDateTime.of(2026, 12, 24, 9, 0);

    @Test
    @DisplayName("새 것부터, 같은 때면 업무 보고부터, 같은 종류면 번호가 큰 것부터이고 등록 시각이 없으면 맨 뒤다")
    void ordersNewestFirst() {
        ReportBoxKey newest = new ReportBoxKey(ReportBoxKind.MEMO, 1L, MORNING.plusHours(1));
        ReportBoxKey work = new ReportBoxKey(ReportBoxKind.WORK, 3L, MORNING);
        ReportBoxKey memoLater = new ReportBoxKey(ReportBoxKind.MEMO, 9L, MORNING);
        ReportBoxKey memoEarlier = new ReportBoxKey(ReportBoxKind.MEMO, 2L, MORNING);
        ReportBoxKey undated = new ReportBoxKey(ReportBoxKind.WORK, 100L, null);

        assertThat(Stream.of(undated, memoEarlier, work, newest, memoLater).sorted(ReportBoxKey.NEWEST_FIRST))
                .containsExactly(newest, work, memoLater, memoEarlier, undated);
    }

    @Test
    @DisplayName("번호가 같아도 종류가 다르면 다른 보고다")
    void sameNumberOfAnotherKindIsAnotherReport() {
        assertThat(new ReportBoxKey(ReportBoxKind.WORK, 5L, MORNING)).isNotEqualTo(new ReportBoxKey(ReportBoxKind.MEMO, 5L, MORNING));
        assertThat(item(ReportBoxKind.WORK)).isEqualTo(item(ReportBoxKind.WORK)).isNotEqualTo(item(ReportBoxKind.MEMO));
        assertThat(new ReportBoxQuery(true, true, "%")).isNotEqualTo(new ReportBoxQuery(false, true, "%"));
    }

    @Test
    @DisplayName("볼 수 없는 첨부(null)와 첨부가 없는 것(빈 목록)을 가른다")
    void hiddenAttachmentsAreNotAbsentAttachments() {
        ReportBoxDetail hidden = detail(null);
        ReportBoxDetail none = detail(List.of());
        ReportBoxDetail one = detail(List.of(new ReportBoxDetail.Attachment(1, "실적표.xlsx", 2048L)));

        assertThat(hidden.attachments()).isNull();
        assertThat(hidden).isNotEqualTo(none);
        assertThat(one.attachments()).singleElement().satisfies(file -> assertThat(file.fileName()).isEqualTo("실적표.xlsx"));
        assertThat(one.receivers()).singleElement().satisfies(receiver -> assertThat(receiver.opinion()).isNull());
    }

    @Test
    @DisplayName("읽기만 하는 사람의 상세는 의견 가능 표시와 확인값만 빠지고 나머지는 그대로다")
    void readOnlyDetailDropsOnlyTheAnswer() {
        List<ReportBoxDetail.Receiver> receivers = List.of(new ReportBoxDetail.Receiver("박팀장", true, MORNING, "확인했습니다", MORNING.plusHours(1)));
        List<ReportBoxDetail.Attachment> files = List.of(new ReportBoxDetail.Attachment(1, "실적표.xlsx", 2048L));
        ReportBoxDetail answerable = new ReportBoxDetail(ReportBoxKind.MEMO, 5L, "메모", "20261224", "내용", MORNING, "김작성", true, 3, receivers, 11L, files, true, "확인값");

        assertThat(answerable.withoutAnswer())
                .isEqualTo(new ReportBoxDetail(ReportBoxKind.MEMO, 5L, "메모", "20261224", "내용", MORNING, "김작성", true, 3, receivers, 11L, files, false, null));
    }

    private static ReportBoxItem item(ReportBoxKind kind) {
        return new ReportBoxItem(kind, 5L, "주간 보고", "20261224", MORNING, "김작성", 2, false, false);
    }

    private static ReportBoxDetail detail(List<ReportBoxDetail.Attachment> attachments) {
        return new ReportBoxDetail(ReportBoxKind.WORK, 5L, "주간 보고", "20261224", "내용", MORNING, "김작성", false, 1,
                List.of(new ReportBoxDetail.Receiver("박팀장", true, MORNING, null, null)), 11L, attachments, attachments != null, null);
    }
}
