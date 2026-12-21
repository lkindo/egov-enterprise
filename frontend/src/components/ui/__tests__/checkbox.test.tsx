import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Checkbox, type CheckedState } from '../checkbox';

describe('Checkbox', () => {
  it('controlled 모드로 checked 상태를 토글하고 aria-checked·data-state·indicator 를 갱신한다', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    function Controlled() {
      const [checked, setChecked] = useState<CheckedState>(false);
      return (
        <Checkbox
          aria-label="동의"
          checked={checked}
          onCheckedChange={(next) => {
            onCheckedChange(next);
            setChecked(next);
          }}
        />
      );
    }

    render(<Controlled />);
    const checkbox = screen.getByRole('checkbox', { name: '동의' });
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
    expect(checkbox).toHaveAttribute('data-state', 'unchecked');
    expect(checkbox.querySelector('[data-slot="checkbox-indicator"]')).toBeNull();

    await user.click(checkbox);
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    expect(checkbox).toHaveAttribute('aria-checked', 'true');
    expect(checkbox).toHaveAttribute('data-state', 'checked');
    expect(checkbox.querySelector('[data-slot="checkbox-indicator"]')).toHaveAttribute('data-state', 'checked');

    await user.click(checkbox);
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
    expect(checkbox).toHaveAttribute('data-state', 'unchecked');
    expect(checkbox.querySelector('[data-slot="checkbox-indicator"]')).toBeNull();
  });

  it('uncontrolled 모드에서 defaultChecked 를 기준으로 상태를 토글한다', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="기본 선택" defaultChecked onCheckedChange={onCheckedChange} />);
    const checkbox = screen.getByRole('checkbox', { name: '기본 선택' });

    expect(checkbox).toHaveAttribute('aria-checked', 'true');
    expect(checkbox).toHaveAttribute('data-state', 'checked');

    await user.click(checkbox);
    expect(onCheckedChange).toHaveBeenCalledWith(false);
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
    expect(checkbox).toHaveAttribute('data-state', 'unchecked');
  });

  it('indeterminate 상태는 aria-checked="mixed"·data-state="indeterminate" 로 표시하고 클릭 시 true 로 전환한다', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="부분 선택" checked="indeterminate" onCheckedChange={onCheckedChange} />);
    const checkbox = screen.getByRole('checkbox', { name: '부분 선택' });

    expect(checkbox).toHaveAttribute('aria-checked', 'mixed');
    expect(checkbox).toHaveAttribute('data-state', 'indeterminate');
    expect(checkbox.querySelector('[data-slot="checkbox-indicator"]')).toHaveAttribute('data-state', 'indeterminate');

    await user.click(checkbox);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it('Space 키는 토글하고 Enter 키는 preventDefault() 되어 토글하지 않는다', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="키보드" defaultChecked={false} onCheckedChange={onCheckedChange} />);
    const checkbox = screen.getByRole('checkbox', { name: '키보드' });

    checkbox.focus();
    await user.keyboard(' ');
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);

    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    checkbox.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(true);
    await user.keyboard('{Enter}');
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
  });

  it('disabled 상태에서는 클릭을 차단하고 data-disabled 속성을 표시한다', () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="비활성" disabled onCheckedChange={onCheckedChange} />);
    const checkbox = screen.getByRole('checkbox', { name: '비활성' });

    expect(checkbox).toBeDisabled();
    expect(checkbox).toHaveAttribute('data-disabled', '');
    fireEvent.click(checkbox);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('연결된 label 클릭으로 checkbox 를 토글한다', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <div>
        <Checkbox id="terms-check" onCheckedChange={onCheckedChange} />
        <label htmlFor="terms-check">약관 동의</label>
      </div>,
    );

    await user.click(screen.getByText('약관 동의'));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole('checkbox', { name: '약관 동의' })).toHaveAttribute('aria-checked', 'true');
  });
});
