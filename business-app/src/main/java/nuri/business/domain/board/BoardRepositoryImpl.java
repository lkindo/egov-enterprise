package nuri.business.domain.board;

import com.querydsl.core.BooleanBuilder;
import com.querydsl.core.Tuple;
import com.querydsl.core.types.OrderSpecifier;
import com.querydsl.core.types.Predicate;
import com.querydsl.core.types.Projections;
import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.core.types.dsl.NumberExpression;
import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.jspecify.annotations.NonNull;
import org.springframework.util.StringUtils;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import nuri.foundation.core.board.BoardPostAccessPort.PostRef;
import nuri.foundation.core.persistence.VendorSqlDialect;

public class BoardRepositoryImpl implements BoardRepositoryCustom {

        private final JPAQueryFactory queryFactory;
        private final ObjectProvider<VendorSqlDialect> vendorSql;

        public BoardRepositoryImpl(EntityManager em,
                        ObjectProvider<VendorSqlDialect> vendorSql) {
                this.queryFactory = new JPAQueryFactory(em);
                this.vendorSql = vendorSql;
        }

        private boolean indexedOrdering() {
                return indexedOrdering(vendorSql.getIfAvailable());
        }

        /**
         * 게시 기준일을 식 인덱스로 받는 벤더(PostgreSQL)인가. 포트가 없으면 아니다 — 그 함수는 PostgreSQL 마이그레이션에만 있어서, 벤더를
         * 모르는 채 부르면 다른 DB 에서 질의가 실패한다. 이식 가능한 식은 어느 벤더에서나 같은 순서를 준다(느릴 뿐이다).
         */
        static boolean indexedOrdering(VendorSqlDialect dialect) {
                return dialect != null && dialect.supportsReviewedOrderingIndexes();
        }

        @Override
        public Optional<BoardDetailResult> findActiveArticleDetail(
                        @NonNull String bbsId, @NonNull Long pstSn) {
                return findArticleDetail(bbsId, pstSn, false, false);
        }

        @Override
        public Optional<BoardDetailResult> findArticleDetailIncludingDeleted(
                        @NonNull String bbsId, @NonNull Long pstSn) {
                return findArticleDetail(bbsId, pstSn, true, false);
        }

        @Override
        public Optional<BoardDetailResult> findArticleDetailOnInactiveBoard(
                        @NonNull String bbsId, @NonNull Long pstSn, boolean includeDeleted) {
                return findArticleDetail(bbsId, pstSn, includeDeleted, true);
        }

