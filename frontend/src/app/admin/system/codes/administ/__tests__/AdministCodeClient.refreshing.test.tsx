import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { AdministCode } from '@/services/foundation/system/CodeAdminService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 행정 구역 코드 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(이 화면 조회의 placeholderData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 나머지 조회 기본값은 앱 것(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getAdministCodeList: vi.fn() }));

vi.mock('@/services/foundation/system/CodeAdminService', () => ({
  codeAdminService: { getAdministCodeList: mocks.getAdministCodeList },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['ADMCODE_READ'], authorizationVersion: 'v1' } }) }));
vi.mock('next/dynamic', () => ({ default: () => function TestModal() { return null; } }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { default: AdministCodeClient } = await import('../AdministCodeClient');

const BUSY_TEXT = '행정 구역 코드 목록 불러오는 중…';
const pageOf = (page: number, admdstZoneNm: string): PageResponse<AdministCode> => ({
  list: [{ admdstCd: `11000000${page}0`, admdstZoneNm, admdstSeCd: '1', upAdmdstCd: '', useYn: 'Y', version: 0 }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function renderList() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <AdministCodeClient />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '행정 구역 코드 목록' });

describe('행정 구역 코드 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<AdministCode>>();
    mocks.getAdministCodeList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 구역')) : nextPage.promise
    ));
    renderList();
    expect(await screen.findByText('첫 쪽 구역')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 구역')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 구역'));
    expect(await screen.findByText('둘째 쪽 구역')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
