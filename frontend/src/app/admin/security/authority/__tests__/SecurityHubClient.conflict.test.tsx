import { UnsavedChangesProvider } from '@/contexts/UnsavedChangesContext';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SecurityHubClient from '../SecurityHubClient';

/*
 * 권한 작업대 — 저장이 409 로 거부됐을 때의 안내.
 *
 * 409 는 버전 충돌·잠금 경합·교착이 같은 응답이라 화면에서 원인을 가를 수 없다. 화면의 문장은 서버 사유를 되풀이하지 않고 어디를
 * 눌러 다시 읽는지만 말한다(서버 사유는 공용 토스트가 설명 줄에 따로 싣는다 — 여기서는 화면이 넘긴 문장만 본다). 다시 읽는 것은
 * 사용자가 '새로 조회'로 한다(자동으로 읽지 않는다). 다시 읽은 뒤의 결과는 문장이 약속하지 않는다.
 */
const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  toast: vi.fn(), confirm: vi.fn(), getCatalog: vi.fn(), getGroups: vi.fn(), getGroup: vi.fn(),
  createGroup: vi.fn(), updateGroup: vi.fn(), deleteGroup: vi.fn(), saveGroupGrants: vi.fn(),
  getMemberships: vi.fn(), saveUserGroups: vi.fn(), getUsers: vi.fn(), getHistory: vi.fn(), getGroupMembers: vi.fn(),
  getGrantMatrix: vi.fn(), updateGroupMembers: vi.fn(), createGroupCopy: vi.fn(), getDepartments: vi.fn(), getDepartmentMemberships: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'operator', role: 'ROLE_ADMIN', permissions: mocks.permissions, authorizationVersion: 'auth-v1' } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/foundation/system/AuthorizationAdminService', () => ({ authorizationAdminService: mocks }));
vi.mock('@/app/components/patterns/work-list-page', () => ({ WorkListPage: ({ title, actions, navigation, filter, children, fill }: { title: string; actions: ReactNode; navigation?: ReactNode; filter: ReactNode; children: ReactNode; fill?: boolean }) => <main data-work-fill={fill ? '' : undefined}><h1>{title}</h1>{actions}{navigation}{filter}{children}</main> }));

type Grant = { type: string; code: string };
type Snapshot = { code: string; name: string; description: string | null; version: string; complete: boolean; grants: Grant[] };

const groups = [{ code: 'CONTENT', name: '콘텐츠 담당', description: '콘텐츠 운영', version: 'v1' }];
const catalog = {
  operations: [
    { code: 'BOARD_READ', name: '게시글 조회', domain: 'BOARD', action: 'READ' },
    { code: 'BOARD_CREATE', name: '게시글 등록', domain: 'BOARD', action: 'CREATE' },
  ],
  navigation: [{ code: 'MENU_1', name: '게시판', parentCode: null, route: null, useYn: 'Y' }], catalogVersion: 'catalog-v1',
};
const SAVED_GRANTS: Grant[] = [{ type: 'OPERATION', code: 'BOARD_READ' }, { type: 'NAVIGATION', code: 'MENU_1' }];
const BOARD_CREATE = /\(BOARD_CREATE\)$/;
const NEXT_STEP = "위의 '새로 조회'로 최신 정보를 확인해 주세요.";
const GRANTS_CONFLICT = `다른 작업과 겹쳐 권한 변경을 저장하지 못했습니다. ${NEXT_STEP}`;
const METADATA_CONFLICT = `다른 작업과 겹쳐 그룹 정보를 저장하지 못했습니다. ${NEXT_STEP}`;
const SERVER_REASON = '다른 사용자가 먼저 변경했습니다.';
/** 세션 재발급 경로가 409 에 싣는 사유(app/api/auth/reissue/route.ts). */
const REISSUE_REASON = '세션 연장 서비스에 일시적으로 연결할 수 없습니다.';

let server = new Map<string, Snapshot>();
let revision = 0;
function commit(code: string, change: Partial<Snapshot>): Snapshot {
  const next = { ...server.get(code)!, ...change, version: `${code.toLowerCase()}-r${++revision}` };
  server.set(code, next);
  return next;
}
/**
 * HTTP 실패 응답. 서버 사유를 실어도 409 의 화면 문장은 그것을 되풀이하지 않는다. method 는 실패한 요청의 것이다 — 두 저장은 PUT 이고,
 * 저장이 401 을 받은 뒤 실패한 세션 재발급은 POST 다.
 */
