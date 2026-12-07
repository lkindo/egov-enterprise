import type { APIRequestContext, APIResponse } from '@playwright/test';

const DEPARTMENTS = '/api/v1/admin/system/departments';

/**
 * 부서 삭제는 화면이 읽은 버전(`?version=`)을 요구한다 — 없으면 400, 그사이 바뀌었으면 409 다. 시험이 만든 부서를 API 로 지울 때는
 * 상세를 다시 읽어 지금 버전으로 지운다. 상세를 못 읽으면(이미 지워짐 등) 버전 없이 보내 서버의 거부를 그대로 돌려준다.
 */
export async function deleteDepartment(request: APIRequestContext, id: string, headers?: Record<string, string>): Promise<APIResponse> {
  const detail = await request.get(`${DEPARTMENTS}/${id}`, headers ? { headers } : undefined);
  const version = detail.ok() ? ((await detail.json()) as { data?: { version?: number | null } }).data?.version : undefined;
  return request.delete(`${DEPARTMENTS}/${id}`, {
    ...(headers ? { headers } : {}),
    ...(typeof version === 'number' ? { params: { version } } : {}),
  });
}
