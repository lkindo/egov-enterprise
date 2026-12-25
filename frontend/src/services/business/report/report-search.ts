import type { SearchHits } from '@/extensions/slots';
import { toDisplayYmd } from '@/lib/format-date';
import { reportKey, reportKindLabel } from './report-reference';
import { reportBoxService, type ReportBoxItem } from './reportBoxService';

const MAX_RESULTS = 10;

/**
 * 통합 검색의 보고 칸. 받은 보고와 보낸 보고를 함께 찾아 보고함과 같이 나중에 등록한 것부터 보인다. 보고함마다 그 순서로 앞에서 열 건을
 * 받으므로, 다른 순서로 세우면 빠진 보고가 생긴다. 나를 받는 사람에 넣어 보낸 보고는 두 보고함에 모두
 * 있다. 그때는 받은 보고로 한 번만 보인다.
 */
export async function searchReports(keyword: string): Promise<SearchHits> {
  const [received, sent] = await Promise.all((['RECEIVED', 'SENT'] as const).map((box) =>
    reportBoxService.getReports({ box, unread: false, searchKeyword: keyword, page: 1, size: MAX_RESULTS })));
  const found = new Map<string, { item: ReportBoxItem; route: string; person: string }>();
  for (const item of sent!.list) found.set(reportKey(item), { item, route: '/reports/sent', person: '받는 사람' });
  for (const item of received!.list) found.set(reportKey(item), { item, route: '/reports', person: '보낸 사람' });
  const reports = [...found].sort(([, left], [, right]) => (right.item.registeredAt ?? '').localeCompare(left.item.registeredAt ?? ''));
  return {
    hits: reports.slice(0, MAX_RESULTS).map(([key, { item, route, person }]) => ({
      key,
      title: item.title?.trim() || '(제목 없음)',
      href: `${route}?report=${key}`,
      badge: { kind: '종류', label: reportKindLabel(item.kind) },
      facts: [`${person} ${item.personNm || '알 수 없는 사용자'}`, toDisplayYmd(item.reportYmd)],
    })),
    more: reports.length > MAX_RESULTS || received!.total > received!.list.length || sent!.total > sent!.list.length,
  };
}
