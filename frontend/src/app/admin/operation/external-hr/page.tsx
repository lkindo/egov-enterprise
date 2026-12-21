import { Suspense } from 'react';
import { SITE_IDENTITY } from '@/config/site-identity';
import { getServerUser } from '@/lib/auth/server-user';
import { canPermission } from '@/lib/auth/permissions';
import {
    externalHrAdminService,
    type ExternalHrListItem,
} from '@/services/foundation/operation/ExternalHrAdminService';
import { eventService, type EventInfo } from '@/services/foundation/operation/eventService';
import { fetchAllPages } from '@/lib/api/fetch-all-pages';
import type { PageResponse } from '@/types/foundation/system';
import ExternalHrClient from './ExternalHrClient';

export const metadata = {
    title: `행사 외부인사 관리 | ${SITE_IDENTITY.frameworkName}`,
    description: '운영 관리 외부인사 정보를 관리합니다.',
};

const PAGE_SIZE = 10;

export default async function ExternalHrPage() {
    // 프리페치 실패를 '빈 페이지'로 바꿔치기하면 화면이 "데이터 0건"으로 거짓말한다(감사 P1-1).
    // 실패 시 null 을 넘겨 클라이언트가 직접 재조회하고, 실패하면 error/onRetry 로 화면에 드러내게 한다.
    const serverUser = await getServerUser();
    const [pageResult, eventsResult] = await Promise.allSettled([
        canPermission(serverUser, 'EXT_HR_READ')
            // 서버는 1부터 세는 page 를 받는다(ADR-0036)
            ? externalHrAdminService.getExternalHrList({ page: 1, size: PAGE_SIZE })
            : Promise.resolve(null),
        canPermission(serverUser, 'EVENT_READ')
            ? fetchAllPages((page, size) => eventService.getEvents({ page, size }))
            : Promise.resolve(null),
    ]);
    // null 시드는 클라이언트 재조회와 기존 오류 상태를 유지한다.
    const initialPage: PageResponse<ExternalHrListItem> | null = pageResult.status === 'fulfilled' ? pageResult.value : null;
    const initialEvents: EventInfo[] | null = eventsResult.status === 'fulfilled' ? eventsResult.value : null;

    return (
        <Suspense fallback={<div className="flex items-center justify-center min-h-[400px]"><h1 className="sr-only">행사 외부인사 관리를 불러오는 중</h1>불러오는 중…</div>}>
            <ExternalHrClient initialPage={initialPage} initialEvents={initialEvents} initialPrincipalId={serverUser?.id ?? ''} />
        </Suspense>
    );
}
