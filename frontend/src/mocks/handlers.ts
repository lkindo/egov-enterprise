import { http, HttpResponse } from 'msw';
import type { GeneratedOperationDescriptor } from '@/types/generated-operations';

// MSW는 모든 시험에서 요청을 가로챈다. 생성 스키마는 해당 응답을 만들 때만 읽고, 읽기 실패도 시험에 전달한다.
const pending: Promise<unknown>[] = [];
const menu = () => import('@/types/generated-operations/menu');

function fixture(load: () => Promise<GeneratedOperationDescriptor>, data: unknown) {
  return () => {
    const response = Promise.all([load(), import('@/test-utils/contract-response')])
      .then(([operation, { contractJson }]) => contractJson(operation, data));
    pending.push(response);
    return response;
  };
}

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
  // 공용 레이아웃의 배경 메뉴 조회에는 빈 목록을 돌려준다.
  http.get('*/api/v1/menus/head', fixture(async () => (await menu()).getHeadMenuOperation, { list: [] })),
  http.get('*/api/v1/menus/bookmarks', fixture(async () => (await menu()).getMyBookmarksOperation, [])),
  http.get('*/api/v1/menus/bookmarks/status', fixture(async () => (await menu()).getMyBookmarkStatusOperation, { bookmarks: [], unavailableCount: 0 })),

  // 사용자 정보 조회 Mock API (실제 서비스는 users/me 호출)
  http.get('*/api/v1/users/me', fixture(async () => (await import('@/types/generated-operations/user')).getMeOperation, {
    userId: 'admin',
    userNm: '관리자',
    esntlId: 'USRCNFRM_00000000001',
    role: 'ROLE_ADMIN',
    groups: ['ROLE_ADMIN'], permissions: [], authorizationVersion: 'fixture-authorization-v1',
    emlAddr: 'admin@egov.go.kr'
  })),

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

  // 로그인 Mock API
  http.post('*/api/v1/auth/login', fixture(async () => (await import('@/types/generated-operations/auth-api-controller')).loginOperation, {
    accessToken: 'fixture-access-token',
    role: 'ROLE_ADMIN',
    groups: ['ROLE_ADMIN'], permissions: [], authorizationVersion: 'fixture-authorization-v1',
  }))
];
