import { beforeEach, describe, expect, it, vi } from 'vitest';
import client from '@/lib/api/client';
import { saveBoardArticleWithFiles } from '../save-board-article-client';

vi.mock('@/lib/api/client', () => ({
  default: {
    getRaw: vi.fn(),
    requestRaw: vi.fn(),
  },
}));

describe('saveBoardArticleWithFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('새 글 첨부 저장은 /api/v1/boards/{bbsId}/posts/with-files 로 POST 한다', async () => {
    vi.mocked(client.requestRaw).mockResolvedValueOnce({
      success: true,
      code: 'S000',
      message: '성공',
      data: 321,
    });

    const formData = new FormData();
    formData.append('bbsId', 'BBSMSTR_0001');
    formData.append('pstTtl', '스트리밍 제목');
    formData.append('pstCn', '<p>스트리밍 본문</p>');
    formData.append('files', new File(['abc'], 'doc.txt', { type: 'text/plain' }));

    const result = await saveBoardArticleWithFiles(formData);

    expect(client.requestRaw).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'boards/BBSMSTR_0001/posts/with-files',
        method: 'post',
      }),
    );
    expect(result).toEqual({
      success: true,
      message: '게시글이 성공적으로 등록되었습니다.',
      redirect: '/admin/community/boards/detail?bbsId=BBSMSTR_0001&pstSn=321',
    });
  });

  it('수정 첨부 저장은 /api/v1/boards/{bbsId}/posts/{pstSn}/with-files 로 PUT 하고 413 오류를 안내한다', async () => {
    vi.mocked(client.requestRaw).mockRejectedValueOnce({ response: { status: 413 } });

    const formData = new FormData();
    formData.append('bbsId', 'BBSMSTR_0001');
    formData.append('pstSn', '88');
    formData.append('version', '2');
    formData.append('pstTtl', '수정 제목');
    formData.append('pstCn', '<p>수정 본문</p>');
    formData.append('files', new File(['abc'], 'big.pdf', { type: 'application/pdf' }));

    const result = await saveBoardArticleWithFiles(formData);

    expect(client.requestRaw).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'boards/BBSMSTR_0001/posts/88/with-files',
        method: 'put',
      }),
    );
    expect(result).toEqual({
      success: false,
      message: '첨부 파일이 허용 크기를 넘습니다. 파일 크기를 줄여 다시 시도해 주세요.',
    });
  });
});
