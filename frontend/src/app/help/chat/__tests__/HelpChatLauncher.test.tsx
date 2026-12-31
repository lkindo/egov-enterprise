import { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({
  user: null as { id: string; name: string; authorizationVersion?: string } | null,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: authState.user }),
}));

vi.mock('../HelpChatPanel', () => ({
  HelpChatPanel: function FakePanel({ isOpen, side, onSideChange, onClose }: {
    isOpen: boolean; side: 'left' | 'right'; onSideChange: (side: 'left' | 'right') => void; onClose: () => void;
  }) {
    const [talk, setTalk] = useState('대화 없음');
    return (
      <div id="help-chat-dialog" role="dialog" aria-label="매뉴얼 도우미 채팅" data-open={isOpen}>
        <p>{talk}</p>
        <button type="button" onClick={() => setTalk('나눈 대화')}>질문 테스트</button>
        <button type="button" onClick={() => onSideChange(side === 'right' ? 'left' : 'right')}>옮기기 테스트</button>
        <button type="button" onClick={onClose}>닫기 테스트</button>
      </div>
    );
  },
}));

import { HelpChatLauncher } from '../HelpChatLauncher';
import { openHelpChat } from '../help-chat-channel';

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

  it('닫았다 다시 열면 나누던 대화가 이어지고, 다른 계정으로 바뀌면 남지 않는다', async () => {
    authState.user = { id: 'USR_1', name: '홍길동' };
    const user = userEvent.setup();
    const { rerender } = render(<HelpChatLauncher />);
    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
    await user.click(await screen.findByRole('button', { name: '질문 테스트' }));

    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 닫기' }));
    expect(screen.getByText('나눈 대화')).not.toBeVisible();
    expect(document.getElementById('help-chat-dialog')).toHaveAttribute('data-open', 'false');
    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
    expect(screen.getByText('나눈 대화')).toBeVisible();

    authState.user = { id: 'USR_2', name: '김철수' };
    rerender(<HelpChatLauncher />);
    expect(document.getElementById('help-chat-dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
    expect(await screen.findByText('대화 없음')).toBeVisible();
  });

  it('같은 계정이라도 권한이 바뀌면 앞서 나눈 대화가 남지 않는다', async () => {
    authState.user = { id: 'USR_1', name: '홍길동', authorizationVersion: 'v1' };
    const user = userEvent.setup();
    const { rerender } = render(<HelpChatLauncher />);
    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
    await user.click(await screen.findByRole('button', { name: '질문 테스트' }));
    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 닫기' }));

    authState.user = { id: 'USR_1', name: '홍길동', authorizationVersion: 'v2' };
    rerender(<HelpChatLauncher />);
    expect(screen.queryByText('나눈 대화')).toBeNull();
    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
    expect(await screen.findByText('대화 없음')).toBeVisible();
  });

  it('왼쪽으로 옮기면 접히는 메뉴 옆에 서고, 닫았다 열어도 그 자리에 있다', async () => {
    authState.user = { id: 'USR_1', name: '홍길동' };
    const user = userEvent.setup();
    render(<HelpChatLauncher />);
    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
    const dock = (await screen.findByRole('dialog')).parentElement!;
    expect(dock).toHaveClass('right-5');

    await user.click(screen.getByRole('button', { name: '옮기기 테스트' }));
    expect(dock).toHaveClass('left-5', 'lg:left-[calc(var(--app-sidebar-inset)+1.25rem)]');
    expect(dock).not.toHaveClass('right-5');

    await user.click(screen.getByRole('button', { name: '닫기 테스트' }));
    await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
    expect(dock).toBeVisible();
    expect(dock).toHaveClass('left-5');
  });

  it('외부 트리거(openHelpChat)로 열면 닫을 때 해당 버튼으로 초점을 돌려준다', async () => {
    authState.user = { id: 'USR_1', name: '홍길동' };
    const user = userEvent.setup();
    render(
      <>
        <button type="button">모바일 매뉴얼 도우미</button>
        <HelpChatLauncher />
      </>,
    );
    const mobileButton = screen.getByRole('button', { name: '모바일 매뉴얼 도우미' });

    act(() => {
      openHelpChat(mobileButton);
    });
    expect(await screen.findByRole('dialog', { name: '매뉴얼 도우미 채팅' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: '닫기 테스트' }));
    expect(screen.queryByRole('dialog', { name: '매뉴얼 도우미 채팅' })).toBeNull();
    expect(mobileButton).toHaveFocus();
  });
});
