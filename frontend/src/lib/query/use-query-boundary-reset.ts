import { useCallback } from 'react';
import { useQueryErrorResetBoundary } from '@tanstack/react-query';

/**
 * 라우트 오류 경계(`error.tsx`)의 "다시 시도" 처리기를 만든다.
 *
 * 전역 `throwOnError` 로 경계에 오른 조회는 react-query 의 오류 초기화 표지가 켜지기 전에는 다시 마운트돼도 서버에 다시 묻지
 * 않고 캐시의 같은 오류를 곧바로 다시 던진다(`retryOnMount=false`). 그래서 표지를 먼저 켠 뒤 Next 의 `reset()` 으로 경계를 푼다.
 */
export function useQueryBoundaryReset(reset: () => void): () => void {
  const { reset: resetQueryErrors } = useQueryErrorResetBoundary();
  return useCallback(() => {
    resetQueryErrors();
    reset();
  }, [resetQueryErrors, reset]);
}
