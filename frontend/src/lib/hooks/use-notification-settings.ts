'use client';

import { useQuery } from '@tanstack/react-query';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { getNotificationSettingsOperation } from '@/types/generated-operations';

export const notificationSettingsKey = ['notifications', 'settings'] as const;

/**
 * 이 구성의 알림 분류와 종류, 내가 받는지. 수신 설정 창과 알림 센터의 분류 거르기가 함께 쓴다.
 * 다른 탭에서 바꿨을 수 있어 화면을 열거나 창으로 돌아올 때마다 다시 읽는다. 실패는 쓰는 화면이 직접 보인다.
 */
export function useNotificationSettings() {
  return useQuery({
    queryKey: notificationSettingsKey,
    queryFn: () => executeGeneratedOperation(getNotificationSettingsOperation, { config: { suppressErrorToast: true } }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
}
