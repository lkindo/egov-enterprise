import Link from 'next/link';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';

const SCREENS = [
  { href: '/requests', label: '내 요청' },
  { href: '/requests/desk', label: '접수함' },
] as const;

/** 내 요청과 접수함을 오간다. 접수함에서 볼 창구가 없는 사람에게는 그리지 않는다. */
export function WorkRequestNav({ current }: { current: (typeof SCREENS)[number]['href'] }) {
  return (
    <nav aria-label="업무 요청 화면" className={SEGMENT_LIST_CLASS}>
      {SCREENS.map((screen) => (
        <Link key={screen.href} href={screen.href} aria-current={screen.href === current ? 'page' : undefined} className={segmentItemClass(screen.href === current)}>
          {screen.label}
        </Link>
      ))}
    </nav>
  );
}
