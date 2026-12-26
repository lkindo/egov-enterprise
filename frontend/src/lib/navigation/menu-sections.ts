import type { MenuInfo } from '@/types/foundation/menu';

const work = [
  ['navTasksSchedule', ['업무 관리', '업무 요청', '일정', '회의실·차량 예약']],
  ['navApprovalsReports', ['내 결재함', '업무 보고', '메모보고 관리', '보고함']],
  ['navAlertsSearch', ['알림 센터', '내 스크랩', '통합 검색']],
] as const;

const logs = [
  ['status', ['로그 통합 대시보드', '시스템 상태 모니터링']],
  ['audit', ['보안 감사 로그', '로그인 로그', '개인정보 조회 로그', '시스템 감사 로그']],
  ['records', ['사용자 로그', '웹 로그', '시스템 로그']],
] as const;

// 정렬은 서버가 맡는다. 권한으로 빠진 자리는 허용하되 이름이나 순서가 달라진 목록에는 표시를 얹지 않는다.
function sectionKeys<K extends string>(sections: readonly (readonly [K, readonly string[]])[]) {
  const entries = sections.flatMap(([key, names]) => names.map(name => ({ key, name })));
  return (items: readonly MenuInfo[]): K[] => {
    const keys: K[] = [];
    let previous = 0;
    for (const item of items) {
      const entry = entries[item.menuOrdr - 1];
      if (!entry || entry.name !== item.menuNm || item.menuOrdr <= previous || item.children?.length) return [];
      keys.push(entry.key);
      previous = item.menuOrdr;
    }
    return keys;
  };
}

const workKeys = sectionKeys(work);
const logKeys = sectionKeys(logs);

export function workSections(parent: MenuInfo | undefined, items: readonly MenuInfo[]) {
  return parent?.menuNm === '나의 업무' ? workKeys(items) : [];
}

export function logSections(parent: MenuInfo) {
  return parent.menuNm === '로그·모니터링' ? logKeys(parent.children ?? []) : [];
}
