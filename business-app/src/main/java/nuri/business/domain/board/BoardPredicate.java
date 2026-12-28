package nuri.business.domain.board;

import com.querydsl.core.BooleanBuilder;
import com.querydsl.core.types.OrderSpecifier;
import com.querydsl.core.types.dsl.BooleanExpression;
import com.querydsl.core.types.dsl.CaseBuilder;
import com.querydsl.core.types.dsl.DateTimeExpression;
import com.querydsl.core.types.dsl.Expressions;
import com.querydsl.core.types.dsl.StringExpression;
import java.time.LocalDateTime;
import java.time.LocalTime;
import nuri.business.service.board.dto.PostingStatus;
import org.springframework.util.StringUtils;

import static nuri.business.domain.board.QBoard.board;

public class BoardPredicate {

    /** 본문 조건이 없거나 태그를 걷은 본문 열이 없는 벤더의 조건. */
    public static BooleanBuilder searchBoard(BoardSearchCondition condition) {
        return searchBoard(condition, false);
    }

    /** @param searchText 태그를 걷은 본문 열({@link #searchTextContains})로 본문을 찾을 수 있는 벤더인가 */
    public static BooleanBuilder searchBoard(BoardSearchCondition condition, boolean searchText) {
        BooleanBuilder builder = new BooleanBuilder();

        // 검색어는 사용자 입력이라 로그에 평문으로 남기지 않는다.

        if (StringUtils.hasText(condition.getBbsId())) {
            builder.and(bbsIdEq(condition.getBbsId()));
        }

        if (StringUtils.hasText(condition.getUseYn())) {
            builder.and(board.useYn.eq(condition.getUseYn()));
        }

        if (!condition.isSecretPostAdminOverride()) {
            builder.and(orViewerOwned(notSecret(), condition.getViewerEsntlId()));
        }

        // 게시 기간 밖의 글(시작일 전·종료일 뒤)은 일반 사용자의 목록·검색·통계·업무 홈 카드에서 뺀다(ADR-0040 결정 3).
        //   작성자는 자기 글을 계속 보고(화면이 서버 게시 상태로 '예약'·'게시 종료' 를 표시), 전체 열람 권한자는 기준일이 비어
        //   이 조건을 받지 않는다. 날짜는 yyyyMMdd 문자열이라 사전순 비교가 날짜 비교와 같다. 비어 있으면 시작일은 곧바로 게시,
        //   종료일은 기한 없음이다.
        if (StringUtils.hasText(condition.getPostingOpenOn())) {
            builder.and(orViewerOwned(postingWithin(condition.getPostingOpenOn()), condition.getViewerEsntlId()));
        }

        // 게시 상태 조건(ADR-0040 결정 3) — 가시성과 독립이라 서버 기준일(baseYmd)로 건다. 조회 대행 권한자도 이 조건으로
        //   좁힌다(그때 postingOpenOn 은 비어 있다). 일반 사용자에게는 위 가시성 안에서만 좁혀진다.
        if (condition.getPostingStatus() != null && StringUtils.hasText(condition.getBaseYmd())) {
            builder.and(postingStatusIs(condition.getPostingStatus(), condition.getBaseYmd()));
        }

        // [ADR-0040 결정 5] 상단 고정 조건 — 게시 상태 조건처럼 서버 기준일로 판정하고 가시성과 독립이다. true 면 기준일에 고정
        //   중인 글, false 면 그 밖의 글(고정 표시가 있어도 종료일이 지났으면 고정 아님)이다.
        if (condition.getPinned() != null && StringUtils.hasText(condition.getBaseYmd())) {
            BooleanExpression pinned = pinActiveOn(condition.getBaseYmd());
            builder.and(condition.getPinned() ? pinned : pinned.not());
        }

        if (StringUtils.hasText(condition.getSearchWrd())) {
            String searchWrd = condition.getSearchWrd();
            BooleanExpression keywordPredicate = switch (condition.getSearchCnd()) {
                case "0" -> pstTtlContains(searchWrd);
                case "1" -> searchText ? searchTextContains(searchWrd) : pstCnContains(searchWrd);
                case "2" -> userNmContains(searchWrd);
                case null, default -> null;
            };
            if (keywordPredicate != null) {
                builder.and(keywordPredicate);
            }
        }

        // 캘린더는 행사일(없으면 작성일)로 칸을 배치하므로 기간도 같은 날짜로 거른다.
        DateTimeExpression<LocalDateTime> periodDate = condition.isEventDateBasis()
                ? board.evntDt.coalesce(board.crtDt)
                : board.crtDt;

        if (condition.getStartDate() != null) {
            builder.and(periodDate.goe(condition.getStartDate()));
        }

        LocalDateTime end = condition.getEndDate();
        if (end != null) {
            // JDBC가 하루의 마지막 나노초를 다음 자정으로 반올림할 수 있다. 시각이 지정된 상한은 그대로 포함한다.
            builder.and(end.toLocalTime().equals(LocalTime.MAX)
                    ? periodDate.lt(end.toLocalDate().plusDays(1).atStartOfDay())
                    : periodDate.loe(end));
        }

        if (StringUtils.hasText(condition.getQnaSttsCd())) {
            builder.and(board.qnaSttsCd.eq(condition.getQnaSttsCd()));
        }

        if (StringUtils.hasText(condition.getQnaCatCd())) {
            builder.and(board.qnaCatCd.eq(condition.getQnaCatCd()));
        }

        return builder;
    }

