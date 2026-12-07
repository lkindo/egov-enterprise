import type { APIRequestContext, APIResponse } from '@playwright/test';

const DEPARTMENTS = '/api/v1/admin/system/departments';

/**
 * 부서 삭제는 화면이 읽은 버전(`?version=`)을 요구한다 — 없으면 400, 그사이 바뀌었으면 409 다. 시험이 만든 부서를 API 로 지울 때는
 * 상세를 다시 읽어 지금 버전으로 지운다. 이미 없으면 상세의 404 를 그대로 돌려준다. 상세를 그 밖의 이유로 못 읽으면 버전 없이
 * 보내지 않고 멈춘다 — 보내면 400 이 되어 정리 실패의 원인이 '버전 없음'으로 가려진다.
 */
export async function deleteDepartment(request: APIRequestContext, id: string, headers?: Record<string, string>): Promise<APIResponse> {
  const detail = await request.get(`${DEPARTMENTS}/${id}`, headers ? { headers } : undefined);
  if (detail.status() === 404) return detail;
  if (!detail.ok()) throw new Error(`부서 ${id} 상세를 읽지 못해(${detail.status()}) 버전을 모른다 — 삭제를 보내지 않았다`);
  const version = ((await detail.json()) as { data?: { version?: number | null } }).data?.version;
  if (typeof version !== 'number') throw new Error(`부서 ${id} 상세에 버전이 없다 — 삭제를 보내지 않았다`);
  return request.delete(`${DEPARTMENTS}/${id}`, { ...(headers ? { headers } : {}), params: { version } });
}
