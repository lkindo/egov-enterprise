'use client';

import { useTranslations } from 'use-intl';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { toDisplayYmd } from '@/lib/format-date';
import { isQnaSolved } from '@/lib/board/qna-status';
import type { BoardPostingStatus } from '@/types/business/board';

/*
  [2026-10-23 ADR-0040 결정 3] 게시 상태 표지를 서버 판정(BoardDto.postingStatus)으로 바꿨다. 종전 PostingEndedBadge 는 브라우저
  시간대의 오늘로 종료일을 다시 비교해, 자정 근처와 시간대가 다른 환경에서 서버 판정과 갈렸다. 이 파일은 오늘을 구하지
  않는다 — 상태가 없으면(통합 검색·공개 FAQ 응답처럼 서버가 싣지 않는 경로) 아무것도 그리지 않는다. [결정 5] 상단 고정 표지도 같은
  원칙으로 서버 판정(BoardDto.pinned)만 그린다.
*/

// [2026-11-26 PR-3b 6번] 모양은 Badge 의 작은(sm) 연한 변형에서 온다 — 여기는 제목 옆 배치만 더한다.
const BADGE_CLASS = 'ml-1.5 align-middle font-semibold';

/**
 * 이용 화면의 게시 상태 표지(목록 제목 옆·상세 제목 아래). 예약·게시 종료 글은 서버가 작성자와 조회 대행 권한자(BOARD_READ_ALL)에게만
 * 내려준다. 그래서 이 표지를 보는 사람에게 다른 사용자에게는 보이지 않는다는 사실을 함께 알린다. 게시 중이면 그리지 않는다.
 *
 * @param startYmd 예약 글의 게시 시작일(yyyyMMdd). 언제 공개되는지를 함께 말한다 — 날짜를 비교하지는 않는다.
 */
export function PostingStatusBadge({ status, startYmd }: {
  status?: BoardPostingStatus | null;
  startYmd?: string | null;
}) {
  const t = useTranslations('home');
  if (status === 'SCHEDULED') {
    const start = toDisplayYmd(startYmd, '');
    return (
      <Badge
        variant="info-soft"
        size="sm"
        className={BADGE_CLASS}
        title={start ? t('postingScheduledTitle', { date: start }) : t('postingScheduledNote')}
      >
        {t('postingStatusScheduled')}
        {start ? <span className="sr-only">{t('postingStartDateSr', { date: start })}</span> : null}
        {/* [2026-10-26 ADR-0043 1차 UX-14] 설명을 마우스 올림(title)에만 두지 않는다 — 화면 낭독기에도 전한다. */}
        <span className="sr-only">{t('postingNotVisibleYetSr')}</span>
      </Badge>
    );
  }
  if (status === 'ENDED') {
    return (
      <Badge variant="muted" size="sm" className={BADGE_CLASS} title={t('postingEndedNote')}>
        {t('postingStatusEnded')}
        <span className="sr-only">{t('postingNotVisibleSr')}</span>
      </Badge>
    );
  }
  return null;
}

/**
 * 이용 화면의 상단 고정 표지(ADR-0040 결정 5, §5.7 — 공지·필독과 구분해 '상단 고정' 이라 부른다). 기본 정렬에서 이 글이 위에 오는
 * 이유를 말한다. 서버가 지금 고정 중이라고 판정한 글(pinned)에만 붙이고, 고정 종료일을 오늘과 비교하지 않는다 — 날짜는
 * 언제까지인지 알리는 데만 쓴다.
 *
 * @param endYmd 고정 종료일(yyyyMMdd). 서버는 지금 고정 중일 때만 싣는다.
 */
export function PinnedBadge({ pinned, endYmd }: { pinned?: boolean | null; endYmd?: string | null }) {
  const t = useTranslations('home');
  if (pinned !== true) return null;
  const end = toDisplayYmd(endYmd, '');
  return (
    <Badge
      variant="primary-soft"
      size="sm"
      className={BADGE_CLASS}
      title={end ? t('postingPinnedTitle', { date: end }) : t('postingPinnedNote')}
    >
      {t('postingStatusPinned')}
      {end ? <span className="sr-only">{t('postingPinnedUntilSr', { date: end })}</span> : null}
      <span className="sr-only">{t('postingPinnedSr')}</span>
    </Badge>
  );
}

/** 점과 글자로 그리는 운영 화면 상태 칸 — Badge 의 작은 외곽선 변형에 점 간격·모서리·보통 굵기만 더한다. */
const DOT_LABEL_CLASS = 'gap-1.5 rounded-md font-normal';

const DOT_CLASS: Readonly<Record<BoardPostingStatus, string>> = {
  SCHEDULED: 'bg-info',
  POSTING: 'bg-success',
  ENDED: 'bg-muted-foreground',
};

const LABEL_KEY: Readonly<Record<BoardPostingStatus, 'postingStatusScheduled' | 'postingStatusActive' | 'postingStatusEnded'>> = {
  SCHEDULED: 'postingStatusScheduled',
  POSTING: 'postingStatusActive',
  ENDED: 'postingStatusEnded',
};

/**
 * 운영 화면 게시물 탭의 게시 상태 칸(설계서 §5.4·§5.7 — 게시 중 / 예약 / 게시 종료). 세 상태를 모두 점과 글자로 그린다 — 색만으로
 * 구분하지 않는다(WCAG 1.4.1). 서버가 상태를 싣지 않았으면 지어내지 않고 '—' 로 둔다.
 */
export function PostingStatusLabel({ status }: { status?: BoardPostingStatus | null }) {
  const t = useTranslations('home');
  if (!status || !(status in LABEL_KEY)) return <span className="text-muted-foreground">—</span>;
  return (
    <Badge variant="outline" size="sm" className={DOT_LABEL_CLASS}>
      <span className={cn('size-1.5 rounded-full', DOT_CLASS[status])} aria-hidden="true" />
      {t(LABEL_KEY[status])}
    </Badge>
  );
}

/**
 * [2026-10-26 ADR-0043 1차 OPS-02] 운영 화면 게시물 탭의 Q&A 해결 상태 칸. 이름은 정본 표(qna-status.ts)의 '미해결 / 해결됨' 이다 —
 * '답변 대기' 로 부르지 않는다(해결 표시는 답변 여부가 아니다). 게시 상태 칸과 같게 점과 글자로 그려 색만으로 구분하지 않는다(WCAG 1.4.1).
 */
export function QnaStatusLabel({ qnaSttsCd }: { qnaSttsCd?: string | null }) {
  const t = useTranslations('home');
  const solved = isQnaSolved(qnaSttsCd ?? undefined);
  return (
    <Badge variant="outline" size="sm" className={DOT_LABEL_CLASS}>
      <span className={cn('size-1.5 rounded-full', solved ? 'bg-success' : 'bg-warning')} aria-hidden="true" />
      {solved ? t('qnaSolved') : t('qnaUnsolved')}
    </Badge>
  );
}
