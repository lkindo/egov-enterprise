import type { APIRequestContext } from '@playwright/test';

/** 이 시험이 만든 자료만 정리한다. 화면에서 수정했을 수 있으므로 상세를 다시 읽고, 삭제 충돌은 그대로 전파한다. 주소록은 버전 대신 편집 토큰으로 지운다. */
export async function deleteOwnedVersionedFixture(request: APIRequestContext, path: string, headers?: Record<string, string>) {
    const detail = await request.get(path, { headers });
    if (detail.status() !== 200) throw new Error(`시험 자료 정리 전 상세 조회 실패 (${detail.status()})`);
    const { version, editToken } = (await detail.json()).data ?? {};
    if (typeof editToken === 'string') return request.delete(path, { headers, data: { editToken } });
    if (!Number.isInteger(version) || version < 0) throw new Error('시험 자료의 삭제 버전이 유효하지 않습니다.');
    return request.delete(path, { headers, params: { version } });
}
