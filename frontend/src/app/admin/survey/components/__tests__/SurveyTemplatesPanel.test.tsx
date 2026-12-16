import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { surveyAdminService } from '@/services/foundation/system/SurveyAdminService';
import SurveyTemplatesPanel from '../SurveyTemplatesPanel';
import { surveyTemplateCreateSchema } from '../survey-panel-form-validation';
import { parseGeneratedOperationRequest } from '@/lib/api/generated-operation';
import { updateTemplateOperation } from '@/types/generated-operations';
import { UnsavedChangesProvider } from '@/contexts/UnsavedChangesContext';
import { ToastProvider } from '@/app/components/ui/toast';
import { surveyKeys } from '@/queries/survey-keys';

const confirmMock = vi.hoisted(() => vi.fn());
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => confirmMock }));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 모든 쓰기 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
const FULL_PERMISSIONS = ['SURVEY_CREATE_ALL', 'SURVEY_UPDATE_ALL', 'SURVEY_DELETE_ALL'];
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));

vi.mock('@/services/foundation/system/SurveyAdminService', () => ({
  surveyAdminService: {
    createTemplate: vi.fn(),
    deleteTemplate: vi.fn(),
    getTemplateList: vi.fn(),
    getSurveyTemplate: vi.fn(),
    updateTemplate: vi.fn(),
  },
}));

const mocked = vi.mocked(surveyAdminService);

function renderPanel(queryClient = new QueryClient({
  defaultOptions: {
    mutations: { retry: false },
    queries: { retry: false },
  },
})) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider><UnsavedChangesProvider><SurveyTemplatesPanel /></UnsavedChangesProvider></ToastProvider>
    </QueryClientProvider>,
  );
}

