import { useEffect, useRef, useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AppNotificationDrawer } from '../app-notification-drawer';

/**
 * [2026-10-01] 드로어 필터는 사실(읽음 여부)로만 거른다. 종전의 '보안·시스템·활동' 은 제목 글자로 추측한 분류를
 * 불러온 최근 알림 안에서만 적용해, '보안' 탭이 비면 보안 알림이 전혀 없는 것처럼 읽혔다.
 */
describe('AppNotificationDrawer 필터', () => {
  const handlers = { onClose: vi.fn(), onMarkRead: vi.fn(), onMarkAllRead: vi.fn(), onDelete: vi.fn() };
  const notifications = [
    { id: 1, title: '비밀번호가 변경되었습니다', message: '', time: '', isRead: true, type: 'SECURITY' as const },
    { id: 2, title: '새 쪽지', message: '', time: '', isRead: false, type: 'ACTIVITY' as const },
  ];

  it('추측 분류 탭 없이 전체·읽지 않음만 두고, 범위가 최근 알림임을 말한다', async () => {
    render(<AppNotificationDrawer isOpen notifications={notifications} {...handlers} />);
    expect(screen.queryByRole('button', { name: '보안' })).toBeNull();
    expect(screen.queryByRole('button', { name: '시스템' })).toBeNull();
    expect(screen.getByText('최근 알림')).toBeInTheDocument();

    const unread = screen.getByRole('button', { name: '읽지 않음' });
    await userEvent.click(unread);
    expect(unread).toHaveAttribute('aria-pressed', 'true');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('새 쪽지')).toBeInTheDocument();
    expect(within(dialog).queryByText('비밀번호가 변경되었습니다')).toBeNull();
  });

  it('읽지 않은 최근 알림이 없으면 전체가 아니라 최근 알림 범위라고 말한다', async () => {
    render(<AppNotificationDrawer isOpen notifications={[notifications[0]!]} {...handlers} />);
    await userEvent.click(screen.getByRole('button', { name: '읽지 않음' }));
    expect(screen.getByText('최근 알림 가운데 읽지 않은 알림이 없습니다')).toBeInTheDocument();
  });

  // 서랍 뒤 막은 공용 대화상자 막과 같은 어두운 막이다 — 밝은 막·흐림을 쓰지 않는다.
  it('배경막은 흐림 없는 어두운 막이다', () => {
    render(<AppNotificationDrawer isOpen notifications={notifications} {...handlers} />);
    // 서랍 본문은 right-0 top-0 bottom-0 이라 inset-0 은 막 하나다.
    const overlay = document.querySelector('.fixed.inset-0[data-state="open"]');
    expect(overlay).toHaveClass('bg-black/40', 'dark:bg-black/60');
    expect(overlay).not.toHaveClass('backdrop-blur-sm');
    expect(overlay).not.toHaveClass('bg-background/80');
  });
});

/**
 * 서랍은 Radix Trigger 없이 머리글 벨이 상태로 연다. Radix 는 닫힐 때 Trigger 로만 초점을 되돌리므로, 서랍이 연 요소를
 * 기억했다가 초점이 문서 바닥으로 떨어졌을 때만 되돌린다 — 다음 Tab 이 문서 처음부터 시작하지 않게.
 */
describe('AppNotificationDrawer 닫힘 뒤 초점', () => {
  const handlers = { onMarkRead: vi.fn(), onMarkAllRead: vi.fn(), onDelete: vi.fn() };

  function DrawerHarness({ moveFocusOnClose = false }: { moveFocusOnClose?: boolean }) {
    const [open, setOpen] = useState(false);
    const elsewhereRef = useRef<HTMLButtonElement>(null);
    const wasOpen = useRef(false);
    useEffect(() => {
      if (open) {
        wasOpen.current = true;
        return;
      }
      if (wasOpen.current && moveFocusOnClose) elsewhereRef.current?.focus();
    }, [open, moveFocusOnClose]);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>알림 열기</button>
        <button type="button" ref={elsewhereRef}>다른 곳</button>
        <AppNotificationDrawer isOpen={open} notifications={[]} {...handlers} onClose={() => setOpen(false)} />
      </>
    );
  }

  it('닫히면 서랍을 연 단추로 초점을 되돌린다', async () => {
    render(<DrawerHarness />);
    const opener = screen.getByRole('button', { name: '알림 열기' });
    await userEvent.click(opener);
    await screen.findByRole('dialog');

    await userEvent.click(screen.getByTestId('e2e-drawer-close'));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('닫는 쪽이 초점을 다른 곳에 두었으면 연 단추로 빼앗지 않는다', async () => {
    render(<DrawerHarness moveFocusOnClose />);
    await userEvent.click(screen.getByRole('button', { name: '알림 열기' }));
    await screen.findByRole('dialog');

    await userEvent.click(screen.getByTestId('e2e-drawer-close'));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Radix 의 닫힘 뒤 초점 처리는 setTimeout(0) 뒤에 돈다 — 그 뒤까지 기다려 본다.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByRole('button', { name: '다른 곳' })).toHaveFocus();
  });
});
