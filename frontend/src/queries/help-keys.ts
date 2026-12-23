/**
 * 도움말(`/help`) 목록의 조회 키 — 사용자 도움말 화면(`HelpClient`)이 조회·무효화하고,
 * 관리자 도움말(`HpcmClient`)·온라인 매뉴얼(`ManualAdminClient`)이 저장·삭제 뒤 목록 캐시를 무효화한다.
 *
 * 기능을 뺀 생성물에서 연쇄 제거에 걸리지 않게 어떤 모듈도 import 하지 않는다.
 */
export const helpKeys = {
  listRoot: ['help', 'list'] as const,
};
