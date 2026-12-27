import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SecurityGroupClient from '../SecurityGroupClient';
import { ConfirmProvider } from '@/app/components/ui/confirm-modal';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  removeMany: vi.fn(),
}));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 모든 쓰기 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const READ_ONLY_PERMISSIONS = ['CLASS_GRP_READ'];
const FULL_PERMISSIONS = [...READ_ONLY_PERMISSIONS, 'CLASS_GRP_CREATE', 'CLASS_GRP_UPDATE', 'CLASS_GRP_DELETE'];
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
// 미저장 닫기 확인의 실제 경로(공용 모달 → 화면의 닫기 가드 → 확인 창)를 보는 시험만 realUi.on 으로 실제 부품을 쓴다.
const realUi = vi.hoisted(() => ({ on: false }));
vi.mock('@/app/components/ui/confirm-modal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/components/ui/confirm-modal')>();
  return {
    ...actual,
    useConfirm: () => {
      const realConfirm = actual.useConfirm();
      return realUi.on ? realConfirm : mocks.confirm;
    },
  };
});
vi.mock('@/services/foundation/system/GroupAdminService', () => ({
  groupAdminService: {
    getGroupList: mocks.list,
    createGroup: mocks.create,
    updateGroup: mocks.update,
    deleteGroup: mocks.remove,
    deleteGroups: mocks.removeMany,
  },
}));

vi.mock('@/app/components/layout/page-header', () => ({ PageHeader: ({ title }: any) => <h1>{title}</h1> }));
vi.mock('@/components/ui/hub/HubHeader', () => ({
  HubHeader: ({ title, actions }: any) => <header>{title}{actions}</header>,
}));
vi.mock('@/components/ui/hub/HubSectionCard', () => ({
  HubSectionCard: ({ title, children }: any) => <section><h2>{title}</h2>{children}</section>,
}));
// '창 닫기' 는 실제 모달의 Esc·배경·X 닫기 요청을 대신한다 — closeDisabled 면 요청이 막힌다(실제 모달과 같다).
vi.mock('@/app/components/ui/standard-modal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/components/ui/standard-modal')>();
  return {
    StandardModal: (props: any) => {
      if (realUi.on) return <actual.StandardModal {...props} />;
      const { isOpen, title, children, onClose, closeDisabled } = props;
      return isOpen
        ? (
          <section aria-label={title}>
            <button type="button" disabled={closeDisabled} onClick={onClose}>창 닫기</button>
            {children}
          </section>
        )
        : null;
    },
  };
});
vi.mock('@/app/components/ui/standard-form', () => ({
  FormField: ({ label, children, error, htmlFor }: any) => (
    <div>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <p id={`${htmlFor}-error`}>{error}</p> : null}
    </div>
  ),
}));
vi.mock('@/components/common/PagePagination', () => ({
  PagePagination: ({ onPageChange }: any) => (
    <button type="button" onClick={() => onPageChange(2)}>그룹 다음 페이지</button>
  ),
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, onRetry, pagination, bulkActions, selectionScope }: any) => (
    <div>
      {/* 선택을 푸는 동작은 실제 표가 한다(standard-data-table.test.tsx) — 여기서는 화면이 넘기는 범위 값만 본다. */}
      <span data-testid="group-selection-scope">{selectionScope}</span>
      {/* 일괄 액션은 선택된 행을 받는다. mock 은 선택 상태를 만들지 않으므로 전체를 넘긴다. */}
      {(bulkActions ?? []).map((action: any, index: number) => (
        <button
          key={index}
          type="button"
          disabled={action.disabled}
          aria-busy={action.ariaBusy || undefined}
          onClick={() => action.onClick(data)}
        >
          {action.ariaBusy ? action.pendingLabel : action.label}
        </button>
      ))}
      {data.map((item: any, rowIndex: number) => (
        <div key={rowIndex} data-testid="group-row">
          {columns.map((column: any, index: number) => <div key={index}>{column.accessor(item)}</div>)}
        </div>
      ))}
      <button type="button" onClick={onRetry}>그룹 목록 재시도</button>
      {/* [2026-08-24 A1 이행] 별도 PagePagination 이 표 내장 페이저로 수렴했다. */}
      <button type="button" onClick={() => pagination?.onPageChange(2)}>그룹 다음 페이지</button>
      <button type="button" onClick={() => pagination?.onPageSizeChange?.(20)}>그룹 20개씩</button>
      <span data-testid="group-page-size">{pagination?.pageSize}</span>
    </div>
  ),
}));

