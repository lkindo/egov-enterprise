package nuri.business.service.board;

import nuri.business.domain.board.BoardRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 게시글 조회수 관리 서비스 — 조회수를 프로세스 메모리에 모았다가 1분마다 원자 UPDATE 로 반영한다(쓰기 지연).
 *
 * <p>버퍼는 인스턴스마다 따로이고 각자 자기 몫만 더하므로 여러 대여도 합은 맞다. 종료할 때 남은 몫을 반영한다
 * ({@link #flushOnShutdown}). 비정상 종료(강제 종료·OOM)의 마지막 주기 몫은 잃는다 — 조회수는 정확한 회계 값이 아니라는
 * 절충이다. 같은 사람의 새로고침을 거르지 않는다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class BoardViewCountService {

    private final BoardRepository boardRepository;
    
    private final Map<Long, Integer> viewCountBuffer = new ConcurrentHashMap<>();

    /**
     * 종료할 때 남은 조회수를 반영해 마지막 주기(최대 1분) 몫이 배포마다 사라지지 않게 한다. 소멸은 의존 역순이라 이 빈이 저장소보다
     * 먼저 정리된다 — 이 시점에 저장소는 아직 쓸 수 있다.
     */
    @jakarta.annotation.PreDestroy
    public void flushOnShutdown() {
        syncViewCountsToDb();
    }

    public void increaseViewCount(Long pstSn) {
        viewCountBuffer.merge(pstSn, 1, (a, b) -> Integer.sum(a, b));
    }

    /**
     * 1분마다 버퍼를 DB 에 반영한다. 원자 UPDATE 라 동시 갱신의 증분을 잃지 않고 {@code @Version} 을 올리지 않아 편집과 다투지
     * 않는다(409 없음). 키별 remove 라 꺼내는 사이에 들어온 조회를 잃지 않고, 건별 트랜잭션이라 한 건의 실패가 그 주기 전체를
     * 되돌리지 않는다. 메서드에 {@code @Transactional} 을 두지 않는 이유다.
     */
    @Scheduled(fixedDelay = 60000)
    public void syncViewCountsToDb() {
        if (viewCountBuffer.isEmpty()) {
            return;
        }

        log.info(">>> Syncing view counts to DB: {} articles", viewCountBuffer.size());

        // 키를 하나씩 꺼낸다. 복사 후 clear() 하면 그 사이에 들어온 증분이 사라진다(손실창).
        // remove 는 원자적이라 꺼낸 값만 정확히 가져가고 이후 증분은 다음 주기로 넘어간다.
        for (Long pstSn : Set.copyOf(viewCountBuffer.keySet())) {
            Integer count = viewCountBuffer.remove(pstSn);
            if (count == null || count == 0) {
                continue;
            }
            try {
                // 리포지토리 메서드가 자기 트랜잭션을 갖는다 — 한 건의 실패가 나머지를 되돌리지 않는다.
                int affected = boardRepository.increaseInqCntAtomic(pstSn, count);
                if (affected == 0) {
                    // **물리 삭제된** 행의 조회수. 네이티브 UPDATE 에 숨김 조건이 없으므로
                    // 숨김(use_yn='N') 글은 affected=1 로 계속 증가한다 — 여기 걸리는 것은 행 자체가 없을 때뿐이다.
                    // 재적립하면 영원히 재시도하므로 버린다.
                    log.debug("View count target not found, dropping {} views for pstSn {}", count, pstSn);
                }
            } catch (Exception e) {
                log.error("Failed to sync view count for pstSn {}: {}", pstSn, e.getMessage());
                // 실패분만 되돌린다. 건별 트랜잭션이라 이 재적립이 실효를 갖는다.
                viewCountBuffer.merge(pstSn, count, Integer::sum);
            }
        }
    }
}
