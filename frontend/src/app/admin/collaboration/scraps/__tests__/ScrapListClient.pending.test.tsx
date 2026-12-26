import React, { act } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  confirm: vi.fn(),
  delete: vi.fn(),
  invalidateQueries: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }),
}));

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));

vi.mock('@/lib/api/client', () => ({
  default: {
    get: vi.fn(),
    delete: mocks.delete,
  },
}));

vi.mock('@/queries/scrap-query-options', () => ({
  scrapKeys: {
    all: ['scraps'],
    lists: () => ['scraps', 'list'],
    list: (params: unknown) => ['scraps', 'list', params],
  },
  scrapQueryOptions: {
    list: () => ({ queryKey: ['scraps', 'list'], queryFn: vi.fn() }),
  },
  scrapMutationOptions: {
    remove: () => ({ mutationFn: mocks.delete }),
  },
}));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, children }: { actions: React.ReactNode; children: React.ReactNode }) => <main>{actions}{children}</main>,
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data }: { columns: Array<{ accessor: (item: Record<string, unknown>, index: number) => React.ReactNode }>; data: Array<Record<string, unknown>> }) => (
    <div>
      {data.map((item, rowIndex) => (
        <div key={rowIndex}>
          {columns.map((column, columnIndex) => <React.Fragment key={columnIndex}>{column.accessor(item, rowIndex)}</React.Fragment>)}
        </div>
      ))}
    </div>
  ),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useQuery: () => ({
    data: {
      list: [{ scrapSn: 17, scrapNm: '삭제할 스크랩', scrapUrl: 'https://example.com', scrapExpln: '보존 설명' }],
      total: 1,
      totalPage: 1,
    },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useMutation: ({ mutationFn, onSuccess, onError }: any) => {
    const mutateAsync = async (value: unknown) => {
      try {
        const result = await mutationFn(value);
        onSuccess?.(result);
        return result;
      } catch (error) {
        onError?.(error);
        throw error;
      }
    };
    return {
      isPending: false,
      mutateAsync,
      mutate: (value: unknown) => { void mutateAsync(value).catch(() => undefined); },
    };
  },
}));

import ScrapListClient from '../selectScrapList/ScrapListClient';

describe('ScrapListClient delete pending contract', () => {
  it('조회 전용이면 제목·원본 주소는 남고 등록·수정·삭제 진입점은 없다', () => {
    mocks.permissions = ['SCRAP_READ'];
    render(<ScrapListClient />);
    expect(screen.getByText('삭제할 스크랩')).toBeVisible();
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.com/');
    expect(screen.queryByRole('button', { name: /신규 등록|삭제할 스크랩/ })).toBeNull();
  });

  beforeEach(() => {
    window.sessionStorage.clear();
    mocks.permissions = ['SCRAP_READ', 'SCRAP_DELETE'];
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.delete.mockResolvedValue(undefined);
  });

  it('confirm 전에 동기 선점하고 정확한 삭제 제어를 안내하며 실패 뒤 목록을 유지한다', async () => {
    const deleteMutation = mocks.delete;
    let rejectDelete!: (reason?: unknown) => void;
    deleteMutation.mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectDelete = reject;
    }));
    render(<ScrapListClient />);
    const remove = screen.getByRole('button', { name: '삭제할 스크랩 삭제' });

    act(() => {
      fireEvent.click(remove);
      fireEvent.click(remove);
    });

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(deleteMutation).toHaveBeenCalledTimes(1));
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    expect(remove).toHaveAccessibleName('삭제할 스크랩 삭제 중');

    rejectDelete(new Error('스크랩 목록 삭제 오류'));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('스크랩 목록 삭제 오류', 'error'));
    expect(screen.getByText('삭제할 스크랩')).toBeInTheDocument();
    expect(remove).not.toBeDisabled();
    expect(remove).not.toHaveAttribute('aria-busy');
  });

  it('서버 사유 없는 전송 오류는 원문 대신 과업 문구로 알린다', async () => {
    mocks.delete.mockRejectedValueOnce(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    render(<ScrapListClient />);

    fireEvent.click(screen.getByRole('button', { name: '삭제할 스크랩 삭제' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('삭제에 실패했습니다.', 'error'));
    expect(mocks.toast).not.toHaveBeenCalledWith('Network Error', 'error');
  });
});