    private static BooleanBuilder orViewerOwned(BooleanExpression base, String viewerEsntlId) {
        BooleanBuilder predicate = new BooleanBuilder(base);
        if (StringUtils.hasText(viewerEsntlId)) {
            predicate.or(board.userId.eq(viewerEsntlId));
        }
        return predicate;
    }

    /**
     * 게시 종료일이 비었거나 기준일(yyyyMMdd) 이후인 글 — 게시 기간의 종료 쪽 구성요소다. 목록·공개 FAQ 는
     * {@link #postingWithin} 으로 시작 쪽과 함께 쓴다(ADR-0040 A0·결정 3).
     */
    public static BooleanExpression postingOpenOn(String ymd) {
        return board.pstEndYmd.isNull()
                .or(board.pstEndYmd.isEmpty())
                .or(board.pstEndYmd.goe(ymd));
    }

    /**
     * 게시 시작일이 비었거나 기준일(yyyyMMdd) 이전·당일인 글 — 게시 기간의 시작 쪽 구성요소다(ADR-0040 결정 3).
     * 시작일이 기준일보다 뒤인 글은 예약 글이다.
     */
    public static BooleanExpression postingStartedOn(String ymd) {
        return board.pstBgngYmd.isNull()
                .or(board.pstBgngYmd.isEmpty())
                .or(board.pstBgngYmd.loe(ymd));
    }

    /**
     * 기준일에 게시 기간 안인 글(시작했고 끝나지 않았다). 목록·검색·통계·업무 홈 카드와 공개 FAQ 목록·상세가 같은 술어를 쓴다
     * (ADR-0040 결정 3). 단건 판정({@code BoardPolicySupport.postingStatusOf})과 첨부 판정이 같은 비교를 한다.
     */
    public static BooleanExpression postingWithin(String ymd) {
        return postingOpenOn(ymd).and(postingStartedOn(ymd));
    }

    /**
     * 기준일의 게시 상태가 {@code status} 인 글(ADR-0040 결정 3). 우선순위는 단건 판정과 같다: 종료일이 지났으면 ENDED,
     * 아니고 시작일 전이면 SCHEDULED, 그 밖은 POSTING 이다.
     */
    public static BooleanExpression postingStatusIs(PostingStatus status, String ymd) {
        // 아래 not() 때문에 구성요소에 빈 문자열 비교를 쓰지 않는다. Oracle 의 x = '' 는 UNKNOWN 이고 NOT 을 씌워도 UNKNOWN 이라 행이 빠진다.
        BooleanExpression ended = postingOpenOn(ymd).not();
        BooleanExpression scheduled = postingStartedOn(ymd).not();
        return switch (status) {
            case ENDED -> ended;
            case SCHEDULED -> postingOpenOn(ymd).and(scheduled);
            case POSTING -> postingWithin(ymd);
        };
    }

