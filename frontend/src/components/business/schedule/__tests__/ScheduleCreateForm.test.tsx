import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScheduleCreateForm, type ScheduleFormValues } from '../ScheduleCreateForm';

const mocks = vi.hoisted(() => ({
  user: { id: 'viewer', esntlId: 'VIEWER', name: '일정 담당' },
  cancel: vi.fn(),
  submit: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => ({ user: mocks.user }) }));

// 알림이 빠진 생성물에서도 같은 화면을 본다.
vi.mock('@/lib/delivery-channels', () => ({ hasDeliveryChannel: () => true }));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

function renderForm(defaultYmd = '20260901', canShareCompanyWide = false) {
  return render(
    <ScheduleCreateForm
      defaultYmd={defaultYmd}
      canShareCompanyWide={canShareCompanyWide}
      onSubmit={mocks.submit}
      onCancel={mocks.cancel}
    />,
  );
}

function getFormFields() {
  const submit = screen.getByRole('button', { name: '일정 등록' });
  return {
    name: screen.getByRole('textbox', { name: /일정명/ }),
    begin: screen.getByLabelText(/시작일/),
    end: screen.getByLabelText(/종료일/),
    place: screen.getByRole('textbox', { name: '장소' }),
    content: screen.getByRole('textbox', { name: '내용' }),
    submit,
    form: submit.closest('form')!,
  };
}

