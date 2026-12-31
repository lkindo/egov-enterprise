import { act, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { expect, it, vi } from 'vitest';
import { GlobalUIComponents } from '../GlobalUIComponents';

vi.mock('next/dynamic', () => ({ default: () => () => null }));

it('알림이 떠 있는 동안에도 데스크톱과 모바일의 머리글 검색 영역을 비워 둔다', async () => {
  render(<GlobalUIComponents />);
  act(() => { toast.success('새 알림'); });
  const stack = (await screen.findByText('새 알림')).closest<HTMLElement>('[data-sonner-toaster]');
  expect(stack?.style.getPropertyValue('--offset-top')).toBe('var(--app-header-height)');
  expect(stack?.style.getPropertyValue('--mobile-offset-top')).toBe('var(--app-header-height)');
});
