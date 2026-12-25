import { beforeEach, describe, expect, it, vi } from 'vitest';
import { searchBoardPosts } from '../board-search';

const searchPosts = vi.hoisted(() => vi.fn());
vi.mock('@/services/business/user/board/BoardUserService', () => ({ boardUserService: { searchPosts } }));

describe('통합 검색의 게시글 칸', () => {
  beforeEach(() => { searchPosts.mockReset(); });

  it('게시판 이름과 발췌를 싣고 글을 바로 여는 주소를 만든다', async () => {
    searchPosts.mockResolvedValue([
      { bbsId: 'BBS_01', bbsTtl: ' 업무게시판 ', pstSn: 7, pstTtl: '연차 안내', userNm: '홍길동', inqCnt: 1200, crtDt: '2026-12-25T10:00:00', excerpt: '남은 연차는' },
      { bbsId: 'BBS_02', bbsTtl: '  ', pstSn: 8, pstTtl: null, userNm: null, inqCnt: null, crtDt: null, excerpt: null },
    ]);

    expect(await searchBoardPosts('연차')).toEqual({
      hits: [
        { key: 'BBS_01-7', title: '연차 안내', href: '/admin/community/boards/detail?bbsId=BBS_01&pstSn=7', badge: { kind: '게시판', label: '업무게시판' },
          excerpt: '남은 연차는', facts: ['홍길동', '2026-12-25', '조회 1,200'] },
        // 이름이 없으면 짐작해 채우지 않고 배지를 두지 않는다.
        { key: 'BBS_02-8', title: '(제목 없음)', href: '/admin/community/boards/detail?bbsId=BBS_02&pstSn=8', facts: ['작성자 미상', '조회 0'] },
      ],
      more: false,
    });
  });

  it('서버의 상한만큼 왔으면 더 있을 수 있다고 알린다', async () => {
    searchPosts.mockResolvedValue(Array.from({ length: 20 }, (_, index) => ({ bbsId: 'B', pstSn: index + 1 })));

    expect((await searchBoardPosts('연차')).more).toBe(true);
  });
});
