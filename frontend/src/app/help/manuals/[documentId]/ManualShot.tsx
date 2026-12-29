'use client';

import type { ReactNode } from 'react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { BlobImage } from '@/app/components/ui/blob-image';
import { helpUserService, type HelpManualShot } from '@/services/business/user/help/HelpUserService';

export const manualShotQuery = (documentId: string, shotId: string) => queryOptions({
  queryKey: ['manual-shot', documentId, shotId],
  queryFn: ({ signal }) => helpUserService.getManualShot(documentId, shotId, { signal, suppressErrorToast: true }),
  // 서버와 함께 배포되는 파일이라 화면을 보는 동안 바뀌지 않는다.
  staleTime: Infinity,
  retry: false,
  throwOnError: false,
});

/** 매뉴얼의 화면 사진. 받기 전에도 사진만큼 자리를 비워 두어 아래 글과 절의 위치가 밀리지 않는다. */
export function ManualShot({ documentId, shot, alt, caption }: { documentId: string; shot: HelpManualShot; alt: string; caption: ReactNode }) {
  const { data: blob, isError } = useQuery(manualShotQuery(documentId, shot.shotId));
  return (
    <figure className="my-4">
      {blob ? (
        <BlobImage blob={blob} alt={alt} width={shot.width} height={shot.height} className="mx-auto h-auto max-w-full rounded-md border border-border" />
      ) : (
        <div
          style={{ width: shot.width, aspectRatio: `${shot.width} / ${shot.height}` }}
          className="mx-auto flex max-w-full items-center justify-center rounded-md bg-muted text-sm text-muted-foreground"
        >
          {isError ? '사진을 불러오지 못했습니다.' : '사진을 불러오는 중입니다.'}
        </div>
      )}
      <figcaption className="mt-2 text-center text-sm text-muted-foreground">{caption}</figcaption>
    </figure>
  );
}
