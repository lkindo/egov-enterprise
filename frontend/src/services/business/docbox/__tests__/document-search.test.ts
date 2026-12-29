import { beforeEach, describe, expect, it, vi } from 'vitest';
import { searchDocuments } from '../document-search';

const search = vi.hoisted(() => vi.fn());
vi.mock('../documentService', () => ({ documentService: { search } }));

const document = (kpngDocSn: number) => ({ kpngDocSn, docTtl: `계약서 ${kpngDocSn}`, docBoxNm: '영업', verSeq: 2, uploadedDt: '2026-12-28T09:00:00' });

describe('통합 검색의 문서함 칸', () => {
  beforeEach(() => { search.mockReset(); });

  it('휴지통을 빼고 볼 수 있는 모든 문서함에서 찾아 상세로 잇는다', async () => {
    search.mockResolvedValue({ list: [document(3)], total: 1 });

    const { hits, more } = await searchDocuments('계약');

    expect(search).toHaveBeenCalledWith({ trash: false, keyword: '계약', page: 1, size: 10 });
    expect(hits).toEqual([{ key: '3', title: '계약서 3', href: '/documents/3', facts: ['영업', '버전 2', '2026-12-28'] }]);
    expect(more).toBe(false);
  });

  it('열 건보다 많으면 더 있다고 알린다', async () => {
    search.mockResolvedValue({ list: [document(1)], total: 11 });
    expect((await searchDocuments('계약')).more).toBe(true);
  });
});
