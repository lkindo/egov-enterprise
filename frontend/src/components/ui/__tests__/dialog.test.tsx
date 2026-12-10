import { useEffect, useRef, useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

// 전역 대역(vitest.setup.ts)의 DialogContent 는 초점 처리기를 무시한다 — 실제 Radix 로 본다.
vi.unmock('@/components/ui/dialog');

function ControlledDialog({
  onCloseAutoFocus,
  moveFocusOnClose = false,
}: {
  onCloseAutoFocus?: (event: Event) => void;
  moveFocusOnClose?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const elsewhere = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    // 내용이 빠진 뒤, Radix 의 닫힘 초점 처리(setTimeout)보다 먼저 다른 단추로 초점을 옮긴다.
    if (wasOpen.current && !open && moveFocusOnClose) elsewhere.current?.focus();
    wasOpen.current = open;
  }, [open, moveFocusOnClose]);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>창 열기</button>
      <button type="button" ref={elsewhere}>다른 단추</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogHeader>
            <DialogTitle>제어형 창</DialogTitle>
            <DialogDescription>설명</DialogDescription>
          </DialogHeader>
          <input aria-label="이름" />
        </DialogContent>
      </Dialog>
    </>
  );
}

async function openAndEscape(user: ReturnType<typeof userEvent.setup>) {
  const opener = screen.getByRole('button', { name: '창 열기' });
  await user.click(opener);
  const dialog = await screen.findByRole('dialog', { name: '제어형 창' });
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  return opener;
}

describe('DialogContent 닫힘 뒤 초점', () => {
  it('트리거 없는 제어형 대화상자를 닫으면 연 단추로 초점이 돌아온다', async () => {
    const user = userEvent.setup();
    render(<ControlledDialog />);

    const opener = await openAndEscape(user);

    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('호출자가 onCloseAutoFocus 에서 preventDefault 하면 초점을 옮기지 않는다', async () => {
    const user = userEvent.setup();
    const onCloseAutoFocus = vi.fn((event: Event) => event.preventDefault());
    render(<ControlledDialog onCloseAutoFocus={onCloseAutoFocus} />);

    const opener = await openAndEscape(user);

    await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1));
    expect(opener).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it('닫는 동안 다른 곳으로 옮겨진 초점은 연 단추로 되돌리지 않는다', async () => {
    const user = userEvent.setup();
    const onCloseAutoFocus = vi.fn();
    render(<ControlledDialog onCloseAutoFocus={onCloseAutoFocus} moveFocusOnClose />);

    const opener = await openAndEscape(user);

    await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: '다른 단추' })).toHaveFocus();
    expect(opener).not.toHaveFocus();
  });

  it('DialogTrigger 로 연 대화상자는 기본 닫기 단추로 닫아도 트리거로 초점이 돌아온다', async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>트리거로 열기</DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>트리거 창</DialogTitle>
            <DialogDescription>설명</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );
    const trigger = screen.getByRole('button', { name: '트리거로 열기' });

    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '트리거 창' });
    await user.click(within(dialog).getByRole('button', { name: /닫기/ }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('초점이 다른 입력에 있는 채 DialogTrigger 로 열어도, 닫으면 직전 초점이 아니라 트리거로 돌아온다', async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="검색어" />
        <Dialog>
          <DialogTrigger>트리거로 열기</DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>트리거 창</DialogTitle>
              <DialogDescription>설명</DialogDescription>
            </DialogHeader>
          </DialogContent>
        </Dialog>
      </>,
    );
    const search = screen.getByRole('textbox', { name: '검색어' });
    const trigger = screen.getByRole('button', { name: '트리거로 열기' });

    // fireEvent.click 은 초점을 옮기지 않는다 — 열릴 때의 활성 요소(검색어)와 실제 트리거가 갈린다.
    search.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '트리거 창' });
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(search).not.toHaveFocus();
  });
});

describe('DialogContent 기본 모양', () => {
  it('기본 닫기는 32px 유령 단추이고, 내용 상자는 화면 높이 안에서 스크롤되며 머리글은 닫기 자리를 비운다', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>기본 창</DialogTitle>
            <DialogDescription>설명</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: '기본 창' });
    const close = within(dialog).getByRole('button', { name: /닫기/ });

    // 호출부가 [&>[data-slot=dialog-close]] 로 색을 맞추므로 내용 상자의 직계 자식이고 표지가 남아야 한다.
    expect(close).toHaveAttribute('data-slot', 'dialog-close');
    expect(close.parentElement).toBe(dialog);
    expect(close).toHaveAttribute('data-variant', 'ghost');
    expect(close).toHaveAttribute('data-size', 'icon-sm');
    expect(close).not.toHaveClass('opacity-70');
    expect(dialog).toHaveClass('max-h-[calc(100dvh-2rem)]', 'overflow-y-auto');
    expect(dialog.querySelector('[data-slot="dialog-header"]')).toHaveClass('pr-8');
  });

  it('호출부가 준 높이·넘침 클래스가 기본 상한을 이긴다', () => {
    render(
      <Dialog open>
        <DialogContent className="max-h-[90vh] overflow-hidden">
          <DialogHeader className="p-8">
            <DialogTitle>호출부 창</DialogTitle>
            <DialogDescription>설명</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: '호출부 창' });

    expect(dialog).toHaveClass('max-h-[90vh]', 'overflow-hidden');
    expect(dialog).not.toHaveClass('max-h-[calc(100dvh-2rem)]');
    expect(dialog).not.toHaveClass('overflow-y-auto');
    expect(dialog.querySelector('[data-slot="dialog-header"]')).not.toHaveClass('pr-8');
  });

  // 밝은 막은 창 면과 1:1 로 붙어 창이 떠 보이지 않는다. 다크는 40% 면 muted 패널 위 창 면이 1.00 이 되어 60% 로 둔다.
  it('배경막은 흐림 없는 어두운 막이다', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>막 확인</DialogTitle>
          <DialogDescription>설명</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');

    expect(overlay).toHaveClass('bg-black/40', 'dark:bg-black/60');
    expect(overlay).not.toHaveClass('backdrop-blur-sm');
    expect(overlay).not.toHaveClass('bg-background/80');
  });
});