function failure(status: number, message?: string, method = 'put') {
  return Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, config: { method }, response: { status, data: message ? { message } : undefined } });
}
async function openTab(name: string) {
  const tab = screen.getByRole('tab', { name: new RegExp(`^${name}`) });
  await userEvent.click(tab);
  expect(tab).toHaveAttribute('aria-selected', 'true');
}
async function openWorkbench() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><UnsavedChangesProvider><SecurityHubClient /></UnsavedChangesProvider></QueryClientProvider>);
  await screen.findByRole('region', { name: '콘텐츠 담당 권한 설정' });
}
/** 권한 초안(게시글 등록 추가)을 만든다. */
async function draftGrant() {
  await openWorkbench();
  await openTab('기능별 권한');
  await userEvent.click(screen.getByRole('checkbox', { name: BOARD_CREATE }));
}
const saveGrants = () => { fillReason(); return userEvent.click(screen.getByRole('button', { name: '권한 변경 저장' })); };
const refresh = () => userEvent.click(screen.getByRole('button', { name: '새로 조회' }));

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  server = new Map([['CONTENT', { ...groups[0]!, complete: true, grants: SAVED_GRANTS }]]);
  revision = 0;
  mocks.permissions = ['AUTHRT_READ', 'AUTHRT_CREATE', 'AUTHRT_UPDATE', 'AUTHRT_DELETE', 'AUTHRT_GRANT', 'AUTHRT_ASSIGN', 'AUTHRT_AUDIT'];
  mocks.getCatalog.mockImplementation(() => Promise.resolve(catalog));
  mocks.getGroups.mockImplementation(() => Promise.resolve(groups));
  mocks.getGroup.mockImplementation((code: string) => Promise.resolve(server.get(code)));
  mocks.saveGroupGrants.mockImplementation((code: string, body: { grants: Grant[] }) => Promise.resolve(commit(code, { grants: body.grants })));
  mocks.updateGroup.mockImplementation((code: string, body: { name: string; description: string }) => Promise.resolve(commit(code, { name: body.name, description: body.description })));
  mocks.getGroupMembers.mockResolvedValue({ list: [], total: 0, page: 1, size: 20, totalPage: 0 });
  mocks.getHistory.mockResolvedValue({ list: [], total: 0, page: 1, size: 20, totalPage: 0 });
  mocks.getDepartments.mockResolvedValue([]);
  mocks.getGrantMatrix.mockImplementation(() => Promise.resolve({ catalogVersion: 'catalog-v1', groups: [...server.values()] }));
  mocks.confirm.mockResolvedValue(true);
});

const REASON = '담당 업무 변경';
/** 저장할 변경이 있을 때만 나타나는 사유 칸을 채운다. */
const fillReason = () => {
  const field = screen.queryByRole('textbox', { name: '바꾸는 사유' });
  if (field) fireEvent.change(field, { target: { value: REASON } });
};

