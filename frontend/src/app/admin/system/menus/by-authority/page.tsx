import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { authorAdminService, AuthorInfo } from '@/services/foundation/system/AuthorAdminService';
import { fetchAllPages } from '@/lib/api/fetch-all-pages';
import { failureMessage } from '@/lib/safe-error-log';
import MenuByAuthorityClient, { type FetchResult } from './MenuByAuthorityClient';

export const metadata: Metadata = {
  title: `권한 그룹별 메뉴 관리 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function MenuByAuthorityPage() {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get('accessToken')?.value;
  const axiosConfig = accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {};

  // [P1: Waterfall Elimination] Initiate authors promise on server
  // 실패를 빈 목록으로 삼키면 "등록된 역할이 없음"으로 위장되므로 사유를 봉투에 담아 전달한다.
  // 서버 페이지 상한(MAX_PAGE_UNIT=100) 안에서 전 페이지를 따라가 11번째 이후 권한 그룹이 잘리지 않게 한다.
  const authorsPromise: Promise<FetchResult<AuthorInfo[]>> = fetchAllPages(
    (page, size) => authorAdminService.getAuthorList({ page, size, searchCondition: '1', searchKeyword: '' }, axiosConfig),
  )
    .then((data) => ({ data, error: null }))
    .catch((error: unknown) => {
      // 전송 오류 원문은 사용자 문장이 아니라 버리고 서버가 준 사유만 쓴다(failureMessage). 기본 문구는 화면이 클라이언트
      // 재조회 실패에 쓰는 문구와 같다 — 경고 앞머리가 이미 '권한 목록을 불러오지 못했습니다.'라 같은 문장을 되풀이하지 않는다.
      return {
        data: [] as AuthorInfo[],
        error: failureMessage(error, '네트워크 상태를 확인한 뒤 다시 시도해 주세요.'),
      };
    });

  return (
    <Suspense fallback={<div className="p-6 text-center text-[length:var(--font-size-body)] text-muted-foreground"><h1 className="sr-only">그룹별 메뉴를 불러오는 중</h1>권한 그룹과 메뉴를 불러오는 중...</div>}>
      <MenuByAuthorityClient authorsPromise={authorsPromise} />
    </Suspense>
  );
}
