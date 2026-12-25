package nuri.business.service.board.dto;

import org.jspecify.annotations.Nullable;

/**
 * 통합 검색 결과 하나(ADR-0076).
 *
 * @param post    찾은 글
 * @param excerpt 본문에서 검색어가 나온 자리의 앞뒤 글자. 제목으로 찾은 글은 null 이다
 */
public record BoardSearchHit(BoardDto post, @Nullable String excerpt) {
}