        @Override
        public Optional<BoardDetailResult> findPublicArticleDetail(
                        @NonNull String bbsId, @NonNull Long pstSn, @NonNull String today) {
                BoardDetailResult result = queryFactory
                                .select(Projections.fields(BoardDetailResult.class,
                                                QBoard.board.bbsId,
                                                QBoard.board.pstSn,
                                                QBoard.board.pstTtl,
                                                QBoard.board.pstCn,
                                                QBoard.board.inqCnt,
                                                QBoard.board.crtDt.as("crtDt"),
                                                QBoard.board.useYn,
                                                QBoard.board.scrtYn))
                                .from(QBoard.board)
                                .innerJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId))
                                .where(QBoard.board.bbsId.eq(bbsId),
                                                QBoard.board.pstSn.eq(pstSn),
                                                QBoard.board.useYn.eq("Y"),
                                                BoardPredicate.notSecret(),
                                                // 목록과 같은 게시 기간(시작일·종료일) 술어다(ADR-0040 결정 3).
                                                BoardPredicate.postingWithin(today),
                                                QBoardMaster.boardMaster.useYn.eq("Y"))
                                .fetchOne();

                return Optional.ofNullable(result);
        }

        /**
         * @param includeDeleted 논리 삭제(useYn='N')된 게시글까지 포함할지 여부.
         *                       <b>호출부가 관리자 권한을 이미 판정한 경우에만</b> true 를 넘긴다
         *                       (BoardService#getPostDetail 의 복구·감사 경로).
         * @param onInactiveBoard 사용 안 함 게시판(마스터 useYn='N')의 글을 읽는다(ADR-0040 결정 1). 호출부가
         *                        조회 대행 권한(BOARD_READ_ALL)과 사용 안 함을 이미 판정한 경우에만 true 다. 사용 중인
         *                        게시판의 글은 이 경로로 읽지 않는다(활성 경로와 섞이지 않게 마스터 useYn='N' 을 요구한다).
         */
        private Optional<BoardDetailResult> findArticleDetail(
                        String bbsId, Long pstSn, boolean includeDeleted, boolean onInactiveBoard) {
                BooleanBuilder visibility = new BooleanBuilder()
                                .and(QBoard.board.bbsId.eq(bbsId))
                                .and(QBoard.board.pstSn.eq(pstSn))
                                .and(QBoardMaster.boardMaster.useYn.eq(onInactiveBoard ? "N" : "Y"));

                if (!includeDeleted) {
                        visibility.and(QBoard.board.useYn.eq("Y"));
                }

                BoardDetailResult result = queryFactory
                                .select(Projections.fields(BoardDetailResult.class,
                                                 QBoard.board.bbsId,
                                                 QBoard.board.pstSn,
                                                 QBoard.board.pstTtl,
                                                 QBoard.board.userId,
                                                 QBoard.board.ansSn,
                                                 QBoard.board.pstCn,
                                                 QBoard.board.pswd,
                                                 QBoard.board.frstRgtrId.as("frstRgtrId"),
                                                 // 작성 시점에 저장한 이름이다 — 목록도 같은 값을 보인다. 등록자 감사 컬럼(로그인 ID)을
                                                 // 사용자 고유 ID 와 잇던 조인은 다른 사람의 현재 이름을 가져올 수 있어 두지 않는다.
                                                 QBoard.board.userNm,
                                                 QBoard.board.crtDt.as("crtDt"),
                                                 QBoard.board.pstBgngYmd,
                                                 QBoard.board.pstEndYmd,
                                                 QBoard.board.inqCnt,
                                                 QBoard.board.likeCnt,
                                                 QBoard.board.useYn,
                                                 QBoard.board.atchFileSn,
                                                 QBoard.board.upPstSn,
                                                 QBoard.board.sortOrdr,
                                                 QBoard.board.ttlBoldYn,
                                                 QBoard.board.scrtYn,
                                                 QBoard.board.evntDt,
                                                 QBoard.board.qnaSttsCd,
                                                 QBoard.board.qnaCatCd,
                                                 // 수정 요청이 돌려보낼 게시글 버전(ADR-0040 결정 10).
                                                 QBoard.board.version,
                                                 // [ADR-0040 결정 5] 상단 고정 — 목록과 같이 서비스가 기준일로 판정한다.
                                                 QBoard.board.upendFixYn,
                                                 QBoard.board.upendFixEndYmd,
                                                 // 댓글 수(화면의 '댓글 N'). 컬럼은 BoardEventListener 가
                                                 //   PostCommentCountChangedEvent 를 받아 adjustCmntCntAtomic 으로 유지한다.
                                                 QBoard.board.cmntCnt.as("commentCnt"),
                                                 QBoardMaster.boardMaster.bbsTypeCd.as("bbsTypeCd"),
                                                 QBoardMaster.boardMaster.ansPsbltyYn.as("ansPsbltyYn"),
                                                 QBoardMaster.boardMaster.fileAtchPsbltyYn.as("fileAtchPsbltyYn"),
                                                 QBoardMaster.boardMaster.atchPsbltyFileQty.as("atchPsbltyFileQty"),
                                                 QBoardMaster.boardMaster.bbsTtl.as("bbsTtl")))
                                .from(QBoard.board)
                                .leftJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId))
                                .where(visibility)
                                .fetchOne();

                return Optional.ofNullable(result);
        }

        @Override
        public Page<BoardSearchResult> searchArticles(BoardSearchCondition condition, @NonNull Pageable pageable) {
                BooleanBuilder builder = BoardPredicate.searchBoard(condition);
                // 커뮤니티 귀속 게시판 제외 축(PD-CMTY-001). 술어를 QBoard 가 아니라
                //   조인된 QBoardMaster 에 걸어야 하므로 BoardPredicate 가 아닌 여기서 더한다.
                //   꺼져 있으면 null 이라 where 절에 아무 조건도 붙지 않는다.
                BooleanExpression communityScope = condition.isExcludeCommunityBoards()
                                ? QBoardMaster.boardMaster.cmntySn.isNull()
                                : null;
                // 사용 중인 게시판만 싣는다(ADR-0040 결정 1). 조회 대행 권한자가 사용 안 함 게시판의 목록을 여는
                //   경우에만 호출부가 축을 켜고, 그때는 이 조건을 걸지 않는다(null 은 where 에서 빠진다).
                BooleanExpression boardInUse = condition.isIncludeInactiveBoard()
                                ? null
                                : QBoardMaster.boardMaster.useYn.eq("Y");

                // 일반 정렬은 게시 기준일(작성일자와 게시 시작일 중 늦은 값) 순이다(ADR-0040 결정 4) — 정렬값이 없거나
                //   'date'·모르는 값이면 그 순서이고, 'views'·'comments' 는 그 열을 먼저 본 뒤 같은 순서로 동률을 가른다(결정적 순서).
                boolean indexed = indexedOrdering();
                OrderSpecifier<?>[] orderSpecifiers = BoardPredicate.postingOrder(indexed);
                // [ADR-0040 결정 5, D-15] 게시판 목록은 기본·최신순(정렬값 없음·'date'·모르는 값)에서 고정 중인 글을 맨 앞에 둔다.
                //   사용자가 고른 조회순·댓글순과 고정 우선을 끈 경로(통합 검색)는 그대로다. 고정 판정의 기준일은 서버 기준일이다.
                //   식 인덱스가 있는 벤더는 구간을 나눠 인덱스로 읽고, 없는 벤더는 한 질의에서 고정 순위를 앞에 두고 정렬한다(같은 순서).
                boolean userChosenOrder = "views".equals(condition.getOrderBy()) || "comments".equals(condition.getOrderBy());
                if (condition.isPinFirst() && !userChosenOrder && StringUtils.hasText(condition.getBaseYmd())) {
                        if (indexed) {
                                return new PageImpl<>(pinnedFirstWindow(condition, pageable, builder, boardInUse, communityScope),
                                                pageable, countArticles(builder, boardInUse, communityScope));
                        }
                        orderSpecifiers = leading(BoardPredicate.pinFirstOrder(condition.getBaseYmd()), orderSpecifiers);
                }

                if (StringUtils.hasText(condition.getOrderBy())) {
                        switch (condition.getOrderBy()) {
                                case "views":
                                        orderSpecifiers = leading(QBoard.board.inqCnt.desc(), orderSpecifiers);
                                        break;

                                // 화면의 정렬 선택지 '댓글순'(orderBy=comments). cmnt_cnt 는 BoardEventListener 가
                                //   유지하는 값이다(views 축과 대칭).
                                case "comments":
                                        orderSpecifiers = leading(QBoard.board.cmntCnt.desc(), orderSpecifiers);
                                        break;

                                default:
                                        // 'date'·'latest' 등은 게시 기준일 순 그대로다.
                                        break;
                        }
                }

                List<BoardSearchResult> results = selectArticles()
                                .where(builder, boardInUse, communityScope)
                                .orderBy(orderSpecifiers)
                                .offset(pageable.getOffset())
                                .limit(pageable.getPageSize())
                                .fetch();

                return new PageImpl<>(results, pageable, countArticles(builder, boardInUse, communityScope));
        }

        /**
         * 고정 우선 목록의 한 쪽. 순서는 '지금 고정 중인 글 → 게시 기준일이 오늘보다 뒤인 글 → 오늘까지인 글' 이고, 각 구간 안은
         * {@link BoardPredicate#postingOrder(boolean)} 다 — 한 질의로 '고정 순위, 기준일' 순으로 정렬한 결과와 같다.
         *
         * <p>[왜 나눠 읽는가] 고정 순위는 오늘 날짜로 정해져 인덱스 키에 넣을 수 없다. 한 질의로 정렬하면 게시판 글을 모두 읽고
         * 정렬한다(50만 건에서 첫 쪽 0.6초). 고정 글은 부분 인덱스로, 나머지는 기준일 식 인덱스(V2_167) 순서로 필요한 만큼만 읽는다.
         * 기준일이 오늘보다 뒤인 글(게시 전 예약 글)은 대개 일반 사용자에게 보이지 않으므로 앞에 몰려 있으면 인덱스가 그 글들을
         * 하나씩 거르게 된다 — 그래서 그 구간을 따로 읽고, 일반 사용자에게는 볼 수 있는 행만 담는 조건을 더해 인덱스로 좁힌다.
         *
         * <p>[구간 사이] 구간마다 SQL 의 offset·limit 로 쪽에 들 행만 읽는다. 쪽의 시작이 한 구간을 다 지나치면(그 구간에서 읽은 행이 없으면)
         * 그 구간의 건수만큼 덜 건너뛰고 다음 구간을 읽는다. 문장마다 스냅숏이 따로라(READ COMMITTED) 그 사이에 고정이 풀린 글이 다음
         * 구간에 또 나올 수 있어 이미 담은 글은 다음 구간의 조건에서 뺀다. 그 사이에 글이 늘거나 고정된 글은 그 한 번의 응답에서 겹치거나
         * 빠질 수 있다(건수 질의와 같은 정도) — 건너뛸 수가 음수가 되지는 않게 한다.
         */
        private List<BoardSearchResult> pinnedFirstWindow(BoardSearchCondition condition, Pageable pageable,
                        BooleanBuilder builder, BooleanExpression boardInUse, BooleanExpression communityScope) {
                String today = condition.getBaseYmd();
                OrderSpecifier<?>[] order = BoardPredicate.postingOrder(true);
                int size = pageable.getPageSize();
                List<BoardSearchResult> window = new java.util.ArrayList<>(size);

                List<BoardSearchResult> pinned = selectArticles()
                                .where(builder, boardInUse, communityScope, BoardPredicate.pinActiveOn(today))
                                .orderBy(order)
                                .fetch();
                long skip = pageable.getOffset();
                if (skip < pinned.size()) {
                        int from = (int) skip;
                        window.addAll(pinned.subList(from, Math.min(pinned.size(), from + size)));
                        skip = 0;
                } else {
                        skip -= pinned.size();
                }
                if (window.size() == size) {
                        return window;
                }

                BooleanExpression notPinned = BoardPredicate.notPinnedOn(today);
                Predicate[] upcoming = { builder, boardInUse, communityScope, notPinned,
                                BoardPredicate.postingBaseKey().gt(today), visibleUpcomingHint(condition, today) };
                List<BoardSearchResult> upcomingRows = selectArticles()
                                .where(upcoming)
                                .where(notTaken(window))
                                .orderBy(order)
                                .offset(skip)
                                .limit(size - window.size())
                                .fetch();
                if (upcomingRows.isEmpty() && skip > 0) {
                        skip = Math.max(0, skip - countWhere(upcoming));
                } else {
                        skip = 0;
                }
                window.addAll(upcomingRows);
                if (window.size() == size) {
                        return window;
                }

                window.addAll(selectArticles()
                                .where(builder, boardInUse, communityScope, notPinned,
                                                BoardPredicate.postingBaseKey().loe(today), notTaken(window))
                                .orderBy(order)
                                .offset(skip)
                                .limit(size - window.size())
                                .fetch());
                return window;
        }

        /**
         * 게시 기준일이 오늘보다 뒤인 글 가운데 일반 사용자가 볼 수 있는 행을 담는 조건 — 결과를 바꾸지 않고 인덱스로 좁힌다.
         * 그런 글은 시작일이 오늘 뒤라 게시 기간 밖이어서 작성자 본인만 보거나, 시작일이 없거나 지났는데 작성일자가 오늘 뒤인 글이다
         * (작성일시는 서버 KST 시각이라 보통 없다). 게시 기간 조건을 받지 않는 전체 열람 권한자에게는 걸지 않는다.
         */
        private static BooleanExpression visibleUpcomingHint(BoardSearchCondition condition, String today) {
                if (!StringUtils.hasText(condition.getPostingOpenOn())) {
                        return null;
                }
                BooleanExpression createdLater = QBoard.board.crtDt.goe(java.time.LocalDate
                                .parse(today, java.time.format.DateTimeFormatter.BASIC_ISO_DATE).plusDays(1).atStartOfDay());
                return StringUtils.hasText(condition.getViewerEsntlId())
                                ? QBoard.board.userId.eq(condition.getViewerEsntlId()).or(createdLater)
                                : createdLater;
        }

        /**
         * 앞 구간에서 이미 담은 글을 빼는 조건 — 담은 글이 있으면 건너뛸 수는 0 이라(앞 구간이 쪽을 채우기 시작했다) offset 계산에는
         * 끼어들지 않는다.
         */
        private static BooleanExpression notTaken(List<BoardSearchResult> window) {
                return window.isEmpty() ? null
                                : QBoard.board.pstSn.notIn(window.stream().map(BoardSearchResult::getPstSn).toList());
        }

        private long countArticles(BooleanBuilder builder, BooleanExpression boardInUse, BooleanExpression communityScope) {
                return countWhere(builder, boardInUse, communityScope);
        }

        private long countWhere(Predicate... where) {
                Long total = queryFactory
                                .select(QBoard.board.count())
                                .from(QBoard.board)
                                .innerJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId))
                                .where(where)
                                .fetchOne();
                return total != null ? total : 0L;
        }

        private com.querydsl.jpa.impl.JPAQuery<BoardSearchResult> selectArticles() {
                return queryFactory
                                .select(Projections.fields(BoardSearchResult.class,
                                                 QBoard.board.pstSn,
                                                 QBoard.board.bbsId,
                                                 QBoard.board.pstTtl,
                                                 QBoard.board.userNm,
                                                 QBoard.board.crtDt.as("crtDt"),
                                                 QBoard.board.inqCnt,
                                                 QBoard.board.likeCnt,
                                                 QBoard.board.upPstSn,
                                                 QBoard.board.sortOrdr,
                                                 QBoard.board.ansSn,
                                                 QBoard.board.scrtYn,
                                                 QBoard.board.evntDt,
                                                 QBoard.board.qnaSttsCd,
                                                 QBoard.board.qnaCatCd,
                                                 // 게시 기간 — 목록 템플릿의 '게시 종료' 배지가 그려 작성자가 자기 종료 글을
                                                 //   목록에서 구분한다(ADR-0040 A0).
                                                 QBoard.board.pstBgngYmd,
                                                 QBoard.board.pstEndYmd,
                                                 // 운영 화면 빠른 편집이 돌려보낼 게시글 버전(ADR-0040 결정 10).
                                                 QBoard.board.version,
                                                 // [ADR-0040 결정 5] 상단 고정 — 서비스가 기준일로 '지금 고정 중' 을 판정한다.
                                                 QBoard.board.upendFixYn,
                                                 QBoard.board.upendFixEndYmd,
                                                 // 상세와 같이 목록에도 댓글 수를 싣는다.
                                                 QBoard.board.cmntCnt.as("commentCnt"),
                                                 // [ADR-0043, NAV-10] 이미 잇는 게시판 마스터의 이름 — 통합 검색 결과가
                                                 //   어느 게시판의 글인지 알린다(새 조인 없음, 응답은 통합 검색만 싣는다).
                                                 QBoardMaster.boardMaster.bbsTtl.as("bbsTtl")))
                                .from(QBoard.board)
                                .innerJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId));
        }

        @Override
        public BoardStatsResult aggregateVisibleStats(@NonNull BoardSearchCondition condition) {
                BooleanBuilder visibility = BoardPredicate.searchBoard(condition);
                NumberExpression<Long> articleCount = QBoard.board.count();
                NumberExpression<Long> viewSum = QBoard.board.inqCnt.longValue().sumLong();

                Tuple totals = queryFactory
                                .select(articleCount, viewSum)
                                .from(QBoard.board)
                                .innerJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId))
                                .where(visibility, QBoardMaster.boardMaster.useYn.eq("Y"))
                                .fetchOne();

                NumberExpression<Long> contributorArticleCount = QBoard.board.count();
                String topContributor = queryFactory
                                .select(QBoard.board.userNm)
                                .from(QBoard.board)
                                .innerJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId))
                                .where(visibility,
                                                QBoardMaster.boardMaster.useYn.eq("Y"))
                                .groupBy(QBoard.board.userNm)
                                .orderBy(contributorArticleCount.desc(), QBoard.board.userNm.asc())
                                .fetchFirst();

                Long totalArticles = totals != null ? totals.get(articleCount) : null;
                Long totalViews = totals != null ? totals.get(viewSum) : null;
                return new BoardStatsResult(
                                totalArticles != null ? totalArticles : 0L,
                                totalViews != null ? totalViews : 0L,
                                topContributor);
        }

        @Override
        public Page<BoardSearchResult> searchPublicFaqArticles(
                        @NonNull String bbsId, String keyword, @NonNull String today, @NonNull Pageable pageable) {
                // 공개 FAQ 는 누구에게나 같은 목록이다 — 비밀글과 같이 게시 종료 글(ADR-0040 A0)과 예약 글(시작일 전, 결정 3)도
                //   권한과 상관없이 뺀다.
                BooleanBuilder visibility = new BooleanBuilder()
                                .and(QBoard.board.bbsId.eq(bbsId))
                                .and(QBoard.board.useYn.eq("Y"))
                                .and(BoardPredicate.notSecret())
                                .and(BoardPredicate.postingWithin(today))
                                .and(QBoardMaster.boardMaster.useYn.eq("Y"));
                if (StringUtils.hasText(keyword)) {
                        visibility.and(QBoard.board.pstTtl.contains(keyword));
                }

                List<BoardSearchResult> results = queryFactory
                                .select(Projections.fields(BoardSearchResult.class,
                                                QBoard.board.pstSn,
                                                QBoard.board.bbsId,
                                                QBoard.board.pstTtl,
                                                QBoard.board.crtDt.as("crtDt"),
                                                QBoard.board.inqCnt,
                                                QBoard.board.useYn,
                                                QBoard.board.scrtYn))
                                .from(QBoard.board)
                                .innerJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId))
                                .where(visibility)
                                // 게시판 목록의 기본 정렬과 같다(ADR-0040 결정 4·5) — 고정 중인 글이 먼저, 그다음 게시 기준일 순이다.
                                .orderBy(leading(BoardPredicate.pinFirstOrder(today), BoardPredicate.postingOrder(indexedOrdering())))
                                .offset(pageable.getOffset())
                                .limit(pageable.getPageSize())
                                .fetch();

                Long total = queryFactory
                                .select(QBoard.board.count())
                                .from(QBoard.board)
                                .innerJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId))
                                .where(visibility)
                                .fetchOne();

                return new PageImpl<>(results, pageable, total != null ? total : 0L);
        }

        /** 앞에 한 정렬 키를 더한 새 배열. 뒤의 키는 결정적 동률 처리다. */
        private static OrderSpecifier<?>[] leading(OrderSpecifier<?> first, OrderSpecifier<?>[] rest) {
                OrderSpecifier<?>[] combined = new OrderSpecifier<?>[rest.length + 1];
                combined[0] = first;
                System.arraycopy(rest, 0, combined, 1, rest.length);
                return combined;
        }

        @Override
        public Page<Board> search(BoardSearchCondition condition, @NonNull Pageable pageable) {  
                BooleanBuilder builder = BoardPredicate.searchBoard(condition);

                List<Board> content = queryFactory
                                .selectFrom(QBoard.board)
                                .where(builder)
                                .orderBy(QBoard.board.sortOrdr.desc(), QBoard.board.ansSn.asc()) 
                                .offset(pageable.getOffset())
                                .limit(pageable.getPageSize())
                                .fetch();

                Long totalResult = queryFactory
                                .select(QBoard.board.count())
                                .from(QBoard.board)
                                .where(builder)
                                .fetchOne();

                return new PageImpl<>(content, pageable,
                                totalResult != null ? totalResult : 0L);
        }

        @Override
        public List<BoardScrapCandidate> findScrapCandidates(
                        @NonNull Collection<PostRef> targets) {
                BooleanBuilder targetPairs = new BooleanBuilder();
                boolean hasPair = false;
                for (PostRef ref : targets) {
                        if (ref == null || !StringUtils.hasText(ref.bbsId())) {
                                continue;
                        }
                        targetPairs.or(QBoard.board.bbsId.eq(ref.bbsId())
                                        .and(QBoard.board.pstSn.eq(ref.pstSn())));
                        hasPair = true;
                }
                if (!hasPair) {
                        return List.of();
                }
                return queryFactory
                                .select(Projections.constructor(BoardScrapCandidate.class,
                                                QBoard.board.bbsId,
                                                QBoard.board.pstSn,
                                                QBoardMaster.boardMaster.cmntySn,
                                                QBoard.board.userId,
                                                QBoard.board.scrtYn,
                                                QBoard.board.pstBgngYmd,
                                                QBoard.board.pstEndYmd))
                                .from(QBoard.board)
                                .innerJoin(QBoardMaster.boardMaster)
                                .on(QBoard.board.bbsId.eq(QBoardMaster.boardMaster.bbsId))
                                .where(QBoard.board.useYn.eq("Y"),
                                                QBoardMaster.boardMaster.useYn.eq("Y"),
                                                targetPairs)
                                .fetch();
        }
}
