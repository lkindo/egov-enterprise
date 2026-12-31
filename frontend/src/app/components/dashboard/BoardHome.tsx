'use client';

import { useId } from 'react';
import Link from 'next/link';
import { useTranslations } from 'use-intl';
import { useQuery } from '@tanstack/react-query';
import { contentLang } from '@/i18n/content-lang';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { NOTICE_BOARD_ID, TASK_BOARD_ID } from '@/config/board-ids';
import type { DashboardTask } from '@/types/foundation/dashboard';
import { boardHomeQuery } from '@/queries/board-home-query';
import { PostingStatusBadge } from '@/app/admin/community/boards/components/PostingStatusBadge';

/**
 * 업무 홈의 게시판 구역 — 게시판 기능 소유이며 home-sections 기여로 셸에 들어간다.
 * 네 조각이 같은 조회(boardHomeQuery)를 읽고, 403 이면 숨기며 전체 수를 셀 수 없으면 '조회 실패' 라고 말한다.
 */
function useBoardHome() {
  return useQuery(boardHomeQuery);
}

/*
  [ADR-0043 SET-07] 지정 게시판 미운영(*ListUnavailable)은 장애가 아니므로 '조회 실패' 로 말하지 않고 이동 단추를 감춘다.
*/
function useBoardTotalValue(total: number | null | undefined, pending: boolean, unavailable: boolean) {
  const t = useTranslations('home');
  if (pending) return t('pending');
  if (unavailable) return t('boardDisabled');
  return total === null || total === undefined ? t('loadFailed') : t('countUnit', { count: total });
}

/*
  게시판 전체 글 수를 표시하고 조회 실패 시 0 이 아니라 '조회 실패' 라고 말한다.
*/
export function BoardTaskTotalCard() {
  const t = useTranslations('home');
  const home = useBoardHome();
  const value = useBoardTotalValue(home.data?.taskListTotal, home.isPending, home.data?.taskListUnavailable === true);
  if (home.data === null) return null;
  return (
    <li className="rounded-md border border-border bg-card px-4 py-3">
      <span className="text-[length:var(--font-size-body)] text-muted-foreground">{t('boardTaskTotalLabel')}</span>
      <span className="mt-1 block text-2xl font-bold tabular-nums text-foreground">{value}</span>
    </li>
  );
}

export function BoardNoticeTotalCard() {
  const t = useTranslations('home');
  const home = useBoardHome();
  const value = useBoardTotalValue(home.data?.notiListTotal, home.isPending, home.data?.notiListUnavailable === true);
  if (home.data === null) return null;
  return (
    <li className="rounded-md border border-border bg-card px-4 py-3">
      <span className="text-[length:var(--font-size-body)] text-muted-foreground">{t('boardNoticeTotalLabel')}</span>
      <span className="mt-1 block text-2xl font-bold tabular-nums text-foreground">{value}</span>
    </li>
  );
}

/*
  정본 작성 화면으로 bbsId 를 실어 직접 보낸다(생략 시 공지사항 기본값이 선택되지 않게).
*/
export function BoardNewPostAction() {
  const t = useTranslations('home');
  const home = useBoardHome();
  if (home.data === null) return null;
  // [ADR-0043 SET-07] 업무게시판을 운영하지 않으면 글쓰기 단추를 감춘다.
  if (home.data?.taskListUnavailable) return null;
  return (
    <Button asChild size="sm" variant="outline">
      <Link href={`/admin/community/boards/insert-board-article?bbsId=${TASK_BOARD_ID}`}>
        <Plus size={16} aria-hidden="true" /> {t('boardNewPost')}
      </Link>
    </Button>
  );
}

interface HomeListSectionProps {
  title: string;
  items: DashboardTask[];
  /** 게시판 전체 글 수. null 은 조회 실패 — 빈 목록을 "글이 없다" 로 말하지 않는다(DIP V1). */
  total: number | null;
  /** 서버가 이 게시판을 지금 운영하지 않는다고 알렸다(사용 안 함·없음). 조회 실패와 다르게 말하고 전체 보기를 감춘다(SET-07). */
  unavailable: boolean;
  moreHref: string;
  moreLabel: string;
  emptyMessage: string;
}

