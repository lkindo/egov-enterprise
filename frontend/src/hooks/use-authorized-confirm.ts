'use client';

import { useLayoutEffect, useRef } from 'react';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import type { UserInfo } from '@/services/foundation/auth/authService';

/** 확인창을 연 사이 계정·권한·대상이 바뀌거나 화면을 떠나면 이전 요청에 대한 동의는 무효다. */
export function useAuthorizedConfirm(user: UserInfo | null, allowed: boolean, target: string | number) {
  const confirm = useConfirm();
  const generation = useRef(0);
  useLayoutEffect(() => () => {
    generation.current += 1;
  }, [user?.id, user?.esntlId, user?.authorizationVersion, allowed, target]);

  return async (options: Parameters<typeof confirm>[0]) => {
    if (!allowed) return false;
    const opened = generation.current;
    const accepted = await confirm(options);
    return accepted && generation.current === opened;
  };
}
