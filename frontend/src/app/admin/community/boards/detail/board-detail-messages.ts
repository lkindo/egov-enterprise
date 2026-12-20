/**
 * 게시글을 읽지 못했을 때의 안내. 서버가 첫 화면을 그릴 때(BoardDetailServer)와 계정이 바뀐 뒤 화면이 다시 읽을 때(BoardDetailClient)가
 * 같은 문장을 쓴다 — 서버 파일은 브라우저 묶음에 실을 수 없어 문장만 여기에 둔다.
 */
export const BOARD_DETAIL_ERROR = '게시글을 불러오지 못했습니다.';

/** 403 은 장애가 아니라 권한이다. 다시 시도해도 결과가 같으므로 회원 전용 게시판·비밀글처럼 서버가 막은 경우를 따로 말한다. */
export const BOARD_DETAIL_FORBIDDEN = '이 게시글을 볼 권한이 없습니다. 회원 전용 게시판이거나 작성자와 관리자만 볼 수 있는 글입니다.';
