import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import RichTextEditor from '../RichTextEditor';

const tiptap = vi.hoisted(() => {
  const run = vi.fn(() => true);
  const chain = new Proxy({ run }, {
    get(target, property) {
      if (property === 'run') return target.run;
      return vi.fn(() => chain);
    },
  });

  return {
    options: undefined as {
      editorProps?: { attributes?: Record<string, string> };
    } | undefined,
    editor: {
      setOptions: vi.fn(),
      chain: vi.fn(() => chain),
      can: () => ({ undo: () => true, redo: () => true }),
      commands: { setContent: vi.fn() },
      getHTML: vi.fn(() => ''),
      isActive: vi.fn((nameOrAttributes: string | Record<string, string>) => (
        nameOrAttributes === 'paragraph'
        || (typeof nameOrAttributes === 'object' && nameOrAttributes.textAlign === 'left')
      )),
      storage: { characterCount: { words: vi.fn(() => 3) } },
    },
  };
});

vi.mock('@tiptap/react', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tiptap/react')>(),
  useEditorState: () => 0,
  useEditor: (options: typeof tiptap.options) => {
    tiptap.options = options;
    return tiptap.editor;
  },
  EditorContent: () => {
    const { class: className, ...attributes } = tiptap.options?.editorProps?.attributes ?? {};
    return (
      <div
        {...attributes}
        className={className}
        contentEditable
        suppressContentEditableWarning
        data-testid="editor-content"
      />
    );
  },
}));

vi.mock('@tiptap/starter-kit', () => ({
  default: { configure: vi.fn(() => ({})) },
}));
vi.mock('@tiptap/extension-image', () => ({
  default: { configure: vi.fn(() => ({})) },
}));
vi.mock('@tiptap/extension-text-align', () => ({
  default: { configure: vi.fn(() => ({})) },
}));

const toggleNames = [
  '굵게',
  '기울임',
  '밑줄',
  '취소선',
  '제목 1',
  '제목 2',
  '본문',
  '글머리 기호 목록',
  '번호 목록',
  '인용문',
  '왼쪽 정렬',
  '가운데 정렬',
  '오른쪽 정렬',
  '양쪽 정렬',
];

