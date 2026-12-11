import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PasswordReveal } from '../password-reveal';

function reveal(props: { disabled?: boolean; onSubmit?: () => void } = {}) {
  return (
    <form onSubmit={(event) => { event.preventDefault(); props.onSubmit?.(); }}>
      <div className="relative">
        <PasswordReveal showLabel="비밀번호 표시" hideLabel="비밀번호 숨기기" disabled={props.disabled}>
          {(type) => <input aria-label="비밀번호" type={type} defaultValue="Secret1!" />}
        </PasswordReveal>
      </div>
    </form>
  );
}

function renderReveal(props: { disabled?: boolean; onSubmit?: () => void } = {}) {
  return render(reveal(props));
}

describe('PasswordReveal', () => {
  it('처음에는 가리고, 단추를 누를 때마다 드러냄과 가림을 오간다 — 상태는 단추 이름이 말한다', () => {
    renderReveal();
    const field = screen.getByLabelText('비밀번호');
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.queryByRole('button', { name: '비밀번호 숨기기' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 표시' }));
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveValue('Secret1!');
    expect(screen.queryByRole('button', { name: '비밀번호 표시' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 숨기기' }));
    expect(field).toHaveAttribute('type', 'password');
  });

  // 폼 안에 놓이는 단추다 — type 이 빠지면 누를 때마다 폼이 제출된다.
  it('단추는 폼을 제출하지 않는다', () => {
    const onSubmit = vi.fn();
    renderReveal({ onSubmit });
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 표시' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('아이콘은 장식이라 숨기고, 잠그면 누를 수 없다', () => {
    renderReveal({ disabled: true });
    const button = screen.getByRole('button', { name: '비밀번호 표시' });
    expect(button).toBeDisabled();
    expect(screen.getByTestId('icon-eye')).toHaveAttribute('aria-hidden', 'true');
  });

  // 제출 중에는 단추가 잠겨 사용자가 스스로 가릴 수 없다 — 드러난 채 두면 응답을 기다리는 동안과 실패 뒤에 평문이 남는다.
  it('드러난 칸은 잠그는 순간 다시 가리고, 잠금이 풀려도 값은 그대로 가려진 채다', () => {
    const { rerender } = renderReveal();
    const field = screen.getByLabelText('비밀번호');
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 표시' }));
    expect(field).toHaveAttribute('type', 'text');

    rerender(reveal({ disabled: true }));
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: '비밀번호 표시' })).toBeDisabled();

    rerender(reveal());
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveValue('Secret1!');
    expect(screen.getByRole('button', { name: '비밀번호 표시' })).toBeEnabled();
  });
});
