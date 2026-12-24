import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserSearchResult } from '@/services/business/user/UserSearchService';
import { ReportCreateForm } from '../ReportCreateForm';

const mocks = vi.hoisted(() => ({ toast: vi.fn(), picked: {} as UserSearchResult }));
vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => ({ user: { esntlId: 'ME', permissions: [] } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/user-picker', () => ({
  UserPicker: ({ isOpen, onSelect }: { isOpen: boolean; onSelect: (user: UserSearchResult) => void }) => (
    isOpen ? <button type="button" onClick={() => onSelect(mocks.picked)}>고르기</button> : null),
}));

const choose = (person: UserSearchResult) => {
  mocks.picked = person;
  fireEvent.click(screen.getByRole('button', { name: '받는 사람 추가' }));
  fireEvent.click(screen.getByRole('button', { name: '고르기' }));
};

describe('업무 보고의 받는 사람', () => {
  beforeEach(() => { mocks.toast.mockReset(); });

  it('자기 자신은 받는 사람으로 보이지 않고, 고른 다른 사람만 보낸다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<ReportCreateForm mode="create" defaultYmd="20261224" onSubmit={onSubmit} onCancel={vi.fn()} />);

    choose({ esntlId: 'ME', userNm: '나' });
    expect(mocks.toast).toHaveBeenCalledWith('자기 자신은 받는 사람으로 정할 수 없습니다.', 'info');
    expect(screen.queryByRole('list', { name: '받는 사람 목록' })).not.toBeInTheDocument();

    choose({ esntlId: 'BOSS', userNm: '박팀장' });
    expect(within(screen.getByRole('list', { name: '받는 사람 목록' })).getByText('박팀장')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^보고 제목/), { target: { value: '주간 업무' } });
    fireEvent.click(screen.getByRole('button', { name: '보고 등록' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ receiverIds: ['BOSS'] })));
  });
});