/**
 * 서버가 제공한 게시판·게시글 식별자가 있는 항목만 상세로 연결한다.
 * 식별자가 없는 응답에 임의 목적지를 붙이지 않고 전체 보기로 안내한다.
 */
function HomeListSection({ title, items, total, unavailable, moreHref, moreLabel, emptyMessage }: HomeListSectionProps) {
  /* aria-labelledby 는 공백을 ID 구분자로 읽으므로 공백 없는 React id 를 쓴다. */
  const t = useTranslations('home');
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="min-w-0 rounded-md border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <h2 id={headingId} className="text-[length:var(--font-size-body)] font-semibold text-foreground">
          {title}
        </h2>
        {unavailable ? null : (
          <Link
            href={moreHref}
            className="text-[length:var(--font-size-body)] text-muted-foreground underline-offset-4 hover:text-primary hover:underline"
          >
            {moreLabel}
          </Link>
        )}
      </div>
      {unavailable ? (
        <p className="px-4 py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">
          {t('boardUnavailable')}
        </p>
      ) : items.length > 0 ? (
        <ul className="divide-y divide-border">
          {items.slice(0, 6).map((item, index) => (
            <li key={item.id || `${title}-${index}`} className="flex items-baseline justify-between gap-3 px-4 py-2">
              <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] text-foreground">
                {item.bbsId && item.pstSn
                  ? (
                    <Link href={`/admin/community/boards/detail?bbsId=${encodeURIComponent(item.bbsId)}&pstSn=${item.pstSn}`} className="underline-offset-4 hover:text-primary hover:underline">
                      <span lang={contentLang(item.title ?? '')}>{item.title}</span>
                    </Link>
                  )
                  : <span lang={contentLang(item.title ?? '')}>{item.title}</span>}
                {/* [ADR-0040 결정 3] 예약·게시 종료 글(작성자에게만 온다)은 서버 판정 표지를 붙인다. */}
                <PostingStatusBadge status={item.postingStatus} startYmd={item.postingStartYmd} />
                {item.isNew && (
                  <span className="ml-2 rounded bg-info px-1.5 py-0.5 text-xs font-bold text-info-foreground">{t('boardNewBadge')}</span>
                )}
              </span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{item.date || '-'}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground">
          {total === null ? t('boardLoadFailed') : emptyMessage}
        </p>
      )}
    </section>
  );
}

export function BoardHomeLists() {
  const t = useTranslations('home');
  const home = useBoardHome();
  if (home.data === null) return null;
  if (home.isPending) {
    // 서버 자식이 미리 채우지 못한 첫 화면(드문 경우)에는 목록 자리만 잡는다.
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-48 w-full rounded-md" />
        <Skeleton className="h-48 w-full rounded-md" />
      </div>
    );
  }
  /*
    브라우저 조회가 실패하면(404·429·연결 실패 — 앱 기본값은 4xx 를 다시 보내지 않고 5xx 최초 로드만 오류 경계로 올린다) data 는
    undefined 로 남는다. 자리표시를 계속 그리면 목록이 끝없이 '불러오는 중' 이 되므로, 두 목록 모두 조회 실패 문구로 그린다(total=null).
  */
  const data = home.data;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <HomeListSection
        title={t('boardTaskRecentTitle')}
        items={data?.initialTaskList ?? []}
        total={data ? data.taskListTotal : null}
        unavailable={data?.taskListUnavailable === true}
        moreHref={`/admin/community/boards/select-board-list?bbsId=${TASK_BOARD_ID}`}
        moreLabel={t('boardTaskViewAll')}
        emptyMessage={t('boardTaskEmpty')}
      />
      <HomeListSection
        title={t('boardNoticeRecentTitle')}
        items={data?.initialNotiList ?? []}
        total={data ? data.notiListTotal : null}
        unavailable={data?.notiListUnavailable === true}
        moreHref={`/admin/community/boards/select-board-list?bbsId=${NOTICE_BOARD_ID}`}
        moreLabel={t('boardNoticeViewAll')}
        emptyMessage={t('boardNoticeEmpty')}
      />
    </div>
  );
}
