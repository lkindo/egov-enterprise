import type { Metadata } from 'next';
import Link from 'next/link';
import { SITE_IDENTITY } from '@/config/site-identity';
import { communityUserService } from '@/services/business/user/community/CommunityUserService';
import CommunityDetailHubClient from './CommunityDetailHubClient';
import { notFound } from 'next/navigation';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { logErrorSafely } from '@/lib/safe-error-log';

export const metadata: Metadata = {
  title: `커뮤니티 상세 | ${SITE_IDENTITY.frameworkName}`,
};



export default async function CommunityDetailPage({
  params
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params;
  const cmntySn = Number(id);

  if (!Number.isSafeInteger(cmntySn) || cmntySn <= 0) {
    return notFound();
  }

  let community;
  try {
    // Fetch initial data on server
    community = await communityUserService.getCommunity(cmntySn);
  } catch (error) {
    // 원본 오류를 넘기지 않는다 — 서버 요청의 config.headers 에 실린 Authorization(Bearer) 이 서버 로그에 그대로 찍혔다.
    logErrorSafely('Failed to fetch community detail', error);
    // 없는 커뮤니티(404)만 없는 페이지다. 볼 수 없는 커뮤니티(403)는 이유와 돌아갈 길을 보이고, 그 밖의 실패는 '없음'으로 위장하지
    //   않고 오류 경계(다시 시도)에 맡긴다 — 운영 빌드에서 서버 컴포넌트가 던진 오류는 상태 코드를 잃으므로 403 은 여기서 그린다.
    const status = getHttpStatus(error);
    if (status === 404) return notFound();
    if (status === 403) return <CommunityForbidden />;
    throw new Error('커뮤니티 정보를 불러오지 못했습니다.');
  }

  if (!community) {
    return notFound();
  }

  return <CommunityDetailHubClient cmntySn={cmntySn} initialData={community} />;
}

/** 권한으로 막힌 커뮤니티는 장애가 아니다 — '다시 시도' 대신 이유와 돌아갈 길만 준다(게시글 상세의 같은 안내). */
function CommunityForbidden() {
  return (
    <div role="alert" className="flex flex-col items-center justify-center min-h-[600px] space-y-6 text-center px-6">
      <div className="space-y-2">
        <h1 className="text-xl font-bold text-foreground">볼 수 없는 커뮤니티입니다</h1>
        <p className="text-sm font-medium text-muted-foreground max-w-md">이 커뮤니티를 볼 권한이 없습니다.</p>
      </div>
      <Link href="/cop/cmy/selectCommunityList" className="underline">
        커뮤니티 목록으로
      </Link>
    </div>
  );
}