    /**
     * 게시 기준일(yyyyMMdd) — 작성일자와 게시 시작일 중 늦은 값이다(ADR-0040 결정 4). 작성일시({@code crt_dt}, KST 저장)를 날짜
     * 문자열로 바꿔 시작일과 사전순으로 비교한다. 시작일이 비었으면 작성일자다. 작성일시가 없는 행은 null 이 되어 정렬에서 뒤로 간다.
     * 이식 가능한 식이라 인덱스로 받지 못한다 — PostgreSQL 은 같은 값을 돌려주는 {@link #postingBaseKey()} 를 쓴다.
     */
    public static StringExpression postingBaseYmd() {
        StringExpression created = Expressions.stringTemplate("format({0} as 'yyyyMMdd')", board.crtDt);
        return new CaseBuilder()
                .when(board.pstBgngYmd.isNotNull().and(board.pstBgngYmd.gt(created)))
                .then(board.pstBgngYmd)
                .otherwise(created);
    }

    /**
     * {@link #postingBaseYmd()} 와 같은 순서를 주는 DB 함수 {@code fn_bbs_pst_base_ymd}(V2_167) — 작성일시가 없으면 null 대신 빈
     * 문자열이라 내림차순 맨 뒤(같은 자리)다. 같은 식에 걸린 인덱스({@code ix_tb_bbs_item_posting_order})를 쓰려면 질의가 이 함수를 그대로
     * 불러야 한다. PostgreSQL 전용이라 {@code VendorSqlDialect#supportsReviewedOrderingIndexes()} 가 참일 때만 쓴다.
     */
    public static StringExpression postingBaseKey() {
        return Expressions.stringTemplate("function('fn_bbs_pst_base_ymd', {0}, {1})",
                board.crtDt, board.pstBgngYmd);
    }

    /**
     * 게시판 목록의 일반 정렬(ADR-0040 결정 4): 게시 기준일 내림차순(값이 없으면 뒤), 동률이면 작성일시, 작성 순번 내림차순, 답글 순번
     * 오름차순, 글 번호 오름차순이다. 작성·답글 순번은 비어 있을 수 있어 마지막의 글 번호(기본 키)가 쪽 경계의 순서를 정한다. 공개 FAQ 와
     * 정렬값 없는 경로가 같은 순서를 쓴다. {@code indexed} 면 인덱스 {@code ix_tb_bbs_item_posting_order} 와 같은 식·방향으로 정렬한다.
     */
    public static OrderSpecifier<?>[] postingOrder(boolean indexed) {
        return new OrderSpecifier<?>[] {
                indexed ? postingBaseKey().desc() : postingBaseYmd().desc().nullsLast(),
                board.crtDt.desc(),
                board.sortOrdr.desc(),
                board.ansSn.asc(),
                board.pstSn.asc()
        };
    }

    /**
     * 기준일(yyyyMMdd)에 상단 고정 중인 글 — 고정 표시가 Y 이고 고정 종료일이 기준일과 같거나 뒤다(ADR-0040 결정 5). 종료일 당일까지
     * 고정이다. 상한 집계({@code BoardRepository#countActivePins})와 단건 판정({@code BoardPolicySupport.pinActive})이 같은 비교를
     * 한다.
     */
    public static BooleanExpression pinActiveOn(String ymd) {
        return board.upendFixYn.eq("Y").and(board.upendFixEndYmd.goe(ymd));
    }

    /**
     * {@link #pinActiveOn} 의 여집합 — 값이 비어 있어도 참이어야 해서 {@code pinActiveOn(ymd).not()} 을 쓰지 않는다(비교가 UNKNOWN 이면
     * NOT 도 UNKNOWN 이라 행이 빠진다). 고정 순위 정렬의 '그 밖(1)' 과 같은 행이다.
     */
    public static BooleanExpression notPinnedOn(String ymd) {
        return board.upendFixYn.isNull()
                .or(board.upendFixYn.ne("Y"))
                .or(board.upendFixEndYmd.isNull())
                .or(board.upendFixEndYmd.lt(ymd));
    }

