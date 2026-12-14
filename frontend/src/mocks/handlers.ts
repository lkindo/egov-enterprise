import { http, HttpResponse } from 'msw';

// 생성기가 계약 이름을 확인하도록 응답 모듈에서 스키마를 정적으로 참조한다. 모듈 로딩 실패도 시험 종료 시 검사한다.
const pending: Promise<unknown>[] = [];
const menu = () => import('./menu-fixtures');
const session = () => import('./session-fixtures');

const fixture = <T extends Response>(respond: () => Promise<T>) => () => {
  const response = respond();
  pending.push(response);
  return response;
};

export async function settleFixtures() {
  const failures: string[] = [];
  while (pending.length) {
    for (const result of await Promise.allSettled(pending.splice(0))) {
      if (result.status === 'rejected') failures.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
    }
  }
  return failures;
}

export const handlers = [
  http.get('*/api/v1/menus/head', fixture(async () => (await menu()).headMenu())),
  http.get('*/api/v1/menus/bookmarks', fixture(async () => (await menu()).bookmarks())),
  http.get('*/api/v1/menus/bookmarks/status', fixture(async () => (await menu()).bookmarkStatus())),
  http.get('*/api/v1/users/me', fixture(async () => (await session()).currentUser())),

  // 게시판이 빠지는 생성물도 있다. 두 고정물의 계약은 msw-board-list-fixture.test.ts에서 확인한다.
  // 게시판 선택지(ADR-0040 결정 11) — 아래 와일드카드보다 먼저 둔다. bare 배열이고 PageResponse 가 아니다.
  http.get('*/api/v1/boards/options', () => {
    return HttpResponse.json({
      success: true,
      code: 'S000',
      message: '성공',
      data: [{ bbsId: 'BBSMSTR_000000000001', bbsTtl: '공지사항' }],
    });
  }),

  // 게시판 목록 조회 Mock API (실제 서비스는 boards/:bbsId 호출 - PageResponse 구조 준수)
  http.get('*/api/v1/boards/*', () => {
    return HttpResponse.json({
      success: true,
      code: 'S000',
      message: '성공',
      data: {
        list: [
          {
            pstSn: 1,
            bbsId: 'BBSMSTR_000000000001',
            pstTtl: '공지사항 테스트',
            pstCn: '공지 내용입니다.',
            inqCnt: 0,
            userNm: '작성자',
            userId: 'admin',
            crtDt: '2026-06-01T00:00:00',
            // [2026-10-23 ADR-0040 결정 3·5·10] 서버가 목록 행마다 싣는 판정 값 — 게시 상태·버전·고정 여부와 게시 기간.
            pstBgngYmd: null,
            pstEndYmd: null,
            postingStatus: 'POSTING',
            version: 0,
            pinned: false
          }
        ],
        total: 1,
        totalPage: 1,
        page: 1,
        size: 10
      }
    });
  }),
  http.post('*/api/v1/auth/login', fixture(async () => (await session()).login())),
];
