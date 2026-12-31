/**
 * codeActions 서버 액션 테스트.
 *
 * [2026-08-09 신설] 이 파일은 커버리지 0% 였다(83줄 전량 미커버).
 *
 * 서버 액션은 쿠키에서 accessToken 을 꺼내 백엔드 호출에 실어 나르는 **인증 경계 코드**다.
 * 그런데 이 계층에서 조용히 틀어질 수 있는 것이 셋 있다:
 *
 *   ① 인증 헤더가 안 붙으면 → 백엔드가 401 을 낸다. 화면은 "저장 실패" 만 보여준다.
 *   ② isNew 분기가 뒤집히면 → **수정이 생성으로**(중복 행) 또는 **생성이 수정으로**(대상 없음) 간다.
 *   ③ revalidatePath 가 빠지면 → 저장은 됐는데 목록이 옛 데이터를 보여준다. 사용자는 실패로 읽는다.
 *
 * 셋 다 예외가 나지 않아서 타입 검사·빌드로는 잡히지 않는다. 여기서 고정한다.
 */

vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { vi, describe, it, expect, beforeEach } from 'vitest';
import {
  saveCodeDetail, deleteCodeDetail, saveCmmnCodeHierarchyAction, saveClCodeAction, saveCmmnCodeAction,
} from '../codeActions';
import { codeAdminService } from '@/services/foundation/system/CodeAdminService';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@/services/foundation/system/CodeAdminService', () => ({
  codeAdminService: {
    createDetailCode: vi.fn(),
    updateDetailCode: vi.fn(),
    deleteDetailCode: vi.fn(),
    updateCmmnCodeHierarchy: vi.fn(),
    updateClCode: vi.fn(),
    updateCmmnCode: vi.fn(),
  },
}));

const CODE_PATH = '/admin/system/common-code';

/** accessToken 쿠키가 있는 상태로 만든다. */
function withToken(token: string | undefined) {
  vi.mocked(cookies).mockResolvedValue({
    get: (name: string) => (name === 'accessToken' && token ? { name, value: token } : undefined),
  } as unknown as Awaited<ReturnType<typeof cookies>>);
}