    /**
     * 고정 순위 — 기준일에 고정 중인 글이 먼저(0), 나머지가 뒤(1)다. 게시판 단위 목록(게시판 목록의 기본·최신순, 업무 홈 카드,
     * 공개 FAQ)만 일반 정렬 앞에 둔다(ADR-0040 결정 5, D-15). 통합 검색과 조회순·댓글순은 쓰지 않는다.
     */
    public static OrderSpecifier<Integer> pinFirstOrder(String ymd) {
        return new CaseBuilder().when(pinActiveOn(ymd)).then(0).otherwise(1).asc();
    }

    /** 비밀글이 아닌 글. 값이 비어 있으면 비밀글이 아니다(목록 판정과 같다). */
    public static BooleanExpression notSecret() {
        return board.scrtYn.eq("N").or(board.scrtYn.isNull());
    }

    public static BooleanExpression bbsIdEq(String bbsId) {
        return board.bbsId.eq(bbsId);
    }

    /**
     * 제목에 검색어가 있는 글. 대소문자를 가리지 않는다. {@code lower(열) like} 로 쓰면 PostgreSQL 이 제목에 건 글자 묶음 인덱스를 쓰지
     * 못하므로 {@code ilike} 를 부른다.
     */
    public static BooleanExpression pstTtlContains(String pstTtl) {
        if (tooShortForTrigrams(pstTtl)) {
            return Expressions.booleanTemplate("locate(lower({0}), lower({1})) > 0", pstTtl, board.pstTtl);
        }
        return Expressions.booleanTemplate("{0} ilike {1} escape '!'", board.pstTtl, containsPattern(pstTtl));
    }

    /** 저장된 본문(편집기 HTML) 원문에 검색어가 있는 글 — 태그를 걷은 열이 없는 벤더만 쓴다. 태그 이름에도 걸린다. */
    public static BooleanExpression pstCnContains(String pstCn) {
        return board.pstCn.contains(pstCn);
    }

    /**
     * 본문에서 서식 태그를 걷고 소문자로 바꾼 글자({@code pst_srch_cn}, V2_182 의 생성 열)에 검색어가 있는 글. 대소문자를 가리지 않는다.
     * 열이 이미 소문자라 {@code like} 로 견준다 — 긴 본문에 {@code ilike} 를 쓰면 글마다 본문 전체를 소문자로 바꾸느라 수십 배 느리다.
     *
     * <p>이 열은 엔티티에 매핑하지 않는다 — 매핑하면 저장할 때 값을 쓰려 하고 이 열이 없는 벤더에서는 기동 검증이 실패한다.
     * {@code VendorSqlDialect#supportsReviewedGeneratedColumns()} 가 참일 때만 쓴다.
     */
    public static BooleanExpression searchTextContains(String keyword) {
        if (tooShortForTrigrams(keyword)) {
            return Expressions.booleanTemplate("locate(lower({1}), column({0}.pst_srch_cn as String)) > 0", board, keyword);
        }
        return Expressions.booleanTemplate("column({0}.pst_srch_cn as String) like lower({1}) escape '!'", board, containsPattern(keyword));
    }

    /** 본문에서 서식 태그만 걷은 글자. 글마다 DB 가 계산하므로 고른 글에만 쓴다. {@link #searchTextContains} 와 같은 벤더에서만 쓴다. */
    public static StringExpression displayText() {
        return Expressions.stringTemplate("cast(function('fn_bbs_pst_srch_cn', {0}) as String)", board.pstCn);
    }

    /**
     * 글자 묶음(세 글자) 인덱스가 도울 수 없는 검색어인가. {@code like} 로 쓰면 PostgreSQL 이 그 인덱스를 처음부터 끝까지 읽고 글도 모두
     * 다시 견주어 두 배 느리다. {@code locate} 는 인덱스를 타지 않아 최신순으로 읽다가 필요한 만큼에서 멈춘다.
     */
    private static boolean tooShortForTrigrams(String keyword) {
        return keyword.length() < 3;
    }

    /** 부분 일치 검색식. 검색어의 {@code %}·{@code _} 는 글자 그대로 찾는다({@code escape '!'}). */
    private static String containsPattern(String keyword) {
        return "%" + keyword.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }

    public static BooleanExpression userNmContains(String userNm) {
        return board.userNm.contains(userNm);
    }
}
