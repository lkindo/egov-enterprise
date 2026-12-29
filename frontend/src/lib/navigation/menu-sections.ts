import type { MenuInfo } from '@/types/foundation/menu';
import vocabulary from './menu-vocabulary.ko.json';

// DB의 기본 메뉴명은 화면 언어가 바뀌어도 같다. 소제목은 화면 카탈로그의 키만 돌려준다.
const { work, logs } = vocabulary;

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

const workKeys = sectionKeys([
  ['navTasksSchedule', work.tasksSchedule],
  ['navApprovalsReports', work.approvalsReports],
  ['navAlertsSearch', work.alertsSearch],
  ['navMeetingsDocuments', work.meetingsDocuments],
]);
const logKeys = sectionKeys([
  ['status', logs.status],
  ['audit', logs.audit],
  ['records', logs.records],
]);

export function workSections(parent: MenuInfo | undefined, items: readonly MenuInfo[]) {
  return parent?.menuNm === work.parent ? workKeys(items) : [];
}

export function logSections(parent: MenuInfo) {
  return parent.menuNm === logs.parent ? logKeys(parent.children ?? []) : [];
}
