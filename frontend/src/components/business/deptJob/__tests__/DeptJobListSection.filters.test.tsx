import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDeptJobList: vi.fn(),
  getDeptJobBoxes: vi.fn(),
  getDeptJobBox: vi.fn(),
  changeDeptJobStatus: vi.fn(),
  createDeptJob: vi.fn(),
  deleteDeptJob: vi.fn(),
  getDeptTree: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  permissions: ['DEPT_JOB_READ', 'DEPT_JOB_CREATE', 'DEPT_JOB_UPDATE', 'DEPT_BOX_READ'] as string[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/smart-toolkit/dept-job',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: {
    getDeptJobList: mocks.getDeptJobList,
    getDeptJobBoxes: mocks.getDeptJobBoxes,
    getDeptJobBox: mocks.getDeptJobBox,
    changeDeptJobStatus: mocks.changeDeptJobStatus,
    createDeptJob: mocks.createDeptJob,
    deleteDeptJob: mocks.deleteDeptJob,
  },
}));
vi.mock('@/services/foundation/system/DeptAdminService', () => ({
  deptAdminService: { getDeptTree: mocks.getDeptTree },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { esntlId: 'USR-1', permissions: mocks.permissions, authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/extensions/generated-shell-links', () => ({ shellLinks: [] }));
vi.mock('@/components/business/deptJob/DeptJobForm', () => ({
  PRIORITY_LABEL: { '1': '높음', '2': '보통', '3': '낮음' },
  DeptJobForm: ({ initialData }: { initialData?: { deptTaskBoxSn?: number; deptTaskBoxNm?: string } }) => (
    <div
      data-testid="job-form-stub"
      data-prefill-box-sn={initialData?.deptTaskBoxSn ?? ''}
      data-prefill-box-nm={initialData?.deptTaskBoxNm ?? ''}
    >
      폼 대역
    </div>
  ),
}));

import { DeptJobListSection } from '../DeptJobListSection';

const SESSION_KEY = 'egov.list-session.v1:dept-job-list:dept-job';

const row = (overrides: Record<string, unknown> = {}) => ({
  deptTaskSn: 41,
  deptTaskNm: '예산 점검',
  deptTaskBoxSn: 7,
  deptTaskBoxNm: '회계 업무함',
  picNm: '홍길동',
  prrtyRnk: '2',
  deptTaskSttsCd: 'TODO',
  ddlnYmd: '20261231',
  dueState: null,
  editable: true,
  deletable: false,
  version: 3,
  ...overrides,
});

const pageOf = (rows: unknown[], overrides: Record<string, unknown> = {}) => ({
  list: rows,
  total: rows.length,
  page: 1,
  size: 10,
  totalPage: 1,
  ...overrides,
});

const lastQuery = () => mocks.getDeptJobList.mock.lastCall?.[0];

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DeptJobListSection />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe('DeptJobListSection 고도화 조회조건(v2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    mocks.permissions = ['DEPT_JOB_READ', 'DEPT_JOB_CREATE', 'DEPT_JOB_UPDATE', 'DEPT_BOX_READ'];
    mocks.getDeptJobList.mockResolvedValue(pageOf([row()]));
    mocks.getDeptJobBoxes.mockResolvedValue(pageOf([
      { deptTaskBoxSn: 7, deptTaskBoxNm: '회계 업무함', deptId: 'D1', deptNm: '재무팀' },
      { deptTaskBoxSn: 8, deptTaskBoxNm: '인사 업무함', deptId: 'D2', deptNm: '인사팀' },
    ]));
    mocks.getDeptJobBox.mockResolvedValue({ deptTaskBoxSn: 7, deptTaskBoxNm: '회계 업무함', deptId: 'D1' });
    mocks.getDeptTree.mockResolvedValue([
      { ognzId: 'D1', ognzNm: '재무팀' },
      { ognzId: 'D2', ognzNm: '인사팀' },
    ]);
    mocks.changeDeptJobStatus.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('세그먼트·기한 토글은 즉시 조회하고 입력·선택 조건은 조회 제출 전까지 미적용 배너와 표식으로 알린다', async () => {
    const user = setup();
    await screen.findByText('예산 점검');
    expect(mocks.getDeptJobList).toHaveBeenCalledTimes(1);

    await user.click(within(screen.getByRole('group', { name: '조회 범위' })).getByRole('button', { name: '부서 전체' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ scope: 'dept', page: 1 }));

    await user.click(screen.getByRole('button', { name: '기한 지남·임박만' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ dueState: 'urgent', page: 1 }));

    const callsBeforeDraft = mocks.getDeptJobList.mock.calls.length;
    await user.selectOptions(screen.getByLabelText('검색 기준'), '1');
    await user.type(screen.getByPlaceholderText('검색어를 입력해 주세요'), '  정산  ');
    await user.click(screen.getByRole('button', { name: /상세 조건/ }));
    await user.selectOptions(screen.getByLabelText('우선순위'), '1');
    await user.selectOptions(screen.getByLabelText('세부 상태'), 'DOING');

    expect(mocks.getDeptJobList).toHaveBeenCalledTimes(callsBeforeDraft);
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('button', { name: /조회 \(적용 대기 중인 조건 있음\)/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /조회 \(적용 대기 중인 조건 있음\)/ }));
    await waitFor(() => expect(lastQuery()).toMatchObject({
      scope: 'dept',
      dueState: 'urgent',
      searchCondition: '1',
      searchWrd: '정산',
      priority: '1',
      taskStatus: 'DOING',
      page: 1,
    }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    // 완료 상태로 전환하면 세부 상태가 초기화되고 비활성화된다.
    await user.click(within(screen.getByRole('group', { name: '상태' })).getByRole('button', { name: '완료' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ status: 'done' }));
    expect(lastQuery().taskStatus).toBeUndefined();
    expect(screen.getByLabelText('세부 상태')).toBeDisabled();
  });

  it('내 업무에서 검색 기준을 담당자로 바꾸면 안내 문구를 보인다', async () => {
    const user = setup();
    await screen.findByText('예산 점검');
    await user.selectOptions(screen.getByLabelText('검색 기준'), '2');
    expect(screen.getByText('다른 담당자의 업무를 찾으려면 조회 범위를 부서 전체로 바꿔 주세요.')).toBeInTheDocument();
  });

  it('접힌 상태의 활성 조건 칩은 범위·상태를 제외하고 나머지 축만 해제 가능하게 보여 준다', async () => {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({
      jobScope: 'dept',
      jobStatus: 'open',
      urgentOnly: 1,
      priority: '1',
      taskStatus: 'DOING',
      searchCondition: '0',
      searchKeyword: '분기',
      deptTaskBoxSn: 7,
    }));
    const user = setup();
    await screen.findByText('예산 점검');
    await user.click(screen.getByText('조회 조건'));

    const chips = screen.getByRole('list', { name: '적용된 조회 조건' });
    expect(within(chips).getByText('기한 지남·임박만')).toBeInTheDocument();
    expect(within(chips).getByText('우선순위: 높음')).toBeInTheDocument();
    expect(within(chips).getByText('세부 상태: 진행 중')).toBeInTheDocument();
    expect(within(chips).getByText('업무명: 분기')).toBeInTheDocument();
    expect(within(chips).getByText('업무함: 회계 업무함')).toBeInTheDocument();
    expect(within(chips).queryByText(/부서 전체|내 업무|미완료|완료/)).not.toBeInTheDocument();

    await user.click(within(chips).getByRole('button', { name: /우선순위: 높음.*해제/ }));
    await waitFor(() => expect(lastQuery().priority).toBeUndefined());
  });

  it('초기화와 Esc 는 pageUnit 을 보존하고 IME 조합 중 Esc 는 무시한다', async () => {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ pageUnit: 20 }));
    const user = setup();
    await screen.findByText('예산 점검');
    await waitFor(() => expect(lastQuery()).toMatchObject({ size: 20 }));

    const keywordInput = screen.getByPlaceholderText('검색어를 입력해 주세요');
    await user.type(keywordInput, '보고서');
    await user.click(screen.getByRole('button', { name: /조회 \(적용 대기 중인 조건 있음\)/ }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ searchWrd: '보고서', size: 20 }));

    fireEvent.keyDown(keywordInput, { key: 'Escape', isComposing: true });
    expect(keywordInput).toHaveValue('보고서');

    fireEvent.keyDown(keywordInput, { key: 'Escape', isComposing: false });
    await waitFor(() => expect(lastQuery()).toMatchObject({
      scope: 'mine',
      status: 'open',
      searchWrd: '',
      searchCondition: '0',
      size: 20,
    }));

    await user.click(screen.getByRole('button', { name: '기한 지남·임박만' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ dueState: 'urgent', size: 20 }));
    await user.click(screen.getByRole('button', { name: '초기화' }));
    await waitFor(() => expect(lastQuery().dueState).toBeUndefined());
    expect(lastQuery()).toMatchObject({ size: 20, scope: 'mine', status: 'open' });
  });

  it('G15: 내 업무 0건에서도 검색어를 숨기지 않고 원클릭 복구 버튼으로 조건을 넓힌다', async () => {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({
      jobScope: 'mine',
      searchKeyword: '없는업무',
      searchCondition: '0',
      deptTaskBoxSn: 7,
    }));
    mocks.getDeptJobList.mockResolvedValue(pageOf([]));
    const user = setup();

    expect(await screen.findByTestId('empty-table-msg')).toHaveTextContent('없는업무');
    const recovery = screen.getByRole('group', { name: '조회 조건 넓히기' });
    expect(within(recovery).getByRole('button', { name: '업무 내용으로 찾기' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '담당자로 찾기' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '전체 업무함에서 찾기' })).toBeInTheDocument();

    await user.click(within(recovery).getByRole('button', { name: '부서 전체에서 다시 찾기' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ scope: 'dept', searchWrd: '없는업무' }));

    await user.click(within(recovery).getByRole('button', { name: '담당자로 찾기' }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ searchCondition: '2', searchWrd: '없는업무' }));

    await user.click(within(recovery).getByRole('button', { name: '전체 업무함에서 찾기' }));
    await waitFor(() => expect(lastQuery().deptTaskBoxSn).toBeUndefined());
  });

  it('조건이 없는 0건은 등록된 업무가 없다고 표시하고 복구 막대를 숨긴다', async () => {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ jobScope: 'dept', jobStatus: 'all' }));
    mocks.getDeptJobList.mockResolvedValue(pageOf([]));
    setup();

    expect(await screen.findByTestId('empty-table-msg')).toHaveTextContent('등록된 업무가 없습니다.');
    expect(screen.queryByRole('group', { name: '조회 조건 넓히기' })).not.toBeInTheDocument();
  });

  it('업무함 태그 교차 필터, 우선순위 배지, 인라인 3상태 메뉴, 등록 모달 업무함 프리필을 연결한다', async () => {
    mocks.getDeptJobList.mockResolvedValue(pageOf([
      row({ deptTaskSn: 101, deptTaskNm: '긴급 업무', prrtyRnk: '1', deptTaskSttsCd: 'TODO', editable: true, version: 5 }),
      row({ deptTaskSn: 102, deptTaskNm: '읽기 전용', prrtyRnk: '3', deptTaskSttsCd: 'DOING', editable: false, deptTaskBoxSn: null, deptTaskBoxNm: null }),
    ]));
    const user = setup();
    await screen.findByText('긴급 업무');

    expect(screen.getByText('높음')).toBeInTheDocument();
    expect(screen.getByText('낮음')).toBeInTheDocument();
    expect(screen.queryByText('보통')).not.toBeInTheDocument();
    expect(screen.getByText('업무함 미지정')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /읽기 전용 상태 변경/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '긴급 업무 상태 변경 (현재 할 일)' }));
    const menu = screen.getByRole('menu', { name: '업무 상태 선택' });
    await user.click(within(menu).getByRole('menuitemradio', { name: '진행 중' }));
    await waitFor(() => expect(mocks.changeDeptJobStatus).toHaveBeenCalledWith(101, 'DOING', 5));

    await user.click(screen.getAllByRole('button', { name: '회계 업무함' })[0]!);
    await waitFor(() => expect(lastQuery()).toMatchObject({ deptTaskBoxSn: 7 }));
    expect(mocks.toast).toHaveBeenCalledWith("'회계 업무함' 업무함으로 좁혔습니다.", 'info');

    await user.click(screen.getByRole('button', { name: '업무 등록' }));
    const stub = screen.getByTestId('job-form-stub');
    expect(stub).toHaveAttribute('data-prefill-box-sn', '7');
    expect(stub).toHaveAttribute('data-prefill-box-nm', '회계 업무함');
  });

  it('업무함 콤보박스는 assignableOnly 로 조회하고 검색 오류 재시도와 미지정 필터를 지원한다', async () => {
    const user = setup();
    await screen.findByText('예산 점검');
    await user.click(screen.getByRole('button', { name: /상세 조건/ }));

    mocks.getDeptJobBoxes.mockRejectedValueOnce(new Error('network error'));
    await user.click(screen.getByTestId('dept-job-box-combobox'));
    expect(await screen.findByText('업무함 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(mocks.getDeptJobBoxes).toHaveBeenCalledWith(
      expect.objectContaining({ assignableOnly: true, size: 100, page: 1 }),
      expect.any(Object),
    );

    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('option', { name: '회계 업무함' })).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('업무함 이름 검색'), '인사');
    await waitFor(() => expect(mocks.getDeptJobBoxes).toHaveBeenLastCalledWith(
      expect.objectContaining({ assignableOnly: true, searchWrd: '인사', page: 1 }),
      expect.any(Object),
    ));

    await user.click(screen.getByRole('option', { name: '업무함 미지정' }));
    await user.click(screen.getByRole('button', { name: /조회 \(적용 대기 중인 조건 있음\)/ }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ unassignedBox: true }));
    expect(lastQuery().deptTaskBoxSn).toBeUndefined();
    expect(lastQuery().deptId).toBeUndefined();
  });

  it('관리자 부서 전체에서 부서를 바꾸면 선택한 업무함을 함께 초기화한다', async () => {
    mocks.permissions = ['DEPT_JOB_READ', 'DEPT_JOB_UPDATE_ALL', 'DEPT_READ', 'DEPT_BOX_READ'];
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({
      jobScope: 'dept',
      deptId: 'D1',
      deptTaskBoxSn: 7,
    }));
    const user = setup();
    await screen.findByText('예산 점검');
    expect(lastQuery()).toMatchObject({ scope: 'dept', deptId: 'D1', deptTaskBoxSn: 7 });

    await user.selectOptions(screen.getByLabelText('부서'), 'D2');
    expect(screen.getByTestId('dept-job-box-combobox')).toHaveTextContent('전체 업무함');
    await user.click(screen.getByRole('button', { name: /조회 \(적용 대기 중인 조건 있음\)/ }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ deptId: 'D2' }));
    expect(lastQuery().deptTaskBoxSn).toBeUndefined();
  });

  it('저장된 업무함이 404 면 조용히 0건을 띄우지 않고 해제한 뒤 알린다', async () => {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ deptTaskBoxSn: 999 }));
    mocks.getDeptJobBox.mockRejectedValueOnce({ response: { status: 404 } });
    setup();

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('선택한 업무함을 찾을 수 없어 조건을 해제했습니다.', 'info'));
    await waitFor(() => expect(lastQuery().deptTaskBoxSn).toBeUndefined());
  });

  it('정렬 기준 선택은 허용된 서버 정렬 축으로 요청한다', async () => {
    const user = setup();
    await screen.findByText('예산 점검');

    await user.selectOptions(screen.getByLabelText('정렬 기준'), 'ddlnYmd:asc');
    await waitFor(() => expect(lastQuery()).toMatchObject({ sortBy: 'ddlnYmd', sortDir: 'asc', page: 1 }));

    await user.selectOptions(screen.getByLabelText('정렬 기준'), 'deptTaskSn:desc');
    await waitFor(() => expect(lastQuery()).toMatchObject({ sortBy: 'deptTaskSn', sortDir: 'desc', page: 1 }));
  });
});
