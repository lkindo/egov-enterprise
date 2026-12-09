'use client';

import { useTranslations } from 'use-intl';
import { AlertTriangle, RefreshCcw, Home, ArrowLeft, Bug, Shield } from 'lucide-react';
import Link from 'next/link';
import { ErrorReference } from '@/app/components/ui/error-reference';
import { loginReturnPath } from '@/lib/auth/login-return-path';
import { hardNavigateToInternalRoute } from '@/lib/navigation/internal-route';
import { useQueryBoundaryReset } from '@/lib/query/use-query-boundary-reset';

function statusFrom(value: unknown): number | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const directStatus = record.status ?? record.statusCode;
  if (typeof directStatus === 'number') return directStatus;

  return statusFrom(record.response) ?? statusFrom(record.cause);
}

/**
 * Next.js App Router 에러 바운더리 (admin 레이아웃 전용)
 * 
 * SSR/CSR 모두에서 발생하는 미처리 에러를 사용자 친화적으로 처리합니다.
 * - 401: 세션 만료 → 로그인 리다이렉트 안내
 * - 403: 권한 부족 → 접근 제한 안내
 * - 404: 리소스 없음 → 이전 페이지 유도
 * - 500+: 시스템 오류 → 재시도 및 문의 안내
 */
export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('adminError');
  const tError = useTranslations('error');
  const tCommon = useTranslations('common');
  const handleReset = useQueryBoundaryReset(reset);

  // 에러 메시지 및 구조화된 프로퍼티에서 HTTP 상태 코드 추출
  const statusCode = statusFrom(error);
  const is401 = statusCode === 401 || error.message?.includes('401');
  const is403 = statusCode === 403 || error.message?.includes('403') || error.message?.includes('Forbidden');
  const is404 = statusCode === 404 || error.message?.includes('404') || error.message?.includes('Not Found');

  // 에러 유형별 UI 분기
  if (is401) {
    return (
      <ErrorLayout
        referenceLabel={tError('referenceLabel')}
        icon={<Shield className="w-12 h-12" />}
        // palette-frozen: text-amber-500 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
        iconColor="text-amber-500"
        // palette-frozen: bg-amber-500/10 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
        iconBg="bg-amber-500/10"
        title={t('title401')}
        description={t('desc401')}
        actions={
          <>
            <ActionButton
              primary
              icon={<Shield size={18} />}
              label={t('login')}
              onClick={() => {
                /*
                  ⚠ [2026-09-05] `+ window.location.search` 를 걷었다.

                  이 값은 **소비되지 않는다.** `LoginClient` 의 `resolveInternalRedirect` 가
                  `parsed.pathname` 만 반환하므로(:47) 쿼리는 로그인 후 이동에 쓰이지 않는다.
                  그런데도 실어 보내면 주소창·브라우저 히스토리·북마크에 남는다 —
                  **기능적 목적이 0 인 순수 노출**이었다.

                  무엇이 실렸나: 이 화면은 /admin 전역 에러 바운더리라 어느 목록에서 터지든
                  그 목록의 쿼리를 그대로 나른다. 게시판 목록의 `searchCnd=2`(작성자) +
                  `searchWrd` 조합이면 **사람 이름**이 `/login` URL 에 실린다. `/login` 은
                  인증 게이트가 면제된 경로다.

                  형제 producer 는 이미 pathname 만 쓴다 — `lib/api/client.ts:208`.
                  이 파일만 비대칭이었다.
                */
                // [2026-10-01 결정 17] 구조 키(게시판·글·탭·쪽)만 형식을 맞춰 되살린다 — 검색어는 여전히 싣지 않는다.
                hardNavigateToInternalRoute(
                  `/login?redirect=${encodeURIComponent(loginReturnPath(window.location.pathname, window.location.search))}`,
                  window.location,
                  '/login',
                );
              }}
            />
            <ActionButton icon={<Home size={18} />} label={t('goToMain')} href="/" />
          </>
        }
      />
    );
  }

  if (is403) {
    return (
      <ErrorLayout
        referenceLabel={tError('referenceLabel')}
        icon={<Shield className="w-12 h-12" />}
        // palette-frozen: text-red-500 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
        iconColor="text-red-500"
        // palette-frozen: bg-red-500/10 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
        iconBg="bg-red-500/10"
        title={t('title403')}
        description={t('desc403')}
        actions={
          <>
            <ActionButton primary icon={<ArrowLeft size={18} />} label={t('goBack')} onClick={() => window.history.back()} />
            <ActionButton icon={<Home size={18} />} label={t('goToMain')} href="/" />
          </>
        }
      />
    );
  }

  if (is404) {
    return (
      <ErrorLayout
        referenceLabel={tError('referenceLabel')}
        icon={<Bug className="w-12 h-12" />}
        iconColor="text-muted-foreground"
        iconBg="bg-muted"
        title={t('title404')}
        description={t('desc404')}
        actions={
          <>
            <ActionButton primary icon={<ArrowLeft size={18} />} label={t('goBack')} onClick={() => window.history.back()} />
            <ActionButton icon={<Home size={18} />} label={t('goToMain')} href="/" />
          </>
        }
      />
    );
  }

  // 기본: 시스템 오류 (500 등)
  return (
    <ErrorLayout
      referenceLabel={tError('referenceLabel')}
      digest={error.digest}
      icon={<AlertTriangle className="w-12 h-12" />}
      // palette-frozen: text-rose-500 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
      iconColor="text-rose-500"
      // palette-frozen: bg-rose-500/10 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
      iconBg="bg-rose-500/10"
      title={t('title500')}
      description={t('desc500')}
      actions={
        <>
          <ActionButton primary icon={<RefreshCcw size={18} />} label={tCommon('retry')} onClick={handleReset} />
          <ActionButton icon={<Home size={18} />} label={t('goToMain')} href="/" />
        </>
      }
    />
  );
}

