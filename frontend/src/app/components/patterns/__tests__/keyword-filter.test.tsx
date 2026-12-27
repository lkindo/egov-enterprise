import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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

describe('KeywordFilter 검색 범위 안내', () => {
  it('검색 대상이 바뀌면 입력 안내와 스크린 리더 설명을 함께 갱신한다', () => {
    const { rerender } = render(
      <KeywordFilter label="사용자 검색" searchHint="사용자 이름 또는 로그인 ID" value="" onSearch={vi.fn()} />,
    );
    const input = screen.getByLabelText('사용자 검색');
    expect(input).toHaveAttribute('placeholder', '사용자 이름 또는 로그인 ID');
    expect(input).toHaveAccessibleDescription('사용자 이름 또는 로그인 ID');
    rerender(<KeywordFilter label="부서 검색" searchHint="부서명" value="" onSearch={vi.fn()} />);
    expect(input).toHaveAccessibleName('부서 검색');
    expect(input).toHaveAttribute('placeholder', '부서명');
    expect(input).toHaveAccessibleDescription('부서명');
  });

  it('글 번호는 입력한 뒤에도 칸 안에 보이고 항목명을 누르면 입력으로 돌아간다', async () => {
    const user = userEvent.setup();
    render(<KeywordFilter label="글 번호" showLabel clearable value="123" onSearch={vi.fn()} />);
    const label = screen.getByText('글 번호');
    const input = screen.getByRole('textbox', { name: '글 번호' });
    expect(label).not.toHaveClass('sr-only');
    expect(label.parentElement).toHaveClass('flex', 'items-center', 'border-input');
    expect(label.parentElement).toContainElement(input);
    await user.click(label);
    expect(input).toHaveFocus();
    await user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    expect(screen.queryByRole('button', { name: '검색 범위 안내' })).not.toBeInTheDocument();
  });

  it('입력한 뒤에도 검색 범위를 확인하고 Esc로 안내만 닫을 수 있다', async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    render(<KeywordFilter label="코드·이름" value="" onSearch={onSearch} clearable resetOnEscape />);

    const input = screen.getByRole('textbox', { name: '코드·이름' });
    expect(screen.getByText('코드·이름')).toHaveClass('sr-only');
    expect(input).toHaveAttribute('placeholder', '코드·이름');
    await user.type(input, '기획');
    const info = screen.getByRole('button', { name: '검색 범위 안내' });
    await user.click(info);
    expect(screen.getByRole('dialog', { name: '검색 범위' })).toHaveTextContent('코드·이름');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(info).toHaveFocus();
    expect(input).toHaveValue('기획');
    expect(onSearch).not.toHaveBeenCalled();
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

describe('KeywordFilter opt-in 하이브리드 확장', () => {
  it('clearable 은 입력값이 있을 때만 지우기 버튼을 보이고 포커스를 입력창으로 돌려준다', async () => {
    const user = userEvent.setup();
    render(<KeywordFilter label="제목" value="" clearable onSearch={() => undefined} />);

    expect(screen.queryByRole('button', { name: '검색어 지우기' })).not.toBeInTheDocument();
    const input = screen.getByLabelText('제목');
    await user.type(input, '민원');
    const clearButton = screen.getByRole('button', { name: '검색어 지우기' });
    await user.click(clearButton);

    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
  });

  it('resetOnEscape 는 IME 조합(isComposing·keyCode 229)·defaultPrevented Esc 를 무시하고 조합 종료 후 Esc 로 초기화한다', async () => {
    const onReset = vi.fn();
    render(
      <div
        onKeyDownCapture={(event) => {
          if (event.currentTarget.dataset.blockEscape === 'true') event.preventDefault();
        }}
        data-block-escape="false"
      >
        <KeywordFilter label="제목" value="예산" resetOnEscape onSearch={() => undefined} onReset={onReset} />
      </div>,
    );

    const input = screen.getByLabelText('제목');
    const wrapper = input.closest('[data-block-escape]') as HTMLElement;

    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(onReset).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 });
    expect(onReset).not.toHaveBeenCalled();

    wrapper.dataset.blockEscape = 'true';
    fireEvent.keyDown(input, { key: 'Escape', isComposing: false });
    expect(onReset).not.toHaveBeenCalled();

    wrapper.dataset.blockEscape = 'false';
    fireEvent.keyDown(input, { key: 'Escape', isComposing: false });
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue('');
  });

  it('resetToken 이 올라가면 적용 value 가 이미 빈 문자열이어도 미제출 초안을 지운다', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <KeywordFilter label="제목" value="" resetToken={0} showDraftNotice onSearch={() => undefined} />,
    );

    const input = screen.getByLabelText('제목');
    await user.type(input, '민원');
    expect(input).toHaveValue('민원');
    expect(screen.getByRole('status')).toHaveTextContent('아직 적용하지 않은 조건이 있습니다.');

    rerender(<KeywordFilter label="제목" value="" resetToken={1} showDraftNotice onSearch={() => undefined} />);
    expect(input).toHaveValue('');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('showDraftNotice 는 live region 을 항상 마운트하고 미적용 변경 시 문구와 aria-describedby 로 알리며 조회 이름은 유지한다', async () => {
    const user = userEvent.setup();
    render(<KeywordFilter label="제목" value="기존" showDraftNotice onSearch={() => undefined} />);

    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    await user.type(screen.getByLabelText('제목'), ' 추가');

    const submit = screen.getByRole('button', { name: '조회' });
    expect(submit).toHaveAccessibleDescription('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.');
    expect(status).toHaveTextContent('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.');
  });

  it('isDirty 만 참이어도 미적용 배너를 표시한다', () => {
    render(<KeywordFilter label="제목" value="" showDraftNotice isDirty onSearch={() => undefined} />);

    const submit = screen.getByRole('button', { name: '조회' });
    expect(submit).toHaveAccessibleDescription('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.');
  });

  it('showDraftNotice 와 커스텀 className 을 함께 주면 행 배치 클래스는 입력·추가 조건·단추 묶음에 유지하고 알림은 그 아래에 둔다', async () => {
    const user = userEvent.setup();
    render(
      <KeywordFilter
        label="사용자 검색"
        value=""
        className="grid grid-cols-2"
        showDraftNotice
        onSearch={() => undefined}
      >
        <select aria-label="계정 상태">
          <option value="">전체</option>
        </select>
      </KeywordFilter>,
    );

    const form = screen.getByRole('search');
    const row = form.firstElementChild as HTMLElement;
    expect(row).toHaveClass('grid', 'grid-cols-2');
    expect(row).toContainElement(screen.getByRole('textbox', { name: '사용자 검색' }));
    expect(row).toContainElement(screen.getByRole('combobox', { name: '계정 상태' }));
    expect(row).toContainElement(screen.getByRole('button', { name: '조회' }));
    expect(form).not.toHaveClass('grid-cols-2');
    const status = screen.getByRole('status');
    expect(row).not.toContainElement(status);
    await user.type(screen.getByRole('textbox', { name: '사용자 검색' }), 'kim');
    expect(status).toHaveTextContent('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.');
  });

  it('footer 와 className 을 함께 주면 className(@container 등)을 폼에 그대로 유지한다', () => {
    render(
      <KeywordFilter
        label="성명"
        value=""
        className="@container"
        footer={<span>보조 안내</span>}
        onSearch={() => undefined}
      />,
    );

    const form = screen.getByRole('search');
    expect(form).toHaveClass('@container', 'flex', 'flex-col', 'gap-2');
    expect(screen.getByText('보조 안내')).toBeInTheDocument();
  });

  it('leading·searchConditions·advanced·footer 를 opt-in 으로 렌더하고 접이식 상세 조건을 토글한다', async () => {
    const user = userEvent.setup();
    const onConditionChange = vi.fn();
    render(
      <KeywordFilter
        label="업무명"
        value=""
        onSearch={() => undefined}
        leading={<span data-testid="leading-slot">범위</span>}
        searchConditions={{
          value: '0',
          options: [
            { value: '0', label: '업무명' },
            { value: '1', label: '내용' },
          ],
          onChange: onConditionChange,
        }}
        advanced={<span>상세 필터 항목</span>}
        advancedAppliedCount={0}
        footer={<span>보조 안내</span>}
      />,
    );

    expect(screen.getByTestId('leading-slot')).toBeInTheDocument();
    // 폭이 부족할 때 검색창과 실행 단추가 앞쪽 범위 선택과 독립적으로 줄을 바꾼다.
    expect(screen.queryByRole('button', { name: '검색 범위 안내' })).not.toBeInTheDocument();
    const row = screen.getByLabelText('검색 기준').parentElement!.parentElement!;
    expect(row).toHaveClass('flex-wrap', 'gap-2');
    expect(row).toContainElement(screen.getByRole('button', { name: '조회' }));
    expect(row).toContainElement(screen.getByRole('button', { name: '초기화' }));
    expect(row).not.toContainElement(screen.getByTestId('leading-slot'));
    expect(screen.getByText('보조 안내')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('검색 기준'), '1');
    expect(onConditionChange).toHaveBeenCalledWith('1');

    expect(screen.queryByRole('group', { name: '상세 조회 조건' })).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: '상세 조건' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('group', { name: '상세 조회 조건' })).toHaveTextContent('상세 필터 항목');
  });

  it('기본 모드에서는 신규 opt-in DOM 을 전혀 만들지 않는다', () => {
    render(<KeywordFilter label="제목" value="검색어" onSearch={() => undefined} />);

    expect(screen.queryByRole('button', { name: '검색어 지우기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /상세 조건/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
