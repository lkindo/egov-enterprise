vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { Badge } from '../badge';
import { Checkbox } from '../checkbox';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '../table';
import { Skeleton } from '../skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../tooltip';

// 전역 대역(vitest.setup.ts)의 툴팁은 내용만 그린다 — 화살표 모양은 실제 Radix 로 본다.
vi.unmock('@/components/ui/tooltip');

describe('Common UI Components Extended', () => {
  describe('Badge', () => {
    it('Badge renders variants correctly', () => {
      const { rerender } = render(<Badge variant="default">기본</Badge>);
      expect(screen.getByText('기본')).toBeInTheDocument();

      rerender(<Badge variant="destructive">오류</Badge>);
      expect(screen.getByText('오류')).toHaveClass('bg-destructive');
      // 위험 배지 면은 다크에서도 불투명이다(Button destructive 와 같은 면).
      expect(screen.getByText('오류')).not.toHaveClass('dark:bg-destructive/60');

      rerender(<Badge variant="outline">안내</Badge>);
      expect(screen.getByText('안내')).toHaveClass('text-foreground');
    });
  });

  describe('Checkbox', () => {
    it('Checkbox renders and handles state', () => {
      const onCheckedChange = vi.fn();
      render(<Checkbox id="test-check" onCheckedChange={onCheckedChange} />);
      const checkbox = screen.getByRole('checkbox');
      expect(checkbox).toBeInTheDocument();
      
      fireEvent.click(checkbox);
      expect(onCheckedChange).toHaveBeenCalledWith(true);
    });

    it('Checkbox can be disabled', () => {
      render(<Checkbox id="disabled-check" disabled />);
      const checkbox = screen.getByRole('checkbox');
      expect(checkbox).toBeDisabled();
    });

    // 16px 상자에 8px 곡률이면 원이 되어 라디오처럼 보인다 — 작은 곡률(4px)로 네모를 지킨다.
    it('체크박스는 작은 곡률의 네모다', () => {
      render(<Checkbox aria-label="동의" />);
      const checkbox = screen.getByRole('checkbox', { name: '동의' });
      expect(checkbox).toHaveClass('rounded-sm');
      expect(checkbox).not.toHaveClass('rounded-lg');
    });
  });

  describe('Table', () => {
    it('Table components render correctly', () => {
      render(
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Header 1</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>Cell 1</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      );
      
      expect(screen.getByText('Header 1')).toBeInTheDocument();
      expect(screen.getByText('Cell 1')).toBeInTheDocument();
      expect(screen.getByRole('table')).toBeInTheDocument();
    });
  });

  describe('Tooltip', () => {
    // 10px 마름모의 꼭지에 큰 곡률을 주면 화살표가 둥근 혹이 된다.
    it('툴팁 화살표는 가장 작은 곡률을 쓴다', () => {
      render(
        <TooltipProvider>
          <Tooltip open>
            <TooltipTrigger>도움말</TooltipTrigger>
            <TooltipContent>설명</TooltipContent>
          </Tooltip>
        </TooltipProvider>,
      );
      const arrow = document.querySelector('[data-slot="tooltip-content"] svg');
      expect(arrow).not.toBeNull();
      expect(arrow).toHaveClass('rounded-xs');
      expect(arrow).not.toHaveClass('rounded-lg');
    });
  });

  describe('Skeleton', () => {
    it('Skeleton renders with custom className', () => {
      const { container } = render(<Skeleton className="w-[100px] h-[20px]" />);
      const skeleton = container.firstChild as HTMLElement;
      expect(skeleton).toHaveClass('animate-pulse');
      expect(skeleton).toHaveClass('w-[100px]');
    });
  });
});