/* ── 공통 레이아웃 ── */

function ErrorLayout({
  icon,
  iconColor,
  iconBg,
  title,
  description,
  actions,
  digest,
  referenceLabel,
}: {
  icon: React.ReactNode;
  iconColor: string;
  iconBg: string;
  title: string;
  description: string;
  actions: React.ReactNode;
  /** 시스템 오류일 때만 넘긴다 — 401·403·404 는 원인이 화면에 이미 적혀 있다. */
  digest?: string;
  referenceLabel: string;
}) {
  return (
    <div className="flex items-center justify-center min-h-[60vh] p-8">
      <div className="flex flex-col items-center text-center max-w-lg">
        <div className={`p-6 rounded-lg ${iconBg} ${iconColor} mb-6`}>{icon}</div>
        <h1 className="text-2xl font-bold text-foreground tracking-tight mb-3 break-keep">{title}</h1>
        <p className="text-muted-foreground font-medium leading-relaxed mb-8 break-keep">{description}</p>
        <div className="flex flex-wrap items-center justify-center gap-3">{actions}</div>
        <ErrorReference digest={digest} label={referenceLabel} className="mt-6 text-xs text-muted-foreground" />
      </div>
    </div>
  );
}

function ActionButton({
  primary,
  icon,
  label,
  onClick,
  href,
}: {
  primary?: boolean;
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  href?: string;
}) {
  const className = `flex items-center gap-2 whitespace-nowrap px-6 py-3 rounded-lg font-bold text-sm transition-all active:scale-95 ${
    primary
      ? 'bg-primary text-primary-foreground hover:bg-[color-mix(in_oklab,var(--color-primary)_90%,var(--color-foreground))] shadow-xl'
      : 'border-2 border-border text-muted-foreground hover:bg-accent hover:text-accent-foreground'
  }`;
  const content = (
    <>
      <span aria-hidden="true">{icon}</span>
      {label}
    </>
  );

  if (href) {
    return (
      <Link href={href} className={className}>
        {content}
      </Link>
    );
  }

  return (
    <button
      onClick={onClick}
      className={className}
    >
      {content}
    </button>
  );
}
