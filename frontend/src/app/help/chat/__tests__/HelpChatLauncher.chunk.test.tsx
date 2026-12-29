import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

const chunk = vi.hoisted(() => ({ broken: true }));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'USR_1', name: '홍길동', authorizationVersion: 'v1' } }),
}));

vi.mock('../HelpChatPanel', () => ({
  get HelpChatPanel() {
    if (chunk.broken) throw new Error('chunk');
    return function FakePanel() { return <p>대화 창</p>; };
  },
}));

import { HelpChatLauncher } from '../HelpChatLauncher';

it('창을 받지 못해 안내를 닫았어도 다시 열면 새로 받는다', async () => {
  const user = userEvent.setup();
  render(<HelpChatLauncher />);
  await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
  expect(await screen.findByText('매뉴얼 도우미 화면을 불러오지 못했습니다.')).toBeVisible();

  await user.click(screen.getByRole('button', { name: '닫기' }));
  expect(screen.getByRole('button', { name: '매뉴얼 도우미 열기' })).toHaveFocus();
  chunk.broken = false;
  await user.click(screen.getByRole('button', { name: '매뉴얼 도우미 열기' }));
  expect(await screen.findByText('대화 창')).toBeVisible();
});
