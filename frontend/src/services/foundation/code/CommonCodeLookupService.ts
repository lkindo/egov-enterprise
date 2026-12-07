import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { components } from '@/types/generated-api';
import { getActiveCodesOperation } from '@/types/generated-operations';

/**
 * 선택 목록의 공통코드 한 항목 — `dtlCd` 는 값, `dtlCdNm` 은 보이는 이름(이름 없는 행은 서버가 코드 값을 준다). 설명은 오지 않는다:
 * 결재 업무 구분처럼 설명 칸에 업무 자료를 두는 그룹이 있어, 그것은 각 업무의 권한 있는 조회로 읽는다.
 */
export type CommonCode = components['schemas']['CommonCodeOptionResponse'];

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
