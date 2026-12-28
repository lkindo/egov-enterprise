import { isAxiosError } from 'axios';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import type { UserBulkCheckRow } from '@/services/foundation/system/UserAdminService';

/** 한 요청에 보내는 사람 수. 서버도 같은 수까지만 받는다(비밀번호 해시가 한 사람에 수백 ms 걸린다). */
export const REGISTER_CHUNK = 20;

/** waiting 등록 전 · done 등록됨 · problem 고쳐야 함 · unknown 등록됐는지 모름 */
export type BulkRowStatus = 'waiting' | 'done' | 'problem' | 'unknown';

export interface BulkUserRow extends UserBulkCheckRow {
  status: BulkRowStatus;
  /** 서버가 등록하지 못한다고 답한 이유. */
  reason?: string;
  /** 서버가 등록했다고 답한 사람만 가진다. */
  password?: string;
}

/** 서버가 처리했는지 알 수 없는 실패인가 — 응답이 없거나 서버 쪽 오류다. 4xx 는 저장하지 않았다는 답이다. */
export function isOutcomeUnknown(error: unknown): boolean {
  if (!isAxiosError(error)) return true;
  const status = error.response?.status;
  return status === undefined || status >= 500;
}

/** 부서 말고 파일에 적은 나머지 값. 등록하기 전에 무엇이 저장되는지 보인다. */
export function extraValues(row: BulkUserRow): string[] {
  return ([['사번', row.emplNo], ['직위', row.ofcpsNm], ['이메일', row.emlAddr], ['휴대전화', row.mblTelno], ['사무실', row.officeTelno]] as const)
    .filter(([, value]) => value).map(([label, value]) => `${label} ${value}`);
}

/** 서버가 거절한 사람과 이유. 서버는 어긋난 첫 사람을 users[2].userId 처럼 요청의 위치로 가리킨다. */
export function rejectedRow(error: unknown, chunk: readonly BulkUserRow[]): { row: BulkUserRow; reason: string } | null {
  const [field, reason] = Object.entries(extractFieldErrors(error) ?? {})[0] ?? [];
  const row = chunk[Number(field?.match(/^users\[(\d+)]/)?.[1] ?? Number.NaN)];
  return row && reason ? { row, reason } : null;
}
