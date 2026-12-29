'use client';

import Link from 'next/link';
import { ErrorStateDisplay } from '@/app/components/ui/status-displays';
import type { HelpManualSummary } from '@/services/business/user/help/HelpUserService';

interface ManualLibraryProps {
  /** 검색어로 거른 목록. 아직 받지 못했으면 `undefined` 다. */
  manuals: HelpManualSummary[] | undefined;
  failed: boolean;
  onRetry: () => void;
}

/** 화면 사진이 든 사용 매뉴얼의 목록. 관리자 매뉴얼은 서버가 볼 수 있는 사람에게만 준다. */
export function ManualLibrary({ manuals, failed, onRetry }: ManualLibraryProps) {
  const groups = [
    { id: 'manual-library-user', label: '사용자 매뉴얼', manuals: manuals?.filter((manual) => !manual.adminOnly) ?? [] },
    { id: 'manual-library-admin', label: '관리자 매뉴얼', manuals: manuals?.filter((manual) => manual.adminOnly) ?? [] },
  ].filter((group) => group.manuals.length > 0);

  return (
    <section aria-labelledby="manual-library-title" className="space-y-4 rounded-lg border border-border bg-card p-5">
      <div className="space-y-1">
        <h2 id="manual-library-title" className="text-lg font-bold text-foreground">기능별 사용 매뉴얼</h2>
        <p className="text-sm text-muted-foreground">
          제목을 누르면 화면 사진이 든 매뉴얼이 열립니다. PDF는 매뉴얼 위쪽의 인쇄·PDF 저장으로 받습니다.
        </p>
      </div>
      {manuals ? groups.map((group) => (
        <div key={group.id} className="space-y-2">
          <h3 id={group.id} className="text-sm font-semibold text-foreground">{group.label}</h3>
          <ul aria-labelledby={group.id} className="grid gap-x-6 gap-y-1 md:grid-cols-2">
            {group.manuals.map((manual) => (
              <li key={manual.documentId}>
                {/* 수십 개가 한꺼번에 보이므로 미리 받지 않는다. */}
                <Link
                  href={`/help/manuals/${encodeURIComponent(manual.documentId)}`}
                  prefetch={false}
                  className="inline-block py-1 text-sm text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {manual.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )) : failed ? (
        <ErrorStateDisplay error="사용 매뉴얼 목록을 불러오지 못했습니다." onRetry={onRetry} />
      ) : (
        <p role="status" className="py-4 text-center text-sm text-muted-foreground">사용 매뉴얼 목록을 불러오는 중…</p>
      )}
    </section>
  );
}
