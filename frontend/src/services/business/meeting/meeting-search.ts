import type { SearchHits } from '@/extensions/slots';
import { toDisplayYmd } from '@/lib/format-date';
import { meetingService } from './meetingService';

const MAX_RESULTS = 10;

/** 통합 검색의 회의록 칸. 모든 회의록을 볼 권한이 있어도 내가 적었거나 참석한 것만 찾는다. */
export async function searchMeetings(keyword: string): Promise<SearchHits> {
  const { list, total } = await meetingService.search({ everyone: false, status: 'ALL', keyword, page: 1, size: MAX_RESULTS });
  return {
    hits: list.map((meeting) => ({
      key: String(meeting.mtgSn),
      title: meeting.mtgNm,
      href: `/meetings/${meeting.mtgSn}`,
      badge: { kind: '상태', label: meeting.mtgSttsCd === 'CFMTN' ? '확정' : '작성 중' },
      facts: [toDisplayYmd(meeting.mtgYmd), `쓴 사람 ${meeting.mine ? '나' : meeting.authorNm || '삭제된 사용자'}`],
    })),
    more: total > list.length,
  };
}
