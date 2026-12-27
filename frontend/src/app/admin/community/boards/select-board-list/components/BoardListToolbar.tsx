import { ResultSort } from '@/app/components/patterns/result-sort';
import type { BoardOrderBy } from '@/services/business/user/board/BoardUserService';

interface BoardListToolbarProps {
  orderBy: string;
  onChange: (value: BoardOrderBy) => void;
  total?: number;
  hasError?: boolean;
  isCalendar?: boolean;
  hasSearch?: boolean;
}

export function BoardListToolbar({ orderBy, onChange, total, hasError, isCalendar, hasSearch }: BoardListToolbarProps) {
  // 아직 받지 못한 건수와 조회 실패는 0건으로 안내하지 않는다.
  const count = total !== undefined && (
    <span className="font-semibold tabular-nums text-foreground">{total.toLocaleString()}{isCalendar || hasSearch ? '건' : '개'}</span>
  );
  return (
    <div role="group" aria-label="결과 도구" className="flex flex-wrap items-center justify-between gap-2">
      <p aria-live="polite" className="text-xs text-muted-foreground">
        {hasError
          ? '게시글 수를 확인할 수 없습니다.'
          : total === undefined
            ? null
            : isCalendar
              ? <>이 달의 일정 {count}</>
              : hasSearch
                ? <>검색 결과 {count}</>
                : <>총 {count}<span className="max-sm:sr-only">의 게시글이 등록되어 있습니다.</span></>}
      </p>
      <ResultSort
        label="게시글 정렬"
        value={orderBy === 'views' || orderBy === 'comments' ? orderBy : 'date'}
        options={[
          { value: 'date', label: '최신순' },
          { value: 'views', label: '조회수순' },
          { value: 'comments', label: '댓글순' },
        ]}
        onChange={onChange}
      />
    </div>
  );
}
