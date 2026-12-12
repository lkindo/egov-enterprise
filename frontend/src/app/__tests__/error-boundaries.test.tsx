import React from 'react';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ErrorBoundary from '../error';
import GlobalError from '../global-error';
import AdminError from '../admin/error';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { inProjection } from '@/test-utils/projection';

type RouteErrorProps = { error: Error & { digest?: string }; reset: () => void };

/**
 * Next 의 세그먼트 오류 경계를 흉내 낸다 — 자식이 던지면 error.tsx 를 그리고, error.tsx 가 받은 reset() 은 경계 상태를 비워
 * 자식을 다시 마운트한다(Next 의 reset 과 같다). 조회 캐시나 react-query 의 오류 초기화 표지는 건드리지 않는다.
 */
class SegmentBoundary extends React.Component<
  { fallback: React.ComponentType<RouteErrorProps>; children: React.ReactNode },
  { error: (Error & { digest?: string }) | null }
> {
  state: { error: (Error & { digest?: string }) | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const Fallback = this.props.fallback;
    if (this.state.error) return <Fallback error={this.state.error} reset={() => this.setState({ error: null })} />;
    return this.props.children;
  }
}

function LoadedScreen({ load }: { load: () => Promise<{ title: string }> }) {
  // 재시도 지연 없이 첫 실패를 바로 경계로 올린다 — 승격 판정(throwOnError)은 앱 전역 기본값 그대로다.
  const { data } = useQuery({ queryKey: ['route-error-retry'], queryFn: load, retry: false });
  return <p>{data ? data.title : '불러오는 중'}</p>;
}

function renderGlobalError(error: Error & { digest?: string }, reset = vi.fn()) {
  const frame = document.createElement('iframe');
  frame.dataset.globalErrorTestRoot = 'true';
  document.body.append(frame);
  const testDocument = frame.contentDocument;
  if (!testDocument) throw new Error('Global error test document is unavailable');
  const view = render(<GlobalError error={error} reset={reset} />, {
    container: testDocument,
    baseElement: testDocument,
  });

  expect(testDocument.documentElement.tagName).toBe('HTML');
  expect(testDocument.documentElement.getAttribute('lang')).toBe('ko');
  expect(testDocument.body.tagName).toBe('BODY');
  return view;
}

