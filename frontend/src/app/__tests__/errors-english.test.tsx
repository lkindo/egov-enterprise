import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.unmock('use-intl');

const nav = vi.hoisted(() => ({ pathname: '/unknown-route', refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: nav.refresh }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

import { I18nProvider } from '@/i18n/I18nProvider';
import { KoreanOnlyScreen, LocaleBoundary } from '@/i18n/LocaleBoundary';
import { messagesFor } from '@/i18n/messages';
import { writeBrowserLocale, type AppLocale } from '@/i18n/locales';
import { GLOBAL_ERROR_COPY } from '@/i18n/global-error-copy';
import ko from '../../../messages/ko.json';
import en from '../../../messages/en.json';
import ErrorBoundary from '@/app/error';
import AdminError from '@/app/admin/error';
import NotFound from '@/app/not-found';
import GlobalError from '@/app/global-error';
import { StandardErrorBoundary } from '@/app/components/ui/standard-error-boundary';

const HANGUL = /\p{Script=Hangul}/u;
const ATTRS = ['aria-label', 'title', 'placeholder', 'alt'] as const;

function hasKoreanLang(el: Element | null): boolean {
  for (let cur = el; cur; cur = cur.parentElement) {
    if (cur.getAttribute('lang') === 'ko') return true;
  }
  return false;
}

function unmarkedHangul(root: Element): string[] {
  const issues: string[] = [];
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim() ?? '';
    if (text && HANGUL.test(text) && !hasKoreanLang(node.parentElement)) issues.push(text);
  }
  for (const el of root.querySelectorAll('*')) {
    if (hasKoreanLang(el)) continue;
    for (const attr of ATTRS) {
      const value = el.getAttribute(attr);
      if (value && HANGUL.test(value)) issues.push(`${attr}=${value}`);
    }
  }
  return issues;
}

function renderWithBoundary(preferred: AppLocale, ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LocaleBoundary preferred={preferred} messages={messagesFor(preferred)} koreanMessages={preferred === 'ko' ? undefined : messagesFor('ko')}>
        {ui}
      </LocaleBoundary>
    </QueryClientProvider>,
  );
}

function renderWithEnglishProvider(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="en" messages={messagesFor('en')}>
        {ui}
      </I18nProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  document.cookie = 'NEXT_LOCALE=; path=/; max-age=0';
  document.documentElement.lang = 'ko';
  nav.pathname = '/unknown-route';
});

