'use client';

import { useSyncExternalStore } from 'react';
import { SSO_LABEL_ATTRIBUTE } from '@/lib/auth/sso-setting';

const documentLabel = () => document.documentElement.getAttribute(SSO_LABEL_ATTRIBUTE);
const subscribeNever = () => () => {};

/** 통합로그인 단추의 이름. 쓰지 않는 배포면 null 이다. 서버에서 그릴 때도 null 이고 브라우저가 이어받은 뒤에 정해진다. */
export function useSsoLabel(): string | null {
  return useSyncExternalStore(subscribeNever, documentLabel, () => null);
}
