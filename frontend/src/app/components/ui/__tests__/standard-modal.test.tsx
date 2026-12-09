vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { StandardModal } from '../standard-modal';

/**
 * StandardModal 계약 테스트.
 *
 * 종전 이 파일은 `expect(true).toBe(true)` 한 줄이었다. "Shadcn Dialog 는 포털로 렌더되니
 * 컴포넌트 호출 존재만 확인한다"는 주석이 붙어 있었지만, StandardModal 은 Shadcn Dialog 를
 * 쓰지 않는다 — react-dom 의 createPortal 로 document.body 에 직접 렌더한다.
 * 그리고 포털 대상이 document.body 이므로 RTL 의 screen 쿼리(document.body 기준)로
 * 그대로 관측된다. 즉 검증을 포기할 이유가 애초에 없었고, 그 결과 이 파일은
 * 컴포넌트가 무엇을 하든 항상 green 인 거짓 안전감만 제공했다.
 */

afterEach(() => {
  // 스크롤 잠금은 body 전역 상태라 테스트 간 누수를 막는다.
  document.body.style.overflow = '';
});

/** 닫기 버튼 — 헤더의 X 아이콘을 감싼 버튼(lucide 는 setup 에서 span 으로 모킹된다). */
function getCloseButton() {
  const button = screen.getByTestId('icon-x').closest('button');
  expect(button).not.toBeNull();
  return button as HTMLButtonElement;
}

