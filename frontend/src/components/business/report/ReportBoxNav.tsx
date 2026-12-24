import Link from 'next/link';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';

const BOXES = [
  { href: '/reports', label: '받은 보고' },
  { href: '/reports/sent', label: '보낸 보고' },
] as const;

/** 받은 보고와 보낸 보고를 오간다. 알림이 바로 여는 화면이라 주소를 나눈다. */
export function ReportBoxNav({ current }: { current: (typeof BOXES)[number]['href'] }) {
  return (
    <nav aria-label="보고함" className={SEGMENT_LIST_CLASS}>
      {BOXES.map((box) => (
        <Link key={box.href} href={box.href} aria-current={box.href === current ? 'page' : undefined} className={segmentItemClass(box.href === current)}>
          {box.label}
        </Link>
      ))}
    </nav>
  );
}