describe('오류 및 404 화면 영어 완결성 (ADR-0063)', () => {
  it('ErrorBoundary (app/error.tsx) 는 번역 경로(/)에서 영어로 렌더되고 표지 없는 한글이 없다', () => {
    nav.pathname = '/';
    const err = Object.assign(new Error('raw error text'), { digest: '123456' });
    const { container } = renderWithBoundary('en', <ErrorBoundary error={err} reset={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'A temporary error occurred' })).toBeInTheDocument();
    expect(screen.getByText('123456')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to home' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(unmarkedHangul(container)).toEqual([]);
  });

  it.each([
    ['401', Object.assign(new Error('HTTP 401'), { status: 401 }), 'Your session has expired'],
    ['403', Object.assign(new Error('Forbidden'), { status: 403 }), 'Access denied'],
    ['404', Object.assign(new Error('Not Found'), { status: 404 }), 'Page not found'],
    ['500', Object.assign(new Error('Server fault'), { status: 500, digest: '998877' }), 'A temporary error occurred'],
  ])('AdminError %s 분기는 영어로 렌더되고 표지 없는 한글이 없다', (_label, err, heading) => {
    const { container } = renderWithEnglishProvider(<AdminError error={err} reset={vi.fn()} />);
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(unmarkedHangul(container)).toEqual([]);
  });

  it('StandardErrorBoundary 폴백은 영어로 렌더되고 표지 없는 한글이 없다', () => {
    nav.pathname = '/';
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    function Boom(): ReactNode {
      throw new Error('component crashed');
    }
    try {
      const { container } = renderWithBoundary('en', <StandardErrorBoundary><Boom /></StandardErrorBoundary>);
      expect(screen.getByRole('heading', { name: 'A temporary error occurred' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Try again/ })).toBeInTheDocument();
      expect(unmarkedHangul(container)).toEqual([]);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('NotFound 는 원장 밖 알 수 없는 경로에서도 TranslatedScreen 으로 영어를 그리고, KoreanOnlyScreen 이 걸리면 한국어가 우선한다', () => {
    nav.pathname = '/never-registered-path';
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(3);
    const { container, unmount } = renderWithBoundary('en', <NotFound />);
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Go back/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to home' })).toBeInTheDocument();
    expect(unmarkedHangul(container)).toEqual([]);
    unmount();

    const koFirst = renderWithBoundary('en', <KoreanOnlyScreen><NotFound /></KoreanOnlyScreen>);
    expect(koFirst.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeInTheDocument();
    expect(koFirst.getByRole('link', { name: '홈으로 이동' })).toBeInTheDocument();
  });

  it('기본 설정에서는 영어 쿠키가 있어도 전역 오류가 한국어다', () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', undefined);
    writeBrowserLocale('en');
    render(<GlobalError error={new Error('global crash')} reset={vi.fn()} />);
    expect(screen.getByRole('heading', { name: '일시적인 오류가 발생했습니다' })).toBeInTheDocument();
  });

  it('GlobalError 는 I18nProvider 없이도 쿠키 로케일(en/ko)과 오류 참조 번호를 그린다', () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', 'true');
    writeBrowserLocale('en');
    const enErr = Object.assign(new Error('global crash'), { digest: '7654321' });
    const enView = render(<GlobalError error={enErr} reset={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'A temporary error occurred' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try again/ })).toBeInTheDocument();
    expect(screen.getByText('7654321')).toBeInTheDocument();
    expect(unmarkedHangul(enView.container)).toEqual([]);
    enView.unmount();

    writeBrowserLocale('ko');
    const koErr = Object.assign(new Error('global crash'), { digest: '1122334' });
    render(<GlobalError error={koErr} reset={vi.fn()} />);
    expect(screen.getByRole('heading', { name: '일시적인 오류가 발생했습니다' })).toBeInTheDocument();
    expect(screen.getByText('1122334')).toBeInTheDocument();
  });

  it('GLOBAL_ERROR_COPY 는 한국어·영어 키가 일치하고 빈 값이나 영어 한글이 없다', () => {
    const koKeys = Object.keys(GLOBAL_ERROR_COPY.ko).sort();
    const enKeys = Object.keys(GLOBAL_ERROR_COPY.en).sort();
    expect(enKeys).toEqual(koKeys);
    for (const key of koKeys) {
      expect(GLOBAL_ERROR_COPY.ko[key as keyof typeof GLOBAL_ERROR_COPY.ko].trim()).not.toBe('');
      expect(GLOBAL_ERROR_COPY.en[key as keyof typeof GLOBAL_ERROR_COPY.en].trim()).not.toBe('');
      expect(HANGUL.test(GLOBAL_ERROR_COPY.en[key as keyof typeof GLOBAL_ERROR_COPY.en])).toBe(false);
    }
  });

  it('오류·404 화면의 다시 시도·홈 이동 단추는 경계마다 한 이름이다(전역 오류 사전 포함)', () => {
    expect(new Set([ko.common.retry, ko.error.retryFull, GLOBAL_ERROR_COPY.ko.retry])).toEqual(new Set(['다시 시도']));
    expect(new Set([ko.error.backToHome, ko.error.goToMain, ko.adminError.goToMain, ko.notFound.goHome])).toEqual(new Set(['홈으로 이동']));
    expect(new Set([en.common.retry, en.error.retryFull, GLOBAL_ERROR_COPY.en.retry])).toEqual(new Set(['Try again']));
    expect(new Set([en.error.backToHome, en.error.goToMain, en.adminError.goToMain, en.notFound.goHome])).toEqual(new Set(['Go to home']));
  });

  // 첫 문장 전체 — 마침표와 공백이 없으면 빈 문자열이라 어느 설명과도 같지 않다.
  const firstSentence = (text: string) => text.slice(0, text.indexOf('. ') + 1);

  // 루트·관리·전역 오류 화면은 5xx 와 404 에 같은 제목을 쓴다. 루트 오류 제목(error.title)은 표준 오류 경계도 함께 쓴다.
  it('오류·404 화면의 제목은 경계마다 한 이름이고, 404 설명은 제목을 되풀이하지 않고 관리 화면의 설명을 따른다', () => {
    expect(new Set([ko.error.title, ko.adminError.title500, GLOBAL_ERROR_COPY.ko.title])).toEqual(new Set(['일시적인 오류가 발생했습니다']));
    expect(new Set([ko.notFound.title, ko.adminError.title404])).toEqual(new Set(['페이지를 찾을 수 없습니다']));
    expect(new Set([en.error.title, en.adminError.title500, GLOBAL_ERROR_COPY.en.title])).toEqual(new Set(['A temporary error occurred']));
    expect(new Set([en.notFound.title, en.adminError.title404])).toEqual(new Set(['Page not found']));
    expect(ko.notFound.descriptionLine1).toBe(firstSentence(ko.adminError.desc404));
    expect(en.notFound.descriptionLine1).toBe(firstSentence(en.adminError.desc404));
  });

  // 문의를 받는 지원 조직은 없다 — 영어 문구도 한국어처럼 관리자에게 알리거나 조직을 말하지 않는다.
  it('오류 화면과 오류 안내의 영어 문구는 없는 지원 조직(support)을 말하지 않는다', () => {
    const copy = JSON.stringify([en.error, en.adminError, en.notFound, en.shell.onboardingTour3Desc, GLOBAL_ERROR_COPY.en]);
    expect(copy).not.toMatch(/\bsupport\b/i);
  });
});
