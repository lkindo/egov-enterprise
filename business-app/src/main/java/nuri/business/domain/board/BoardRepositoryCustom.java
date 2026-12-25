package nuri.business.domain.board;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.jspecify.annotations.NonNull;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import nuri.foundation.core.board.BoardPostAccessPort.PostRef;

public interface BoardRepositoryCustom {
    Page<Board> search(BoardSearchCondition condition, @NonNull Pageable pageable);

    Page<BoardSearchResult> searchArticles(BoardSearchCondition condition, @NonNull Pageable pageable);

    /**
     * 통합 검색의 제목 단계. 사용 중인 게시판에서 조건에 맞는 글을 게시 기준일 순으로 상한까지만 읽는다. 전체 건수는 세지 않는다 — 세면 흔한
     * 검색어도 상한에서 멈추지 못한다.
     */
    List<BoardSearchResult> findTitleMatches(@NonNull BoardSearchCondition condition, int limit);

    /**
     * 통합 검색의 본문 단계(ADR-0076). 제목에는 없고 본문에만 검색어가 있는 글이다. <b>누가 부르든 지금 게시 중인 공개 글만</b> 본다 —
     * 작성자 본인과 조회 대행 권한자도 예외가 아니므로 뷰어를 받지 않는다. 태그를 걷은 본문 열이 없는 벤더에서는 빈 목록이다.
     *
     * @param today 게시 기간 판정 기준일(yyyyMMdd, Asia/Seoul)
     */
    List<BoardBodyMatch> findBodyMatches(@NonNull String keyword, @NonNull String today, int limit);

    BoardStatsResult aggregateVisibleStats(@NonNull BoardSearchCondition condition);

    /** @param today 게시 기간(시작일·종료일) 판정 기준일(yyyyMMdd, Asia/Seoul) */
    Page<BoardSearchResult> searchPublicFaqArticles(
            @NonNull String bbsId, String keyword, @NonNull String today, @NonNull Pageable pageable);

    Optional<BoardDetailResult> findActiveArticleDetail(@NonNull String bbsId, @NonNull Long pstSn);

    /**
     * 논리 삭제(useYn='N')된 게시글까지 포함해 상세를 조회한다.
     *
     * <p>관리자의 복구·감사 경로 전용이다. <b>이 메서드 자체는 인가를 하지 않으므로</b>
     * 호출부가 관리자 권한을 먼저 판정해야 한다(BoardService#getPostDetail).
     * 일반 조회는 {@link #findActiveArticleDetail} 을 쓴다.
     */
    Optional<BoardDetailResult> findArticleDetailIncludingDeleted(@NonNull String bbsId, @NonNull Long pstSn);

    /**
     * 사용 안 함 게시판(마스터 useYn='N')의 글 상세. [2026-10-23 ADR-0040 결정 1] 운영자 열람 경로 전용이다.
     *
     * <p><b>이 메서드 자체는 인가를 하지 않는다</b> — 호출부가 조회 대행 권한(BOARD_READ_ALL)과 게시판의 사용 안 함을 먼저
     * 판정해야 한다(BoardService#getPostDetail·assertCommentReadAccess). 사용 중인 게시판의 글은 돌려주지 않는다.
     *
     * @param includeDeleted 논리 삭제(useYn='N')된 글까지 포함할지
     */
    Optional<BoardDetailResult> findArticleDetailOnInactiveBoard(@NonNull String bbsId, @NonNull Long pstSn, boolean includeDeleted);

    /** @param today 게시 기간(시작일·종료일) 판정 기준일(yyyyMMdd, Asia/Seoul) */
    Optional<BoardDetailResult> findPublicArticleDetail(@NonNull String bbsId, @NonNull Long pstSn, @NonNull String today);

    /** 스크랩 목록 N+1 제거용 일괄 후보 조회(활성 게시판·활성 게시글만). */
    List<BoardScrapCandidate> findScrapCandidates(@NonNull Collection<PostRef> targets);
}
