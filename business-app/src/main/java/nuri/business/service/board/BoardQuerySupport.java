package nuri.business.service.board;

import lombok.extern.slf4j.Slf4j;
import nuri.business.core.config.BoardIdProperties;
import nuri.business.domain.board.BoardDetailResult;
import nuri.business.domain.board.BoardMaster;
import nuri.business.domain.board.BoardMasterRepository;
import nuri.business.domain.board.BoardRecommendationRepository;
import nuri.business.domain.board.BoardRepository;
import nuri.business.domain.board.BoardSearchCondition;
import nuri.business.domain.board.BoardSearchResult;
import nuri.business.domain.board.BoardStatsResult;
import nuri.business.domain.board.exception.BoardErrorCode;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.board.dto.BoardDto;
import nuri.business.service.board.dto.BoardMapper;
import nuri.business.service.board.dto.BoardMasterCommunity;
import nuri.business.service.board.dto.BoardMetaDto;
import nuri.business.service.board.dto.BoardPostListFilter;
import nuri.business.service.board.dto.BoardSearchHit;
import nuri.business.service.board.dto.BoardStatsResponse;
import nuri.foundation.core.community.CommunityBoardAccessPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ValidationUtils;
import nuri.foundation.security.util.SafeLog;
import org.jspecify.annotations.Nullable;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.util.StringUtils;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Supplier;

import static nuri.business.service.board.BoardPolicySupport.*;

/**
 * 게시판 목록·검색·FAQ·메타·통계·상세 데코레이션 조회 책임을 담당한다.
 */
@Slf4j
final class BoardQuerySupport {

    private final BoardRepository boardRepository;
    private final BoardMasterRepository boardMasterRepository;
    private final BoardViewCountService viewCountService;
    private final BoardMapper boardMapper;
    private final BoardIdProperties boardIdProperties;
    private final @Nullable CommunityBoardAccessPort communityBoardAccess;
    private final BoardRecommendationRepository recommendationRepository;
    private final BoardAccessService accessGate;
    private final Supplier<String> todaySupplier;

    BoardQuerySupport(
            BoardRepository boardRepository,
            BoardMasterRepository boardMasterRepository,
            BoardViewCountService viewCountService,
            BoardMapper boardMapper,
            BoardIdProperties boardIdProperties,
            @Nullable CommunityBoardAccessPort communityBoardAccess,
            BoardRecommendationRepository recommendationRepository,
            BoardAccessService accessGate,
            Supplier<String> todaySupplier) {
        this.boardRepository = boardRepository;
        this.boardMasterRepository = boardMasterRepository;
        this.viewCountService = viewCountService;
        this.boardMapper = boardMapper;
        this.boardIdProperties = boardIdProperties;
        this.communityBoardAccess = communityBoardAccess;
        this.recommendationRepository = recommendationRepository;
        this.accessGate = accessGate;
        this.todaySupplier = todaySupplier;
    }

    Page<BoardDto> listPosts(
            boolean operatorMayReadInactive,
            String bbsId,
            String searchCnd,
            String searchWrd,
            String orderBy,
            String startDate,
            String endDate,
            String qnaStatus,
            String qnaCategory,
            String dateBasis,
            Pageable pageable,
            BoardPostListFilter filter) {
        String today = todaySupplier.get();
        log.info("Fetching board posts - bbsId: {}, searchApplied: {}, orderBy: {}",
                SafeLog.text(bbsId), StringUtils.hasText(searchWrd), SafeLog.text(orderBy));
        BoardMaster master = operatorMayReadInactive
                ? accessGate.loadReadableMaster(bbsId, false)
                : accessGate.assertActiveBoardMaster(bbsId);
        BoardSearchCondition condition = buildArticleSearchCondition(
                bbsId, searchCnd, searchWrd, orderBy, startDate, endDate, qnaStatus, qnaCategory, dateBasis, today);
        condition.setIncludeInactiveBoard(!"Y".equals(master.getUseYn()));
        BoardPostListFilter conditions = ValidationUtils.required(filter, "filter 는 null 일 수 없습니다");
        condition.setPostingStatus(conditions.postingStatus());
        condition.setPinned(conditions.pinned());
        Page<BoardDto> page = boardRepository.searchArticles(
                        condition, ValidationUtils.required(pageable, "pageable 는 null 일 수 없습니다"))
                .map(result -> decorate(
                        boardMapper.toDto(result), result.getUpendFixYn(), result.getUpendFixEndYmd(), today));
        return withRecommendedMarks(page);
    }

