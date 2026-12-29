import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DocumentServiceModule from '@/services/business/docbox/documentService';
import { DocumentBoxFormDialog } from '../DocumentBoxFormDialog';
import { managedBox } from './document-fixture';

const mocks = vi.hoisted(() => ({ updateBox: vi.fn(), searchAssignableUsers: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'manager', authorizationVersion: '1', permissions: ['DOC_BOX_READ', 'DOC_BOX_UPDATE'] } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/business/user/UserSearchService', () => ({ userSearchService: { searchAssignableUsers: mocks.searchAssignableUsers } }));
vi.mock('@/services/business/docbox/documentService', async (load) => ({ ...await load<typeof DocumentServiceModule>(), documentService: { updateBox: mocks.updateBox } }));

describe('문서함의 볼 사람 검색', () => {
  beforeEach(() => { mocks.updateBox.mockReset().mockResolvedValue(undefined); mocks.searchAssignableUsers.mockReset().mockResolvedValue([{ esntlId: 'USR_5', userNm: '이영업', deptNm: '영업부' }]); });

  // 검색 창의 폼이 저장 폼의 React 트리 안에 있으면, 화면에서는 떨어져 있어도 검색의 제출 이벤트가 저장까지 올라간다.
  it('저장할 수 있는 상태에서 검색해도 저장하지 않고, 고른 사람을 대상에 넣는다', async () => {
    render(<QueryClientProvider client={new QueryClient()}><DocumentBoxFormDialog box={managedBox()} onClose={vi.fn()} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '사람 추가' }));
    const keyword = await screen.findByRole('textbox', { name: '사용자 검색어 입력' });
    fireEvent.change(keyword, { target: { value: '이영업' } });
    fireEvent.submit(keyword.closest('form') as HTMLFormElement);
    fireEvent.click(await screen.findByRole('button', { name: '사용자 선택: 이영업' }));
    await waitFor(() => expect(within(screen.getByRole('list', { name: '볼 대상 목록' })).getByText('이영업 (영업부)')).toBeInTheDocument());
    expect(mocks.updateBox).not.toHaveBeenCalled();
  });
});
