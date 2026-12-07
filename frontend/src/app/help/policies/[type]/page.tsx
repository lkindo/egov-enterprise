import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import { sanitizePolicyHtml } from '@/lib/sanitize-html';
import {
  helpUserService,
  type PublicPolicyRevision,
  type PublicSystemPolicy,
} from '@/services/business/user/help/HelpUserService';
import { HubHeader } from '@/components/ui/hub/HubHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Scale } from 'lucide-react';
import { cn } from '@/lib/utils';
import { RICH_TEXT_CONTENT_CLASSES } from '@/lib/rich-text-styles';
import { toDisplayYmd } from '@/lib/format-date';

export const metadata: Metadata = {
  title: `약관 및 정책 | ${SITE_IDENTITY.frameworkName}`,
};

/**
 * 시스템 정책 및 법률 약관 조회 페이지 (Server Component)
 *
 * 헌법 제3조(서버 컴포넌트 우선) 및 제11조 2항(하이드레이션 안전)을 만족합니다.
 * 'use client' 및 useState/useEffect를 걷어내고, 서버 사이드에서 데이터를 직접 로드하여 렌더링합니다.
 */

/** 화면이 스스로 만들어 낸 본문과 서버가 준 본문을 섞지 않기 위한 표현. */
type PolicyView =
  | { kind: 'loaded'; policy: PublicSystemPolicy }
  | { kind: 'not-registered'; type: string }
  | { kind: 'permission-wall'; type: string }
  | { kind: 'error'; type: string };

/** 이전 판을 읽지 못한 것과 이전 판이 없는 것을 구분한다 — 못 읽었을 때 '없다' 고 말하지 않는다. */
type RevisionsView =
  | { kind: 'loaded'; revisions: PublicPolicyRevision[] }
  | { kind: 'error' };

/*
 * 이전 판의 날짜는 시행일이 아니라 이 시스템에 저장되고 다음 판으로 바뀐 날이다 — 법적 시행일은 본문이 말한다.
 * 서버 시각(LocalDateTime, 한국 시각)의 날짜 부분만 쓰고, 해석할 수 없으면 '-' 다.
 */
const postedDay = (value?: string | null) => toDisplayYmd(typeof value === 'string' ? value.slice(0, 10) : null);

/** 게시 기간. 옮겨 온 첫 판은 게시 시작을 모를 수 있어(서버가 비워 보낸다) 그때는 끝난 날만 말한다. */
const postedPeriod = (revision: PublicPolicyRevision) => revision.rvsnDt
  ? `${postedDay(revision.rvsnDt)} ~ ${postedDay(revision.replacedDt)} 게시`
  : `${postedDay(revision.replacedDt)}까지 게시`;

const TITLES: Record<string, string> = {
  privacy: '개인정보 처리 방침',
  copyright: '저작권 정책',
};

// [2026-11-08] 정책 PK 는 대문자다(PRIVACY·COPYRIGHT) — 주소가 대문자로 들어와도 대체 제목을 찾도록 대소문자를 가리지 않는다.
//   지금은 이 화면으로 가는 링크가 없다(바닥글 링크는 원문이 없어 걷었다 — footer.tsx 주석).
const titleFor = (type: string) => TITLES[type.toLowerCase()] ?? '약관 및 정책';

export default async function PolicyViewPage({
  params,
}: {
  params: Promise<{ type: string }>;
}) {
  const { type } = await params;

  let view: PolicyView;
  try {
    view = { kind: 'loaded', policy: await helpUserService.getPublicPolicy(type) };
  } catch (error) {
    /*
     * 실패 사유를 세 갈래로 구분한다.
     *
     * 이 화면은 로그인 사용자 열람 경로(/api/v1/policies/{type})에서 읽으며 미인증 401/403은 권한 안내로,
     * 미등록 404는 미등록 안내로 구분해 가짜 정책 본문을 만들어 내지 않는다.
     */
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404) view = { kind: 'not-registered', type };
    else if (status === 401 || status === 403) view = { kind: 'permission-wall', type };
    else view = { kind: 'error', type };
  }

  let revisions: RevisionsView | null = null;
  if (view.kind === 'loaded') {
    try {
      // 응답 계약은 목록이 비어 오는 것(null)을 허용한다 — 목록이 아니면 '이전 판이 없다' 가 아니라 못 읽은 것이다.
      const list: unknown = await helpUserService.getPublicPolicyRevisions(type);
      revisions = Array.isArray(list) ? { kind: 'loaded', revisions: list as PublicPolicyRevision[] } : { kind: 'error' };
    } catch {
      revisions = { kind: 'error' };
    }
  }

  const heading = view.kind === 'loaded' ? (view.policy.plcyTtl || titleFor(type)) : titleFor(type);

  return (
    <div className="container mx-auto py-20 px-6 max-w-4xl animate-in slide-in-from-bottom-5 duration-700">
      <HubHeader
        headingLevel={1}
        title={heading}
        subtitle="POLICY & LEGAL"
        icon={Scale}
        className="mb-12"
      />

      <Card className="border-none shadow-2xl bg-card/50 backdrop-blur-sm rounded-lg overflow-hidden">
        <CardContent className="p-12">
          {view.kind === 'loaded' ? (
            <div
              className={cn(RICH_TEXT_CONTENT_CLASSES, "text-lg leading-relaxed")}
              dangerouslySetInnerHTML={{ __html: sanitizePolicyHtml(view.policy.plcyCn || '') }}
            />
          ) : (
            <p role="status" className="text-lg leading-relaxed text-muted-foreground">
              {view.kind === 'not-registered'
                ? '등록된 정책이 없습니다. 시스템 관리자가 등록하면 이곳에 표시됩니다.'
                : view.kind === 'permission-wall'
                  ? '이 정보를 열람할 권한이 필요합니다. 필요하면 시스템 관리자에게 문의해 주세요.'
                  : '정책 내용을 불러오지 못했습니다.'}
            </p>
          )}
        </CardContent>
      </Card>

      {revisions?.kind === 'error' ? (
        <p role="status" className="mt-8 text-muted-foreground">
          이전 방침을 불러오지 못했습니다.
        </p>
      ) : null}

      {revisions?.kind === 'loaded' && revisions.revisions.length > 0 ? (
        <section aria-labelledby="policy-previous-heading" className="mt-12">
          <h2 id="policy-previous-heading" className="text-xl font-semibold mb-4">
            이전 방침
          </h2>
          <ul className="space-y-3">
            {revisions.revisions.map((revision) => (
              <li key={revision.plcyRvsnSn}>
                <details className="rounded-lg border bg-card/50">
                  <summary className="cursor-pointer px-6 py-4 font-medium">
                    {postedPeriod(revision)} · {revision.plcyTtl}
                  </summary>
                  <div
                    className={cn(RICH_TEXT_CONTENT_CLASSES, 'px-6 pb-6 leading-relaxed')}
                    dangerouslySetInnerHTML={{ __html: sanitizePolicyHtml(revision.plcyCn || '') }}
                  />
                </details>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/*
        [2026-08-28] '최종 수정일: {오늘}' 을 제거했다.

        종전에는 `new Date()` 를 그대로 찍어 **정책을 언제 고쳤든 항상 오늘 날짜**가 나왔다.
        법적 효력을 갖는 문서에 지어낸 시행일을 붙인 셈이다. 실제 수정 시각을 표시하려면
        서버 응답(SystemPolicy)에 그 필드가 있어야 하는데 지금은 없다 — DTO 확장은 계약
        변경이라 별건이다. 없는 값을 만들어 내는 대신 아무것도 쓰지 않는다.
      */}
    </div>
  );
}
