'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { summarizeError } from '@/lib/safe-error-log';
import { eventService } from '@/services/foundation/operation/eventService';
import { operationKeys } from '@/queries/operation-keys';
import { EVENT_PAGE_SIZE, loadEventOptions, type EventOption, type EventOptionPage } from './event-options';

const FIRST_PAGE = { page: 1, search: '' };

export function useEventPicker(principal: string, enabled: boolean, seed?: EventOptionPage | null) {
  const [params, setParams] = useState(FIRST_PAGE);
  const [selection, select] = useState<EventOption>();
  const { page, search } = params;
  const result = useQuery({
    queryKey: [...operationKeys.externalHrEventOptions, principal, search, page],
    queryFn: () => loadEventOptions(page, search),
    placeholderData: (previous, query) =>
      query?.queryKey.at(-3) === principal && query.queryKey.at(-2) === search ? previous : undefined,
    enabled,
    staleTime: 5 * 60 * 1000,
    initialData: enabled && !search && page === 1 && seed ? seed : undefined,
    throwOnError: false,
  });
  const data = enabled && !result.isPlaceholderData ? result.data : undefined;
  const list = data?.list ?? [];
  const current = list.find(item => item.evntSn === selection?.evntSn);
  // 검색 결과나 일부 쪽에서 빠졌다는 것만으로 기존 선택을 삭제된 행사로 판단할 수 없다.
  const complete = data && !result.isError && !search && page === 1 && list.length === data.total;
  const verifySelection = Boolean(selection && !current && data && !complete && !result.isError);
  const selectedEvent = useQuery({
    queryKey: [...operationKeys.externalHrEventOptions, principal, 'selected', selection?.evntSn, 'detail'],
    enabled: verifySelection,
    queryFn: async () => {
      if (!selection) return null;
      const { evntSn, evntNm } = await eventService.getEvent(selection.evntSn);
      return { evntSn, evntNm };
    },
    retry: false,
    throwOnError: false,
  });
  const selected = current ?? (verifySelection ? selectedEvent.data : null) ?? selection;
  const missing = verifySelection && selectedEvent.isError && summarizeError(selectedEvent.error).status === 404;
  return {
    page, search, setParams, select, data, total: enabled ? result.data?.total : undefined, isError: result.isError, refetch: result.refetch,
    options: selected && !current ? [selected, ...list] : list,
    selected,
    removed: missing || Boolean(complete && selection && !current),
    reset: () => { select(undefined); setParams(FIRST_PAGE); },
  };
}

export function EventPickerSearch({ label, picker }: { label: string; picker: ReturnType<typeof useEventPicker> }) {
  const { page, search, data, setParams } = picker;
  const [draft, setDraft] = useState(search);
  const pages = Math.ceil((picker.total ?? 0) / EVENT_PAGE_SIZE);
  if (!draft && !search && page === 1 && pages <= 1) return null;
  const submit = () => setParams({ page: 1, search: draft.trim() });
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Input
        aria-label={label + ' 검색어'}
        placeholder="행사명 또는 내용"
        value={draft}
        className="w-40"
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (!event.nativeEvent.isComposing) submit();
          }
        }}
      />
      <Button type="button" size="sm" variant="outline" aria-label={label + ' 검색'} onClick={submit}>행사 검색</Button>
      {page > 1 || pages > 1 ? (
        <>
          <Button type="button" size="sm" variant="outline" aria-label={label + ' 이전 쪽'}
            disabled={page === 1} onClick={() => setParams({ page: page - 1, search })}>이전</Button>
          <span className="text-xs tabular-nums" role="status">{page} / {pages || '…'}</span>
          <Button type="button" size="sm" variant="outline" aria-label={label + ' 다음 쪽'}
            disabled={page >= pages} onClick={() => setParams({ page: page + 1, search })}>다음</Button>
        </>
      ) : null}
      {search && data?.total === 0 ? <span role="status">일치하는 행사가 없습니다.</span> : null}
    </div>
  );
}