const group = {
  groupId: 'GROUP_ADMIN',
  groupNm: '관리자 그룹',
  groupDc: '관리자 접근 정책',
  groupCrtDt: '2026-08-15',
  version: 0,
};
const unnamedGroup = {
  groupId: 'GROUP_EMPTY',
  groupNm: '',
  groupDc: '',
  version: 0,
};

function renderClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <SecurityGroupClient />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, reject, resolve };
}

describe('SecurityGroupClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    realUi.on = false;
    auth.permissions = FULL_PERMISSIONS;
    mocks.confirm.mockResolvedValue(true);
    mocks.list.mockResolvedValue({ list: [group, unnamedGroup], page: 1, size: 10, total: 12, totalPage: 2 });
    mocks.removeMany.mockResolvedValue(undefined);
    mocks.create.mockResolvedValue(undefined);
    mocks.update.mockResolvedValue(undefined);
    mocks.remove.mockResolvedValue(undefined);
  });

  it('loads server totals and resets paging for search', async () => {
    renderClient();

    expect(await screen.findByText('관리자 그룹')).toBeInTheDocument();
    // [2026-08-24 A1 이행] 서버 총계는 지표 카드가 아니라 셸 결과 툴바가 한 곳에서 소유한다(G3).
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 12건');
    expect(screen.getByText('설명 없음')).toBeInTheDocument();
    // 등록일이 비어 있는 행은 다른 목록처럼 '-' 로 보인다(영문 'N/A' 를 쓰지 않는다).
    const [datedRow, undatedRow] = screen.getAllByTestId('group-row');
    expect(within(undatedRow!).getByText('-')).toBeInTheDocument();
    expect(within(datedRow!).getByText('2026-08-15')).toBeInTheDocument();
    expect(within(datedRow!).queryByText('-')).toBeNull();
    expect(screen.queryByText('N/A')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '그룹 다음 페이지' }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith({ page: 2, size: 10, searchKeyword: '' }));
    // 서버는 이름 앞부분으로만 찾는다 — 검색 칸이 그룹 ID 검색을 약속하지 않는다.
    expect(screen.getByPlaceholderText('이름 앞부분으로 검색')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: '분류 그룹 이름' }), {
      target: { value: '관리자' },
    });
    // [DIP C9] 검색어는 조회 버튼으로 적용한다.
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith({ page: 1, size: 10, searchKeyword: '관리자' }));
    fireEvent.click(screen.getByRole('button', { name: '사용자 분류 그룹 목록 새로고침' }));
    fireEvent.click(screen.getByRole('button', { name: '그룹 목록 재시도' }));
  });

  it('페이지당 건수를 바꾸면 서버에 그 size 로 1페이지부터 다시 묻고, 서버가 돌려준 size 를 표에 보인다(ADR-0036)', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');
    mocks.list.mockResolvedValue({ list: [group], page: 1, size: 20, total: 12, totalPage: 1 });

    fireEvent.click(screen.getByRole('button', { name: '그룹 20개씩' }));

    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ page: 1, size: 20, searchKeyword: '' }));
    await waitFor(() => expect(screen.getByTestId('group-page-size')).toHaveTextContent('20'));
  });

  it('적용한 검색어나 쪽 크기가 바뀌면 표의 선택 범위가 바뀌어 이전 조건의 선택이 일괄 삭제에 남지 않는다', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');
    const scopeText = () => screen.getByTestId('group-selection-scope').textContent;
    const initialScope = scopeText();

    // 입력만 하고 조회하지 않으면 조건이 그대로라 선택도 그대로 둔다.
    fireEvent.change(screen.getByRole('textbox', { name: '분류 그룹 이름' }), { target: { value: '관리' } });
    expect(scopeText()).toBe(initialScope);

    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ page: 1, size: 10, searchKeyword: '관리' }));
    const searchedScope = scopeText();
    expect(searchedScope).not.toBe(initialScope);

    fireEvent.click(screen.getByRole('button', { name: '그룹 20개씩' }));
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ page: 1, size: 20, searchKeyword: '관리' }));
    expect(scopeText()).not.toBe(searchedScope);
    expect(scopeText()).not.toBe(initialScope);
  });

  it('creates a group from controlled form fields', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');
    fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));

    fireEvent.change(screen.getByPlaceholderText('그룹 식별자'), { target: { value: 'GROUP_NEW' } });
    fireEvent.change(screen.getByPlaceholderText('그룹 명칭 입력'), { target: { value: '신규 그룹' } });
    fireEvent.change(screen.getByPlaceholderText('상세 설명 입력...'), { target: { value: '신규 정책' } });
    fireEvent.click(screen.getByRole('button', { name: /^\S*그룹 등록$/ }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({
      groupId: 'GROUP_NEW', groupNm: '신규 그룹', groupDc: '신규 정책',
    }));
    expect(mocks.toast).toHaveBeenCalledWith('분류 그룹을 등록했습니다.', 'success');
    // 저장에 성공해 스스로 닫는 것은 닫기 요청이 아니다 — 미저장 확인을 띄우지 않는다.
    await waitFor(() => expect(screen.queryByRole('region', { name: '분류 그룹 등록' })).toBeNull());
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('등록 창에 입력한 뒤 Esc·취소로 닫으면 미저장 확인을 한 번 묻고, 계속 작성을 고르면 입력을 남긴다', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');
    fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));
    // 연 직후에는 버릴 입력이 없다 — 묻지 않고 닫는다.
    fireEvent.click(screen.getByRole('button', { name: '창 닫기' }));
    expect(screen.queryByRole('region', { name: '분류 그룹 등록' })).toBeNull();
    expect(mocks.confirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));
    const groupName = screen.getByPlaceholderText('그룹 명칭 입력');
    fireEvent.change(groupName, { target: { value: '작성 중 그룹' } });

    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '창 닫기' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    expect(screen.getByRole('region', { name: '분류 그룹 등록' })).toBeInTheDocument();
    expect(groupName).toHaveValue('작성 중 그룹');

    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('region', { name: '분류 그룹 등록' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '분류 그룹 등록' })).toBeNull());
    expect(mocks.confirm).toHaveBeenCalledTimes(3);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  // 대역 '창 닫기' 대신 실제 공용 모달의 Esc 닫기 요청과 실제 확인 창을 거친다 — 모달이 화면의 닫기 가드를 지나지 않으면 묻지 않고
  //   닫힌다. 이 창 본문은 form 이 아니라 모달의 자동 입력 감지가 세지 않으므로, 확인은 화면의 가드가 한 번만 묻는다.
  it('실제 공용 모달에서 값을 바꾸고 Esc 로 닫으면 미저장 확인이 한 번만 열리고, 버리면 창이 닫힌다', async () => {
    realUi.on = true;
    renderClient();
    await screen.findByText('관리자 그룹');
    fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));
    const modal = screen.getByRole('dialog', { name: '분류 그룹 등록' });
    const groupName = within(modal).getByPlaceholderText('그룹 명칭 입력');
    fireEvent.change(groupName, { target: { value: '작성 중 그룹' } });

    fireEvent.keyDown(modal, { key: 'Escape' });
    expect(await screen.findAllByRole('heading', { name: '저장하지 않은 변경' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: '저장하지 않은 변경' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: '분류 그룹 등록' })).toBeInTheDocument();
    expect(groupName).toHaveValue('작성 중 그룹');

    fireEvent.keyDown(modal, { key: 'Escape' });
    expect(await screen.findAllByRole('heading', { name: '저장하지 않은 변경' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '변경 버리고 닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '분류 그룹 등록' })).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: '저장하지 않은 변경' })).not.toBeInTheDocument();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('수정 창은 연 그룹 값과 비교한다 — 연 직후 Esc·취소는 묻지 않고, 한 글자 고치면 한 번 묻는다', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');

    fireEvent.click(screen.getByRole('button', { name: '관리자 그룹 그룹 수정' }));
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('region', { name: '분류 그룹 수정' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '관리자 그룹 그룹 수정' }));
    fireEvent.click(screen.getByRole('button', { name: '창 닫기' }));
    expect(screen.queryByRole('region', { name: '분류 그룹 수정' })).toBeNull();
    expect(mocks.confirm).not.toHaveBeenCalled();

    // 설명이 비어 있는 그룹도 연 직후에는 미저장이 아니다.
    fireEvent.click(screen.getByRole('button', { name: 'GROUP_EMPTY 그룹 수정' }));
    fireEvent.click(screen.getByRole('button', { name: '창 닫기' }));
    expect(screen.queryByRole('region', { name: '분류 그룹 수정' })).toBeNull();
    expect(mocks.confirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '관리자 그룹 그룹 수정' }));
    fireEvent.change(screen.getByPlaceholderText('그룹 명칭 입력'), { target: { value: '관리자 그룹2' } });
    fireEvent.click(screen.getByRole('button', { name: '창 닫기' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '분류 그룹 수정' })).toBeNull());
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('설명칸은 장식 아이콘 자리를 비우는 왼쪽 여백을 클래스 병합 뒤에도 남긴다', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');
    fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));
    // cn(twMerge)은 뒤에 오는 p-* 가 앞의 pl-* 를 지운다 — 지워지면 아이콘이 '상세 설명 입력...' 첫 글자와 겹친다.
    expect(screen.getByPlaceholderText('상세 설명 입력...').className).toMatch(/(^|\s)pl-\S+/);
  });

  it('같은 tick의 그룹 저장은 동기 잠금으로 한 번만 전송한다', async () => {
    const pending = deferred<void>();
    mocks.create.mockReturnValueOnce(pending.promise);
    renderClient();
    await screen.findByText('관리자 그룹');
    fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));
    fireEvent.change(screen.getByPlaceholderText('그룹 식별자'), { target: { value: 'GROUP_NEW' } });
    fireEvent.change(screen.getByPlaceholderText('그룹 명칭 입력'), { target: { value: '신규 그룹' } });
    const submit = screen.getByRole('button', { name: /^\S*그룹 등록$/ });

    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(cancel).toBeDisabled();
    // 저장 중에는 Esc·배경·X 닫기도 잠그고, 보낸 값을 고치지 못하게 칸을 읽기 전용으로 둔다.
    expect(screen.getByRole('button', { name: '창 닫기' })).toBeDisabled();
    expect(screen.getByPlaceholderText('그룹 식별자')).toHaveAttribute('readonly');
    expect(screen.getByPlaceholderText('그룹 명칭 입력')).toHaveAttribute('readonly');
    expect(screen.getByPlaceholderText('상세 설명 입력...')).toHaveAttribute('readonly');
    const remove = screen.getByRole('button', { name: '관리자 그룹 그룹 삭제' });
    expect(remove).toBeDisabled();
    fireEvent.click(remove);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
  });

  it('maps a structured server field error inline, preserves values, and focuses that field', async () => {
    const pending = deferred<void>();
    mocks.create.mockReturnValueOnce(pending.promise);
    const serverError = {
      response: { data: { errors: [{ field: 'groupNm', message: '이미 사용 중인 그룹 명칭입니다.' }] } },
    };
    renderClient();
    await screen.findByText('관리자 그룹');
    fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));
    fireEvent.change(screen.getByLabelText('분류 그룹 ID'), {
      target: { value: 'GROUP_NEW' },
    });
    // 목록의 검색 칸도 '분류 그룹 이름'이라 창 안에서 찾는다 — 실제 모달은 열려 있는 동안 바깥을 가린다.
    const groupName = within(screen.getByRole('region', { name: '분류 그룹 등록' })).getByLabelText('분류 그룹 이름');
    fireEvent.change(groupName, { target: { value: '입력한 그룹 명칭' } });

    fireEvent.click(screen.getByRole('button', { name: /^\S*그룹 등록$/ }));

    const cancel = screen.getByRole('button', { name: '취소' });
    await waitFor(() => expect(cancel).toBeDisabled());
    await act(async () => pending.reject(serverError));

    expect(await screen.findByText('이미 사용 중인 그룹 명칭입니다.')).toBeVisible();
    expect(groupName).toHaveValue('입력한 그룹 명칭');
    expect(groupName).toHaveAttribute('aria-invalid', 'true');
    expect(groupName).toHaveAttribute('aria-errormessage', 'groupNm-error');
    await waitFor(() => expect(groupName).toHaveFocus());
    expect(screen.getByRole('region', { name: '분류 그룹 등록' })).toBeInTheDocument();
    expect(cancel).toBeEnabled();
    expect(groupName).not.toHaveAttribute('readonly');
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('서버 칸 오류의 초점 이동이 저장 잠금이 풀리기 전에 돌아도 그 칸에 초점을 준다', async () => {
    // jsdom 의 requestAnimationFrame 은 약 16ms 뒤에 돌아 잠금 해제 커밋보다 늦다. 브라우저처럼 먼저 돌 수 있게 즉시 부른다.
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(performance.now());
      return 0;
    });
    try {
      const pending = deferred<void>();
      mocks.create.mockReturnValueOnce(pending.promise);
      renderClient();
      await screen.findByText('관리자 그룹');
      fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));
      fireEvent.change(screen.getByLabelText('분류 그룹 ID'), { target: { value: 'GROUP_NEW' } });
      const groupName = within(screen.getByRole('region', { name: '분류 그룹 등록' })).getByLabelText('분류 그룹 이름');
      fireEvent.change(groupName, { target: { value: '입력한 그룹 명칭' } });

      fireEvent.click(screen.getByRole('button', { name: /^\S*그룹 등록$/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '취소' })).toBeDisabled());
      await act(async () => pending.reject({
        response: { data: { errors: [{ field: 'groupNm', message: '이미 사용 중인 그룹 명칭입니다.' }] } },
      }));

      expect(await screen.findByText('이미 사용 중인 그룹 명칭입니다.')).toBeVisible();
      await waitFor(() => expect(groupName).toHaveFocus());
      expect(groupName).toHaveValue('입력한 그룹 명칭');
    } finally {
      raf.mockRestore();
    }
  });

  it('blocks invalid group values and moves focus to the first field that needs correction', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');
    fireEvent.click(screen.getByRole('button', { name: /분류 그룹 등록/ }));

    const groupId = screen.getByLabelText('분류 그룹 ID');
    fireEvent.click(screen.getByRole('button', { name: /^\S*그룹 등록$/ }));

    expect(mocks.create).not.toHaveBeenCalled();
    expect(await screen.findByText('그룹 ID를 입력해 주세요.')).toBeInTheDocument();
    expect(groupId).toHaveAttribute('aria-invalid', 'true');
    expect(groupId).toHaveAttribute('aria-errormessage', 'groupId-error');
    await waitFor(() => expect(groupId).toHaveFocus());

    fireEvent.change(groupId, { target: { value: 'G'.repeat(21) } });
    fireEvent.change(
      within(screen.getByRole('region', { name: '분류 그룹 등록' })).getByLabelText('분류 그룹 이름'),
      { target: { value: '정상 그룹' } },
    );
    fireEvent.click(screen.getByRole('button', { name: /^\S*그룹 등록$/ }));

    expect(mocks.create).not.toHaveBeenCalled();
    expect(await screen.findByText('그룹 ID: 최대 20자까지 입력할 수 있습니다.')).toBeInTheDocument();
  });

  it('[2026-11-25 V2_155] 그룹 수정은 연 그룹의 버전을 함께 보내고, 동시 수정 거절(409)은 서버 안내를 그대로 보이고 목록을 다시 읽는다', async () => {
    mocks.list.mockResolvedValue({ list: [{ ...group, version: 3 }], page: 1, size: 10, total: 1, totalPage: 1 });
    const conflict = '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.';
    mocks.update.mockRejectedValueOnce({ response: { status: 409, data: { success: false, message: conflict } } });
    renderClient();
    await screen.findByText('관리자 그룹');

    fireEvent.click(screen.getByRole('button', { name: '관리자 그룹 그룹 수정' }));
    fireEvent.change(screen.getByPlaceholderText('그룹 명칭 입력'), { target: { value: '수정 관리자' } });
    const listReads = mocks.list.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '그룹 수정' }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('GROUP_ADMIN',
      expect.objectContaining({ groupNm: '수정 관리자', version: 3 })));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(conflict, 'error'));
    // 목록을 다시 읽는다 — 창을 닫고 다시 열면 지금 버전으로 고칠 수 있다.
    await waitFor(() => expect(mocks.list.mock.calls.length).toBe(listReads + 1));
    expect(screen.getByPlaceholderText('그룹 명칭 입력')).toHaveValue('수정 관리자');
  });

  it('updates and permanently deletes the exact selected group', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');

    fireEvent.click(screen.getByRole('button', { name: '관리자 그룹 그룹 수정' }));
    expect(screen.getByRole('region', { name: '분류 그룹 수정' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('그룹 식별자')).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('그룹 명칭 입력'), { target: { value: '수정 관리자' } });
    fireEvent.click(screen.getByRole('button', { name: '그룹 수정' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('GROUP_ADMIN', expect.objectContaining({ groupNm: '수정 관리자' })));
    // 권한 그룹과 헷갈리지 않게 이 화면의 대상은 늘 '분류 그룹'으로 부른다.
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('분류 그룹을 수정했습니다.', 'success'));

    fireEvent.click(screen.getByRole('button', { name: '관리자 그룹 그룹 삭제' }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('GROUP_ADMIN', 0));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '분류 그룹 삭제', message: expect.stringContaining('관리자 그룹'), variant: 'destructive',
    }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('분류 그룹을 삭제했습니다.', 'success'));
  });

  it('keeps the group when deletion confirmation is declined and reports service errors', async () => {
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mocks.remove.mockRejectedValueOnce({ response: { status: 409, data: { message: '다른 관리자가 먼저 수정했습니다.' } } });
    renderClient();
    await screen.findByText('관리자 그룹');

    fireEvent.click(screen.getByRole('button', { name: '관리자 그룹 그룹 삭제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.remove).not.toHaveBeenCalled();

    const readsBefore = mocks.list.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '관리자 그룹 그룹 삭제' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 관리자가 먼저 수정했습니다.', 'error'));
    await waitFor(() => expect(mocks.list.mock.calls.length).toBeGreaterThan(readsBefore));
  });

  /*
    [2026-09-08] 일괄 삭제.

    서버 deleteGroups 는 사용자의 그룹 지정을 먼저 해제한 뒤(clearGroupIdByGroupIdIn) 한
    트랜잭션에서 지운다 — 단수 삭제 N번 반복과 다르다(일부 사용자만 그룹이 풀린 채 남지 않는다).
  */
  it('선택 그룹 일괄 삭제는 확인 뒤 복수 API 로 한 번에 보낸다', async () => {
    renderClient();
    await screen.findByRole('button', { name: '관리자 그룹 그룹 삭제' });
    fireEvent.click(screen.getByRole('button', { name: '선택 그룹 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    // 사용자 그룹 지정 해제를 확인 본문이 미리 말한다.
    expect(mocks.confirm.mock.calls[0]![0].title).toBe('분류 그룹 일괄 삭제');
    expect(mocks.confirm.mock.calls[0]![0].message).toContain('그룹 지정이 해제');
    await waitFor(() => expect(mocks.removeMany).toHaveBeenCalledWith(['GROUP_ADMIN', 'GROUP_EMPTY']));
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('선택 그룹 삭제는 중복 실행을 막고 진행을 드러내며 실패 사유를 그대로 알린다', async () => {
    let reject: (error: unknown) => void = () => undefined;
    mocks.removeMany.mockReturnValue(new Promise((_resolve, next) => { reject = next; }));
    renderClient();
    await screen.findByRole('button', { name: '관리자 그룹 그룹 삭제' });

    fireEvent.click(screen.getByRole('button', { name: '선택 그룹 삭제' }));
    await waitFor(() => expect(mocks.removeMany).toHaveBeenCalledTimes(1));

    const pending = screen.getByRole('button', { name: '삭제 처리 중…' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(pending);
    expect(mocks.removeMany).toHaveBeenCalledTimes(1);

    reject({ response: { data: { message: '참조 중인 그룹이 있습니다.' } } });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('참조 중인 그룹이 있습니다.'),
      'error',
    ));
  });

  it('일괄 삭제 확인을 취소하면 아무것도 보내지 않는다', async () => {
    mocks.confirm.mockResolvedValue(false);
    renderClient();
    await screen.findByRole('button', { name: '관리자 그룹 그룹 삭제' });
    fireEvent.click(screen.getByRole('button', { name: '선택 그룹 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.removeMany).not.toHaveBeenCalled();
  });

  it('그룹 삭제를 동기 잠금하고 pending 제어를 알리며 실패 시 행과 제어를 복구한다', async () => {
    const pending = deferred<void>();
    mocks.remove.mockReturnValueOnce(pending.promise);
    renderClient();
    await screen.findByText('관리자 그룹');
    const remove = screen.getByRole('button', { name: '관리자 그룹 그룹 삭제' });

    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(1));
    const busy = screen.getByRole('button', { name: '관리자 그룹 그룹 삭제 중' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '관리자 그룹 그룹 수정' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /분류 그룹 등록/ })).toBeDisabled();

    await act(async () => pending.reject(new Error('그룹 삭제 API 장애')));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('그룹 삭제 API 장애', 'error'));
    expect(screen.getByText('관리자 그룹')).toBeVisible();
    expect(screen.getByRole('button', { name: '관리자 그룹 그룹 삭제' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '관리자 그룹 그룹 수정' })).toBeEnabled();
  });

  /*
    [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
    이 화면은 CLASS_GRP_READ 만으로 들어올 수 있어, 종전에는 조회만 맡은 담당자에게도 등록·수정·삭제·일괄 삭제가
    모두 보였고 폼을 다 채운 뒤에야 403 을 만났다.
  */
  it('조회 권한만 있으면 등록·수정·삭제·일괄 삭제를 보이지 않는다 — 목록은 그대로 읽힌다', async () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    renderClient();

    expect(await screen.findByText('관리자 그룹')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /분류 그룹 등록/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '관리자 그룹 그룹 수정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '관리자 그룹 그룹 삭제' })).toBeNull();
    expect(screen.queryByRole('button', { name: '선택 그룹 삭제' })).toBeNull();
  });

  it('권한은 동작마다 따로 본다 — 수정 권한만 있으면 수정 버튼만 보인다', async () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'CLASS_GRP_UPDATE'];
    renderClient();

    expect(await screen.findByRole('button', { name: '관리자 그룹 그룹 수정' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /분류 그룹 등록/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '관리자 그룹 그룹 삭제' })).toBeNull();
    expect(screen.queryByRole('button', { name: '선택 그룹 삭제' })).toBeNull();
  });

  it('검색 조건을 세션에 복원하고, 0건 복구 막대(조건 모두 지우기)로 초기화한다', async () => {
    const first = renderClient();
    await screen.findByText('관리자 그룹');

    fireEvent.change(screen.getByRole('textbox', { name: '분류 그룹 이름' }), { target: { value: '없는그룹' } });
    mocks.list.mockResolvedValue({ list: [], page: 1, size: 10, total: 0, totalPage: 0 });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    const bar = await screen.findByTestId('empty-recovery-bar');
    first.unmount();

    // 재마운트해도 검색어가 세션에서 복원되고 요약 칩 해제·복구 막대 모두 동작한다.
    renderClient();
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ page: 1, size: 10, searchKeyword: '없는그룹' }));
    const barAfter = await screen.findByTestId('empty-recovery-bar');
    expect(bar).not.toBe(barAfter);
    const chipList = screen.getByTestId('work-list-active-filters');
    expect(within(chipList).getByText('검색: 없는그룹')).toBeInTheDocument();
    mocks.list.mockResolvedValue({ list: [group], page: 1, size: 10, total: 1, totalPage: 1 });
    fireEvent.click(within(barAfter).getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ page: 1, size: 10, searchKeyword: '' }));
    expect(screen.queryByTestId('work-list-active-filters')).toBeNull();
  });

  it('요약 칩의 해제 버튼으로 검색어를 지우면 1페이지로 재조회한다', async () => {
    renderClient();
    await screen.findByText('관리자 그룹');
    fireEvent.change(screen.getByRole('textbox', { name: '분류 그룹 이름' }), { target: { value: '관리' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    const details = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
    fireEvent.click(details.querySelector('summary')!);
    expect(details.open).toBe(false);
    const chipList = await screen.findByTestId('work-list-active-filters');
    fireEvent.click(within(chipList).getByRole('button', { name: '검색: 관리 해제' }));
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ page: 1, size: 10, searchKeyword: '' }));
  });
});