describe('권한 작업대 — 저장이 409 로 거부됐을 때', () => {
  it('권한 저장 409: 화면 문장은 서버 사유를 되풀이하지 않고 다시 읽는 길을 말한다 — 스스로 다시 읽지 않고 초안을 남긴다', async () => {
    await draftGrant();
    const reads = mocks.getGroup.mock.calls.length;
    mocks.saveGroupGrants.mockImplementationOnce(() => Promise.reject(failure(409, SERVER_REASON)));

    await saveGrants();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(GRANTS_CONFLICT, 'error'));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: '권한 변경 저장' })).not.toHaveAttribute('aria-disabled'));
    expect(mocks.getGroup.mock.calls.length).toBe(reads);
    expect(screen.getByRole('checkbox', { name: BOARD_CREATE })).toBeChecked();
  });

  it("안내대로 '새로 조회'로 읽은 그룹이 그대로면, 초안 그대로 다시 저장한다", async () => {
    await draftGrant();
    mocks.saveGroupGrants.mockImplementationOnce(() => Promise.reject(failure(409)));
    await saveGrants();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(GRANTS_CONFLICT, 'error'));

    await refresh();
    await waitFor(() => expect(screen.getByRole('button', { name: '권한 변경 저장' })).not.toHaveAttribute('aria-disabled'));
    expect(screen.queryByText(/다른 곳에서 변경되어/)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: BOARD_CREATE })).toBeChecked();
    await saveGrants();
    expect(mocks.saveGroupGrants).toHaveBeenLastCalledWith('CONTENT', { grants: [SAVED_GRANTS[0], { type: 'OPERATION', code: 'BOARD_CREATE' }, SAVED_GRANTS[1]], reason: REASON, version: 'v1', complete: true });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('기능권한과 메뉴 표시를 저장했습니다.', 'success'));
  });

  it("안내대로 '새로 조회'로 읽은 그룹이 바뀌어 있으면, 초안을 남긴 채 바뀌었음을 알린다", async () => {
    await draftGrant();
    mocks.saveGroupGrants.mockImplementationOnce(() => { commit('CONTENT', { name: '콘텐츠 팀' }); return Promise.reject(failure(409)); });
    await saveGrants();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(GRANTS_CONFLICT, 'error'));

    await refresh();
    expect(await screen.findByText(/다른 곳에서 변경되어 화면별 권한·기능별 권한을 저장할 수 없습니다/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: BOARD_CREATE })).toBeChecked();
    expect(mocks.saveGroupGrants).toHaveBeenCalledTimes(1);
  });

  it('기본 정보 저장 409: 화면 문장은 서버 사유를 되풀이하지 않고 다시 읽는 길을 말하며 입력을 남긴다', async () => {
    await openWorkbench();
    await openTab('기본 정보');
    fireEvent.change(screen.getByRole('textbox', { name: '그룹명' }), { target: { value: '콘텐츠 운영' } });
    const reads = mocks.getGroup.mock.calls.length;
    mocks.updateGroup.mockImplementationOnce(() => Promise.reject(failure(409, SERVER_REASON)));

    await userEvent.click(screen.getByRole('button', { name: '그룹 정보 저장' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(METADATA_CONFLICT, 'error'));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: '그룹 정보 저장' })).toBeEnabled());
    expect(mocks.getGroup.mock.calls.length).toBe(reads);
    expect(screen.getByRole('textbox', { name: '그룹명' })).toHaveValue('콘텐츠 운영');
  });

  it.each([['권한 저장'], ['기본 정보 저장']])('%s: 저장이 401 을 받은 뒤 세션 재발급이 409 로 실패해 넘어온 오류는 저장 충돌이 아니라 재발급 실패 사유로 알린다', async (kind) => {
    const reissueFailure = () => Promise.reject(failure(409, REISSUE_REASON, 'post'));
    if (kind === '권한 저장') {
      await draftGrant();
      mocks.saveGroupGrants.mockImplementationOnce(reissueFailure);
      await saveGrants();
    } else {
      await openWorkbench();
      await openTab('기본 정보');
      fireEvent.change(screen.getByRole('textbox', { name: '그룹명' }), { target: { value: '콘텐츠 운영' } });
      mocks.updateGroup.mockImplementationOnce(reissueFailure);
      await userEvent.click(screen.getByRole('button', { name: '그룹 정보 저장' }));
    }
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(REISSUE_REASON, 'error'));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });

  it('409 가 아닌 실패의 안내는 그대로다 — 권한 저장', async () => {
    await draftGrant();
    mocks.saveGroupGrants.mockImplementationOnce(() => Promise.reject(failure(500)));

    await saveGrants();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('변경을 저장하지 못했습니다. 최신 정보를 확인해 주세요.', 'error'));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });

  it('409 가 아닌 실패의 안내는 그대로다 — 기본 정보 저장', async () => {
    await openWorkbench();
    await openTab('기본 정보');
    fireEvent.change(screen.getByRole('textbox', { name: '그룹명' }), { target: { value: '콘텐츠 운영' } });
    mocks.updateGroup.mockImplementationOnce(() => Promise.reject(failure(500)));

    await userEvent.click(screen.getByRole('button', { name: '그룹 정보 저장' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('그룹 정보를 저장하지 못했습니다. 최신 정보를 확인해 주세요.', 'error'));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });
});