describe('application error boundaries', () => {
  afterEach(() => {
    cleanup();
    document.querySelectorAll('[data-global-error-test-root]').forEach((frame) => frame.remove());
    vi.restoreAllMocks();
  });

  it('retries only the failed route boundary without a global query refetch', () => {
    const client = new QueryClient();
    const refetch = vi.spyOn(client, 'refetchQueries').mockResolvedValue([] as never);
    const reset = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <QueryClientProvider client={client}>
        <ErrorBoundary error={Object.assign(new Error('temporary'), { digest: 'ERR-42' })} reset={reset} />
      </QueryClientProvider>,
    );

    expect(screen.queryByText('ERR-42', { exact: false })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '홈으로 이동' })).toHaveAttribute('href', '/');
    // '도움말' 링크는 도움말 기능의 셸 링크 기여다(슬롯 단계 PR-6) — 도움말이 빠진 생성물에는 링크가 없어야 한다.
    //   없는 조직(기술 지원팀)에 문의하라는 안내는 어느 구성에도 없다.
    if (inProjection('frontend/src/extensions/help/shell-links.ts')) {
      expect(screen.getByRole('link', { name: '도움말' })).toHaveAttribute('href', '/help');
    } else {
      // 이름이 무엇이든 빠진 화면으로 가는 링크가 없어야 한다.
      expect(document.querySelector('a[href="/help"]')).toBeNull();
    }
    expect(screen.queryByText(/지원팀/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(refetch).not.toHaveBeenCalled();
    expect(reset).toHaveBeenCalled();
  });

  it('does not expose a fatal error message or client-supplied digest', () => {
    const reset = vi.fn();
    const privateMessage = 'Bearer private-token at https://internal.example/users/42';
    const view = renderGlobalError(
      Object.assign(new Error(privateMessage), { digest: 'FATAL-7' }),
      reset,
    );

    expect(view.queryByText(privateMessage, { exact: false })).not.toBeInTheDocument();
    expect(view.queryByText('오류 세부 정보는 안전하게 숨겨졌습니다.')).not.toBeNull();
    expect(view.queryByText('FATAL-7', { exact: false })).not.toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: /다시 시도/ }));
    expect(reset).toHaveBeenCalledOnce();
  });

  it('does not render an untrusted digest', () => {
    const privateDigest = 'PRIVATE_TOKEN_123';
    const view = renderGlobalError(Object.assign(new Error('failure'), { digest: privateDigest }));
    expect(view.queryByText(privateDigest, { exact: false })).not.toBeInTheDocument();
  });

  it('does not render an untrusted digest in the route error boundary', () => {
    const privateDigest = 'PRIVATE_TOKEN_123';
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ErrorBoundary error={Object.assign(new Error('failure'), { digest: privateDigest })} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.queryByText(privateDigest, { exact: false })).not.toBeInTheDocument();
  });

  it('does not render an untrusted digest in the admin error boundary', () => {
    const privateDigest = 'PRIVATE_TOKEN_123';
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminError error={Object.assign(new Error('failure'), { digest: privateDigest })} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.queryByText(privateDigest, { exact: false })).not.toBeInTheDocument();
  });

  /*
    [2026-09-27 DIP B5 F11] 서버 오류의 참조 번호. Next 가 붙이는 숫자 해시일 때만 보인다 — 운영자가 서버 로그의 같은
    digest 로 원인을 찾는다. 위의 신뢰할 수 없는 digest 계약은 그대로 유지된다(형식이 맞지 않으면 보이지 않는다).
  */
  it('[DIP B5 F11] Next 형식의 digest 는 세 오류 화면 모두 참조 번호로 보인다', () => {
    const digest = '3441716416';
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ErrorBoundary error={Object.assign(new Error('failure'), { digest })} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(digest)).toBeInTheDocument();
    expect(screen.getByText(/오류 참조 번호를 알려 주세요/)).toBeInTheDocument();
    cleanup();

    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminError error={Object.assign(new Error('failure'), { digest })} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(digest)).toBeInTheDocument();
    cleanup();

    const view = renderGlobalError(Object.assign(new Error('failure'), { digest }));
    expect(view.getByText(digest)).toBeInTheDocument();
  });

  it('global-error uses AA-contrast inverse-muted text and rose-600 recovery action without muted-foreground or raw slate', () => {
    const view = renderGlobalError(Object.assign(new Error('failure'), { digest: '3441716416' }));
    const description = view.getByText(/예상치 못한 문제가 발생하여 화면을 표시할 수 없습니다/);
    const hiddenDetailNotice = view.getByText('오류 세부 정보는 안전하게 숨겨졌습니다.');
    const digestParagraph = view.getByText('3441716416').closest('p');
    const retryButton = view.getByRole('button', { name: /다시 시도/ });

    expect(description).toHaveClass('text-surface-inverse-muted');
    expect(description).not.toHaveClass('text-muted-foreground');
    expect(description).not.toHaveClass('text-slate-300');
    expect(hiddenDetailNotice).toHaveClass('text-surface-inverse-muted');
    expect(hiddenDetailNotice).not.toHaveClass('text-muted-foreground');
    expect(hiddenDetailNotice).not.toHaveClass('text-slate-300');
    expect(digestParagraph).toHaveClass('text-surface-inverse-muted');
    expect(digestParagraph).not.toHaveClass('text-muted-foreground');
    expect(digestParagraph).not.toHaveClass('text-slate-300');
    expect(retryButton).toHaveClass('bg-rose-600');
    expect(retryButton).not.toHaveClass('bg-rose-500');
  });

  it('global-error 는 루트 레이아웃 대신 그려지므로 스스로 main 랜드마크를 두고, 재시도 이름은 실제 동작(다시 그리기)을 말한다', () => {
    const view = renderGlobalError(Object.assign(new Error('failure'), { digest: '3441716416' }));
    const main = view.getByRole('main');
    const retryButton = view.getByRole('button', { name: /다시 시도$/ });

    expect(main).toContainElement(view.getByRole('heading', { level: 1 }));
    expect(main).toContainElement(retryButton);
    expect(view.queryByText(/전역 레이어|리셋|복구/)).toBeNull();
    // 한국어에는 대문자 변환이 없고 넓은 자간만 붙는다 — 영어는 문장 전체가 대문자가 된다.
    expect(retryButton).not.toHaveClass('uppercase');
    expect(retryButton).not.toHaveClass('tracking-widest');
  });

  it('[DIP B5 F11] digest 가 없으면 참조 번호 줄을 두지 않는다', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ErrorBoundary error={new Error('failure')} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.queryByText(/오류 참조 번호/)).not.toBeInTheDocument();
  });

  it('uses a USER-accessible landing route for an admin-scope 403 recovery', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminError error={Object.assign(new Error('Forbidden'), { status: 403 })} reset={vi.fn()} />
      </QueryClientProvider>,
    );

    /*
      [2026-09-12] 목적지가 '/admin/work-hub' 에서 '/' 로 바뀌었다.
      종전 값을 고른 이유는 워크허브의 페이지 권한이 `[]`(인증된 누구나)여서였는데, 그것은
      demo pack 소유라 파생 제품에서 제거되면 404 가 된다. '/' 는 모든 프로필에 남고
      **`/admin` 게이트 밖**이라 권한 판정 자체를 거치지 않는다 — 403 복구 목적지로 더 안전하다.
      값만 보지 않고 성질(게이트 밖)도 함께 고정한다.
    */
    const landing = screen.getByRole('link', { name: '홈으로 이동' });
    expect(landing).toHaveAttribute('href', '/');
    expect(landing.getAttribute('href')?.startsWith('/admin')).toBe(false);
  });

  // 오류 화면의 동작은 공용 Button 의 기본 크기(밀도 토큰 높이)로 그린다. 재시도는 파괴 동작이 아니라 위험 색을 쓰지 않는다.
  it('루트 오류 화면의 재시도·홈 이동은 공용 Button 기본 크기이고 재시도는 위험 색이 아니다', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ErrorBoundary error={new Error('failure')} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    const retry = screen.getByRole('button', { name: '다시 시도' });
    const home = screen.getByRole('link', { name: '홈으로 이동' });

    expect(retry).toHaveAttribute('data-slot', 'button');
    expect(retry).not.toHaveClass('bg-destructive');
    expect(retry).not.toHaveClass('text-white');
    for (const action of [retry, home]) {
      expect(action).toHaveClass('h-[var(--control-h)]');
      expect(action).not.toHaveClass('h-10');
    }
    // 오류 아이콘은 반복해 튀지 않는다 — 상태는 제목과 설명이 말한다.
    expect(screen.getByTestId('icon-alertcircle').closest('div')).not.toHaveClass('animate-bounce');
  });

  it.each([
    ['403', Object.assign(new Error('Forbidden'), { status: 403 }), 'icon-shield', /^이전으로$/],
    ['500', Object.assign(new Error('Server fault'), { status: 500 }), 'icon-alerttriangle', /^다시 시도$/],
  ] as const)('관리 오류 %s 의 아이콘은 위험 토큰 면이고 동작 단추는 공용 Button 이다', (_label, error, iconId, actionName) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminError error={error} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    const iconBox = screen.getByTestId(iconId).closest('div');
    expect(iconBox).toHaveClass('bg-destructive/10', 'text-destructive-emphasis');
    expect(iconBox?.className).not.toMatch(/\b(?:bg|text)-(?:red|rose)-\d/);
    expect(screen.getByRole('button', { name: actionName })).toHaveAttribute('data-slot', 'button');
  });

  // 상태 코드가 없는 오류의 문구에는 청크 이름·React 오류 번호 같은 숫자가 들고, 5xx 응답의 서버 안내문에도 숫자가 든다.
  it.each([
    ['청크 이름의 403', new Error('Loading chunk 1403 failed.')],
    ['React 오류 번호 401', new Error('Minified React error #401; visit https://react.dev/errors/401')],
    ['문구의 Not Found', new Error('Entity Not Found in cache')],
    ['문구의 Forbidden', new Error('Forbidden')],
    ['500 응답 안내문의 404', Object.assign(new Error('요청 1404 를 처리하지 못했습니다.'), { response: { status: 500 } })],
  ] as const)('관리 오류 화면은 문구(%s)로 유형을 추정하지 않고 다시 시도를 둔다', (_label, error) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminError error={error} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { name: '일시적인 오류가 발생했습니다' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^다시 시도$/ })).toBeInTheDocument();
  });

  it.each([
    [401, '세션이 만료되었습니다'],
    [403, '접근 권한이 없습니다'],
    [404, '페이지를 찾을 수 없습니다'],
  ] as const)('관리 오류 화면은 응답에 실린 상태 코드 %s 로 유형을 정한다', (status, heading) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminError error={Object.assign(new Error('요청을 처리하지 못했습니다.'), { response: { status } })} reset={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^다시 시도$/ })).toBeNull();
  });

  // 첫 조회의 5xx 는 전역 throwOnError 로 경계에 오른다. react-query 의 오류 초기화 표지를 켜지 않고 다시 마운트하면 조회는
  //   다시 묻지 않고(retryOnMount=false) 캐시의 같은 오류를 곧바로 다시 던진다 — "다시 시도"가 캐시가 지워질 때까지 헛돈다.
  it.each([
    ['app/error.tsx', ErrorBoundary, '다시 시도'],
    ['app/admin/error.tsx', AdminError, /^다시 시도$/],
  ] as const)('%s 의 다시 시도는 경계로 오른 조회를 서버에 다시 묻는다', async (_file, RouteError, retryName) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const load = vi.fn<() => Promise<{ title: string }>>()
      .mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 500'), { response: { status: 500 } }))
      .mockResolvedValue({ title: '복구된 화면' });

    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <SegmentBoundary fallback={RouteError}>
          <LoadedScreen load={load} />
        </SegmentBoundary>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: retryName }));

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('복구된 화면')).toBeInTheDocument();
  });

  // 구역 error.tsx 는 두 구현 중 하나를 재수출한다. 새 경계가 제 구현을 두면 같은 초기화를 거쳐야 한다.
  it('모든 세그먼트 error.tsx 는 조회 오류 초기화를 거치는 구현을 쓴다', () => {
    const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const boundaries = readdirSync(appDir, { recursive: true, encoding: 'utf8' })
      .filter((entry) => entry.split(/[\\/]/).pop() === 'error.tsx');
    expect(boundaries.length).toBeGreaterThanOrEqual(2);
    const unreset = boundaries.filter((entry) => {
      const source = readFileSync(join(appDir, entry), 'utf8');
      return !/^export \{ default \} from '\.\.\/error';$/m.test(source) && !source.includes('useQueryBoundaryReset(');
    });
    expect(unreset).toEqual([]);
  });
});
