import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DepartmentForm } from '../DepartmentForm';

/**
 * [2026-09-26 DIP C5] 등록 폼에서 상위 부서를 고른다.
 * 종전에는 새 부서가 늘 최상위로 만들어져, 하위로 두려면 조직 구조에서 다시 끌어야 했다.
 */
const OPTIONS = [
  { ognzId: 'D-1', label: '본부' },
  { ognzId: 'D-2', label: '　개발팀' },
];

describe('DepartmentForm 상위 부서', () => {
  it('등록은 고른 상위 부서를 함께 보낸다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<DepartmentForm mode="create" parentOptions={OPTIONS} onSubmit={onSubmit} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByRole('textbox', { name: /부서 명칭/ }), { target: { value: '신규팀' } });
    fireEvent.change(screen.getByRole('combobox', { name: '상위 부서' }), { target: { value: 'D-2' } });
    fireEvent.click(screen.getByRole('button', { name: /부서 등록/ }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ ognzNm: '신규팀', upOgnzId: 'D-2' })));
  });

  it('고르지 않으면 최상위로 등록한다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<DepartmentForm mode="create" parentOptions={OPTIONS} onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(screen.getByRole('combobox', { name: '상위 부서' })).toHaveValue('');
    fireEvent.change(screen.getByRole('textbox', { name: /부서 명칭/ }), { target: { value: '최상위팀' } });
    fireEvent.click(screen.getByRole('button', { name: /부서 등록/ }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ upOgnzId: '' })));
  });

  it('수정은 계층을 바꾸지 않으므로 상위 부서를 묻지 않는다', () => {
    render(<DepartmentForm mode="edit" initialData={{ ognzNm: '기존팀' }} parentOptions={OPTIONS} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole('combobox', { name: '상위 부서' })).not.toBeInTheDocument();
  });
});

describe('DepartmentForm 단추·설명 칸 표시', () => {
  it('다크에서는 surface-inverse 가 창 바탕과 같아 주 단추가 primary 면을 쓰고, 설명 칸은 키보드 초점 고리를 보인다', () => {
    render(<DepartmentForm mode="create" onSubmit={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByRole('button', { name: /부서 등록/ })).toHaveClass(
      'dark:bg-primary', 'dark:text-primary-foreground', 'hover:bg-primary', 'hover:text-primary-foreground',
    );
    // 취소는 중립 호버다 — 반전 면(surface-inverse)이면 호버 때 옆 주 단추의 평상 면과 같아진다.
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(cancel).toHaveClass('hover:bg-muted', 'hover:text-foreground');
    expect(cancel).not.toHaveClass('hover:bg-surface-inverse');
    // 다크도 같은 중립 호버다 — 다크의 accent 는 muted 와 다른 색이라, 남으면 다크 호버만 다른 면이 된다.
    expect(cancel).not.toHaveClass('dark:hover:bg-accent');
    expect(cancel).not.toHaveClass('dark:hover:text-accent-foreground');

    const description = screen.getByRole('textbox', { name: /부서 설명/ });
    expect(description).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-ring', 'focus-visible:outline-hidden');
    // 접두 없는 outline-none 은 강제 색상 모드에서 초점을 지운다.
    expect(description).not.toHaveClass('outline-none');
    expect(description).not.toHaveClass('focus:ring-primary/10');
  });
});
