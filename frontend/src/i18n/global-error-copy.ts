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
    title: '치명적인 시스템 에러',
    description: '애플리케이션 전역 레이어에서 예상치 못한 치명적인 오류가 검출되었습니다.',
    hiddenNotice: '오류 세부 정보는 안전하게 숨겨졌습니다.',
    referenceLabel: '문의할 때 오류 참조 번호를 알려 주세요:',
    retry: '시스템 리셋 및 복구',
  },
  en: {
    title: 'Critical system error',
    description: 'An unexpected critical error occurred at the global application layer.',
    hiddenNotice: 'Error details have been safely hidden.',
    referenceLabel: 'Share this error reference number when contacting support:',
    retry: 'Reset and recover system',
  },
};

export function globalErrorCopy(locale: AppLocale): GlobalErrorCopy {
  return GLOBAL_ERROR_COPY[locale];
}
