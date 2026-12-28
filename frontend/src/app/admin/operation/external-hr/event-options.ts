import { eventService, type EventInfo } from '@/services/foundation/operation/eventService';

export type EventOption = Pick<EventInfo, 'evntSn' | 'evntNm'>;
export type EventOptionPage = { list: EventOption[]; total: number };
export const EVENT_PAGE_SIZE = 100;

export async function loadEventOptions(page: number, searchWrd = ''): Promise<EventOptionPage> {
  const { list, total } = await eventService.getEvents({
    page, size: EVENT_PAGE_SIZE, ...(searchWrd ? { searchWrd } : {}),
  });
  return { list: list.map(({ evntSn, evntNm }) => ({ evntSn, evntNm })), total };
}
