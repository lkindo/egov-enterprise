import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
} from '../pagination';

describe('Pagination', () => {
  it('쪽 번호 줄은 본문보다 길면 줄을 바꿔 가로로 넘치지 않는다', () => {
    render(
      <Pagination>
        <PaginationContent>
          <PaginationItem>
            <PaginationLink isActive>1</PaginationLink>
          </PaginationItem>
        </PaginationContent>
      </Pagination>,
    );

    expect(screen.getByRole('navigation', { name: '페이지 탐색' })).toHaveClass('max-w-full');
    expect(screen.getByRole('list')).toHaveClass('flex-wrap', 'justify-center');
  });

  it('생략부호는 아이콘만 숨기고 "더 많은 페이지" 를 보조기술에 남긴다', () => {
    render(
      <ul>
        <PaginationItem>
          <PaginationEllipsis />
        </PaginationItem>
      </ul>,
    );

    // 조상에 aria-hidden 이 있으면 sr-only 문구까지 접근성 트리에서 빠져 이름 없는 빈 항목이 남는다.
    expect(screen.getByText('더 많은 페이지').closest('[aria-hidden]')).toBeNull();
    expect(screen.getByTestId('icon-morehorizontalicon')).toHaveAttribute('aria-hidden', 'true');
  });
});
