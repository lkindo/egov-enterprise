import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PasswordReveal } from '../password-reveal';

function renderReveal(props: { disabled?: boolean; onSubmit?: () => void } = {}) {
  render(
    <form onSubmit={(event) => { event.preventDefault(); props.onSubmit?.(); }}>
      <div className="relative">
        <PasswordReveal showLabel="비밀번호 표시" hideLabel="비밀번호 숨기기" disabled={props.disabled}>
          {(type) => <input aria-label="비밀번호" type={type} defaultValue="Secret1!" />}
        </PasswordReveal>
      </div>
    </form>,
  );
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
});