describe('StandardModal', () => {
  it('isOpen=true 이면 제목과 children 을 렌더한다', () => {
    render(
      <StandardModal isOpen onClose={() => { }} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '기본 제목' })).toBeInTheDocument();
    expect(screen.getByText('본문 내용')).toBeInTheDocument();
  });

  it('isOpen=false 이면 아무것도 렌더하지 않는다', () => {
    render(
      <StandardModal isOpen={false} onClose={() => { }} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('본문 내용')).not.toBeInTheDocument();
    expect(screen.queryByText('기본 제목')).not.toBeInTheDocument();
  });

  it('열림/닫힘 전환이 DOM 에 반영된다', () => {
    const { rerender } = render(
      <StandardModal isOpen onClose={() => { }} title="전환 제목">
        <div>본문 내용</div>
      </StandardModal>
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    rerender(
      <StandardModal isOpen={false} onClose={() => { }} title="전환 제목">
        <div>본문 내용</div>
      </StandardModal>
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('모달 역할·라벨 등 접근성 속성을 갖춘다', () => {
    render(
      <StandardModal isOpen onClose={() => { }} title="접근성 제목">
        <div>본문 내용</div>
      </StandardModal>
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-label', '접근성 제목');
  });

  it('닫기 버튼을 누르면 onClose 를 호출한다', async () => {
    const onClose = vi.fn();
    render(
      <StandardModal isOpen onClose={onClose} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );

    await userEvent.click(getCloseButton());

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('배경(backdrop)을 누르면 onClose 를 호출한다', () => {
    const onClose = vi.fn();
    render(
      <StandardModal isOpen onClose={onClose} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );

    // 배경은 role 도 라벨도 없는 순수 오버레이라 구조로만 지목할 수 있다.
    // (포털 루트의 첫 자식 = 오버레이, 둘째 = role="dialog" 패널)
    const backdrop = screen.getByRole('dialog').parentElement?.firstElementChild;
    expect(backdrop).toBeTruthy();
    fireEvent.pointerDown(backdrop as Element, { button: 0, ctrlKey: false });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closeDisabled이면 X·배경 outside·Escape 닫기 요청을 모두 차단한다', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <StandardModal isOpen closeDisabled onClose={onClose} title="저장 중인 모달">
        <button type="button">보존할 작성 내용</button>
      </StandardModal>
    );
    const dialog = screen.getByRole('dialog', { name: '저장 중인 모달' });
    const close = getCloseButton();
    const backdrop = dialog.parentElement?.firstElementChild;
    expect(backdrop).toBeTruthy();
    expect(close).toBeDisabled();

    await user.click(close);
    fireEvent.pointerDown(backdrop as Element, { button: 0, ctrlKey: false });
    screen.getByRole('button', { name: '보존할 작성 내용' }).focus();
    await user.keyboard('{Escape}');

    expect(onClose).not.toHaveBeenCalled();
    expect(dialog).toBeVisible();
    expect(screen.getByText('보존할 작성 내용')).toBeVisible();
  });

  it('closeDisabled가 아니면 Escape 닫기 요청을 정상 전달한다', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <StandardModal isOpen onClose={onClose} title="닫을 수 있는 모달">
        <div>본문 내용</div>
      </StandardModal>
    );

    getCloseButton().focus();
    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('본문 클릭은 onClose 를 호출하지 않는다', async () => {
    const onClose = vi.fn();
    render(
      <StandardModal isOpen onClose={onClose} title="기본 제목">
        <button type="button">본문 버튼</button>
      </StandardModal>
    );

    await userEvent.click(screen.getByRole('button', { name: '본문 버튼' }));

    expect(onClose).not.toHaveBeenCalled();
  });

  it('footer 는 전달됐을 때만 렌더한다', () => {
    const { rerender } = render(
      <StandardModal isOpen onClose={() => { }} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();

    rerender(
      <StandardModal
        isOpen
        onClose={() => { }}
        title="기본 제목"
        footer={<button type="button">저장</button>}
      >
        <div>본문 내용</div>
      </StandardModal>
    );
    expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument();
  });

  it('maxWidth 를 대응하는 폭 클래스로 매핑한다', () => {
    render(
      <StandardModal isOpen onClose={() => { }} title="기본 제목" maxWidth="3xl">
        <div>본문 내용</div>
      </StandardModal>
    );

    expect(screen.getByRole('dialog')).toHaveClass('max-w-3xl');
  });

  it('maxWidth 기본값은 md 다', () => {
    render(
      <StandardModal isOpen onClose={() => { }} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );

    expect(screen.getByRole('dialog')).toHaveClass('max-w-md');
  });

  it('긴 제목은 머리글을 늘려 줄을 바꾸고, 한 줄 제목의 머리글은 최소 높이(44px) 그대로다', () => {
    render(
      <StandardModal isOpen onClose={() => { }} title="긴 제목">
        <div>본문 내용</div>
      </StandardModal>
    );

    const title = screen.getByRole('heading', { name: '긴 제목' });
    const header = title.parentElement!;
    // 고정 높이(h-11)면 두 줄 제목의 위쪽이 창의 overflow-hidden 에 잘린다.
    expect(header).toHaveClass('min-h-11');
    expect(header).not.toHaveClass('h-11');
    // 세로 여백을 머리글에 두면 닫기 단추 높이에 더해져 한 줄 제목의 머리글도 커진다 — 여백은 제목이 갖는다.
    expect(header.className).not.toMatch(/(^|\s)py-/);
    // min-w-0 이 없으면 끊을 수 없는 긴 낱말이 닫기 단추를 창 밖으로 밀어낸다.
    expect(title).toHaveClass('min-w-0', 'py-2', 'leading-snug', 'break-words');
    // 모바일 브라우저 도구줄이 보이는 동안에도 창 높이 상한이 보이는 화면 안이다.
    expect(screen.getByRole('dialog')).toHaveClass('max-h-[calc(100dvh-2rem)]');
  });

  it('열려 있는 동안 body 스크롤을 잠그고 닫히면 되돌린다', () => {
    const { rerender } = render(
      <StandardModal isOpen onClose={() => { }} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );
    expect(document.body.style.overflow).toBe('hidden');

    rerender(
      <StandardModal isOpen={false} onClose={() => { }} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );
    expect(document.body.style.overflow).toBe('unset');
  });

  it('언마운트되면 body 스크롤 잠금을 해제한다', () => {
    const { unmount } = render(
      <StandardModal isOpen onClose={() => { }} title="기본 제목">
        <div>본문 내용</div>
      </StandardModal>
    );
    expect(document.body.style.overflow).toBe('hidden');

    unmount();

    // 잠금을 남긴 채 사라지면 페이지 전체가 스크롤 불가로 굳는다.
    expect(document.body.style.overflow).toBe('unset');
  });
});