describe('codeActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withToken('TOKEN-123');
  });

  describe('saveCodeDetail', () => {
    it('신규 저장은 create 를 부른다 (isNew 미지정은 신규로 본다)', async () => {
      const result = await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1', dtlCdNm: '이름' });

      expect(codeAdminService.createDetailCode).toHaveBeenCalledTimes(1);
      expect(codeAdminService.updateDetailCode).not.toHaveBeenCalled();
      expect(result).toEqual({ success: true, message: '상세 코드가 저장되었습니다.' });
    });

    it('isNew=false 면 update 를 부르고 키를 인자로 넘긴다', async () => {
      // 분기가 뒤집히면 수정이 생성이 되어 **PK 중복**이거나 중복 행이 된다.
      await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1', dtlCdNm: '수정', isNew: false });

      expect(codeAdminService.createDetailCode).not.toHaveBeenCalled();
      expect(codeAdminService.updateDetailCode).toHaveBeenCalledTimes(1);
      const [cdId, dtlCd] = vi.mocked(codeAdminService.updateDetailCode).mock.calls[0]!;
      expect(cdId).toBe('G1');
      expect(dtlCd).toBe('D1');
    });

    it('isNew 플래그는 백엔드로 전송되지 않는다', async () => {
      await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1', dtlCdNm: '이름', isNew: true });

      const [payload] = vi.mocked(codeAdminService.createDetailCode).mock.calls[0]!;
      // 화면 전용 플래그가 DTO 에 섞여 나가면 백엔드가 모르는 필드를 받는다.
      expect(payload).not.toHaveProperty('isNew');
      expect(payload).toMatchObject({ cdId: 'G1', dtlCd: 'D1', dtlCdNm: '이름' });
    });

    it('accessToken 을 Authorization 헤더로 전달한다', async () => {
      await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1' });

      const config = vi.mocked(codeAdminService.createDetailCode).mock.calls[0]![1];
      // 헤더가 빠지면 백엔드가 401 을 내는데, 화면에는 "저장 실패" 로만 보인다.
      expect(config).toEqual({ headers: { Authorization: 'Bearer TOKEN-123' } });
    });

    it('토큰이 없으면 빈 설정으로 호출한다 (undefined 헤더를 만들지 않는다)', async () => {
      withToken(undefined);

      await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1' });

      const config = vi.mocked(codeAdminService.createDetailCode).mock.calls[0]![1];
      expect(config).toEqual({});
    });

    it('저장에 성공하면 목록 경로를 재검증한다', async () => {
      await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1' });

      // 빠지면 저장은 됐는데 목록이 옛 데이터를 보여준다 — 사용자는 실패로 읽는다.
      expect(revalidatePath).toHaveBeenCalledWith(CODE_PATH);
    });

    it('백엔드 오류는 throw 하지 않고 메시지로 돌려준다', async () => {
      vi.mocked(codeAdminService.createDetailCode).mockRejectedValueOnce({
        response: { data: { message: '중복된 코드입니다.' } },
      });

      const result = await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1' });

      // 서버 액션이 throw 하면 Next 가 500 을 내고 사용자는 이유를 못 본다.
      expect(result.success).toBe(false);
      expect(result.message).toBe('중복된 코드입니다.');
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('백엔드 필드 오류를 서버 액션 결과에 보존한다', async () => {
      vi.mocked(codeAdminService.createDetailCode).mockRejectedValueOnce({
        response: {
          data: {
            message: '입력값을 확인해 주세요.',
            errors: [{ field: 'dtlCdNm', message: '코드 명칭은 이미 사용 중입니다.' }],
          },
        },
      });

      const result = await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1', dtlCdNm: '중복' });

      expect(result).toMatchObject({
        success: false,
        fieldErrors: { dtlCdNm: '코드 명칭은 이미 사용 중입니다.' },
      });
    });

    it('메시지 없는 오류는 기본 문구로 대체한다', async () => {
      vi.mocked(codeAdminService.createDetailCode).mockRejectedValueOnce({});

      const result = await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1' });

      expect(result.success).toBe(false);
      expect(result.message).toBe('저장 중 오류 발생');
    });
  });

  describe('deleteCodeDetail', () => {
    it('키 두 개와 버전을 넘기고 목록을 재검증한다', async () => {
      const result = await deleteCodeDetail(null, { cdId: 'G1', dtlCd: 'D1', version: 2 });

      expect(codeAdminService.deleteDetailCode).toHaveBeenCalledWith(
        'G1',
        'D1',
        2,
        { headers: { Authorization: 'Bearer TOKEN-123' } }
      );
      expect(revalidatePath).toHaveBeenCalledWith(CODE_PATH);
      expect(result.success).toBe(true);
    });

    it('삭제 실패는 메시지로 돌려주고 재검증하지 않는다', async () => {
      vi.mocked(codeAdminService.deleteDetailCode).mockRejectedValueOnce({
        response: { status: 409, data: { message: '다른 요청이 먼저 변경했습니다.' } },
      });

      const result = await deleteCodeDetail(null, { cdId: 'G1', dtlCd: 'D1', version: 2 });

      expect(result).toEqual({ success: false, message: '다른 요청이 먼저 변경했습니다.', conflict: true });
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  });

  describe('saveCmmnCodeHierarchyAction', () => {
    /** 서버에서 clsfCd 소속으로 불러온 그룹을 parentId 아래에 둔 탐색기 노드. */
    const group = (id: string, parentId: string | undefined, clsfCd: string, version?: number) =>
      ({ id, parentId, type: 'group', data: { cdId: id, clsfCd, ...(version === undefined ? {} : { version }) } });

    it('옮긴 코드그룹만 읽은 버전과 함께 보낸다 — 분류와 옮기지 않은 그룹은 보내지 않는다', async () => {
      await saveCmmnCodeHierarchyAction([
        group('G1', 'CLS1', 'CLS0', 3),
        { id: 'CLS1', parentId: undefined, type: 'classification' },
        group('G2', 'CLS2', 'CLS2', 7),
        group('G3', 'CLS2', 'CLS1', 0),
      ] as never);

      const [payload] = vi.mocked(codeAdminService.updateCmmnCodeHierarchy).mock.calls[0]!;
      // 필터가 뒤집히면 분류가 그룹으로 이동 요청되고, 옮기지 않은 그룹까지 보내면 남이 옮긴 그룹을 되돌린다.
      expect(payload).toEqual([
        { cdId: 'G1', clsfCd: 'CLS1', version: 3 },
        { cdId: 'G3', clsfCd: 'CLS2', version: 0 },
      ]);
    });

    it('parentId 가 없는 그룹은 제외한다 — 트리에 표현될 수 없다', async () => {
      await saveCmmnCodeHierarchyAction([
        group('G1', 'CLS1', 'CLS0', 1),
        group('G2', undefined, 'CLS0', 1),
        group('G3', '', 'CLS0', 1),
      ] as never);

      const [payload] = vi.mocked(codeAdminService.updateCmmnCodeHierarchy).mock.calls[0]!;
      expect(payload).toEqual([{ cdId: 'G1', clsfCd: 'CLS1', version: 1 }]);
    });

    it('옮긴 그룹의 버전을 모르면 보내지 않고 다시 불러오게 한다', async () => {
      const result = await saveCmmnCodeHierarchyAction([
        group('G1', 'CLS1', 'CLS0', 1),
        group('G2', 'CLS1', 'CLS0'),
      ] as never);

      expect(codeAdminService.updateCmmnCodeHierarchy).not.toHaveBeenCalled();
      expect(result).toEqual({ success: false, message: '공통코드 목록을 다시 불러온 뒤 저장해 주세요.' });
    });

    it('보낼 것이 없으면 호출하지 않고 성공으로 끝낸다', async () => {
      const result = await saveCmmnCodeHierarchyAction([
        { id: 'CLS1', parentId: undefined, type: 'classification' },
        group('G1', 'CLS1', 'CLS1', 2),
      ] as never);

      // 빈 배열을 그대로 보내면 백엔드가 "전체 삭제" 로 해석할 여지가 있다.
      expect(codeAdminService.updateCmmnCodeHierarchy).not.toHaveBeenCalled();
      expect(result).toEqual({ success: true, message: '변경할 코드그룹이 없습니다.' });
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('성공하면 목록을 재검증한다', async () => {
      await saveCmmnCodeHierarchyAction([group('G1', 'CLS1', 'CLS0', 1)] as never);

      expect(revalidatePath).toHaveBeenCalledWith(CODE_PATH);
    });

    it('실패는 메시지로 돌려주고, 409 일 때만 conflict 를 붙인다', async () => {
      vi.mocked(codeAdminService.updateCmmnCodeHierarchy).mockRejectedValueOnce({});
      const failed = await saveCmmnCodeHierarchyAction([group('G1', 'CLS1', 'CLS0', 1)] as never);
      expect(failed).toEqual({ success: false, message: '계층 구조 저장 중 오류 발생' });

      vi.mocked(codeAdminService.updateCmmnCodeHierarchy).mockRejectedValueOnce(
        { response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });
      const stale = await saveCmmnCodeHierarchyAction([group('G1', 'CLS1', 'CLS0', 1)] as never);
      expect(stale).toEqual({ success: false, message: '다른 사용자가 먼저 수정했습니다.', conflict: true });
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  });
  // [2026-10-18] 낙관적 잠금(V2_133) — 분류·그룹·상세 코드 수정은 화면이 읽은 버전을 그대로 보내고, 다른 사람이
  //   먼저 고쳤으면(409) 화면이 목록을 다시 읽도록 conflict 를 알린다. 409 가 아닌 실패에는 붙이지 않는다.
  describe('동시 수정(409)', () => {
    const conflict = { response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } };

    it('분류 수정은 버전을 실어 보내고, 409 면 conflict 와 서버 사유를 돌려주며 재검증하지 않는다', async () => {
      vi.mocked(codeAdminService.updateClCode).mockRejectedValueOnce(conflict);

      const result = await saveClCodeAction(null, { clsfCd: 'CLS1', clsfCdNm: '분류', useYn: 'Y', isNew: false, version: 5 });

      expect(codeAdminService.updateClCode).toHaveBeenCalledWith('CLS1', expect.objectContaining({ version: 5 }), expect.anything());
      expect(result).toEqual({ success: false, message: '다른 사용자가 먼저 수정했습니다.', conflict: true });
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('그룹 수정도 버전을 실어 보내고 409 를 conflict 로 알린다', async () => {
      vi.mocked(codeAdminService.updateCmmnCode).mockRejectedValueOnce(conflict);

      const result = await saveCmmnCodeAction(null, { cdId: 'G1', cdIdNm: '그룹', clsfCd: 'CLS1', useYn: 'Y', isNew: false, version: 2 });

      expect(codeAdminService.updateCmmnCode).toHaveBeenCalledWith('G1', expect.objectContaining({ version: 2 }), expect.anything());
      expect(result).toMatchObject({ success: false, conflict: true });
    });

    it('상세 코드 수정의 409 는 conflict 이고, 다른 실패에는 conflict 가 없다', async () => {
      vi.mocked(codeAdminService.updateDetailCode).mockRejectedValueOnce(conflict);
      const stale = await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1', dtlCdNm: '이름', isNew: false, version: 1 });
      expect(codeAdminService.updateDetailCode).toHaveBeenCalledWith('G1', 'D1', expect.objectContaining({ version: 1 }), expect.anything());
      expect(stale).toMatchObject({ success: false, conflict: true });

      vi.mocked(codeAdminService.updateDetailCode).mockRejectedValueOnce({ response: { status: 404, data: { message: '없는 코드' } } });
      const missing = await saveCodeDetail(null, { cdId: 'G1', dtlCd: 'D1', dtlCdNm: '이름', isNew: false, version: 1 });
      expect(missing).not.toHaveProperty('conflict');
    });
  });
});
