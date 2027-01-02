// Radix Select 상호작용에 필요한 PointerEvent 를 JSDOM 에 둔다(standard-data-table-sorting.test.tsx 와 같은 방식).
if (typeof window !== 'undefined' && !window.PointerEvent) {
  class PointerEvent extends MouseEvent {
    constructor(type: string, props: PointerEventInit = {}) {
      super(type, props);
    }
  }
  window.PointerEvent = PointerEvent as unknown as typeof window.PointerEvent;
}

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { operationKeys } from '@/queries/operation-keys';
import type { ExternalHrListItem } from '@/services/foundation/operation/ExternalHrAdminService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 외부 인사 목록 — 조회 조건을 바꾸는 동안의 갱신 표시.
 *
 * 새 조건의 응답이 올 때까지 목록 조회는 직전 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 * 첫 쪽은 서버가 미리 채운 값(initialPage)이고, 쪽 번호는 주소에 실려 가짜 라우터로는 바뀌지 않는다 — 화면 상태인 페이지당 건수로
 * 조회 키를 바꾼다.
 */
const mocks = vi.hoisted(() => ({ getExternalHrList: vi.fn(), getEvents: vi.fn(), getEvent: vi.fn() }));
const auth = vi.hoisted(() => ({ id: 'operator', version: 'v1', permissions: ['EXT_HR_READ'] as string[] }));
const nav = vi.hoisted(() => ({
  params: new URLSearchParams(''),
  replace: vi.fn(),
  listener: undefined as (() => void) | undefined,
}));

// 행사 조회 권한이 없으면 행사 선택지 조회는 부르지 않는다 — 권한을 준 시험만 행사 선택지를 다룬다.
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: auth.id, permissions: auth.permissions, authorizationVersion: auth.version } }) }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/operation/external-hr',
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
  useSearchParams: () => nav.params,
}));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/foundation/operation/eventService', () => ({ eventService: { getEvents: mocks.getEvents, getEvent: mocks.getEvent } }));
vi.mock('@/services/foundation/operation/ExternalHrAdminService', () => ({
  externalHrAdminService: { getExternalHrList: mocks.getExternalHrList },
}));

const { default: ExternalHrClient } = await import('../ExternalHrClient');

