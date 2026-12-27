'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { HomeText } from '@/app/components/layout/ShellText';

/** 메뉴 접근 거절과 세션 종료는 모두 홈으로 돌아온다. 인증 재확인이 끝나야 권한 안내를 구별할 수 있다. */
export function HomeAccessNotice() {
  const { checkAuth, user, loading, signingOut, mfaPending } = useAuth();
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    let active = true;
    void checkAuth().then(() => { if (active) setChecked(true); });
    return () => { active = false; };
  }, [checkAuth]);

  if (!checked || !user || loading || signingOut || mfaPending) return null;
  return (
    <div
      role="status"
      data-testid="dashboard-auth-error"
      className="mx-auto mb-4 max-w-[var(--page-max-w)] rounded-[var(--radius-control)] border border-border bg-muted/40 px-4 py-3 text-sm text-secondary-foreground"
    >
      <HomeText k="unauthorizedRedirect" />
    </div>
  );
}
