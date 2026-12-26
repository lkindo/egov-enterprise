package nuri.business.domain.memoreport;

import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;

import java.time.LocalDateTime;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("MemoReportRepository 조회 필터 검증")
class MemoReportRepositoryTest extends PersistenceTestSupport {

    private static final Sort NEWEST = Sort.by(Sort.Direction.DESC, "memoRptSn");

    @Autowired
    private MemoReportRepository repository;

    private MemoReport save(String title, String writerId, String rptrId, boolean read, String instruction) {
        MemoReport report = MemoReport.builder()
                .rptTtl(title)
                .memoRptYmd("20261226")
                .userId(writerId)
                .rptrId(rptrId)
                .rptCn("내용")
                .build();
        if (read) {
            report.updateInqireDt(LocalDateTime.of(2026, 12, 26, 10, 0));
        }
        if (instruction != null) {
            report.updateDrctMatter(instruction, LocalDateTime.of(2026, 12, 26, 11, 0));
        }
        return repository.save(report);
    }

    @Test
    @DisplayName("소유 범위·미열람·지시 여부(공백 포함)·LIKE 와일드카드 이스케이프를 정확히 거른다")
    void filtersByScopeReadInstructionAndEscapedTitle() {
        save("달성률 100%_A! 보고", "writer1", "reader1", false, null);
        save("달성률 1000XA 보고", "writer1", "reader1", true, "   ");
        save("주간 점검 보고", "writer1", "reader1", true, "확인 완료");
        save("타인 보고 100%_A!", "writer2", "reader2", false, "타인 지시");

        Page<MemoReport> escaped = repository.searchByRecipient("reader1", "%100!%!_a!!%", false, "ALL", PageRequest.of(0, 10, NEWEST));
        assertThat(escaped.getContent()).extracting(MemoReport::getRptTtl).containsExactly("달성률 100%_A! 보고");

        Page<MemoReport> unread = repository.searchByRecipient("reader1", "%%", true, "ALL", PageRequest.of(0, 10, NEWEST));
        assertThat(unread.getContent()).extracting(MemoReport::getRptTtl).containsExactly("달성률 100%_A! 보고");

        Page<MemoReport> instructed = repository.searchByWriter("writer1", "%%", false, "Y", PageRequest.of(0, 10, NEWEST));
        assertThat(instructed.getContent()).extracting(MemoReport::getRptTtl).containsExactly("주간 점검 보고");

        Page<MemoReport> notInstructed = repository.searchByWriter("writer1", "%%", false, "N", PageRequest.of(0, 10, NEWEST));
        assertThat(notInstructed.getContent()).extracting(MemoReport::getRptTtl)
                .containsExactly("달성률 1000XA 보고", "달성률 100%_A! 보고");

        Page<MemoReport> allInstructed = repository.searchAll("%%", false, "Y", PageRequest.of(0, 10, NEWEST));
        assertThat(allInstructed.getContent()).extracting(MemoReport::getRptTtl)
                .containsExactly("타인 보고 100%_A!", "주간 점검 보고");

        assertThat(repository.countReceived("reader1", false, "Y", "%%")).isEqualTo(1L);
        assertThat(repository.countReceived("reader1", false, "N", "%%")).isEqualTo(2L);
        assertThat(repository.countSent("writer1", "Y", "%%")).isEqualTo(1L);
        assertThat(repository.countSent("writer1", "N", "%%")).isEqualTo(2L);
    }
}