describe('ScheduleCreateForm validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.submit.mockResolvedValue(undefined);
  });

  it('공식 일정은 대행 권한자가 주관을 선택하고 본인 참석을 따로 선택한다', async () => {
    const user = userEvent.setup();
    const first = renderForm();
    expect(screen.queryByRole('radio', { name: '부서 공식 일정' })).toBeNull();
    first.unmount();
    renderForm('20260901', true);
    const fields = getFormFields();
    await user.type(fields.name, '부서 교육');
    await user.click(screen.getByRole('radio', { name: '부서 공식 일정' }));
    expect(screen.queryByRole('radio', { name: '개인 일정' })).toBeNull();
    const attend = screen.getByRole('checkbox', { name: '나도 참석' });
    expect(attend).not.toBeChecked();
    await user.click(attend);
    await user.click(fields.submit);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({ psnSeCd: '2', schdlSeCd: '1', attendeeIds: ['VIEWER'] });
  });

  it('공식 일정 인수는 담당자 값을 직접 보내지 않고 본인 인수 요청만 보낸다', async () => {
    const user = userEvent.setup();
    render(<ScheduleCreateForm mode="edit" defaultYmd="20260901" canShareCompanyWide
      initialData={{ schdlNm: '점검', psnSeCd: '3', schdlSeCd: '3', schdlBgngYmd: '20260901',
        schdlEndYmd: '20260901', schdlPicId: 'other', managerNm: '이전 담당자' }}
      onSubmit={mocks.submit} onCancel={mocks.cancel} />);
    expect(screen.getByText(/현재 담당자 이전 담당자/)).toBeVisible();
    expect(screen.queryByRole('radio', { name: '개인 일정' })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: '내가 담당을 인수합니다' }));
    await user.click(screen.getByRole('button', { name: '일정 수정' }));
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
    const body = mocks.submit.mock.calls[0]![0];
    expect(body).toMatchObject({ psnSeCd: '3', schdlSeCd: '3', takeCharge: true });
    expect(body).not.toHaveProperty('schdlPicId');
    expect(body).not.toHaveProperty('managerNm');
  });

  it('공식 일정 수정 시 아직 초대되지 않은 담당자가 참석을 직접 선택할 수 있다', async () => {
    const user = userEvent.setup();
    render(<ScheduleCreateForm mode="edit" defaultYmd="20260901" canShareCompanyWide
      initialData={{ schdlNm: '점검', psnSeCd: '3', schdlSeCd: '3', schdlBgngYmd: '20260901',
        schdlEndYmd: '20260901', schdlPicId: 'viewer' }}
      onSubmit={mocks.submit} onCancel={mocks.cancel} />);
    await user.click(screen.getByRole('checkbox', { name: '나도 참석' }));
    await user.click(screen.getByRole('button', { name: '일정 수정' }));
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({ attendeeIds: ['VIEWER'] });
  });

  it('이미 초대된 담당자는 수정 창에서 나도 참석을 다시 선택하지 않는다', () => {
    render(<ScheduleCreateForm mode="edit" defaultYmd="20260901" canShareCompanyWide
      initialData={{ schdlNm: '점검', psnSeCd: '3', schdlSeCd: '3', schdlBgngYmd: '20260901',
        schdlEndYmd: '20260901', attendees: [{ esntlId: 'VIEWER', userNm: '일정 담당', atndRspnsCd: 'WAIT' }] }}
      onSubmit={mocks.submit} onCancel={mocks.cancel} />);
    expect(screen.getByRole('button', { name: '일정 담당 참석자에서 빼기' })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: '나도 참석' })).toBeNull();
  });

  it('전사 일정 공유는 화면이 허용할 때만 보이고, 고르면 공유 범위 3 으로 보낸다', async () => {
    const user = userEvent.setup();
    const first = renderForm();
    expect(screen.queryByRole('radio', { name: '전사 일정으로 공유' })).not.toBeInTheDocument();
    first.unmount();

    renderForm('20260901', true);
    const fields = getFormFields();
    await user.type(fields.name, '전사 체육대회');
    await user.click(screen.getByRole('radio', { name: '전사 일정으로 공유' }));
    expect(screen.getByText('모든 사용자의 달력에 표시됩니다')).toBeInTheDocument();
    fireEvent.submit(fields.form);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({ schdlSeCd: '3' });
  });

  it('기존 일정의 공유 범위를 넓히면 열람 대상과 항목을 확인해야 하며 대상을 바꾸면 다시 확인한다', async () => {
    const user = userEvent.setup();
    render(<ScheduleCreateForm mode="edit" defaultYmd="20260901" canShareCompanyWide
      initialData={{ schdlNm: '기존 출장', schdlSeCd: '2', schdlBgngYmd: '20260901', schdlEndYmd: '20260901' }}
      onSubmit={mocks.submit} onCancel={mocks.cancel} />);
    const save = screen.getByRole('button', { name: '일정 수정' });
    await user.click(screen.getByRole('radio', { name: '부서 일정으로 공유' }));
    expect(screen.getByText(/등록자의 현재 소속 부서/)).toHaveTextContent('본문, 참석자와 응답');
    expect(screen.getByText(/첨부파일은 파일 조회 권한/)).toBeVisible();
    expect(save).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: '공유 대상과 내용을 확인했습니다' }));
    expect(save).toBeEnabled();
    await user.click(screen.getByRole('radio', { name: '전사 일정으로 공유' }));
    expect(save).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '공유 대상과 내용을 확인했습니다' })).not.toBeChecked();
    await user.click(screen.getByRole('radio', { name: '개인 일정' }));
    expect(save).toBeEnabled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('공백만 있는 일정명을 write sink로 보내지 않고 일정명으로 이동한다', async () => {
    const user = userEvent.setup();
    renderForm();
    const fields = getFormFields();
    await user.type(fields.name, '   ');

    fireEvent.submit(fields.form);

    expect(await screen.findAllByText(/일정명.*입력/)).not.toHaveLength(0);
    expect(mocks.submit).not.toHaveBeenCalled();
    await waitFor(() => expect(fields.name).toHaveFocus());
    expect(document.querySelector('[data-form-error-summary="true"]')).toBeInTheDocument();
  });

  it('일정명 max+1을 write sink로 보내지 않고 일정명으로 이동한다', async () => {
    renderForm();
    const fields = getFormFields();
    fireEvent.change(fields.name, { target: { value: '가'.repeat(301) } });

    fireEvent.submit(fields.form);

    expect(mocks.submit).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/최대 300자/)).not.toHaveLength(0);
    await waitFor(() => expect(fields.name).toHaveFocus());
  });

  it('내용·장소 max+1을 write sink로 보내지 않는다', async () => {
    renderForm();
    const fields = getFormFields();
    fireEvent.change(fields.name, { target: { value: '정상 일정' } });
    fireEvent.change(fields.content, { target: { value: '내'.repeat(4001) } });
    fireEvent.change(fields.place, { target: { value: '장'.repeat(101) } });

    fireEvent.submit(fields.form);

    expect(await screen.findAllByText(/최대 4000자/)).not.toHaveLength(0);
    expect(screen.getAllByText(/최대 100자/)).not.toHaveLength(0);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('실재하지 않는 YYYYMMDD를 write sink로 보내지 않고 시작일로 이동한다', async () => {
    const user = userEvent.setup();
    renderForm('20260231');
    const fields = getFormFields();
    await user.type(fields.name, '유효한 일정명');

    fireEvent.submit(fields.form);

    expect(await screen.findAllByText(/시작일.*확인/)).not.toHaveLength(0);
    expect(mocks.submit).not.toHaveBeenCalled();
    await waitFor(() => expect(fields.begin).toHaveFocus());
  });

  it('종료일이 시작일보다 빠르면 write sink를 차단하고 종료일로 이동한다', async () => {
    const user = userEvent.setup();
    renderForm();
    const fields = getFormFields();
    await user.type(fields.name, '날짜 범위 일정');
    fireEvent.change(fields.begin, { target: { value: '2026-09-02' } });
    fireEvent.change(fields.end, { target: { value: '2026-09-01' } });

    fireEvent.submit(fields.form);

    expect(mocks.submit).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/종료일.*시작일/)).not.toHaveLength(0);
    await waitFor(() => expect(fields.end).toHaveFocus());
  });

  it('서버 필드 오류를 일정명에 연결하고 입력값을 보존한다', async () => {
    mocks.submit.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'schdlNm', message: '등록할 수 없는 일정명입니다.' }] } },
    });
    const user = userEvent.setup();
    renderForm();
    const fields = getFormFields();
    await user.type(fields.name, '보존할 일정명');
    await user.type(fields.place, '보존할 장소');

    fireEvent.submit(fields.form);

    expect(await screen.findAllByText('등록할 수 없는 일정명입니다.')).not.toHaveLength(0);
    expect(fields.name).toHaveValue('보존할 일정명');
    expect(fields.place).toHaveValue('보존할 장소');
    await waitFor(() => expect(fields.name).toHaveFocus());
  });

  it('일반 서버 오류는 토스트로 안내하고 입력값을 보존한다', async () => {
    mocks.submit.mockRejectedValueOnce(new Error('일정 서버에 연결할 수 없습니다.'));
    const user = userEvent.setup();
    renderForm();
    const fields = getFormFields();
    await user.type(fields.name, '보존할 일정명');
    await user.type(fields.content, '보존할 일정 내용');

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('일정 서버에 연결할 수 없습니다.', 'error'));
    expect(fields.name).toHaveValue('보존할 일정명');
    expect(fields.content).toHaveValue('보존할 일정 내용');
  });

  it('저장 pending 중 동기 재제출해도 onSubmit을 한 번만 호출한다', async () => {
    let resolveSubmit!: () => void;
    mocks.submit.mockReturnValueOnce(new Promise<void>((resolve) => {
      resolveSubmit = resolve;
    }));
    const user = userEvent.setup();
    renderForm();
    const fields = getFormFields();
    await user.type(fields.name, '중복 방지 일정');

    act(() => {
      fireEvent.submit(fields.form);
      fireEvent.submit(fields.form);
    });

    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    expect(fields.submit).toBeDisabled();
    resolveSubmit();
    await waitFor(() => expect(fields.submit).not.toBeDisabled());
  });
});

