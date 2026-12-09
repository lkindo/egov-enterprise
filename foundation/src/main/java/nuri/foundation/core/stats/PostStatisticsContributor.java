package nuri.foundation.core.stats;

import java.util.List;

/**
 * 통계 화면에 게시글 집계를 알려 주는 포트.
 *
 * <p><b>왜 포트인가</b> — 통계는 여러 도메인의 숫자를 모으는 소비자이므로, 각 숫자를 세는 규칙은 그 숫자를 소유한
 * 도메인에 둔다. stats 가 {@code BoardRepository} 를 직접 주입하면 stats→board 교차 도메인 결합이 생긴다(GAP-ARCH-001).
 *
 * <p><b>{@code List<Object[]>} 인 것은 의도다</b> — {@code ReportStatsService} 가 다른 날짜별 집계(사용자 로그·로그인
 * 로그)와 같은 형태로 받아 매핑하는 JPA projection 이다.
 *
 * <p><b>구현이 없을 때의 의미</b> — 게시판 도메인이 없으면 게시글도 없으므로 총계 0·빈 목록이 사실이다.
 *
 * <p><b>무엇을 세는가</b> — 등록(작성일 기준) 건수다(ADR-0040 결정 3). 게시 기간·비밀글·게시판 사용 여부로 거르지
 * 않는다 — 예약·비밀·게시 종료 글과 사용 안 함 게시판의 글도 센다. 화면은 이 의미를 이름으로 밝힌다(일자별 등록 건수, 오늘 등록된
 * 글, 전체 등록 건수). 게시 시작일 기준 계열은 두지 않는다.
 */
public interface PostStatisticsContributor {

    /** 논리 삭제된 글을 뺀 전체 게시글 수 — 날짜별 집계와 같은 논리 삭제 조건을 기간 없이 센다. */
    long countPosts();

    /**
     * 반개방 구간 [from, to) 내 날짜별 게시글 수.
     *
     * @param from 포함하는 시작 시각 문자열({@code yyyy-MM-dd HH:mm:ss})
     * @param to   제외하는 종료 시각 문자열({@code yyyy-MM-dd HH:mm:ss})
     * @return {@code [날짜, 건수]} 행 목록. 논리 삭제된 글은 제외한다
     */
    List<Object[]> countPostsByDate(String from, String to);

    /**
     * 반개방 구간 [from, to) 안의 게시글 수. 논리 삭제된 글은 제외한다.
     *
     * <p>날짜별로 묶을 필요가 없는 소비자(실시간 대시보드의 오늘 건수)가 쓴다. {@link #countPostsByDate} 로 센 뒤
     * 합치면 같은 숫자를 얻으려고 {@code TO_CHAR ... GROUP BY} 를 돌리게 된다.
     *
     * @param from 포함하는 시작 시각 문자열({@code yyyy-MM-dd HH:mm:ss})
     * @param to   제외하는 종료 시각 문자열({@code yyyy-MM-dd HH:mm:ss})
     */
    long countPostsBetween(String from, String to);
}