describe('RichTextEditor toolbar accessibility', () => {
  beforeEach(() => vi.clearAllMocks());
  it('호출부의 식별자와 접근성 설명을 실제 contenteditable 표면에 전달한다', () => {
    render(
      <>
        <span id="policy-content-label">정책 내용</span>
        <span id="policy-content-help">필수 입력 항목</span>
        <RichTextEditor
          id="policy-content"
          name="plcyCn"
          data-form-field-name="plcyCn"
          aria-label="정책 본문"
          aria-labelledby="policy-content-label"
          aria-describedby="policy-content-help"
          aria-required="true"
          aria-invalid="true"
          aria-errormessage="policy-content-error"
          value=""
          onChange={vi.fn()}
        />
      </>,
    );

    const editable = screen.getByRole('textbox', { name: '정책 내용' });
    expect(editable).toHaveAttribute('contenteditable', 'true');
    expect(editable).toHaveAttribute('id', 'policy-content');
    expect(editable).toHaveAttribute('aria-label', '정책 본문');
    expect(editable).toHaveAttribute('aria-labelledby', 'policy-content-label');
    expect(editable).toHaveAttribute('aria-describedby', 'policy-content-help');
    expect(editable).toHaveAttribute('aria-required', 'true');
    expect(editable).toHaveAttribute('aria-invalid', 'true');
    expect(editable).toHaveAttribute('aria-errormessage', 'policy-content-error');
    expect(editable).toHaveAttribute('name', 'plcyCn');
    expect(editable).toHaveAttribute('data-form-field-name', 'plcyCn');
    expect(editable).toHaveAttribute('aria-multiline', 'true');
  });

  // 편집 면 초점은 감싼 틀의 경계(ring 토큰)로 보인다 — primary/20 경계는 흰 면 대비 1.38:1 이라 거의 보이지 않는다.
  //   편집 면의 outline-none 은 강제 색상 모드에서 그 경계마저 시스템 색이 되어 초점이 사라지므로 초점일 때만 윤곽선을 남긴다.
  it('편집 면과 감싼 틀이 3:1 을 넘는 초점 경계를 쓴다', () => {
    const { container } = render(<RichTextEditor value="" onChange={vi.fn()} aria-label="본문" />);
    const tokens = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

    const editable = screen.getByRole('textbox', { name: '본문' });
    expect(tokens(editable)).toContain('focus-visible:outline-hidden');
    expect(tokens(editable)).not.toContain('outline-none');

    const frame = container.firstElementChild;
    expect(frame).toContainElement(editable);
    expect(tokens(frame)).toContain('focus-within:border-ring');
    expect(tokens(frame)).not.toContain('focus-within:border-primary/20');
  });

  it('아이콘 도구에 한국어 이름과 도움말을 제공하고 토글 상태를 노출한다', () => {
    render(<RichTextEditor value="" onChange={vi.fn()} />);

    const names = [
      '실행 취소',
      '다시 실행',
      ...toggleNames,
      '링크 삽입 (현재 사용할 수 없음)',
      '이미지 삽입 (현재 사용할 수 없음)',
    ];

    expect(screen.getByRole('toolbar', { name: '문서 서식 도구' })).toBeInTheDocument();
    for (const name of names) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('title', name);
    }

    for (const name of toggleNames) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed');
    }
    expect(screen.getByRole('button', { name: '본문' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('구현되지 않은 링크·이미지 동작은 키보드로 실행되지 않는 비활성 버튼이다', async () => {
    const user = userEvent.setup();
    render(<RichTextEditor value="" onChange={vi.fn()} />);

    const link = screen.getByRole('button', { name: '링크 삽입 (현재 사용할 수 없음)' });
    const image = screen.getByRole('button', { name: '이미지 삽입 (현재 사용할 수 없음)' });
    expect(link).toBeDisabled();
    expect(image).toBeDisabled();

    await user.tab();
    const tabStops: HTMLElement[] = [];
    for (let index = 0; index < 14; index += 1) {
      tabStops.push(document.activeElement as HTMLElement);
      await user.tab();
    }
    expect(tabStops).not.toContain(link);
    expect(tabStops).not.toContain(image);
  });

  it('지원하지 않는 실시간 동기화 상태를 표시하지 않는다', () => {
    render(<RichTextEditor value="" onChange={vi.fn()} />);

    expect(screen.queryByText('실시간 문서 동기화 활성화')).not.toBeInTheDocument();
    expect(screen.getByText('서식 있는 텍스트 편집기')).toBeInTheDocument();
    expect(screen.getByText('3단어')).toBeInTheDocument();
  });

  it('방향키와 Home/End로 사용 가능한 도구 사이를 이동한다', async () => {
    const user = userEvent.setup();
    render(<RichTextEditor value="" onChange={vi.fn()} />);
    screen.getByRole('button', { name: '실행 취소' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: '다시 실행' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('button', { name: '양쪽 정렬' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: '실행 취소' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('button', { name: '양쪽 정렬' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('button', { name: '실행 취소' })).toHaveFocus();
  });

  it('외부 값 복원은 다시 onChange를 발생시키지 않는다', () => {
    const onChange = vi.fn();
    const view = render(<RichTextEditor value="" onChange={onChange} />);
    expect(tiptap.editor.commands.setContent).not.toHaveBeenCalled();
    view.rerender(<RichTextEditor value="<p>복구한 초안</p>" onChange={onChange} />);
    expect(tiptap.editor.commands.setContent).toHaveBeenCalledWith('<p>복구한 초안</p>', { emitUpdate: false });
  });

  it('본문 값이나 인라인 media 객체만 바뀐 재렌더는 setOptions를 반복 호출하지 않고 readOnly/aria-invalid 변경만 반영한다', () => {
    const onChange = vi.fn();
    const mediaProps = () => ({ attachments: [], pendingFiles: [], onAddFiles: vi.fn(() => []) });
    const view = render(<RichTextEditor value="<p>초기</p>" onChange={onChange} media={mediaProps()} />);
    expect(tiptap.editor.setOptions).toHaveBeenCalledTimes(1);

    tiptap.editor.setOptions.mockClear();
    view.rerender(<RichTextEditor value="<p>키 입력 변경</p>" onChange={onChange} media={mediaProps()} />);
    expect(tiptap.editor.setOptions).not.toHaveBeenCalled();

    view.rerender(<RichTextEditor value="<p>키 입력 변경</p>" onChange={onChange} media={mediaProps()} readOnly />);
    expect(tiptap.editor.setOptions).toHaveBeenCalledTimes(1);
    expect(tiptap.editor.setOptions).toHaveBeenLastCalledWith(expect.objectContaining({ editable: false }));

    tiptap.editor.setOptions.mockClear();
    view.rerender(
      <RichTextEditor value="<p>키 입력 변경</p>" onChange={onChange} media={mediaProps()} readOnly aria-invalid="true" />,
    );
    expect(tiptap.editor.setOptions).toHaveBeenCalledTimes(1);
  });
});