/**
 * ⚠ [전체 치환 왕복 계약] 일정 수정은 부분 수정이 아니다.
 *
 * `PUT /api/v1/schedules/{schdlSn}` 이 도달하는 `Schedule.updateAll`
 * (business-app/src/main/java/nuri/business/domain/schedule/Schedule.java)은 10개 필드를
 * **조건 없이** 대입한다 — 요청 본문에 없는 필드는 기존 값이 유지되는 게 아니라 null 로 지워진다.
 * 그런데 이 폼은 6개(일정명·시작일·종료일·장소·내용·공유 범위)만 묻는다. 따라서 나머지
 * `schdlKndCd`·`schdlImprtCd`·`reptSeCd` 는 defaultValues 로 되돌려 싣는 것이 **유일한 보존 수단**이다.
 *
 * 특히 `schdlImprtCd`(일정 중요도)는 /smart-toolkit/schedule/dept 가 2026-10-20 전까지 'A' 로 저장했고 기존 행에 남아 있다 —
 * 빠뜨리면 그 화면에서 만든 일정을 work-hub 모달에서 이름만 고쳐도 중요도가 사라지는
 * **교차 화면 데이터 유실**이 된다. 화면 하나만 보고는 드러나지 않으므로 계약으로 고정한다.
 *
 * 반대 방향도 같이 막는다 — "그러면 initialData 를 통째로 펼치면 되지 않나" 가 자연스러운
 * 오답인데, `updateScheduleOperation.requestForbiddenPaths`(schdlSn·schdlIpAddr·schdlPicId·
 * frstRgtrId·crtDt·lastMdfrId·mdfcnDt·schdlDeptId)에 걸려 `assertForbiddenPathsAbsent` 가
 * HTTP 요청 전에 throw 한다. 즉 수정이 통째로 죽는다(ScheduleDeptClient 가 실제로 그랬다).
 * 그래서 '빠뜨리지 않는다' 와 '넘치게 싣지 않는다' 를 한 쌍으로 단언한다.
 */
