import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { KeywordFilter } from '../keyword-filter';

/**
 * 조회 조건의 검색 랜드마크 이름 — 한 화면에 조회 조건이 둘 이상이면 서로 구분돼야 한다
 * (axe landmark-unique, 2026-10-24 패턴 갤러리 실측).
 */
describe('KeywordFilter 검색 랜드마크', () => {
  it('landmarkLabel 로 두 조회 조건의 검색 랜드마크를 구분한다', () => {
    render(
      <>
        <KeywordFilter label="코드·이름" landmarkLabel="코드 그룹 조회 조건" value="" onSearch={() => undefined} />
        <KeywordFilter label="부서" landmarkLabel="현황 조회 조건" value="" onSearch={() => undefined} />
      </>,
    );

    expect(screen.getAllByRole('search').map((landmark) => landmark.getAttribute('aria-label')))
      .toEqual(['코드 그룹 조회 조건', '현황 조회 조건']);
    // 랜드마크 이름이 입력 라벨을 포함하지 않으므로 라벨로 찾은 요소는 입력 하나뿐이다.
    expect(screen.getByLabelText('부서')).toBeInstanceOf(HTMLInputElement);
  });

  it('이름을 주지 않으면 종전처럼 이름 없는 랜드마크다(기존 소비 화면의 선택자를 바꾸지 않는다)', () => {
    render(<KeywordFilter label="제목" value="" onSearch={() => undefined} />);

    expect(screen.getByRole('search')).not.toHaveAttribute('aria-label');
    expect(screen.getByLabelText('제목')).toBeInstanceOf(HTMLInputElement);
  });
});

describe('KeywordFilter 좁은 폭', () => {
  it('입력 칸의 하한은 그릇 폭을 넘지 않고, 넓은 폭에서는 단추와 다른 줄로 내리는 15rem 을 지킨다', () => {
    render(<KeywordFilter label="제목" value="" onSearch={() => undefined} />);

    const field = screen.getByLabelText('제목').parentElement as HTMLElement;
    expect(field).toHaveClass('min-w-[min(15rem,100%)]', 'flex-1');
    expect(field).not.toHaveClass('min-w-60');
    // min-w-0 은 flex-1(기준 0) 칸을 단추 옆 같은 줄로 올려 좁힌다.
    expect(field).not.toHaveClass('min-w-0');
  });
});

describe('KeywordFilter 컨트롤 높이 균형', () => {
  it('조회·초기화 단추는 입력칸(--control-h)과 같은 기본 크기를 사용한다', () => {
    render(<KeywordFilter label="제목" value="" onSearch={() => undefined} />);

    for (const name of ['조회', '초기화']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveClass('h-[var(--control-h)]');
      expect(button).not.toHaveAttribute('data-size', 'sm');
    }
  });
});
