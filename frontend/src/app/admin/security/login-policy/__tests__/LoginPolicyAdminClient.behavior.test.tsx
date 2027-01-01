import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPolicyAdminClient from '../LoginPolicyAdminClient';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 모든 쓰기 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const READ_ONLY_PERMISSIONS = ['LOGIN_POL_READ'];
const FULL_PERMISSIONS = [...READ_ONLY_PERMISSIONS, 'LOGIN_POL_CREATE', 'LOGIN_POL_UPDATE', 'LOGIN_POL_DELETE'];
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));

vi.mock('@/services/foundation/system/LoginPolicyAdminService', () => ({
  loginPolicyAdminService: {
    getLoginPolicyList: (...args: unknown[]) => mocks.list(...args),
    saveLoginPolicy: (...args: unknown[]) => mocks.save(...args),
    createLoginPolicy: (...args: unknown[]) => mocks.create(...args),
    deleteLoginPolicy: (...args: unknown[]) => mocks.remove(...args),
  },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
// 사이트 전체 2단계 인증 카드는 자기 시험이 본다(MfaSitePolicyCard.test.tsx). 여기서는 계정별 정책만 본다.
vi.mock('../MfaSitePolicyCard', () => ({ MfaSitePolicyCard: () => <section aria-label="2단계 인증" /> }));
vi.mock('@/components/ui/hub/HubHeader', () => ({
  HubHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('@/components/ui/hub/HubSectionCard', () => ({
  HubSectionCard: ({ title, children }: { title: string; children: ReactNode }) => (
    <section><h2>{title}</h2>{children}</section>
  ),
}));
vi.mock('@/components/ui/hub/HubStatusBadge', () => ({ HubStatusBadge: () => <span /> }));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  // 표 이름(accessibleLabel)은 실제 표에서 caption·스크롤 영역 이름이 된다 — mock 은 그 값을 영역 이름으로 옮겨 보인다.
  StandardDataTable: ({ columns, data, accessibleLabel, emptyMessage, serverSort }: {
    columns: Array<{ accessor: (item: Record<string, unknown>) => ReactNode }>;
    data: Array<Record<string, unknown>>;
    accessibleLabel?: string;
    emptyMessage?: string;
    serverSort?: { sortBy?: string; sortDir?: 'asc' | 'desc'; onSortChange: (next: { sortBy?: string; sortDir?: 'asc' | 'desc' }) => void };
  }) => (
    <section aria-label={accessibleLabel}>
      {serverSort ? (
        <button type="button" data-testid="mock-sort-name" onClick={() => serverSort.onSortChange({ sortBy: 'userNm', sortDir: 'desc' })}>
          성명 내림차순 정렬
        </button>
      ) : null}
      {data.length === 0 && emptyMessage ? <p data-testid="mock-empty-message">{emptyMessage}</p> : null}
      {data.map((item, row) => columns.map((column, index) => (
        <div key={`${row}-${index}`}>{column.accessor(item)}</div>
      )))}
    </section>
  ),
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <>{children}</> : null,
  DialogContent: ({ children, className }: { children: ReactNode; className?: string }) => <section data-slot="dialog-content" className={className}>{children}</section>,
  DialogHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogFooter: ({ children }: { children: ReactNode }) => <footer>{children}</footer>,
}));

const policy = {
  userId: 'tester',
  userNm: '테스트 사용자',
  ipAddr: '192.168.0.1',
  dpcnPrmYn: 'N',
  lmtYn: 'N',
  bgngTm: '09:00',
  endTm: '18:00',
  otpUseYn: 'Y',
  regYn: 'Y',
  version: 2,
};

function renderClient() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <LoginPolicyAdminClient />
    </QueryClientProvider>,
  );
}

describe('LoginPolicyAdminClient validation behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    mocks.list.mockResolvedValue({ list: [policy], total: 1, totalPage: 1 });
    mocks.save.mockResolvedValue(undefined);
    mocks.create.mockResolvedValue(undefined);
    mocks.remove.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  /*
    [2026-09-08] 신규 등록 경로.

    목록(searchLoginPolicies)은 **전체 사용자**를 좌측 조인으로 돌려주고 regYn 이 정책 존재
    여부다. 그런데 화면에 등록 경로가 없어, 정책이 없는 사용자를 골라 저장하면 서버
    updateLoginPolicy 가 404 를 냈다 — 새 사용자에게 IP 제한·OTP 를 걸 방법이 없었다.
  */
  it('정책이 없는 사용자는 등록 경로로 저장한다', async () => {
    mocks.list.mockResolvedValue({
      list: [{ ...policy, userId: 'newbie', userNm: '신규 사용자', regYn: 'N' }],
      total: 1,
      totalPage: 1,
    });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '신규 사용자 로그인 정책 수정' }));
    // 화면이 그 사실을 먼저 말한다 — 저장하고 나서 알게 하지 않는다.
    expect(screen.getByText(/아직 로그인 정책이 없습니다/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create.mock.calls[0]![0]).toBe('newbie');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('[2026-11-25 V2_155] 정책 수정은 연 정책의 버전을 함께 보내고, 동시 수정 거절(409)은 서버 안내를 그대로 보이고 목록을 다시 읽는다', async () => {
    mocks.list.mockResolvedValue({ list: [{ ...policy, version: 6 }], total: 1, totalPage: 1 });
    const conflict = '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.';
    mocks.save.mockRejectedValueOnce({ response: { status: 409, data: { success: false, message: conflict } } });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    const listReads = mocks.list.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));

    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith('tester', expect.objectContaining({ version: 6 })));
    expect(mocks.create).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(conflict, 'error'));
    // 목록을 다시 읽는다 — 창을 닫고 다시 열면 지금 버전으로 고칠 수 있다.
    await waitFor(() => expect(mocks.list.mock.calls.length).toBe(listReads + 1));
  });

  /*
    [2026-09-08] 정책 해제.

    ⚠ 정책을 **비우는 것**(lmtYn='N'·ipAddr='')과 **지우는 것**은 다르다. 비우면 행이 남아
    목록에 regYn='Y'(정책 보유)로 계속 표시되고, 지워야 regYn='N' 이 된다 — 화면에는 정책을
    완전히 해제할 방법이 없었다.
  */
  it('정책 해제는 중복 실행을 막고 진행을 드러내며 실패 사유를 그대로 알린다', async () => {
    let reject: (error: unknown) => void = () => undefined;
    mocks.remove.mockReturnValue(new Promise((_resolve, next) => { reject = next; }));
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 해제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/기존 OTP 설정 1건/)).toBeInTheDocument();
    expect(mocks.confirm.mock.calls[0]![0].message).toContain('기존 OTP 설정');
    expect(mocks.confirm.mock.calls[0]![0].message).toContain('인증앱 등록 상태는 유지됩니다');
    expect(mocks.confirm.mock.calls[0]![0].message).toContain('2단계 인증');

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('tester', 2));
    const pending = screen.getByRole('button', { name: '테스트 사용자 로그인 정책 해제' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(pending);
    expect(mocks.remove).toHaveBeenCalledTimes(1);

    const reads = mocks.list.mock.calls.length;
    reject({ response: { status: 409, data: { message: '정책을 해제하지 못했습니다.' } } });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('정책을 해제하지 못했습니다.'),
      'error',
    ));
    // 그 사이 바뀐 정책이라면 최신 목록을 다시 읽어야 다음 시도가 새 버전을 보낸다.
    await waitFor(() => expect(mocks.list.mock.calls.length).toBeGreaterThan(reads));
  });

  it('정책이 없는 사용자에게는 해제를 노출하지 않는다 — 지울 것이 없는 삭제 버튼은 거짓 어포던스다', async () => {
    mocks.list.mockResolvedValue({
      list: [{ ...policy, userId: 'newbie', userNm: '신규 사용자', regYn: 'N' }],
      total: 1,
      totalPage: 1,
    });
    renderClient();

    await screen.findByRole('button', { name: '신규 사용자 로그인 정책 수정' });
    expect(screen.queryByRole('button', { name: '신규 사용자 로그인 정책 해제' })).toBeNull();
  });

  it('목록 표는 이 화면의 이름으로 불린다 — 공용 기본값(데이터 목록)으로 남지 않는다', async () => {
    renderClient();

    await screen.findByText('테스트 사용자');
    expect(screen.getByRole('region', { name: '로그인 정책 목록' })).toBeInTheDocument();
  });

  it('편집 창의 로그인 ID 는 저장된 대소문자 그대로 보인다 — CSS 대문자 변환을 걸지 않는다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    const loginId = screen.getByText('로그인 ID: tester');
    expect(loginId).not.toHaveClass('uppercase');
  });

  it('편집 창의 이름표·안내 글은 투명도로 흐리게 그리지 않는다 — 흐린 글자는 바탕 위 대비가 AA 에 못 미친다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    const texts = [
      ...['접속 제한 IP', '접속 허용 시작 시간', '접속 허용 종료 시간'].map((name) => screen.getByText(name, { selector: 'label' })),
      screen.getByText('특정 IP에서만 접근을 허용하려면 입력해 주세요.'),
      screen.getByText('켜면 이 계정은 로그인할 수 없습니다'),
      screen.getByText('로그인 ID: tester'),
    ];
    for (const element of texts) {
      expect(element.className).not.toMatch(/(?:^|\s)opacity-\d|\/\d+(?:\s|$)/);
    }
    // 어두운 머리 띠 위 보조 글자는 그 띠의 보조 글자 토큰을 쓴다.
    expect(screen.getByText('로그인 ID: tester')).toHaveClass('text-surface-inverse-muted');
  });

  it('머리 띠 위 닫기(X)는 띠 글자색을 쓰고, 호버로 밝은 바탕이 깔리면 본문 글자색으로 바뀐다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    const dialog = screen.getByText('로그인 ID: tester').closest('[data-slot="dialog-content"]');
    expect(dialog).toHaveClass('[&>[data-slot=dialog-close]]:text-surface-inverse-foreground');
    expect(dialog).toHaveClass('[&>[data-slot=dialog-close]]:hover:text-foreground');
  });

  it('저장하는 동안 단추는 정책 저장 중임을 말하고 다시 누를 수 없다', async () => {
    let resolve: () => void = () => undefined;
    mocks.save.mockReturnValue(new Promise<void>((next) => { resolve = next; }));
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));

    const pending = await screen.findByRole('button', { name: '정책 저장 중…' });
    expect(pending).toBeDisabled();
    resolve();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('로그인 정책이 성공적으로 업데이트되었습니다.', 'success'));
  });

  it('정책이 있는 사용자는 수정 경로로 저장한다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    expect(screen.queryByText(/아직 로그인 정책이 없습니다/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('2단계 인증 스위치는 없고, 켜져 있던 계정은 사유를 알린 뒤 저장하면서 끈다 (DIP D6)', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    // 스위치가 사라졌다 — 켜는 순간 로그인할 수 없게 되는 설정을 화면이 제공하지 않는다.
    expect(screen.queryByText(/2단계 인증 \(OTP\) 필수 적용/)).toBeNull();
    expect(screen.getByTestId('login-policy-otp-notice')).toHaveTextContent('각 계정의 보안 설정(인증앱 등록·확인)에서 관리합니다.');
    expect(screen.getByText(/계정에 등록된 인증앱\(MFA\) 자격에는 영향을 주지 않습니다/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));

    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0]![1]).toMatchObject({ otpUseYn: 'N' });
  });

  it('IPv6 전체 주소(39자)는 저장을 허용하고 45자를 넘기면 검증 오류로 막는다', async () => {
    const ipv6 = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
    expect(ipv6).toHaveLength(39);
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    const ip = screen.getByRole('textbox', { name: '접속 제한 IP' });
    expect(ip).toHaveAttribute('maxLength', '45');

    fireEvent.change(ip, { target: { value: 'a'.repeat(46) } });
    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));
    expect(await screen.findByText('접속 제한 IP는 최대 45자까지 입력할 수 있습니다.')).toBeVisible();
    expect(mocks.save).not.toHaveBeenCalled();

    fireEvent.change(ip, { target: { value: ipv6 } });
    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith('tester', expect.objectContaining({ ipAddr: ipv6 })));
  });

  it('invalid 값을 write하지 않고 summary와 첫 오류 필드로 연결한다', async () => {
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    const startTime = screen.getByRole('textbox', { name: '접속 허용 시작 시간' });
    fireEvent.change(startTime, { target: { value: '24:00' } });

    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));

    expect(await screen.findByText('시작 시간은 HH:mm 형식으로 입력해 주세요.')).toBeVisible();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(startTime).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/);
    await waitFor(() => expect(startTime).toHaveFocus());
  });

  it('structured server field 오류를 inline으로 표시하고 입력값과 모달을 보존한다', async () => {
    const message = '허용되지 않은 접속 제한 IP입니다.';
    mocks.save.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'ipAddr', message }] } },
    });
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '테스트 사용자 로그인 정책 수정' }));
    const ip = screen.getByRole('textbox', { name: '접속 제한 IP' });
    fireEvent.change(ip, { target: { value: '10.20.30.40' } });

    fireEvent.click(screen.getByRole('button', { name: '정책 저장' }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(ip).toHaveValue('10.20.30.40');
    expect(ip).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(ip).toHaveFocus());
    expect(screen.getByRole('button', { name: '정책 저장' })).toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.any(String), 'error');
  });

  /*
    [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
    이 화면은 LOGIN_POL_READ 만으로 들어올 수 있어, 종전에는 조회만 맡은 담당자에게도 수정·해제가 모두 보였고
    폼을 다 채운 뒤에야 403 을 만났다.
  */
  const newbie = { ...policy, userId: 'newbie', userNm: '신규 사용자', regYn: 'N' };

  it('조회 권한만 있으면 정책 수정·해제 버튼을 보이지 않는다 — 목록은 그대로 읽힌다', async () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    mocks.list.mockResolvedValue({ list: [policy, newbie], total: 2, totalPage: 1 });
    renderClient();

    expect(await screen.findByText('테스트 사용자')).toBeInTheDocument();
    expect(screen.getByText('신규 사용자')).toBeInTheDocument();
    for (const name of ['테스트 사용자 로그인 정책 수정', '테스트 사용자 로그인 정책 해제', '신규 사용자 로그인 정책 수정']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('권한은 동작마다 따로 본다 — 저장이 등록이 되는 행은 등록 권한, 수정이 되는 행은 수정 권한으로 연다', async () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'LOGIN_POL_CREATE'];
    mocks.list.mockResolvedValue({ list: [policy, newbie], total: 2, totalPage: 1 });
    renderClient();

    // 정책이 없는 사용자는 등록 권한으로 열린다. 정책이 있는 사용자의 수정·해제는 각각의 권한이 없어 보이지 않는다.
    expect(await screen.findByRole('button', { name: '신규 사용자 로그인 정책 수정' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '테스트 사용자 로그인 정책 수정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '테스트 사용자 로그인 정책 해제' })).toBeNull();
  });

  it('정책 상태·계정 제한 필터와 허용목록 서버 정렬(userNm)을 전달하고 칩·복구 막대로 해제한다', async () => {
    renderClient();
    await screen.findByText('테스트 사용자');

    fireEvent.change(screen.getByRole('combobox', { name: '정책 상태' }), { target: { value: 'Y' } });
    fireEvent.change(screen.getByRole('combobox', { name: '계정 제한' }), { target: { value: 'N' } });
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, regYn: 'Y', lmtYn: 'N' }),
    ));

    fireEvent.click(screen.getByTestId('mock-sort-name'));
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, regYn: 'Y', lmtYn: 'N', sortBy: 'userNm', sortDir: 'desc' }),
    ));

    const details = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
    fireEvent.click(details.querySelector('summary')!);
    expect(details.open).toBe(false);
    const chipList = screen.getByTestId('work-list-active-filters');
    fireEvent.click(within(chipList).getByRole('button', { name: '정책 상태: 설정됨 해제' }));
    await waitFor(() => {
      const last = mocks.list.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(last).not.toHaveProperty('regYn');
      expect(last).toMatchObject({ page: 1, lmtYn: 'N', sortBy: 'userNm', sortDir: 'desc' });
    });

    fireEvent.click(details.querySelector('summary')!);
    mocks.list.mockResolvedValue({ list: [], total: 0, totalPage: 0 });
    fireEvent.change(screen.getByRole('textbox', { name: '사용자 ID 또는 성명 검색' }), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    const bar = await screen.findByTestId('empty-recovery-bar');
    expect(within(bar).getByRole('button', { name: '검색어만 해제' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: '필터 조건만 해제' })).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => {
      const last = mocks.list.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(last).toMatchObject({ page: 1, searchKeyword: '', sortBy: 'userNm', sortDir: 'desc' });
      expect(last).not.toHaveProperty('regYn');
      expect(last).not.toHaveProperty('lmtYn');
    });
  });

  it('검색어 없이 필터만 걸어 0건이면 기간이 아니라 조건에 맞는 사용자가 없다고 알린다', async () => {
    renderClient();
    await screen.findByText('테스트 사용자');

    mocks.list.mockResolvedValue({ list: [], total: 0, totalPage: 0 });
    fireEvent.change(screen.getByRole('combobox', { name: '계정 제한' }), { target: { value: 'Y' } });

    const msg = await screen.findByTestId('mock-empty-message');
    expect(msg).toHaveTextContent('조건에 맞는 사용자가 없습니다.');
    expect(msg).not.toHaveTextContent('기간');
  });
});
