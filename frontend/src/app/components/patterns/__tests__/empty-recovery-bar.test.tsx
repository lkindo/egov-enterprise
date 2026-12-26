import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { EmptyRecoveryBar } from '../empty-recovery-bar';

describe('EmptyRecoveryBar', () => {
  it('액션도 초기화 콜백도 없으면 렌더하지 않는다', () => {
    const { container } = render(<EmptyRecoveryBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it('원인별 복구 버튼과 기본 라벨 `조건 모두 지우기` 버튼을 렌더하고 클릭 뒤 focusTargetRef 로 초점을 옮긴다', async () => {
    const user = userEvent.setup();
    const widen = vi.fn();
    const resetAll = vi.fn();

    function Wrapper() {
      const targetRef = React.useRef<HTMLInputElement>(null);
      return (
        <>
          <input ref={targetRef} aria-label="복구 포커스 대상" />
          <EmptyRecoveryBar
            actions={[{ id: 'widen', label: '전체 범위에서 찾기', onClick: widen }]}
            onResetAll={resetAll}
            focusTargetRef={targetRef}
          />
        </>
      );
    }

    render(<Wrapper />);

    const group = screen.getByRole('group', { name: '조회 조건 넓히기' });
    expect(group).toHaveAttribute('data-testid', 'empty-recovery-bar');

    await user.click(screen.getByRole('button', { name: '전체 범위에서 찾기' }));
    expect(widen).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByLabelText('복구 포커스 대상')).toHaveFocus());

    await user.click(screen.getByRole('button', { name: '조건 모두 지우기' }));
    expect(resetAll).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByLabelText('복구 포커스 대상')).toHaveFocus());
    // 조회 바의 `초기화` 와 이름이 겹치면 E2E strict 위반이 난다.
    expect(screen.queryByRole('button', { name: '초기화' })).not.toBeInTheDocument();
  });

  it('초점 대상이 닫힌 <details> 안에 있으면 summary 로 초점을 옮긴다', async () => {
    const user = userEvent.setup();
    const resetAll = vi.fn();

    function CollapsedWrapper() {
      const targetRef = React.useRef<HTMLInputElement>(null);
      return (
        <>
          <details>
            <summary>조회 조건</summary>
            <input ref={targetRef} aria-label="숨겨진 입력" />
          </details>
          <EmptyRecoveryBar onResetAll={resetAll} focusTargetRef={targetRef} />
        </>
      );
    }

    render(<CollapsedWrapper />);
    await user.click(screen.getByRole('button', { name: '조건 모두 지우기' }));
    expect(resetAll).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText('조회 조건')).toHaveFocus());
  });
});
