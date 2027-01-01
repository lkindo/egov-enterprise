package nuri.business.service.board;

import nuri.business.TestApplication;
import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardMaster;
import nuri.business.domain.board.BoardMasterRepository;
import nuri.business.domain.board.BoardRepository;
import nuri.business.security.config.TestSecurityConfig;
import nuri.business.core.config.TestMessagingConfig;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;
import nuri.business.security.annotation.WithMockCustomUser;

import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.IntConsumer;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(classes = TestApplication.class)
@Import({ TestSecurityConfig.class, TestMessagingConfig.class })
@ActiveProfiles("test")
class BoardConcurrencyTest {

    @Autowired
    private BoardService boardService;

    @Autowired
    private BoardRepository boardRepository;

    @Autowired
    private BoardMasterRepository boardMasterRepository;

    @Autowired
    private nuri.business.domain.board.BoardRecommendationRepository recommendationRepository;

    private String testBbsId;
    private Long testPstSn;
    private ExecutorService executorService;

    @BeforeEach
    void setUp() {
        executorService = Executors.newFixedThreadPool(32);
        
        // 1. 테스트용 게시판 마스터 생성
        testBbsId = "BBS_" + UUID.randomUUID().toString().substring(0, 10);
        BoardMaster master = BoardMaster.builder()
                .bbsId(testBbsId)
                .bbsTtl("동시성 테스트 게시판")
                .bbsTypeCd("BBST01")
                .bbsAtrbCd("BBSA01")
                .useYn("Y")
                .build();
        boardMasterRepository.saveAndFlush(master);

        // 2. 테스트용 게시글 생성 (초기 추천수 likeCnt = 0)
        Board board = Board.builder()
                .bbsId(testBbsId)
                .pstTtl("동시성 테스트 제목")
                .pstCn("동시성 테스트 내용")
                .useYn("Y")
                .userId("tester")
                .userNm("테스터")
                .likeCnt(0)
                .inqCnt(0)
                .build();
        testPstSn = boardRepository.saveAndFlush(board).getPstSn();
    }

    @AfterEach
    void tearDown() {
        // 테스트 데이터 청소
        recommendationRepository.deleteAll(recommendationRepository.findAll().stream()
                .filter(recommendation -> testPstSn.equals(recommendation.getPstSn())).toList());
        boardRepository.deleteById(testPstSn);
        boardMasterRepository.deleteById(testBbsId);
        
        if (executorService != null) {
            executorService.shutdown();
        }
    }

    @Test
    @DisplayName("서로 다른 100명의 추천을 원자 UPDATE로 유실 없이 반영한다")
    @WithMockCustomUser(username = "tester", role = "USER", esntlId = "tester")
    void incrementLike_concurrencySafelyControlled() throws InterruptedException {
        var failures = runConcurrentLikes(100, user -> authenticateAs("liker" + user, "LIKER_" + user));

        assertThat(failures).isEmpty();
        assertThat(boardRepository.findById(testPstSn).orElseThrow().getLikeCnt()).isEqualTo(100);
    }

    @Test
    @DisplayName("같은 사용자의 동시 추천 10건 중 하나만 반영하고 9건은 중복으로 거부한다")
    void incrementLike_samePersonConcurrentlyCountsOnce() throws InterruptedException {
        var failures = runConcurrentLikes(10, user -> authenticateAs("same-liker", "SAME_LIKER"));

        assertThat(failures).hasSize(9).allSatisfy(failure ->
                assertThat(failure).isInstanceOfSatisfying(BusinessException.class, duplicate ->
                        assertThat(duplicate.getErrorCode()).isEqualTo(CommonErrorCode.DUPLICATE_RESOURCE)));
        assertThat(boardRepository.findById(testPstSn).orElseThrow().getLikeCnt()).isEqualTo(1);
    }

    private ConcurrentLinkedQueue<Throwable> runConcurrentLikes(int requests, IntConsumer authenticate)
            throws InterruptedException {
        CountDownLatch startLatch = new CountDownLatch(1);
        CountDownLatch doneLatch = new CountDownLatch(requests);
        ConcurrentLinkedQueue<Throwable> failures = new ConcurrentLinkedQueue<>();
        for (int i = 0; i < requests; i++) {
            int user = i;
            executorService.submit(() -> {
                try {
                    startLatch.await();
                    authenticate.accept(user);
                    boardService.incrementLike(testBbsId, testPstSn);
                } catch (Throwable failure) {
                    failures.add(failure);
                } finally {
                    org.springframework.security.core.context.SecurityContextHolder.clearContext();
                    doneLatch.countDown();
                }
            });
        }
        startLatch.countDown();
        assertThat(doneLatch.await(30, TimeUnit.SECONDS)).isTrue();
        return failures;
    }

