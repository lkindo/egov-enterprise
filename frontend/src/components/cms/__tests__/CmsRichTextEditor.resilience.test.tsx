import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CmsRichDoc } from '@/lib/cms/document';
import { CmsRichTextEditor } from '../CmsRichTextEditor';

describe('CmsRichTextEditor 표 확장 지연 로드 실패 격리와 복구', () => {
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
        return import('@/components/ui/tiptap-table-extensions');
      });

      const doc: CmsRichDoc = {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '콘텐츠 초안' }] }],
      };

      render(
        <div>
          <label>
            구역 이름
            <input id="section-name" defaultValue="안내" aria-label="구역 이름" />
          </label>
          <CmsRichTextEditor
            value={doc}
            onChange={vi.fn()}
            label="섹션 본문"
            tableLoader={tableLoader}
          />
        </div>,
      );

      expect(await screen.findByRole('alert')).toHaveTextContent('표 편집 기능을 불러오지 못했습니다.');
      expect(screen.getByLabelText('구역 이름')).toHaveValue('안내');
      expect(unhandled).toHaveLength(0);

      await user.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(tableLoader).toHaveBeenCalledTimes(2));
      const secondRetryButton = await screen.findByRole('button', { name: '다시 시도' });
      expect(secondRetryButton).toHaveFocus();
      expect(unhandled).toHaveLength(0);

      await user.click(secondRetryButton);
      const textbox = await screen.findByRole('textbox', { name: '섹션 본문' });
      await waitFor(() => expect(textbox).toHaveFocus());
      expect(screen.getByLabelText('구역 이름')).toHaveValue('안내');
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
