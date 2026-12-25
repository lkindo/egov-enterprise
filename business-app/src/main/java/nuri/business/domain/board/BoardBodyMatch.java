package nuri.business.domain.board;

/**
 * 본문으로 찾은 글 하나(ADR-0076).
 *
 * @param post 목록에 싣는 글 정보
 * @param text 태그를 걷은 본문 전체 — 발췌를 만드는 데만 쓰고 응답에 싣지 않는다
 */
public record BoardBodyMatch(BoardSearchResult post, String text) {
}