const BUSY_TEXT = '외부 인사 목록 불러오는 중…';
const pageOf = (otsdHrNm: string, size: number): PageResponse<ExternalHrListItem> => ({
  list: [{ evntSn: 1, otsdHrId: `HR-${size}`, otsdHrNm }],
  total: 25,
  page: 1,
  size,
  totalPage: Math.ceil(25 / size),
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderList(initialPage: PageResponse<ExternalHrListItem>) {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <ExternalHrClient initialPage={initialPage} />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '외부 인사 목록' });

describe('외부 인사 목록 — 조회 조건을 바꾸는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    auth.id = 'operator';
    auth.version = 'v1';
    auth.permissions = ['EXT_HR_READ'];
    nav.params = new URLSearchParams('');
    nav.listener = undefined;
    nav.replace.mockImplementation((url: string) => {
      const qs = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
      nav.params = new URLSearchParams(qs);
      queueMicrotask(() => nav.listener?.());
    });
  });

  it('페이지당 건수를 바꾼 뒤 응답을 기다리는 동안 서버가 미리 채운 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const resized = deferred<PageResponse<ExternalHrListItem>>();
    mocks.getExternalHrList.mockImplementation(({ size }: { size: number }) => (
      size === 10 ? Promise.resolve(pageOf('10건 쪽 인사', 10)) : resized.promise
    ));
    renderList(pageOf('10건 쪽 인사', 10));
    expect(await screen.findByText('10건 쪽 인사')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    fireEvent.click(screen.getByLabelText('페이지당 항목 수'));
    fireEvent.click(await screen.findByRole('option', { name: '20개씩' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('10건 쪽 인사')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    resized.resolve(pageOf('20건 쪽 인사', 20));
    expect(await screen.findByText('20건 쪽 인사')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });

  it('계정 전환 시 실제 KeywordFilter 에 입력만 해 둔 미제출 성명 검색어를 비우고 B 조회에 쓰지 않는다', async () => {
    mocks.getExternalHrList.mockResolvedValue(pageOf('결과 인사', 10));
    const client = createAppQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
    const view = render(
      <QueryClientProvider client={client}>
        <ExternalHrClient initialPage={pageOf('초기 인사', 10)} initialPrincipalId="operator" />
      </QueryClientProvider>,
    );

    const searchInput = await screen.findByLabelText('인사 성명');
    fireEvent.change(searchInput, { target: { value: '홍길동' } });
    expect(searchInput).toHaveValue('홍길동');

    auth.id = 'user-b';
    auth.version = 'v2';
    view.rerender(
      <QueryClientProvider client={client}>
        <ExternalHrClient initialPage={pageOf('초기 인사', 10)} initialPrincipalId="operator" />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByLabelText('인사 성명')).toHaveValue(''));
    await waitFor(() => expect(mocks.getExternalHrList).toHaveBeenLastCalledWith(expect.objectContaining({ name: '', page: 1, size: 10 })));
  });

  it.each(['2.5', 'Infinity', '-3'])('주소의 쪽 번호가 %s 처럼 1 이상의 정수가 아니면 서버가 미리 채운 1쪽을 보인다', async (raw) => {
    nav.params = new URLSearchParams({ page: raw });
    mocks.getExternalHrList.mockResolvedValue(pageOf('다른 쪽 인사', 10));
    renderList(pageOf('첫 쪽 인사', 10));
    expect(await screen.findByText('첫 쪽 인사')).toBeInTheDocument();
    expect(mocks.getExternalHrList).not.toHaveBeenCalled();
  });

  it('PII 검색어는 sessionStorage 에 저장하지 않고 0건 조회 시 복구 막대를 보인다', async () => {
    mocks.getExternalHrList.mockResolvedValue({ list: [], total: 0, page: 1, size: 10, totalPage: 0 });
    renderList(pageOf('초기 인사', 10));

    const searchInput = await screen.findByLabelText('인사 성명');
    fireEvent.change(searchInput, { target: { value: '김철수' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    expect(await screen.findByTestId('empty-recovery-bar')).toBeInTheDocument();
    expect(window.sessionStorage.length).toBe(0);
  });

  it('선택지는 필요한 쪽만 읽고 행사 검색 결과 밖의 선택을 보존한다', async () => {
    auth.permissions = ['EXT_HR_READ', 'EVENT_READ'];
    mocks.getExternalHrList.mockResolvedValue(pageOf('대상', 10));
    mocks.getEvent.mockResolvedValueOnce({ evntSn: 101, evntNm: '가을 행사' });
    mocks.getEvents
      .mockResolvedValueOnce({ list: [{ evntSn: 1, evntNm: '봄 행사' }], total: 5001 })
      .mockResolvedValueOnce({ list: [{ evntSn: 101, evntNm: '가을 행사' }], total: 5001 })
      .mockResolvedValueOnce({ list: [{ evntSn: 5001, evntNm: '겨울 행사' }], total: 1 });
    renderList(pageOf('대상', 10));
    const select = await screen.findByLabelText('참여 행사 필터');
    fireEvent.click(await screen.findByRole('button', { name: '참여 행사 다음 쪽' }));
    await screen.findByRole('option', { name: '가을 행사' });
    expect(mocks.getEvents).toHaveBeenNthCalledWith(2, { page: 2, size: 100 });
    fireEvent.change(select, { target: { value: '101' } });
    fireEvent.change(screen.getByLabelText('참여 행사 검색어'), { target: { value: ' 겨울 ' } });
    fireEvent.click(screen.getByRole('button', { name: '참여 행사 검색' }));
    await screen.findByRole('option', { name: '겨울 행사' });
    expect(mocks.getEvents).toHaveBeenLastCalledWith({ page: 1, size: 100, searchWrd: '겨울' });
    expect(select).toHaveValue('101');
    expect(screen.getByRole('option', { name: '가을 행사' })).toBeInTheDocument();
    expect(mocks.getExternalHrList).toHaveBeenLastCalledWith(expect.objectContaining({ evntSn: 101 }));
    fireEvent.click(screen.getByRole('button', { name: '참여 행사: 가을 행사 해제' }));
    expect(select).toHaveValue('');
    expect(screen.getByRole('option', { name: '겨울 행사' })).toBeInTheDocument();
    expect(screen.getByLabelText('참여 행사 검색어')).toHaveValue(' 겨울 ');
  });

  it.each([2, 5001])('행사 %i건 중 선택한 행사가 삭제되면 필터를 전체로 해제하고 1쪽으로 이동한다', async (total) => {
    if (total > 100) mocks.getEvent.mockRejectedValueOnce({ response: { status: 404 } });
    auth.permissions = ['EXT_HR_READ', 'EVENT_READ'];
    mocks.getEvents
      .mockResolvedValueOnce({
        list: [{ evntSn: 1, evntNm: '봄 행사' }, { evntSn: 2, evntNm: '가을 행사' }],
        total,
        page: 1,
        size: 100,
        totalPage: Math.ceil(total / 100),
      })
      .mockResolvedValueOnce({
        list: [{ evntSn: 2, evntNm: '가을 행사' }],
        total: total - 1,
        page: 1,
        size: 100,
        totalPage: Math.ceil((total - 1) / 100),
      });
    mocks.getExternalHrList.mockImplementation(({ page }: { page: number }) => Promise.resolve({
      list: [{ evntSn: 2, otsdHrId: `HR-${page}`, otsdHrNm: `인사 ${page}` }],
      total: 25,
      page,
      size: 10,
      totalPage: 3,
    }));

    const client = createAppQueryClient();
    // initialPage 가 채운 1쪽 캐시(staleTime 60초) 대신 삭제 후 1쪽 재조회 인자를 확인한다.
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false, staleTime: 0 } });
    const view = render(
      <QueryClientProvider client={client}>
        <ExternalHrClient initialPage={pageOf('초기 인사', 10)} />
      </QueryClientProvider>,
    );
    nav.listener = () => view.rerender(
      <QueryClientProvider client={client}>
        <ExternalHrClient initialPage={pageOf('초기 인사', 10)} />
      </QueryClientProvider>,
    );

    const select = await screen.findByLabelText('참여 행사 필터');
    await waitFor(() => expect(screen.getByRole('option', { name: '봄 행사' })).toBeInTheDocument());
    fireEvent.change(select, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getExternalHrList).toHaveBeenCalledWith(expect.objectContaining({ evntSn: 1, page: 1 })));

    act(() => {
      nav.params = new URLSearchParams('page=2');
      nav.listener?.();
    });
    await waitFor(() => expect(mocks.getExternalHrList).toHaveBeenCalledWith(expect.objectContaining({ evntSn: 1, page: 2 })));
    mocks.getExternalHrList.mockClear();
    nav.replace.mockClear();

    await act(async () => {
      await client.invalidateQueries({ queryKey: operationKeys.externalHrEventOptions });
    });

    await waitFor(() => expect(screen.getByLabelText('참여 행사 필터')).toHaveValue(''));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/admin/operation/external-hr', { scroll: false }));
    expect(mocks.getEvent).toHaveBeenCalledTimes(total > 100 ? 1 : 0);
    expect(mocks.getExternalHrList).not.toHaveBeenCalledWith(expect.objectContaining({ page: 2, evntSn: undefined }));
    await waitFor(() => {
      expect(mocks.getExternalHrList).toHaveBeenCalledWith({ name: '', page: 1, size: 10 });
    });
  });
});
