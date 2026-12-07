import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { components } from '@/types/generated-api';
import { getActiveCodesOperation } from '@/types/generated-operations';

/** 공통코드 상세 한 행. 업무 화면은 `dtlCd` 를 값으로, `dtlCdNm` 을 보이는 이름으로 쓴다. */
export type CommonCode = components['schemas']['CommonCodeDto'];

/**
 * 업무 화면용 공통코드 조회(`GET /api/v1/codes/{codeGroupId}`). 로그인한 사용자면 읽는다 — 코드 관리 화면의
 * 관리 API(`CodeAdminService`)는 코드 관리 권한이 있어야 읽히므로 업무 화면의 선택 목록은 이 서비스를 쓴다.
 */
export const commonCodeLookupService = {
  /**
   * 그룹의 사용 중인 상세 코드(코드 순). 그룹과 그 분류도 사용 중이어야 하며, 없거나 사용 안 함인 그룹은 빈 배열이다 —
   * 화면은 그것을 '고를 것이 없다'로 보인다.
   */
  getActiveCodes: (codeGroupId: string): Promise<CommonCode[]> =>
    executeGeneratedOperation(getActiveCodesOperation, { path: { codeGroupId } }),
};
