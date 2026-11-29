import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import RichTextEditor from '../RichTextEditor';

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