describe('ScheduleCreateForm 수정 모드 전체 치환 왕복', () => {
  /** 목록 행이 실제로 들고 오는 모양 — 폼이 묻는 값·묻지 않는 값·서버 소유 값이 섞여 있다. */
  const editInitialData: Partial<ScheduleFormValues> = {
    schdlNm: '기존 부서 회의',
    schdlCn: '기존 내용',
    schdlBgngYmd: '20260910',
    schdlEndYmd: '20260910',
    schdlPlcNm: '기존 장소',
    schdlSeCd: '1',
    // 폼이 묻지 않지만 updateAll 이 덮어쓰는 3필드 — 이 describe 의 본체다.
    schdlKndCd: 'B',
    schdlImprtCd: 'A',
    reptSeCd: 'N',
    // 서버 소유(requestForbiddenPaths) — 실려 나가면 전송 전에 throw 된다.
    schdlSn: 4021,
    schdlPicId: 'USR0000001',
    schdlDeptId: 'DEPT001',
    schdlIpAddr: '10.0.0.1',
    frstRgtrId: 'USR0000001',
    lastMdfrId: 'USR0000001',
  };

  function renderEditForm() {
    return render(
      <ScheduleCreateForm
        mode="edit"
        initialData={editInitialData}
        defaultYmd="20260901"
        onSubmit={mocks.submit}
        onCancel={mocks.cancel}
      />,
    );
  }

  function getEditFormFields() {
    const submit = screen.getByRole('button', { name: '일정 수정' });
    return {
      name: screen.getByRole('textbox', { name: /일정명/ }),
      submit,
      form: submit.closest('form')!,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.submit.mockResolvedValue(undefined);
  });

  it.each([
    { label: 'NULL', end: null, expected: '20260910' },
    { label: '빈 문자열', end: '', expected: '20260910' },
    { label: '누락', end: undefined, expected: '20260910' },
    { label: '정상 종료일', end: '20260912', expected: '20260912' },
  ])('수정 시 $label 종료일은 기존 일정의 기간을 유지한다', async ({ end, expected }) => {
    // API의 NULL 응답도 전달한다. 현재 생성 타입의 optional보다 넓은 실제 wire 경계다.
    const initialData = { ...editInitialData, schdlEndYmd: end } as Partial<ScheduleFormValues>;
    render(
      <ScheduleCreateForm
        mode="edit"
        initialData={initialData}
        defaultYmd="20261030"
        onSubmit={mocks.submit}
        onCancel={mocks.cancel}
      />,
    );
    const fields = getEditFormFields();
    expect(screen.getByLabelText(/시작일/)).toHaveValue('2026-09-10');
    expect(screen.getByLabelText(/종료일/)).toHaveValue(
      `${expected.slice(0, 4)}-${expected.slice(4, 6)}-${expected.slice(6, 8)}`,
    );

    fireEvent.change(fields.name, { target: { value: '기간은 그대로인 일정' } });
    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    expect(mocks.submit).toHaveBeenCalledWith(expect.objectContaining({
      schdlNm: '기간은 그대로인 일정',
      schdlBgngYmd: '20260910',
      schdlEndYmd: expected,
      schdlKndCd: 'B',
      schdlImprtCd: 'A',
      reptSeCd: 'N',
    }));
  });

  it('일정명만 고쳐 제출해도 schdlKndCd·schdlImprtCd·reptSeCd 가 원래 값 그대로 실려 간다', async () => {
    renderEditForm();
    const fields = getEditFormFields();
    fireEvent.change(fields.name, { target: { value: '이름만 고친 회의' } });

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    const payload = mocks.submit.mock.calls[0]![0] as ScheduleFormValues;

    // 사용자가 고친 필드는 새 값으로 간다.
    expect(payload.schdlNm).toBe('이름만 고친 회의');
    // 묻지 않은 3필드는 기존 값 그대로. 빠지면 updateAll 이 null 로 덮어쓴다.
    expect(payload.schdlKndCd).toBe('B');
    expect(payload.schdlImprtCd).toBe('A');
    expect(payload.reptSeCd).toBe('N');
    // 묻는 나머지 필드도 함께 보존된다(전체 치환이므로 하나라도 빠지면 지워진다).
    expect(payload.schdlCn).toBe('기존 내용');
    expect(payload.schdlPlcNm).toBe('기존 장소');
    expect(payload.schdlBgngYmd).toBe('20260910');
    expect(payload.schdlEndYmd).toBe('20260910');
    expect(payload.schdlSeCd).toBe('1');
  });

  it('왕복시키더라도 updateSchedule 이 금지한 서버 소유 필드는 싣지 않는다', async () => {
    renderEditForm();
    const fields = getEditFormFields();
    fireEvent.change(fields.name, { target: { value: '금지 경로 확인용 일정' } });

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    const payload = mocks.submit.mock.calls[0]![0] as ScheduleFormValues;

    // initialData 를 통째로 펼치는 '오답 수정' 이 들어오면 여기서 red 가 된다.
    // 이 값들이 실리면 assertForbiddenPathsAbsent 가 HTTP 전에 throw 해 수정이 통째로 죽는다.
    for (const forbidden of [
      'schdlSn', 'schdlIpAddr', 'schdlPicId', 'frstRgtrId', 'crtDt', 'lastMdfrId', 'mdfcnDt', 'schdlDeptId',
    ]) {
      expect(payload).not.toHaveProperty(forbidden);
    }
  });

  it('세 필드에는 입력 컨트롤이 없다 — 사용자가 고칠 수 없으므로 왕복 말고는 보존 경로가 없다', () => {
    renderEditForm();
    const fields = getEditFormFields();
    const controls = Array.from(
      fields.form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select'),
    );

    // 종일 일정의 폼이 실제로 묻는 것은 8개뿐이다: 일정명·시작일·종료일·장소·내용·미리 알림·공유 범위 라디오 2개(개인/부서).
    expect(controls).toHaveLength(8);
    // 세 코드는 이름으로도 값으로도 화면에 없다 — 사용자 정정 경로가 존재하지 않는다는 대조군이다.
    for (const hidden of ['schdlKndCd', 'schdlImprtCd', 'reptSeCd']) {
      expect(controls.some((control) => control.getAttribute('name') === hidden)).toBe(false);
    }
    const shownValues = controls.map((control) => control.value);
    expect(shownValues).not.toContain('B');
    expect(shownValues).not.toContain('A');
    expect(shownValues).not.toContain('N');
  });
});
