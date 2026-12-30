import { expect,test } from '../fixtures/api-test';
import { getAdminBearerToken } from '../utils/admin-token';
import { screenYmd } from '../helpers/screen-date';
import { deleteOwnedVersionedFixture } from '../helpers/versioned-cleanup';
const JOB_API = '/api/v1/dept-jobs';
/** 이 스펙이 만든 자원만 지우기 위한 접두사. 다른 tier·cleanup 정책과 겹치지 않는 고유값을 쓴다. */
const PREFIX = 'E2E25_';
test.describe('부서 업무 ↔ 업무 보고 사슬', () => {
    // UI 검증은 저장된 관리자 세션을 재사용한다. 이 선언이 없으면 미인증 상태로 로그인 화면이 뜬다.
    test.use({ storageState: 'playwright/.auth/admin.json' });
    let auth: Record<string, string>;
    test.beforeAll(() => {
        auth = { Authorization: `Bearer ${getAdminBearerToken()}` };
    });
    // ─────────────────────────────────────────────────────────────────────────
    // 부서 업무 (DeptJob)
    // ─────────────────────────────────────────────────────────────────────────
    test('부서 업무: 서버 채번 등록 → 상세 → 검색 → 수정 → 삭제', async ({ request }) => {
        const name = `${PREFIX}Job_${Date.now()}`;
        // 1) 등록 — deptTaskSn(PK)를 보내지 않아도 DB identity가 채번해야 한다.
        //    업무함(deptTaskBoxSn)도 보내지 않는다. 이 조합이 f02c35295 의 3번 결함
        //    ("업무함 미지정 업무는 조회가 400 으로 깨진다")을 재현하는 조건이다.
        const createRes = await request.post(JOB_API, {
            headers: auth,
            data: { deptTaskNm: name, deptTaskCn: '회귀 방어용 업무', prrtyRnk: '2' },
        });
        expect(createRes.ok(), '부서 업무 등록은 PK 없이도 성공해야 한다 (컨트롤러 매핑 부재/PK 미채번 회귀)').toBeTruthy();
        const deptTaskSn = (await createRes.json()).data as number;
        expect(deptTaskSn, 'DB가 채번한 업무 일련번호가 반환되어야 한다').toBeGreaterThan(0);
        try {
            // 2) 상세 조회 — 업무함이 null 인 상태에서도 200 이어야 한다.
            //    종전에는 required() 가드 때문에 여기서 400 이 났다.
            const detailRes = await request.get(`${JOB_API}/${deptTaskSn}`, { headers: auth });
            expect(detailRes.ok(), '업무함 미지정(null) 업무도 상세 조회가 되어야 한다').toBeTruthy();
            const detail = (await detailRes.json()).data;
            expect(detail.deptTaskNm).toBe(name);
            // 담당자 미지정 시 서버가 등록자를 담당자로 채운다(등록 폼에 담당자 UI 가 없기 때문).
            expect(detail.picId, '담당자 미지정 시 등록자가 담당자로 채워져야 한다').toBeTruthy();
            // 3) 검색 — 서버가 실제로 걸러야 한다.
            //    searchCondition 미지정 시 컨트롤러가 업무명 검색("0")을 기본값으로 둔다.
            //    종전에는 조건이 붙지 않아 키워드를 받고도 전체를 돌려줬다.
            const hitRes = await request.get(`${JOB_API}?searchWrd=${encodeURIComponent(name)}&page=1&size=10`, { headers: auth });
            expect(hitRes.ok()).toBeTruthy();
            const hitList = (await hitRes.json()).data.list as Array<{ deptTaskSn: number }>;
            expect(hitList.some((j) => j.deptTaskSn === deptTaskSn), '등록한 업무가 제목 검색에 잡혀야 한다').toBeTruthy();
            const missRes = await request.get(`${JOB_API}?searchWrd=${PREFIX}NO_SUCH_JOB_ZZZ&page=1&size=10`, { headers: auth });
            const missList = (await missRes.json()).data.list as unknown[];
            expect(missList.length, '일치하지 않는 키워드는 0건이어야 한다 (검색 무력화 회귀)').toBe(0);
            // 4) 수정 — 업무함·담당자를 보내지 않으면 update 가 null 로 덮어쓴다는 점은
            //    폼이 값을 왕복시켜 방어한다. 여기서는 계약(수정이 반영되는가)만 본다.
            const editedName = `${name}_edited`;
            // [2026-10-18 V2_133] 수정은 상세에서 읽은 버전을 함께 보낸다.
            const updRes = await request.put(`${JOB_API}/${deptTaskSn}`, {
                headers: auth,
                data: { deptTaskNm: editedName, deptTaskCn: '수정됨', prrtyRnk: '1', picId: detail.picId, version: detail.version },
            });
            expect(updRes.ok(), '부서 업무 수정이 성공해야 한다').toBeTruthy();
            // 같은 옛 버전으로 다시 저장하면 앞 저장을 덮지 않고 409 다(마지막 저장이 조용히 이기지 않는다).
            const staleRes = await request.put(`${JOB_API}/${deptTaskSn}`, {
                headers: auth,
                data: { deptTaskNm: `${name}_stale`, deptTaskCn: '옛 화면', prrtyRnk: '3', picId: detail.picId, version: detail.version },
            });
            expect(staleRes.status(), '옛 버전으로 보낸 수정은 409 여야 한다').toBe(409);
            const staleDelete = await request.delete(`${JOB_API}/${deptTaskSn}`, { headers: auth, params: { version: detail.version } });
            expect(staleDelete.status(), '옛 버전으로 보낸 삭제도 409 여야 한다').toBe(409);
            const afterRes = await request.get(`${JOB_API}/${deptTaskSn}`, { headers: auth });
            const after = (await afterRes.json()).data;
            expect(after.deptTaskNm).toBe(editedName);
            expect(after.prrtyRnk).toBe('1');
            expect(after.picId, '수정 시 담당자를 왕복시키면 유지되어야 한다').toBe(detail.picId);
        }
        finally {
            // 5) 삭제 — 지운 뒤에는 404 여야 한다(종전 deleteById 는 없는 id 도 조용히 통과시켰다).
            const delRes = await deleteOwnedVersionedFixture(request, `${JOB_API}/${deptTaskSn}`, auth);
            expect(delRes.ok(), '부서 업무 삭제가 성공해야 한다').toBeTruthy();
            const goneRes = await request.get(`${JOB_API}/${deptTaskSn}`, { headers: auth });
            expect(goneRes.status(), '삭제한 업무의 상세는 404 여야 한다').toBe(404);
        }
    });
    test('부서 업무: 상태·마감일·댓글이 저장되고 조회에 드러난다', async ({ request }) => {
        const name = `${PREFIX}Flow_${Date.now()}`;
        // 어제로 정한다 — 시험 도중 한국 날짜가 바뀌어도 '기한 지남'은 그대로다.
        const createRes = await request.post(JOB_API, { headers: auth, data: { deptTaskNm: name, ddlnYmd: screenYmd(-1) } });
        expect(createRes.status()).toBe(201);
        const deptTaskSn = (await createRes.json()).data as number;
        const url = `${JOB_API}/${deptTaskSn}`;
        const read = async () => (await (await request.get(url, { headers: auth })).json()).data;
        const listed = async (status: string) => {
            const res = await request.get(JOB_API, { headers: auth, params: { searchWrd: name, status, page: 1, size: 10 } });
            expect(res.status()).toBe(200);
            return ((await res.json()).data.list as Array<{ deptTaskSn: number }>).map((job) => job.deptTaskSn);
        };
        try {
            const created = await read();
            expect(created).toMatchObject({ deptTaskSttsCd: 'TODO', ddlnYmd: screenYmd(-1), dueState: 'OVERDUE' });
            expect(await listed('open')).toEqual([deptTaskSn]);
            expect(await listed('done')).toEqual([]);

            const done = { deptTaskSttsCd: 'DONE', version: created.version };
            expect((await request.patch(`${url}/status`, { headers: auth, data: done })).status()).toBe(200);
            expect((await request.patch(`${url}/status`, { headers: auth, data: { ...done, deptTaskSttsCd: 'TODO' } })).status(),
                '옛 버전으로 보낸 상태 변경은 409 여야 한다').toBe(409);
            const completed = await read();
            expect(completed).toMatchObject({ deptTaskSttsCd: 'DONE', dueState: null });
            expect(completed.cmptnDt, '완료한 시각이 남아야 한다').toBeTruthy();
            expect(await listed('open')).toEqual([]);
            expect(await listed('done')).toEqual([deptTaskSn]);
            expect((await request.patch(`${url}/status`, { headers: auth, data: { deptTaskSttsCd: 'CLOSED', version: completed.version } })).status(),
                '정해지지 않은 상태는 400 이어야 한다').toBe(400);
            expect((await request.get(JOB_API, { headers: auth, params: { status: 'closed' } })).status(),
                '정해지지 않은 상태 구분은 400 이어야 한다').toBe(400);
            expect((await request.put(url, { headers: auth, data: { deptTaskNm: name, ddlnYmd: '20260231', version: completed.version } })).status(),
                '없는 날짜는 400 이어야 한다').toBe(400);

            const commentRes = await request.post(`${url}/comments`, { headers: auth, data: { cmntCn: '확인했습니다.' } });
            expect(commentRes.status()).toBe(201);
            const deptTaskCmntSn = (await commentRes.json()).data as number;
            const comments = (await (await request.get(`${url}/comments`, { headers: auth })).json()).data;
            expect(comments.list).toEqual([expect.objectContaining({ deptTaskCmntSn, cmntCn: '확인했습니다.', deletable: true })]);
            expect((await read()).version, '댓글은 업무의 버전을 바꾸지 않는다').toBe(completed.version);
            expect((await request.delete(`${url}/comments/${deptTaskCmntSn}`, { headers: auth })).status()).toBe(200);
            expect((await (await request.get(`${url}/comments`, { headers: auth })).json()).data.total).toBe(0);
        }
        finally {
            expect((await deleteOwnedVersionedFixture(request, url, auth)).status(), '이 시험이 만든 업무를 정리한다').toBe(200);
        }
    });
});
