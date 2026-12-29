import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failure, managedBox } from '@/components/business/docbox/__tests__/document-fixture';
import type * as DocumentServiceModule from '@/services/business/docbox/documentService';
import DocumentBoxesAdminClient from '../DocumentBoxesAdminClient';

const mocks = vi.hoisted(() => ({ permissions: [] as string[], getManagedBoxes: vi.fn(), getManagedBox: vi.fn(), removeBox: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/admin/operation/document-boxes', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/components/patterns/page-breadcrumb-slot', () => ({ PageBreadcrumbSlot: () => null }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'manager', esntlId: 'USR_1', authorizationVersion: '1', permissions: mocks.permissions } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => () => Promise.resolve(true) }));
vi.mock('@/components/business/docbox/DocumentBoxFormDialog', () => ({ DocumentBoxFormDialog: ({ box }: { box?: { version: number } }) => <p>{box ? `수정 창 ${box.version}` : '등록 창'}</p> }));
vi.mock('@/services/business/docbox/documentService', async (load) => ({ ...await load<typeof DocumentServiceModule>(), documentService: mocks }));

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DocumentBoxesAdminClient /></QueryClientProvider>);

describe('문서함 관리 목록', () => {
  beforeEach(() => {
    mocks.permissions = ['DOC_BOX_READ', 'DOC_BOX_CREATE', 'DOC_BOX_UPDATE'];
    mocks.getManagedBoxes.mockReset().mockResolvedValue({ list: [
      { docBoxSn: 3, docBoxNm: '영업', useYn: 'Y', limSz: 1024 ** 3, usedSz: 1536, documents: 1200, targets: 2 },
      { docBoxSn: 4, docBoxNm: '옛 자료', useYn: 'N', limSz: 1024 ** 2, usedSz: 0, documents: 0, targets: 0 },
    ], total: 2 });
    mocks.getManagedBox.mockReset().mockResolvedValue(managedBox());
  });

  it('쓰는 양과 대상 수를 보이고, 수정은 지금 상태를 다시 읽어 연다', async () => {
    show();
    const row = (await screen.findByRole('button', { name: '영업 수정' })).closest('tr') as HTMLElement;
    for (const text of ['2곳', '1,200건', '1.5 KB / 1 GB', '사용']) expect(within(row).getByText(text)).toBeInTheDocument();
    const retired = screen.getByRole('button', { name: '옛 자료 수정' }).closest('tr') as HTMLElement;
    for (const text of ['볼 사람 없음', '사용 안 함']) expect(within(retired).getByText(text)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: '영업 수정' }));
    expect(await screen.findByText('수정 창 4')).toBeInTheDocument();
    expect(mocks.getManagedBox).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByRole('button', { name: '문서함 등록' }));
    expect(await screen.findByText('등록 창')).toBeInTheDocument();
  });

  it('조회 권한만 있으면 읽는 창으로 열고, 읽지 못하면 다시 시도하게 한다', async () => {
    mocks.permissions = ['DOC_BOX_READ'];
    mocks.getManagedBox.mockRejectedValueOnce(failure(500));
    show();
    fireEvent.click(await screen.findByRole('button', { name: '영업 보기' }));
    expect(screen.queryByRole('button', { name: '문서함 등록' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /다시 시도|다시 불러오기/ }));
    const targets = await screen.findByRole('list', { name: '볼 대상 목록' });
    expect(within(targets).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['영업부 · 읽고 올리기', '박법무 (법무부) · 읽기']);
    expect(screen.queryByRole('button', { name: '문서함 삭제' })).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.getManagedBox).toHaveBeenCalledTimes(2));
  });

  it('지운 문서함은 다시 읽지 않고 창을 닫은 채 목록만 다시 읽는다', async () => {
    mocks.permissions = ['DOC_BOX_READ', 'DOC_BOX_DELETE'];
    mocks.removeBox.mockReset().mockResolvedValue(undefined);
    show();
    fireEvent.click(await screen.findByRole('button', { name: '영업 보기' }));
    fireEvent.click(await screen.findByRole('button', { name: '문서함 삭제' }));
    await waitFor(() => expect(mocks.removeBox).toHaveBeenCalledWith(3, 4));
    await waitFor(() => expect(mocks.getManagedBoxes).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.getManagedBox).toHaveBeenCalledTimes(1);
  });
});
