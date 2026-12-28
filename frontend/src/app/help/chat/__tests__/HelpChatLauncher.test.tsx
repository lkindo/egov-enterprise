import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({
  user: null as { id: string; name: string } | null,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: authState.user }),
}));

vi.mock('../HelpChatPanel', () => ({
  HelpChatPanel: ({ onClose }: { onClose: () => void }) => (
    <div id="help-chat-dialog" role="dialog" aria-label="매뉴얼 도우미 채팅">
      <button type="button" onClick={onClose}>닫기 테스트</button>
    </div>
  ),
}));

import { HelpChatLauncher } from '../HelpChatLauncher';

describe('HelpChatLauncher', () => {
  beforeEach(() => {
    authState.user = null;
  });

  it('비로그인 상태에서는 런처 버튼을 렌더링하지 않는다', () => {
    render(<HelpChatLauncher />);
    expect(screen.queryByRole('button', { name: '매뉴얼 도우미 열기' })).toBeNull();
  });

  it('로그인 상태에서 머리글 슬롯 버튼을 인라인 렌더링하고 클릭 시에만 패널을 포털로 연다', async () => {
    authState.user = { id: 'USR_1', name: '홍길동' };
    const user = userEvent.setup();
    const { container } = render(<HelpChatLauncher />);

    const launcher = screen.getByRole('button', { name: '매뉴얼 도우미 열기' });
    expect(container).toContainElement(launcher);
    expect(launcher).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('help-chat-dialog')).toBeNull();

    await user.click(launcher);
    const dialog = await screen.findByRole('dialog', { name: '매뉴얼 도우미 채팅' });
    expect(dialog).toBeInTheDocument();
    expect(container).not.toContainElement(dialog);
    expect(screen.getByRole('button', { name: '매뉴얼 도우미 닫기' })).toHaveAttribute('aria-expanded', 'true');

    await user.click(screen.getByRole('button', { name: '닫기 테스트' }));
    expect(screen.queryByRole('dialog', { name: '매뉴얼 도우미 채팅' })).toBeNull();
    expect(screen.getByRole('button', { name: '매뉴얼 도우미 열기' })).toHaveFocus();
  });
});
