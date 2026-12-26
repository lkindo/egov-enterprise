import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import PatternGalleryClient from '../PatternGalleryClient';

/**
 * 패턴 갤러리 스모크 — 참조 화면이 실제로 동작하는지.
 *
 * 갤러리의 가치는 "카탈로그가 글로 규정한 것이 여기서 실물로 보인다"는 데 있다. 그래서
 * 렌더 여부가 아니라 **A1 필수 요소가 표본 위에서 진짜 동작하는지**를 본다 — 죽은 컨트롤을
 * 두지 않는다는 G10 이 이 화면 자체에도 적용되기 때문이다.
 */
describe('업무 화면 패턴 갤러리', () => {
  it('표본 데이터가 없는 정적 참조 화면임을 화면에서 고지한다', () => {
    render(<PatternGalleryClient />);

    expect(screen.getByRole('note')).toHaveTextContent('정적 표본 데이터');
  });

  it('갤러리가 h1 하나를 갖고 실재하는 셸의 표본을 h2 로 넣는다', () => {
    render(<PatternGalleryClient />);

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: '업무 화면 패턴 갤러리' })).toBeInTheDocument();
    for (const sample of ['업무 요청 목록', '코드 그룹 관리', '부서별 요청 처리 현황']) {
      expect(screen.getByRole('heading', { level: 2, name: sample })).toBeInTheDocument();
    }
  });

  it('A1 골격과 총 건수를 렌더한다', () => {
    render(<PatternGalleryClient />);

    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 12건');
    expect(screen.getAllByTestId(/^pattern-gallery-row/)).toHaveLength(10);
  });

  it('정렬 가능 열은 aria-sort 를 노출한다(G5)', () => {
    render(<PatternGalleryClient />);

    const header = screen.getByRole('columnheader', { name: '요청번호' });
    expect(header).toHaveAttribute('aria-sort', 'none');
  });

  it('표 칸의 상태 표지는 연한 변형으로 그린다', () => {
    render(<PatternGalleryClient />);

    const table = screen.getByRole('table', { name: '업무 요청 표본 목록' });
    expect(within(table).getAllByText('승인')[0]).toHaveAttribute('data-variant', 'success-soft');
    expect(within(table).getAllByText('반려')[0]).toHaveAttribute('data-variant', 'destructive-soft');
    expect(within(table).getAllByText('대기')[0]).toHaveAttribute('data-variant', 'info-soft');
    expect(within(table).getAllByText('완료')[0]).toHaveAttribute('data-variant', 'muted');
  });

  it('조회 조건으로 결과와 총 건수가 함께 좁혀진다', async () => {
    const user = userEvent.setup();
    render(<PatternGalleryClient />);

    const a1 = within(screen.getByTestId('work-list-page'));
    await user.type(a1.getByLabelText('검색어'), '민원');
    await user.click(a1.getByRole('button', { name: '조회' }));

    const toolbar = screen.getByTestId('work-list-toolbar');
    expect(toolbar).toHaveTextContent('총 2건');
    expect(screen.getAllByTestId(/^pattern-gallery-row/)).toHaveLength(2);
  });

  it('조회 결과가 없으면 검색어를 포함한 빈 상태 문구와 조건 모두 지우기 복구 막대를 보여준다(G15)', async () => {
    const user = userEvent.setup();
    render(<PatternGalleryClient />);

    const a1 = within(screen.getByTestId('work-list-page'));
    await user.type(a1.getByLabelText('검색어'), '존재하지않는키워드');
    await user.click(a1.getByRole('button', { name: '조회' }));

    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 0건');
    const table = screen.getByRole('table', { name: '업무 요청 표본 목록' });
    expect(within(table).getByText('"존재하지않는키워드"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();

    const recovery = a1.getByTestId('empty-recovery-bar');
    await user.click(within(recovery).getByRole('button', { name: '조건 모두 지우기' }));
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 12건');
  });

  it('상세 조건 담당부서와 미적용 알림·검색어 지우기가 함께 동작한다', async () => {
    const user = userEvent.setup();
    render(<PatternGalleryClient />);

    const a1 = within(screen.getByTestId('work-list-page'));
    await user.type(a1.getByLabelText('검색어'), '민원');
    expect(a1.getByRole('status')).toHaveTextContent('아직 적용하지 않은 조건이 있습니다.');
    await user.click(a1.getByRole('button', { name: '검색어 지우기' }));
    expect(a1.getByLabelText('검색어')).toHaveValue('');

    await user.click(a1.getByRole('button', { name: '상세 조건' }));
    const advanced = within(a1.getByRole('group', { name: '상세 조회 조건' }));
    await user.selectOptions(advanced.getByLabelText('담당부서'), '정보화담당관');
    await user.click(a1.getByRole('button', { name: '조회' }));
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 3건');
    expect(a1.getByRole('button', { name: '상세 조건 (1)' })).toBeInTheDocument();
  });

  it('외부 초기화(조건 모두 지우기·표본 초기화)는 미제출 검색어 초안도 지우고 포커스를 입력창으로 돌려준다', async () => {
    const user = userEvent.setup();
    render(<PatternGalleryClient />);

    const a1 = within(screen.getByTestId('work-list-page'));
    await user.click(a1.getByRole('combobox', { name: '상태' }));
    await user.click(await screen.findByRole('option', { name: '대기' }));
    await user.click(a1.getByRole('button', { name: '상세 조건' }));
    const advanced = within(a1.getByRole('group', { name: '상세 조회 조건' }));
    await user.selectOptions(advanced.getByLabelText('담당부서'), '감사담당관');
    await user.click(a1.getByRole('button', { name: '조회' }));
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 0건');

    const keywordInput = a1.getByLabelText('검색어');
    await user.type(keywordInput, '민원');
    expect(a1.getByRole('status')).toHaveTextContent('아직 적용하지 않은 조건이 있습니다.');

    const recovery = a1.getByTestId('empty-recovery-bar');
    await user.click(within(recovery).getByRole('button', { name: '조건 모두 지우기' }));
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 12건');
    expect(keywordInput).toHaveValue('');
    expect(a1.getByRole('status')).toBeEmptyDOMElement();
    await waitFor(() => expect(keywordInput).toHaveFocus());

    await user.type(keywordInput, '임시초안');
    await user.click(a1.getByRole('button', { name: '표본 초기화' }));
    expect(keywordInput).toHaveValue('');
    expect(a1.getByRole('status')).toBeEmptyDOMElement();
  });

  it('상태 선택은 조회 클릭 시에만 적용되고 초기화로 복원된다', async () => {
    const user = userEvent.setup();
    render(<PatternGalleryClient />);
    const a1 = within(screen.getByTestId('work-list-page'));
    await user.click(a1.getByRole('combobox', { name: '상태' }));
    await user.click(await screen.findByRole('option', { name: '승인' }));
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 12건');

    await user.click(a1.getByRole('button', { name: '조회' }));
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 4건');

    await user.click(a1.getByRole('button', { name: '초기화' }));
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 12건');
  });
});
