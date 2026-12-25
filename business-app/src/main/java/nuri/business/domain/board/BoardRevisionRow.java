package nuri.business.domain.board;

import java.time.LocalDateTime;

/** 수정 이력 목록의 한 줄. 본문은 읽지 않는다. 고친 사람의 이름은 계정이 없으면 null 이다. */
public record BoardRevisionRow(Long pstRvsnSn, String pstTtl, String editorName, LocalDateTime crtDt) {
}
