'use client';

import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';

/** 매뉴얼이 설명하는 화면 가운데 지금 사용자가 열 수 있는 곳만 보인다. */
export function ManualScreenLinks({ screens }: { screens: { route: string; label: string }[] }) {
  const { user } = useAuth();
  const openable = screens.filter((screen) => canOpenPage(user, screen.route));
  if (openable.length === 0) return null;
  return (
    <nav aria-label="관련 화면" className="mb-6" data-print-hide="">
      <ul className="flex flex-wrap gap-2">
        {openable.map((screen) => (
          <li key={screen.route}>
            <Link href={screen.route} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              {screen.label} 열기
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
