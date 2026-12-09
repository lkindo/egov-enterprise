package nuri.business.service.board.stats;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.board.BoardRepository;
import nuri.foundation.core.stats.PostStatisticsContributor;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 통계 화면이 쓰는 게시글 집계를 게시판 도메인이 직접 센다.
 *
 * <p>종전에는 {@code ReportStatsService} 가 {@link BoardRepository} 를 인라인 FQN 으로 주입해
 * stats→board 결합을 만들었다(GAP-ARCH-001). 전체 건수·날짜별 집계·기간 건수 모두 논리 삭제된 글을 제외한다
 * ({@code use_yn='Y'}) — 한 화면에 나란히 놓이는 수치가 같은 논리 삭제 조건으로 센다.
 */
@Component
@RequiredArgsConstructor
public class BoardPostStatisticsContributor implements PostStatisticsContributor {

    private final BoardRepository boardRepository;

    @Override
    public long countPosts() {
        return boardRepository.countByUseYn("Y");
    }

    @Override
    public List<Object[]> countPostsByDate(String from, String to) {
        return boardRepository.countPostsByDate(from, to);
    }

    @Override
    public long countPostsBetween(String from, String to) {
        return boardRepository.countPostsBetween(from, to);
    }
}