    /**
     * 통합 검색(ADR-0076). 제목이 맞는 글을 먼저 채우고, 상한이 남으면 본문만 맞는 글로 채운다. 제목 단계는 뷰어의 열람 범위(자기 비밀글,
     * 조회 대행 권한)를 그대로 쓰고, 본문 단계는 누구에게나 지금 게시 중인 공개 글만 본다.
     */
    List<BoardSearchHit> searchAcrossBoards(String keyword, int size) {
        String today = todaySupplier.get();
        String trimmed = keyword == null ? "" : keyword.trim();
        int limit = Math.min(size, BoardService.GLOBAL_SEARCH_MAX_RESULTS);
        if (trimmed.length() < BoardService.GLOBAL_SEARCH_MIN_KEYWORD_LENGTH || limit < 1) {
            return List.of();
        }
        List<BoardSearchHit> hits = new ArrayList<>(limit);
        boardRepository.findTitleMatches(buildGlobalSearchCondition(trimmed, today), limit)
                .forEach(result -> hits.add(new BoardSearchHit(searchedPost(result), null)));
        if (hits.size() < limit) {
            boardRepository.findBodyMatches(trimmed, today, limit - hits.size())
                    .forEach(match -> hits.add(new BoardSearchHit(
                            searchedPost(match.post()), BoardSearchExcerpt.of(match.text(), trimmed))));
        }
        return List.copyOf(hits);
    }

    private BoardDto searchedPost(BoardSearchResult result) {
        return boardMapper.toDto(result).toBuilder().bbsTtl(result.getBbsTtl()).build();
    }

    Page<BoardDto> getPublicFaqPosts(String searchWrd, Pageable pageable) {
        String today = todaySupplier.get();
        assertPublicFaqBoardAvailable();
        return boardRepository.searchPublicFaqArticles(
                        boardIdProperties.getFaqId(),
                        searchWrd,
                        today,
                        ValidationUtils.required(pageable, "pageable 는 null 일 수 없습니다"))
                .map(boardMapper::toDto);
    }

    BoardMetaDto getBoardMeta(String bbsId) {
        BoardMaster master = accessGate.loadReadableMaster(bbsId, false);
        return BoardMetaDto.from(master, accessGate.requiredEditPermissions(bbsId),
                BoardMasterCommunity.of(master.getCmntySn(), communityBoardAccess));
    }

    BoardStatsResponse getBoardStats(String bbsId) {
        String today = todaySupplier.get();
        accessGate.assertActiveBoardMaster(bbsId);
        BoardSearchCondition condition = new BoardSearchCondition(bbsId);
        condition.setUseYn("Y");
        bindCurrentViewerVisibility(condition, today);
        BoardStatsResult stats = boardRepository.aggregateVisibleStats(condition);
        return toStatsResponse(stats);
    }

    BoardDto getPublicFaqDetail(Long pstSn) {
        String today = todaySupplier.get();
        BoardDetailResult detail = boardRepository
                .findPublicArticleDetail(boardIdProperties.getFaqId(), pstSn, today)
                .orElseThrow(() -> new BusinessException(BoardErrorCode.ARTICLE_NOT_FOUND));
        viewCountService.increaseViewCount(pstSn);
        return toPublicFaqDetailDto(detail);
    }

    BoardDto decorate(BoardDto dto, String upendFixYn, String upendFixEndYmd, String today) {
        boolean pinned = pinActive(upendFixYn, upendFixEndYmd, today);
        return dto.toBuilder()
                .postingStatus(postingStatusOf(dto.pstBgngYmd(), dto.pstEndYmd(), today))
                .pinned(pinned)
                .upendFixEndYmd(pinned ? upendFixEndYmd : null)
                .build();
    }

    void assertRecommendationEnabled(String bbsId) {
        if (!accessGate.findBoardMaster(bbsId).acceptsRecommendations()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, "이 게시판은 추천을 받지 않습니다.");
        }
    }

    private Page<BoardDto> withRecommendedMarks(Page<BoardDto> page) {
        Optional<String> esntlId = SecurityUtil.getCurrentEsntlId();
        if (esntlId.isEmpty() || page.isEmpty()) {
            return page;
        }
        List<Long> pstSns = page.getContent().stream().map(BoardDto::pstSn).filter(Objects::nonNull).toList();
        Set<Long> recommended = pstSns.isEmpty() ? Set.of()
                : new HashSet<>(recommendationRepository.findRecommendedPstSns(esntlId.get(), pstSns));
        return page.map(dto -> dto.toBuilder().recommended(recommended.contains(dto.pstSn())).build());
    }

    private void assertPublicFaqBoardAvailable() {
        boardMasterRepository.findById(boardIdProperties.getFaqId())
                .filter(master -> "Y".equalsIgnoreCase(master.getUseYn()))
                .orElseThrow(() -> new BusinessException(BoardErrorCode.BOARD_NOT_FOUND));
    }
}
