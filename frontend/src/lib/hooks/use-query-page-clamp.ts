import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { clampPage, usePageClamp } from './use-page-clamp';

interface PageQuery {
  data?: { total?: number; list?: readonly unknown[] };
  isSuccess: boolean;
  isFetching: boolean;
  isPlaceholderData: boolean;
}

/** 현재 조건의 조회가 끝난 뒤에만 사라진 쪽을 보정한다. 보정 중에는 빈 목록 안내를 보류한다. */
export function useQueryPageClamp({
  query, page, size, keyForPage, onPageChange, enabled = true,
}: {
  query: PageQuery;
  page: number;
  size: number;
  keyForPage: (page: number) => QueryKey;
  onPageChange: (page: number) => void;
  enabled?: boolean;
}): boolean {
  const client = useQueryClient();
  const total = query.data?.total;
  const totalPages = total == null ? 0 : Math.ceil(total / size);
  const confirmed = enabled && query.isSuccess && !query.isPlaceholderData && total != null;
  usePageClamp({
    page,
    totalPages,
    ready: confirmed && !query.isFetching,
    onPageChange: (nextPage) => {
      // 항목이 다시 늘면 같은 쪽을 열 수 있어야 한다. 지금 빈 쪽을 즉시 재조회하지는 않는다.
      void client.invalidateQueries({ queryKey: keyForPage(page), exact: true, refetchType: 'none' });
      // 이전에 본 쪽은 캐시가 아직 신선해도 전체 건수와 행이 바뀌었을 수 있다.
      void client.invalidateQueries({ queryKey: keyForPage(nextPage), exact: true });
      onPageChange(nextPage);
    },
  });
  return (confirmed && clampPage(page, totalPages) !== null)
    || (enabled && query.isPlaceholderData && query.data?.list?.length === 0);
}
