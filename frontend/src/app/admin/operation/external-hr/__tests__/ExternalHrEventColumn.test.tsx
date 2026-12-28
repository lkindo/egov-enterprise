/** 목록의 행사명은 선택지의 현재 쪽과 독립적이다. 이름을 모르는 행에서는 식별자를 보존한다. */

import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getEvents: vi.fn(),
  getExternalHrList: vi.fn(),
  createExternalHr: vi.fn(),
  toast: vi.fn(),
}));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 쓰기 권한을 모두 가진 관리자로 렌더한다.
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['EXT_HR_READ', 'EXT_HR_CREATE', 'EXT_HR_UPDATE', 'EXT_HR_DELETE', 'EVENT_READ'], authorizationVersion: 'v1' } }) }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/operation/external-hr',
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/hooks/use-debounced-value', () => ({ useDebouncedValue: (v: string) => v }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock('@/app/components/patterns/keyword-filter', () => ({ KeywordFilter: () => <div /> }));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data }: {
    columns: Array<{ header: string; accessor: (item: Record<string, unknown>, index?: number) => ReactNode }>;
    data: Array<Record<string, unknown>>;
  }) => (
    <div>
      <div data-testid="headers">{columns.map((c) => c.header).join('|')}</div>
      {data.map((item, row) => (
        <div key={row}>{columns.map((column, index) => (
          <span key={`${row}-${index}`}>{column.accessor(item, row)}</span>
        ))}</div>
      ))}
    </div>
  ),
}));
vi.mock('@/services/foundation/operation/eventService', () => ({
  eventService: { getEvents: (...args: unknown[]) => mocks.getEvents(...args) },
}));
vi.mock('@/services/foundation/operation/ExternalHrAdminService', () => ({
  externalHrAdminService: {
    getExternalHrList: (...args: unknown[]) => mocks.getExternalHrList(...args),
    createExternalHr: (...args: unknown[]) => mocks.createExternalHr(...args),
  },
}));

import ExternalHrClient from '../ExternalHrClient';

const PERSON = {
  otsdHrSn: 1,
  evntSn: 7,
  otsdHrNm: '홍길동',
  ogdpInstNm: '한국대학교',
  telno: '010-0000-0000',
  eml: 'hong@example.com',
};

const page = (list: Record<string, unknown>[]) => ({
  list, total: list.length, page: 1, size: 10, totalPage: 1,
});

function renderClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ExternalHrClient initialPage={page([PERSON]) as never} />
    </QueryClientProvider>,
  );
}

describe('외부인사 목록 — 소속 행사 열', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getExternalHrList.mockResolvedValue(page([PERSON]));
    mocks.getEvents.mockResolvedValue({
      list: [{ evntSn: 7, evntNm: '가을 워크숍' }], total: 1, totalPage: 1,
    });
  });

  it('소속 행사 열이 있다 — 종전에는 목록에서 확인할 방법이 없었다', async () => {
    renderClient();

    const headers = (await screen.findByTestId('headers')).textContent?.split('|') ?? [];
    expect(headers).toContain('소속 행사');
  });

  it('행사 번호를 행사명으로 옮겨 보여 준다', async () => {
    renderClient();

    expect(await screen.findByText('가을 워크숍')).toBeVisible();
    // [ADR-0036] 선택지·사전은 서버 상한(100) 크기로 1페이지부터 읽는다 — 종전 size 200 은 이제 400 이다.
    expect(mocks.getEvents).toHaveBeenCalledWith({ page: 1, size: 100 });
    expect(mocks.getEvents).not.toHaveBeenCalledWith(expect.objectContaining({ size: 200 }));
  });

  it('5,001건에서도 다른 쪽의 행사명을 표시하고 요청한 첫 쪽만 읽는다', async () => {
    const person = { ...PERSON, evntSn: 9101, evntNm: '백한 번째 행사' };
    mocks.getExternalHrList.mockResolvedValue(page([person]));
    mocks.getEvents.mockResolvedValue({ list: [{ evntSn: 1, evntNm: '첫 행사' }], total: 5001 });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ExternalHrClient initialPage={page([person]) as never} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('백한 번째 행사')).toBeVisible();
    expect(mocks.getEvents).toHaveBeenCalledWith({ page: 1, size: 100 });
    expect(mocks.getEvents).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('행사 #9101')).not.toBeInTheDocument();
  });

  it('이름을 모르면 번호를 그대로 보여 준다 — "미지정" 으로 지어내지 않는다', async () => {
    /*
     * 선택지 조회는 전량을 따라가지만(ADR-0036) 그 사이 새로 생긴 행사는 사전에 없을 수 있다 — 그래도 FK 가
     * 실재를 보장하므로 '미지정' 은 거짓이다. 번호를 보여 주면 행사 관리 화면에서 대조할 수 있다.
     */
    mocks.getEvents.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    renderClient();

    expect(await screen.findByText('행사 #7')).toBeVisible();
    expect(screen.queryByText('행사 미지정')).not.toBeInTheDocument();
  });

  it('행사 번호 자체가 없을 때만 값 없음으로 표시한다', async () => {
    const noEvent = { ...PERSON, evntSn: undefined };
    mocks.getExternalHrList.mockResolvedValue(page([noEvent]));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ExternalHrClient initialPage={page([noEvent]) as never} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('headers')).toBeInTheDocument());
    expect(screen.queryByText(/행사 #/)).not.toBeInTheDocument();
  });

  it('initialEvents 가 전달되면 행사 목록 재조회 완료 전에도 즉시 행사명을 표시한다', () => {
    mocks.getEvents.mockReturnValue(new Promise(() => {}));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ExternalHrClient
          initialPage={page([PERSON]) as never}
          initialEvents={{ list: [{ evntSn: 7, evntNm: 'SSR 워크숍' }], total: 1 }}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText('SSR 워크숍')).toBeVisible();
    expect(screen.queryByText('행사 #7')).not.toBeInTheDocument();
  });
});