    private static void authenticateAs(String loginId, String esntlId) {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication(loginId, esntlId, "USER"));
    }

    @Test
    @DisplayName("동시 댓글 delta는 갱신 유실 없이 누적되고 감소 시 0에서 멈춘다")
    void adjustCommentCount_concurrentDeltasAreAtomicAndNonNegative() throws InterruptedException {
        runConcurrentCommentDeltas(64, 1);

        assertThat(boardRepository.findById(testPstSn).orElseThrow().getCmntCnt())
                .as("동시 +1 갱신 중 하나라도 read-modify-write로 유실되면 64보다 작아진다")
                .isEqualTo(64);

        runConcurrentCommentDeltas(80, -1);

        assertThat(boardRepository.findById(testPstSn).orElseThrow().getCmntCnt())
                .as("감소량이 현재 수보다 많아도 댓글 수는 음수가 되면 안 된다")
                .isZero();
    }

    private void runConcurrentCommentDeltas(int requestCount, int delta) throws InterruptedException {
        CountDownLatch startLatch = new CountDownLatch(1);
        CountDownLatch doneLatch = new CountDownLatch(requestCount);
        ConcurrentLinkedQueue<Throwable> failures = new ConcurrentLinkedQueue<>();

        for (int i = 0; i < requestCount; i++) {
            executorService.submit(() -> {
                try {
                    startLatch.await();
                    boardRepository.adjustCmntCntAtomic(testBbsId, testPstSn, delta);
                } catch (Throwable failure) {
                    failures.add(failure);
                } finally {
                    doneLatch.countDown();
                }
            });
        }

        startLatch.countDown();
        assertThat(doneLatch.await(30, TimeUnit.SECONDS))
                .as("동시 댓글 수 갱신이 제한 시간 안에 끝나야 한다")
                .isTrue();
        assertThat(failures)
                .as("worker 예외를 삼키면 최종 count 단언만으로 원인을 잃는다")
                .isEmpty();
    }

    // ── [2026-10-23 ADR-0040 결정 6] 추천 취소 ─────────────────────────────

    /** 이력 없이 추천 수만 올린다 — 추천 이력(V2_107) 전에 쌓인 옛 추천 수를 흉내 낸다(GAP-DOMAIN-001). */
    private void seedLegacyLikes(int count) {
        for (int i = 0; i < count; i++) {
            boardRepository.incrementLikeCntAtomic(testPstSn);
        }
    }

    @Test
    @DisplayName("🚨 같은 사람이 동시에 열 번 취소해도 추천 수는 정확히 하나만 줄고 이력 없는 옛 수는 남는다 — 이력 DELETE 영향 수가 감소를 한 번으로 묶는다 (ADR-0040 결정 6)")
    void cancelLike_samePersonConcurrentlyDecrementsOnce() throws InterruptedException {
        seedLegacyLikes(5);
        authenticateAs("same-liker", "SAME_LIKER");
        try {
            assertThat(boardService.incrementLike(testBbsId, testPstSn)).isEqualTo(6);
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
        }

        int threadCount = 10;
        CountDownLatch startLatch = new CountDownLatch(1);
        CountDownLatch doneLatch = new CountDownLatch(threadCount);
        for (int i = 0; i < threadCount; i++) {
            executorService.submit(() -> {
                try {
                    startLatch.await();
                    authenticateAs("same-liker", "SAME_LIKER");
                    boardService.cancelLike(testBbsId, testPstSn);
                } catch (Exception lockContention) {
                    // H2 의 행 잠금 대기 시간 초과는 그 요청만 되돌린다 — 최종 값 단언이 불변식을 본다.
                } finally {
                    org.springframework.security.core.context.SecurityContextHolder.clearContext();
                    doneLatch.countDown();
                }
            });
        }
        startLatch.countDown();
        assertThat(doneLatch.await(30, TimeUnit.SECONDS)).isTrue();

        assertThat(boardRepository.findById(testPstSn).orElseThrow().getLikeCnt())
                .as("옛 수 5 에 내 추천 1 을 더한 6 에서 내 추천 하나만 빠진다 — 두 번 줄면 4 이하가 된다")
                .isEqualTo(5);
        assertThat(recommendationRepository.findRecommendedPstSns("SAME_LIKER", java.util.List.of(testPstSn))).isEmpty();
    }

    @Test
    @DisplayName("[ADR-0040 결정 6] 내 추천 이력 없이 취소하면 옛 추천 수가 그대로이고, 취소한 뒤에는 다시 추천할 수 있다")
    void cancelLike_withoutHistoryKeepsLegacyCountAndAllowsRecommendingAgain() {
        seedLegacyLikes(5);
        authenticateAs("other-liker", "OTHER_LIKER");
        try {
            assertThat(boardService.cancelLike(testBbsId, testPstSn)).isEqualTo(5);
            assertThat(boardService.incrementLike(testBbsId, testPstSn)).isEqualTo(6);
            assertThat(boardService.cancelLike(testBbsId, testPstSn)).isEqualTo(5);
            assertThat(boardService.incrementLike(testBbsId, testPstSn)).as("취소 뒤 다시 추천한다").isEqualTo(6);
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
        }
    }

    @Test
    @DisplayName("추천 수 감소 문장은 0 에서 멈춘다 — 어긋난 옛 값이 있어도 음수가 되지 않는다")
    void decrementLikeCount_stopsAtZero() {
        assertThat(boardRepository.decrementLikeCntAtomic(testPstSn)).isOne();
        assertThat(boardRepository.findById(testPstSn).orElseThrow().getLikeCnt()).isZero();
    }
}
