import { Button } from '@/components/ui/button';

/** 문서함이나 문서를 아직 읽는 중이거나 읽지 못한 화면. 볼 수 없는 것과 없는 것은 구분하지 않는다. */
export function DocumentUnavailable({ what, reason, loading, gone, retrying, onRetry, onLeave }: {
  /** 조사까지 붙인 대상(`문서함을`·`문서를`). */
  what: string; reason: string; loading: boolean; gone: boolean; retrying: boolean; onRetry: () => void; onLeave: () => void;
}) {
  if (loading) {
    return (
      <div className="space-y-4 p-6 md:p-10" role="status">
        <h1 className="sr-only">{`${what} 불러오는 중입니다`}</h1>
        <div className="h-8 w-64 animate-pulse rounded bg-muted" />
        <div className="h-48 animate-pulse rounded bg-muted" />
      </div>
    );
  }
  return (
    <div className="space-y-4 p-10 text-center">
      <h1 className="text-base font-semibold">{gone ? `${what} 볼 수 없습니다.` : `${what} 불러오지 못했습니다.`}</h1>
      <p className="text-sm text-muted-foreground">{gone ? reason : '잠시 뒤 다시 시도해 주세요.'}</p>
      <div className="flex justify-center gap-2">
        {!gone && <Button type="button" variant="outline" disabled={retrying} onClick={onRetry}>다시 불러오기</Button>}
        <Button type="button" variant="outline" onClick={onLeave}>목록으로</Button>
      </div>
    </div>
  );
}
