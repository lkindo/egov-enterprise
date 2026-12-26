// 별칭은 검색할 때만 쓴다. 목적지와 권한은 빠른 이동에 이미 전달된 항목에서만 가져온다.
const aliases = new Map<string, string[]>([
  ['업무 관리', ['내 할 일', '할 일', '부서 업무']],
  ['일정', ['달력', '캘린더']],
  ['업무 보고', ['보고서', '보고 작성', '미발송 보고', '개인 기록']],
  ['내 결재함', ['전자결재', '결재 대기', '결재함']],
  ['내 스크랩', ['저장한 글']],
  ['알림 센터', ['알림함']],
  ['통합 검색', ['찾기']],
  ['회의실·차량 예약', ['회의실 예약', '차량 예약']],
  ['보고함', ['받은 보고', '보낸 보고', '보고 수신']],
  ['업무 요청', ['지원 요청', '처리 요청']],
  ['문자메시지', ['문자 발송', 'SMS']],
  ['메일발송', ['이메일 보내기', '메일 보내기']],
  ['메일 발송 이력', ['발송 내역']],
  ['쪽지함', ['쪽지 보내기']],
  ['주소록', ['연락처']],
  ['자주 묻는 질문', ['FAQ']],
  ['질의응답', ['Q&A']],
  ['계정 및 사용자 관리', ['직원', '계정 관리']],
  ['부서 및 조직 관리', ['조직도']],
  ['권한 그룹 관리', ['권한 배정']],
  ['그룹별 메뉴 현황', ['메뉴 권한 현황']],
  ['로그인정책관리', ['로그인 정책']],
  ['행사 외부인사 관리', ['외부 인사']],
  ['행사 정보 관리', ['행사 운영']],
  ['예약 자원 관리', ['회의실 관리', '차량 관리']],
  ['요청 창구 관리', ['요청 접수처']],
  ['통합 코드 관리 허브', ['공통 코드', '행정 코드', '기관 코드']],
  ['로그인 로그', ['접속 이력']],
  ['로그 통합 대시보드', ['로그 현황']],
  ['개인정보 조회 로그', ['개인정보 열람 기록']],
]);

const normalize = (value: string) => value.toLowerCase().replace(/[\s·]+/g, '');

interface SearchItem {
  name: string;
  displayName?: string;
  section?: string;
}

export function searchCommands<T extends SearchItem>(
  items: readonly T[], search: string, categoryLabel: (item: T) => string,
): T[] {
  const query = normalize(search);
  if (!query) return [];

  function rank(item: T): number {
    const label = normalize(item.displayName ?? item.name);
    if (label === query) return 0;
    const terms = item.displayName ? aliases.get(item.displayName)?.map(normalize) : undefined;
    if (terms?.includes(query)) return 1;
    if (label.includes(query)) return 2;
    if (terms?.some(term => term.includes(query))) return 3;
    if (item.section && normalize(item.section) === query) return 4;
    if (normalize(item.name).includes(query) || normalize(categoryLabel(item)).includes(query)) return 5;
    return Infinity;
  }

  return items.map(item => ({ item, rank: rank(item) }))
    .filter(entry => Number.isFinite(entry.rank))
    .sort((a, b) => a.rank - b.rank)
    .map(entry => entry.item);
}
