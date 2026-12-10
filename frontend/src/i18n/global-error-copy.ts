import type { AppLocale } from './locales';

export interface GlobalErrorCopy {
  readonly title: string;
  readonly description: string;
  readonly hiddenNotice: string;
  readonly referenceLabel: string;
  readonly retry: string;
}

/**
 * 루트 레이아웃·로케일 공급자 밖에서 그리는 전역 치명 오류 화면 문구(ADR-0063).
 *
 * <p>`global-error.tsx` 는 루트 레이아웃 자체가 실패해 `I18nProvider` 없이 그려질 수 있고, 클라이언트 번들에 전체 카탈로그 JSON 을
 * 싣지 않기 위해(결정 2) 이 5개 문구만 별도로 둔다. 키 집합과 한글 부재 여부는 `errors-english.test.tsx` 가 함께 본다.
 */
export const GLOBAL_ERROR_COPY: Readonly<Record<AppLocale, GlobalErrorCopy>> = {
  ko: {
    title: '일시적인 오류가 발생했습니다',
    description: '예상치 못한 문제가 발생하여 화면을 표시할 수 없습니다.',
    hiddenNotice: '오류 세부 정보는 안전하게 숨겨졌습니다.',
    referenceLabel: '문의할 때 오류 참조 번호를 알려 주세요:',
    // 단추는 reset() 으로 화면을 다시 그려 볼 뿐 시스템을 되돌리지 않는다 — 다른 오류 화면의 재시도 이름(common.retry·error.retryFull)과 같다.
    retry: '다시 시도',
  },
  en: {
    title: 'A temporary error occurred',
    description: 'An unexpected problem prevented this screen from displaying.',
    hiddenNotice: 'Error details have been safely hidden.',
    referenceLabel: 'Share this error reference number when you ask for help:',
    retry: 'Try again',
  },
};

export function globalErrorCopy(locale: AppLocale): GlobalErrorCopy {
  return GLOBAL_ERROR_COPY[locale];
}
