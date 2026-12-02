/**
 * 공통 코드 상세 조회 키. 기능을 뺀 생성물에서 연쇄 제거에 걸리지 않게 어떤 모듈도 import 하지 않는다.
 */
export const commonCodeKeys = {
  detailCodesRoot: ['cmmn-detail-codes'] as const,
  detailCodes: (codeId: string | null) => [...commonCodeKeys.detailCodesRoot, codeId] as const,
};