describe('SurveyTemplatesPanel validation contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    confirmMock.mockResolvedValue(false);
    mocked.createTemplate.mockResolvedValue(undefined);
    mocked.updateTemplate.mockResolvedValue(undefined);
    mocked.deleteTemplate.mockResolvedValue(undefined);
    mocked.getTemplateList.mockResolvedValue({
      list: [],
      total: 0,
      page: 1,
      size: 50,
      totalPage: 0,
    });
  });

  it('오프라인으로 처음 열면 빈 목록으로 확정하지 않는다', () => {
    onlineManager.setOnline(false);
    try {
      renderPanel();
      expect(screen.getByText('템플릿 목록을 불러오는 중입니다.')).toBeInTheDocument();
      expect(screen.queryByText('등록된 템플릿이 없습니다.')).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('템플릿 목록 조회가 실패하면 "템플릿 없음" 대신 실패와 다시 시도를 보인다', async () => {
    mocked.getTemplateList.mockRejectedValue(new Error('network'));
    renderPanel();

    expect(await screen.findByText('템플릿 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('등록된 템플릿이 없습니다.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  it('generated SurveyTemplateDto의 유형/설명 최대 길이와 UI 필수를 보존한다', () => {
    const valid = {
      srvyTmpltTypeCd: 'A'.repeat(12),
      srvyTmpltExpln: '가'.repeat(4000),
    };

    expect(surveyTemplateCreateSchema.safeParse(valid).success).toBe(true);
    expect(surveyTemplateCreateSchema.safeParse({ ...valid, srvyTmpltTypeCd: '' }).success).toBe(false);
    expect(surveyTemplateCreateSchema.safeParse({ ...valid, srvyTmpltTypeCd: 'A'.repeat(13) }).success).toBe(false);
    expect(surveyTemplateCreateSchema.safeParse({ ...valid, srvyTmpltExpln: '가'.repeat(4001) }).success).toBe(false);
  });

  it('길이 오류는 write 없이 인라인으로 연결하고 첫 입력으로 이동한다', async () => {
    const user = userEvent.setup();
    renderPanel();
    const type = screen.getByLabelText('템플릿 유형 코드');
    fireEvent.change(type, { target: { value: 'A'.repeat(13) } });

    await user.click(screen.getByRole('button', { name: /템플릿 추가/ }));

    expect(mocked.createTemplate).not.toHaveBeenCalled();
    expect(type).toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByRole('alert', { name: /입력 오류/ })).toHaveTextContent('최대 12자');
    await waitFor(() => expect(type).toHaveFocus());
  });

  it('서버 필드 오류를 인라인으로 연결하고 입력값을 보존한다', async () => {
    mocked.createTemplate.mockRejectedValueOnce({
      response: {
        data: { errors: [{ field: 'srvyTmpltTypeCd', message: '이미 등록된 유형 코드입니다.' }] },
      },
    });
    const user = userEvent.setup();
    renderPanel();
    const type = screen.getByLabelText('템플릿 유형 코드');
    const explanation = screen.getByLabelText('템플릿 설명');
    await user.type(type, 'TYPE_A');
    await user.type(explanation, '보존할 설명');

    await user.click(screen.getByRole('button', { name: /템플릿 추가/ }));

    expect(await screen.findByText('이미 등록된 유형 코드입니다.')).toBeVisible();
    expect(type).toHaveValue('TYPE_A');
    expect(explanation).toHaveValue('보존할 설명');
    expect(type).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(type).toHaveFocus());
  });

  it('pending 시작 전 동기 잠금으로 같은 submit을 한 번만 보낸다', async () => {
    let resolveCreate!: () => void;
    mocked.createTemplate.mockReturnValueOnce(new Promise<void>((resolve) => {
      resolveCreate = resolve;
    }));
    const user = userEvent.setup();
    renderPanel();
    await user.type(screen.getByLabelText('템플릿 유형 코드'), 'TYPE_A');
    const submit = screen.getByRole('button', { name: /템플릿 추가/ });
    const form = submit.closest('form');

    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(mocked.createTemplate).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    await act(async () => {
      resolveCreate();
    });
  });

  it('템플릿 삭제 확인을 거부하면 요청을 보내지 않고 잠금을 푼다', async () => {
    mocked.getTemplateList.mockResolvedValue({
      list: [{ srvyTmpltSn: 101, srvyTmpltTypeCd: 'TYPE_A', srvyTmpltExpln: '기본 템플릿', frstRgtrId: 'admin', crtDt: '2026-08-06T00:00:00' }],
      total: 1, page: 1, size: 50, totalPage: 1,
    });
    confirmMock.mockResolvedValue(false);
    renderPanel();
    const remove = await screen.findByRole('button', { name: '기본 템플릿 템플릿 삭제' });

    await act(async () => { remove.click(); });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(mocked.deleteTemplate).not.toHaveBeenCalled();
    // 잠금이 풀려 다시 누를 수 있다.
    await act(async () => { remove.click(); });
    expect(confirmMock).toHaveBeenCalledTimes(2);
  });

  it('템플릿 삭제는 같은 tick 중복 요청을 막고 실패 상태를 보존한다', async () => {
    mocked.getTemplateList.mockResolvedValue({
      list: [{
        srvyTmpltSn: 101,
        srvyTmpltTypeCd: 'TYPE_A',
        srvyTmpltExpln: '기본 템플릿',
        frstRgtrId: 'admin',
        crtDt: '2026-08-06T00:00:00',
      }],
      total: 1,
      page: 1,
      size: 50,
      totalPage: 1,
    });
    let rejectDelete!: (reason: unknown) => void;
    mocked.deleteTemplate.mockReturnValueOnce(new Promise<void>((_resolve, reject) => {
      rejectDelete = reject;
    }));
    confirmMock.mockResolvedValue(true);
    renderPanel();
    const remove = await screen.findByRole('button', { name: '기본 템플릿 템플릿 삭제' });

    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mocked.deleteTemplate).toHaveBeenCalledTimes(1));
    // [2026-10-01] 삭제 전에 대상을 밝혀 한 번만 확인한다 — 종전에는 확인 없이 곧바로 요청이 나갔다.
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
      title: '설문 템플릿 삭제',
      message: expect.stringContaining('「기본 템플릿」'),
      variant: 'destructive',
    }));
    expect(screen.getByRole('button', { name: '기본 템플릿 템플릿 삭제 중' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '기본 템플릿 템플릿 삭제 중' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => rejectDelete(new Error('템플릿 삭제 권한이 없습니다.')));
    expect(await screen.findByText('템플릿 삭제 권한이 없습니다.')).toBeVisible();
    expect(screen.getByRole('button', { name: '기본 템플릿 템플릿 삭제' })).toBeEnabled();
  });
  it('수정은 최신 상세를 한 번 읽고 숨겨진 경로를 보존해 저장한다', async () => {
    const user = userEvent.setup();
    mocked.getTemplateList.mockResolvedValue({ list: [{ srvyTmpltSn: 11, srvyTmpltTypeCd: 'OLD', srvyTmpltExpln: '목록 설명' }], total: 1, page: 1, size: 50, totalPage: 1 });
    mocked.getSurveyTemplate.mockResolvedValue({ srvyTmpltSn: 11, srvyTmpltTypeCd: 'FRESH', srvyTmpltExpln: '최신 설명', srvyTmpltPathNm: '/templates/preserved', version: 0 });
    renderPanel();
    const edit = await screen.findByRole('button', { name: '목록 설명 템플릿 수정' });
    act(() => { edit.click(); edit.click(); });
    await waitFor(() => expect(screen.getByLabelText('템플릿 유형 코드')).toHaveValue('FRESH'));
    expect(mocked.getSurveyTemplate).toHaveBeenCalledTimes(1);
    expect(mocked.getSurveyTemplate).toHaveBeenCalledWith(11);
    await user.clear(screen.getByLabelText('템플릿 설명'));
    await user.type(screen.getByLabelText('템플릿 설명'), '수정 설명');
    await user.click(screen.getByRole('button', { name: '템플릿 수정 저장' }));
    await waitFor(() => expect(mocked.updateTemplate).toHaveBeenCalledWith(11, { srvyTmpltTypeCd: 'FRESH', srvyTmpltExpln: '수정 설명', srvyTmpltPathNm: '/templates/preserved', version: 0 }));
    expect(mocked.createTemplate).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '템플릿 추가' })).toBeEnabled();
  });

  it('입력 중 다른 템플릿 선택을 취소하면 상세 조회와 입력 교체를 하지 않는다', async () => {
    mocked.getTemplateList.mockResolvedValue({ list: [{ srvyTmpltSn: 12, srvyTmpltExpln: '다른 대상' }], total: 1, page: 1, size: 50, totalPage: 1 });
    mocked.getSurveyTemplate.mockResolvedValue({ srvyTmpltSn: 12, srvyTmpltTypeCd: 'NEXT', srvyTmpltExpln: '다른 설명' });
    const user = userEvent.setup();
    renderPanel();
    await user.type(screen.getByLabelText('템플릿 설명'), '보존할 초안');
    await user.click(await screen.findByRole('button', { name: '다른 대상 템플릿 수정' }));
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: '저장하지 않은 변경' }));
    expect(mocked.getSurveyTemplate).not.toHaveBeenCalled();
    expect(screen.getByLabelText('템플릿 설명')).toHaveValue('보존할 초안');
    confirmMock.mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: '다른 대상 템플릿 수정' }));
    await waitFor(() => expect(screen.getByLabelText('템플릿 설명')).toHaveValue('다른 설명'));
    expect(mocked.getSurveyTemplate).toHaveBeenCalledTimes(1);
  });

  it('상세 조회 실패는 오래된 목록 값으로 수정하지 않고 다시 시도할 수 있다', async () => {
    const user = userEvent.setup();
    mocked.getTemplateList.mockResolvedValue({ list: [{ srvyTmpltSn: 12, srvyTmpltExpln: '대상' }], total: 1, page: 1, size: 50, totalPage: 1 });
    mocked.getSurveyTemplate.mockRejectedValueOnce(new Error('상세 조회 실패'));
    renderPanel();
    await user.click(await screen.findByRole('button', { name: '대상 템플릿 수정' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('상세 조회 실패');
    expect(screen.queryByRole('button', { name: '템플릿 수정 저장' })).not.toBeInTheDocument();
    expect(mocked.updateTemplate).not.toHaveBeenCalled();
    mocked.getSurveyTemplate.mockResolvedValue({ srvyTmpltSn: 12, srvyTmpltTypeCd: 'T', srvyTmpltExpln: '복구' });
    await user.click(screen.getByRole('button', { name: '대상 템플릿 수정' }));
    expect(await screen.findByRole('button', { name: '수정 취소' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '수정 취소' }));
    expect(screen.getByLabelText('템플릿 설명')).toHaveValue('');
    expect(mocked.updateTemplate).not.toHaveBeenCalled();
  });

  /*
    [2026-09-12] 요청·응답 스키마 **방향 비대칭** 회귀 계약.

    srvyTmpltPathNm 은 요청에서 `.optional()`(null 거부), 응답에서 `.optional().nullable()` 이다.
    이 화면에는 그 입력칸이 없고 등록 폼은 유형 코드·설명 2개만 보내므로 서버 insertTmplat 이
    경로를 null 로 저장한다 — 즉 **이 화면으로 만든 템플릿은 전부 null 경로**이고, 그 값을
    되돌려 실으면 `parseGeneratedOperationRequest` 가 HTTP 전에 throw 해 수정이 막혔다.

    ⚠ 서비스가 모킹돼 있어 그 방어선이 테스트에서 건너뛰어진다 — 본문을 직접 태운다.
  */
  it('경로가 null 인 템플릿도 수정할 수 있다 — null 을 요청에 되돌려 싣지 않는다', async () => {
    const user = userEvent.setup();
    mocked.getTemplateList.mockResolvedValue({ list: [{ srvyTmpltSn: 11, srvyTmpltTypeCd: 'OLD', srvyTmpltExpln: '목록 설명' }], total: 1, page: 1, size: 50, totalPage: 1 });
    // 등록 폼이 경로를 보내지 않아 서버가 null 로 저장한 행 — 이 화면이 실제로 만드는 모양이다.
    mocked.getSurveyTemplate.mockResolvedValue({ srvyTmpltSn: 11, srvyTmpltTypeCd: 'FRESH', srvyTmpltExpln: '최신 설명', srvyTmpltPathNm: null, version: 0 } as never);
    renderPanel();

    await user.click(await screen.findByRole('button', { name: '목록 설명 템플릿 수정' }));
    await waitFor(() => expect(screen.getByLabelText('템플릿 유형 코드')).toHaveValue('FRESH'));
    await user.clear(screen.getByLabelText('템플릿 설명'));
    await user.type(screen.getByLabelText('템플릿 설명'), '수정 설명');
    await user.click(screen.getByRole('button', { name: '템플릿 수정 저장' }));

    await waitFor(() => expect(mocked.updateTemplate).toHaveBeenCalledTimes(1));
    const [srvyTmpltSn, body] = mocked.updateTemplate.mock.calls[0]!;
    expect(srvyTmpltSn).toBe(11);
    expect(Object.values(body)).not.toContain(null);
    expect(body).toMatchObject({ srvyTmpltTypeCd: 'FRESH', srvyTmpltExpln: '수정 설명', version: 0 });
    // 모킹이 건너뛴 진짜 방어선을 직접 태운다.
    expect(() => parseGeneratedOperationRequest(updateTemplateOperation, body)).not.toThrow();
  });

  it('경로가 있으면 그대로 왕복시킨다 — 전체 치환이라 빠뜨리면 지워진다', async () => {
    const user = userEvent.setup();
    mocked.getTemplateList.mockResolvedValue({ list: [{ srvyTmpltSn: 11, srvyTmpltTypeCd: 'OLD', srvyTmpltExpln: '목록 설명' }], total: 1, page: 1, size: 50, totalPage: 1 });
    mocked.getSurveyTemplate.mockResolvedValue({ srvyTmpltSn: 11, srvyTmpltTypeCd: 'FRESH', srvyTmpltExpln: '최신 설명', srvyTmpltPathNm: '/templates/preserved', version: 0 });
    renderPanel();

    await user.click(await screen.findByRole('button', { name: '목록 설명 템플릿 수정' }));
    await waitFor(() => expect(screen.getByLabelText('템플릿 유형 코드')).toHaveValue('FRESH'));
    await user.clear(screen.getByLabelText('템플릿 설명'));
    await user.type(screen.getByLabelText('템플릿 설명'), '수정 설명');
    await user.click(screen.getByRole('button', { name: '템플릿 수정 저장' }));

    await waitFor(() => expect(mocked.updateTemplate).toHaveBeenCalledTimes(1));
    const [, body] = mocked.updateTemplate.mock.calls[0]!;
    expect(body).toEqual({ srvyTmpltTypeCd: 'FRESH', srvyTmpltExpln: '수정 설명', srvyTmpltPathNm: '/templates/preserved', version: 0 });
    expect(() => parseGeneratedOperationRequest(updateTemplateOperation, body)).not.toThrow();
  });

  /*
   * [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
   * 이 패널은 조회 권한만으로 들어올 수 있어, 종전에는 추가·수정·삭제가 모두 보였고 누른 뒤에야 403 을 만났다.
   */
  it('쓰기 권한이 없으면 추가 폼과 수정·삭제 버튼을 보이지 않는다 — 목록은 그대로 읽힌다', async () => {
    auth.permissions = [];
    mocked.getTemplateList.mockResolvedValue({ list: [{ srvyTmpltSn: 11, srvyTmpltTypeCd: 'OLD', srvyTmpltExpln: '목록 설명' }], total: 1, page: 1, size: 50, totalPage: 1 });
    renderPanel();

    expect(await screen.findByText('목록 설명')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '템플릿 추가' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('템플릿 유형 코드')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '목록 설명 템플릿 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '목록 설명 템플릿 삭제' })).not.toBeInTheDocument();
  });

  it('수정 권한만 있으면 추가 폼은 없고, 수정을 시작한 동안에만 폼이 열린다', async () => {
    auth.permissions = ['SURVEY_UPDATE_ALL'];
    const user = userEvent.setup();
    mocked.getTemplateList.mockResolvedValue({ list: [{ srvyTmpltSn: 11, srvyTmpltTypeCd: 'OLD', srvyTmpltExpln: '목록 설명' }], total: 1, page: 1, size: 50, totalPage: 1 });
    mocked.getSurveyTemplate.mockResolvedValue({ srvyTmpltSn: 11, srvyTmpltTypeCd: 'FRESH', srvyTmpltExpln: '최신 설명' });
    renderPanel();

    const edit = await screen.findByRole('button', { name: '목록 설명 템플릿 수정' });
    expect(screen.queryByRole('button', { name: '템플릿 추가' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '목록 설명 템플릿 삭제' })).not.toBeInTheDocument();

    await user.click(edit);
    expect(await screen.findByRole('button', { name: '템플릿 수정 저장' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '수정 취소' }));
    await waitFor(() => expect(screen.queryByLabelText('템플릿 유형 코드')).not.toBeInTheDocument());
  });

  it('템플릿 추가 시 목록과 설문 등록 선택지 캐시(adminTemplatesRoot)를 함께 무효화한다', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    queryClient.setQueryData(surveyKeys.adminTemplatesOptions(), { list: [] });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const user = userEvent.setup();
    renderPanel(queryClient);

    await user.type(screen.getByLabelText('템플릿 유형 코드'), 'TYPE_NEW');
    await user.type(screen.getByLabelText('템플릿 설명'), '새 템플릿');
    await user.click(screen.getByRole('button', { name: /템플릿 추가/ }));

    await waitFor(() => expect(mocked.createTemplate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: surveyKeys.adminTemplatesRoot }));
    expect(queryClient.getQueryState(surveyKeys.adminTemplatesOptions())?.isInvalidated).toBe(true);
  });

});
