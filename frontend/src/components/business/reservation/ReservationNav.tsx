import Link from 'next/link';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';

const SCREENS = [
  { href: '/reservations', label: '시간표' },
  { href: '/reservations/mine', label: '내 예약' },
] as const;

/** 시간표와 내 예약을 오간다. 화면마다 주소가 있어 알림에서 내 예약을 바로 연다. */
export function ReservationNav({ current }: { current: (typeof SCREENS)[number]['href'] }) {
  return (
    <nav aria-label="예약 화면" className={SEGMENT_LIST_CLASS}>
      {SCREENS.map((screen) => (
        <Link
          key={screen.href}
          href={screen.href}
          aria-current={screen.href === current ? 'page' : undefined}
          className={segmentItemClass(screen.href === current)}
        >
          {screen.label}
        </Link>
      ))}
    </nav>
  );
}
