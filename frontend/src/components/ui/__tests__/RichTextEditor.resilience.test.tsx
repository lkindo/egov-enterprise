import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/react';
import { describe, expect, it, vi } from 'vitest';
import RichTextEditor, { isAllowedRichTextHtmlHref, isAllowedRichTextLinkUri } from '../RichTextEditor';

describe('RichTextEditor 표 확장 지연 로드 실패 격리와 복구', () => {
  it('표 청크 Promise 거부 시 미처리 거부 없이 오류와 포커스를 유지하고 다시 시도로 복구한다', async () => {
    const user = userEvent.setup();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      let attempt = 0;
      const tableLoader = vi.fn(async () => {
        attempt += 1;
        if (attempt <= 2) {
          return Promise.reject(new Error(`ChunkLoadError attempt ${attempt}`));
        }
        return import('../tiptap-table-extensions');
      });

      render(
        <div>
          <label>
            제목
            <input id="post-title" defaultValue="작성 중인 제목" aria-label="제목" />
          </label>
          <RichTextEditor
            value="<p>본문</p>"
            onChange={vi.fn()}
            enableTables
            tableLoader={tableLoader}
            aria-label="게시글 본문"
          />
        </div>,
      );

      expect(await screen.findByRole('alert')).toHaveTextContent('표 편집 기능을 불러오지 못했습니다.');
      expect(screen.getByLabelText('제목')).toHaveValue('작성 중인 제목');
      expect(unhandled).toHaveLength(0);

      // 첫 번째 재시도는 다시 실패: 포커스가 새로 마운트된 다시 시도 버튼으로 이어져야 한다.
      await user.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(tableLoader).toHaveBeenCalledTimes(2));
      const secondRetryButton = await screen.findByRole('button', { name: '다시 시도' });
      expect(secondRetryButton).toHaveFocus();
      expect(unhandled).toHaveLength(0);

      // 두 번째 재시도는 성공: 포커스가 복원된 편집기로 이동하고 제목 입력이 보존돼야 한다.
      await user.click(secondRetryButton);
      const textbox = await screen.findByRole('textbox', { name: '게시글 본문' });
      await waitFor(() => expect(textbox).toHaveFocus());
      expect(screen.getByLabelText('제목')).toHaveValue('작성 중인 제목');
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('RichTextEditor 붙여넣기 정제 및 링크 프로토콜 경계', () => {
  it('media 옵션 없이도 붙여넣기 HTML의 script·style·form·iframe·onerror 를 제거한다', async () => {
    const onChange = vi.fn();
    render(<RichTextEditor value="" onChange={onChange} aria-label="정책 본문" />);
    const editable = await screen.findByRole('textbox', { name: '정책 본문' });
    const editor = (editable as HTMLElement & { editor: Editor }).editor;

    const clean = editor.view.props.transformPastedHTML?.(
      '<p onclick="alert(1)">안전한 문장</p><style>body{display:none}</style><form><input name="pw"></form><script>alert(1)</script><iframe src="https://evil.test"></iframe><img src="/x.png" onerror="alert(2)">',
      editor.view,
    ) ?? '';

    expect(clean).toContain('안전한 문장');
    expect(clean).not.toMatch(/<script|<style|<form|<input|<iframe|onerror|onclick/i);
  });

  it.each([
    ['https://example.com/path?a=1', true, true],
    ['https://example.com/a b', true, true],
    ['http://localhost:3000/help', true, true],
    ['/help/faq', true, true],
    ['./guide', true, true],
    ['./team guide', true, true],
    ['../guide', true, true],
    ['#section-1', true, true],
    ['mailto:help@example.com', true, true],
    ['mailto:help@example.com?subject=Help request', true, true],
    ['tel:02-123-4567', true, true],
    ['example.com', true, true],
    ['www.example.com/docs?q=1#top', true, true],
    ['help@example.com', true, true],
    ['한국.kr/docs', true, true],
    ['portal2.example.com:8443/docs', true, false],
    ['javascript:1234', false, false],
    ['evil.scheme:alert(1)', false, false],
    ['a.b:99999', false, false],
    ['ftp://example.com/file', false, false],
    ['javascript:alert(1)', false, false],
    ['javascript :alert(1)', false, false],
    ['  JaVaScRiPt:alert(1) ', false, false],
    ['data:text/html,<script>alert(1)</script>', false, false],
    ['vbscript:msgbox(1)', false, false],
    ['file:///etc/passwd', false, false],
    ['//evil.example/phish', false, false],
    ['/ /evil.example/phish', false, false],
    ['\\evil.example', false, false],
    ['java\tscript:alert(1)', false, false],
    ['\t/guide\n', false, false],
    ['', false, false],
  ])('링크 URI 허용 판정 %s -> autolink=%s, html=%s', (uri, expectedUri, expectedHtml) => {
    expect(isAllowedRichTextLinkUri(uri)).toBe(expectedUri);
    expect(isAllowedRichTextHtmlHref(uri)).toBe(expectedHtml);
  });

  it('실제 에디터에서 도메인·포트·IDN·상대경로·메일 링크는 유지하고 HTML 커스텀 스킴·제어문자·위험 프로토콜 href 는 제거한다', async () => {
    const onChange = vi.fn();
    render(<RichTextEditor value="" onChange={onChange} aria-label="링크 회귀 본문" />);
    const editable = await screen.findByRole('textbox', { name: '링크 회귀 본문' });
    const editor = (editable as HTMLElement & { editor: Editor }).editor;

    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('example.com '));
      editor.view.dispatch(editor.state.tr.insertText('help@example.com '));
      editor.view.dispatch(editor.state.tr.insertText('한국.kr/docs '));
      editor.view.dispatch(editor.state.tr.insertText('portal2.example.com:8443/docs '));
    });

    await waitFor(() => {
      const html = editor.getHTML();
      expect(html).toContain('href="http://example.com"');
      expect(html).toContain('href="mailto:help@example.com"');
      expect(html).toContain('href="http://한국.kr/docs"');
      expect(html).toContain('href="http://portal2.example.com:8443/docs"');
    });

    act(() => {
      editor.commands.setContent(
        '<p><a href="./guide">guide</a><a href="./team guide">team</a><a href="&#9;/guide&#10;">ctrl</a><a href="mailto:help@example.com?subject=Help request">mail</a><a href="portal2.example.com:8443/docs">raw-port</a><a href="javascript:alert(1)">bad</a><a href="https://safe.example/doc">good</a></p>',
      );
    });
    const sanitizedHtml = editor.getHTML();
    expect(sanitizedHtml).toContain('href="./guide"');
    expect(sanitizedHtml).toContain('href="./team guide"');
    expect(sanitizedHtml).toContain('href="mailto:help@example.com?subject=Help request"');
    expect(sanitizedHtml).not.toMatch(/href="[^"]*[\t\n]/);
    expect(sanitizedHtml).not.toContain('href="portal2.example.com:8443/docs"');
    expect(sanitizedHtml).not.toContain('javascript:');
    expect(sanitizedHtml).toContain('href="https://safe.example/doc"');

    act(() => {
      editor.commands.clearContent();
      editor.view.pasteHTML(
        '<p><a href="&#9;/guide&#10;">ctrl</a><a href="./team guide">team</a><a href="https://safe.example/doc">good</a></p>',
        new Event('paste') as unknown as ClipboardEvent,
      );
    });
    const pastedHtml = editor.getHTML();
    expect(pastedHtml).toContain('ctrl');
    expect(pastedHtml).not.toMatch(/<a\b[^>]*>ctrl<\/a>/);
    expect(pastedHtml).not.toContain('href="/guide"');
    expect(pastedHtml).toContain('href="./team guide"');
    expect(pastedHtml).toContain('href="https://safe.example/doc"');
  });
});
