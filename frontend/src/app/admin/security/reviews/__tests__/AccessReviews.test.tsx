import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getReviews: vi.fn(), getLastCompletions: vi.fn(), getScope: vi.fn(), get: vi.fn(), getTargets: vi.fn(), startAuthorization: vi.fn(), startPrivacy: vi.fn(),
  decide: vi.fn(), recordAction: vi.fn(), complete: vi.fn(), cancel: vi.fn(), exportEvidence: vi.fn(), toast: vi.fn(), push: vi.fn(), saveBlob: vi.fn(),
  permissions: [] as string[],
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push, back: vi.fn(), replace: vi.fn() }), usePathname: () => '/admin/security/reviews', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/navigation/use-return-to-list', () => ({ useReturnToList: () => vi.fn() }));
vi.mock('@/app/components/patterns/page-breadcrumb-slot', () => ({ PageBreadcrumbSlot: () => null }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'checker', esntlId: 'U1', authorizationVersion: '1', permissions: mocks.permissions } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/save-blob', () => ({ saveBlob: mocks.saveBlob }));
vi.mock('@/services/foundation/system/AccessReviewAdminService', async (load) => ({
  ...(await load<typeof import('@/services/foundation/system/AccessReviewAdminService')>()),
  accessReviewService: {
    getReviews: mocks.getReviews, getLastCompletions: mocks.getLastCompletions, getScope: mocks.getScope, get: mocks.get, getTargets: mocks.getTargets,
    startAuthorization: mocks.startAuthorization, startPrivacy: mocks.startPrivacy, decide: mocks.decide, recordAction: mocks.recordAction,
    complete: mocks.complete, cancel: mocks.cancel, exportEvidence: mocks.exportEvidence,
  },
}));

import AccessReviewsClient from '../AccessReviewsClient';
import AccessReviewClient from '../[id]/AccessReviewClient';
import { ReviewTextDialog } from '../[id]/ReviewTextDialog';
import { lastMonth, privacyReviewFormSchema, shiftYmd } from '../StartPrivacyReviewDialog';

const COUNTS = { undecided: 2, keep: 0, revoke: 0, gone: 0, clear: 0, check: 0, withoutAction: 0, self: 0 };
const review = (summary: object = {}, detail: object = {}) => ({
  summary: { id: 7, name: '12월 권한 점검', type: 'AUTHRT', status: 'DOING', scope: '관리자(ROLE_ADMIN) · 모든 부서', targets: 2, startedAt: '2026-12-28T10:00:00',
    completedAt: null, cancelledAt: null, manager: '박점검(checker)', counts: COUNTS, ...summary },
  opinion: null, cancelReason: null, hash: null, version: 3, ...detail,
});
const target = (id: number, over: object = {}) => ({
  id, loginId: `user${id}`, userName: `사용자${id}`, departmentName: '운영팀', userStatus: 'P', lastLoginAt: null, groupCode: 'ROLE_ADMIN', groupName: '관리자', endYmd: null,
  views: null, downloads: null, unclassified: null, outOfHours: null, decision: null, reason: null, decidedAt: null, decidedBy: null, self: false, changed: false, action: null, ...over,
});
const privacyTarget = (id: number, over: object = {}) => target(id, { groupCode: null, groupName: null, views: 10, downloads: 2, unclassified: 0, outOfHours: 4, ...over });
const page = (...list: object[]) => ({ list, total: list.length });
const show = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const open = async (node = <AccessReviewClient id={7} />) => { const view = show(node); await screen.findByRole('heading', { level: 1, name: /점검$/ }); return view; };
const row = (name: string) => screen.findByRole('row', { name: new RegExp(name) });
const select = async (name: string) => fireEvent.click(within(await row(name)).getByRole('checkbox'));
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } });

describe('정기 점검', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
    sessionStorage.clear();
    mocks.permissions = ['ACS_CHCK_READ', 'ACS_CHCK_UPDATE', 'AUTHRT_READ', 'AUTHRT_ASSIGN', 'PRIVACY_READ', 'PRIVACY_EXPORT'];
    mocks.getReviews.mockResolvedValue(page(review().summary));
    mocks.getLastCompletions.mockResolvedValue([{ type: 'AUTHRT', completedAt: null }]);
    mocks.get.mockResolvedValue(review());
    mocks.getTargets.mockResolvedValue(page(target(1), target(2)));
    mocks.decide.mockResolvedValue(review({ counts: { ...COUNTS, undecided: 1, keep: 1 } }, { version: 4 }));
  });

  it('볼 수 있는 종류만 시작할 수 있고, 민감한 그룹을 먼저 골라 둔다', async () => {
    mocks.getScope.mockResolvedValue({ groups: [{ code: 'ROLE_ADMIN', name: '관리자', members: 2, sensitive: true }, { code: 'ROLE_USER', name: '일반', members: 90, sensitive: true }],
      departments: [{ id: 'D1', name: '운영팀' }] });
    mocks.startAuthorization.mockResolvedValue(review());
    show(<AccessReviewsClient />);
    expect(await screen.findByText('마지막 권한 점검 완료')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '개인정보 조회 점검 시작' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '권한 점검 시작' }));
    expect(await screen.findByRole('checkbox', { name: /관리자/ })).toBeChecked();
    const dialog = screen.getByRole('dialog', { name: '권한 점검 시작' });
    expect(within(dialog).getByRole('checkbox', { name: /일반/ })).not.toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: '점검 시작' }));
    await waitFor(() => expect(mocks.startAuthorization).toHaveBeenCalledWith({ name: expect.stringMatching(/^\d{4}년 \d+월 권한 점검$/), groupCodes: ['ROLE_ADMIN'] }));
    expect(mocks.push).toHaveBeenCalledWith('/admin/security/reviews/7');
  });

  it('유지는 바로 저장하고, 회수는 실제로 거둔다는 말과 함께 사유를 받는다', async () => {
    await open();
    expect(mocks.getTargets).toHaveBeenCalledWith(7, { pending: true, page: 1, size: 50 });
    expect(screen.getByRole('button', { name: '점검 완료' })).toBeDisabled();
    await select('사용자1');
    fireEvent.click(screen.getByRole('button', { name: /^유지/ }));
    await waitFor(() => expect(mocks.decide).toHaveBeenCalledWith(7, { version: 3, targetIds: [1], decision: 'KEEP' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: /^유지/ })).not.toBeInTheDocument());
    await select('사용자2');
    fireEvent.click(screen.getByRole('button', { name: /^회수/ }));
    const dialog = await screen.findByRole('dialog', { name: '권한 회수' });
    expect(dialog).toHaveTextContent('실제 권한을 바로 거두고');
    fireEvent.click(within(dialog).getByRole('button', { name: '지금 회수' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('2자 이상');
    fill('회수하는 사유', '인사 이동');
    fireEvent.click(within(dialog).getByRole('button', { name: '지금 회수' }));
    await waitFor(() => expect(mocks.decide).toHaveBeenLastCalledWith(7, { version: 4, targetIds: [2], decision: 'REVOKE', reason: '인사 이동' }));
  });

  it('회수한 줄은 다시 판정하지 않고, 판정을 바꾸려면 사유를 받는다', async () => {
    mocks.getTargets.mockResolvedValue(page(target(1, { decision: 'REVOKE', decidedBy: 'checker' }), target(2, { decision: 'KEEP', decidedBy: 'checker', self: true, changed: true })));
    await open();
    expect(await row('사용자2')).toHaveTextContent('본인 판정');
    expect(await row('사용자2')).toHaveTextContent('시작 뒤 바뀜');
    await select('사용자1');
    fireEvent.click(screen.getByRole('button', { name: /^유지/ }));
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('판정을 바꿀 수 없습니다'), 'info');
    await select('사용자2');
    fireEvent.click(screen.getByRole('button', { name: /^유지/ }));
    fill('판정 사유', '다시 확인함');
    fireEvent.click(screen.getByRole('button', { name: '판정 저장' }));
    await waitFor(() => expect(mocks.decide).toHaveBeenCalledWith(7, { version: 3, targetIds: [2], decision: 'KEEP', reason: '다시 확인함' }));
  });

  it('배정 권한이 없으면 회수를 보이지 않고 누구에게 부탁할지 알린다', async () => {
    mocks.permissions = ['ACS_CHCK_READ', 'ACS_CHCK_UPDATE'];
    await open();
    await select('사용자1');
    expect(screen.queryByRole('button', { name: /^회수/ })).not.toBeInTheDocument();
    expect(screen.getByText(/권한 그룹 배정 권한이 있어야 합니다/)).toBeInTheDocument();
  });

  it('확인 필요에는 조치를 적고, 남은 줄이 없으면 의견을 적어 완료한다', async () => {
    const privacy = { type: 'PRIVACY', name: '11월 조회 점검', scope: '2026-11-01 ~ 2026-11-30' };
    mocks.get.mockResolvedValue(review({ ...privacy, counts: { ...COUNTS, undecided: 0, check: 1, withoutAction: 1 } }));
    mocks.getTargets.mockResolvedValue(page(privacyTarget(1, { decision: 'CHECK', reason: '늦은 조회', decidedBy: 'checker' })));
    mocks.recordAction.mockResolvedValue(review({ ...privacy, counts: { ...COUNTS, undecided: 0, check: 1 } }, { version: 4 }));
    mocks.complete.mockResolvedValue(review({ ...privacy, status: 'DONE', counts: { ...COUNTS, undecided: 0, check: 1 } }, { version: 5, opinion: '정상', hash: 'abc' }));
    await open();
    expect(await screen.findByText(/공휴일은 가리지 못합니다/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /조치 적기/ }));
    fill('조치 내용', '야간 장애 대응');
    fireEvent.click(screen.getByRole('button', { name: '조치 저장' }));
    await waitFor(() => expect(mocks.recordAction).toHaveBeenCalledWith(7, 1, { version: 3, action: '야간 장애 대응' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '점검 완료' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '점검 완료' }));
    const dialog = await screen.findByRole('dialog', { name: '점검 완료' });
    fill('종합 의견', '정상');
    fireEvent.click(within(dialog).getByRole('button', { name: '점검 완료' }));
    await waitFor(() => expect(mocks.complete).toHaveBeenCalledWith(7, { version: 4, opinion: '정상' }));
    expect(await screen.findByRole('button', { name: '증적 받기' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '점검 취소' })).not.toBeInTheDocument();
  });

  it('저장이 거절되면 쓴 글을 남기고 화면을 다시 읽는다', async () => {
    mocks.cancel.mockRejectedValue(new Error('conflict'));
    await open();
    fireEvent.click(screen.getByRole('button', { name: '점검 취소' }));
    const dialog = await screen.findByRole('dialog', { name: '점검 취소' });
    fill('취소 사유', '범위를 잘못 고름');
    fireEvent.click(within(dialog).getByRole('button', { name: '점검 취소' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(within(dialog).getByLabelText(/취소 사유/)).toHaveValue('범위를 잘못 고름');
    await waitFor(() => expect(mocks.get.mock.calls.length).toBeGreaterThan(1));
  });

  it.each([
    ['새 판을 읽었을 때', () => mocks.get.mockResolvedValue(review({}, { version: 5 }))],
    ['다시 읽지 못했을 때', () => mocks.get.mockRejectedValue(new Error('offline'))],
  ])('창을 연 뒤 다른 사람이 점검을 바꾸면 글은 남기고 옛 선택으로 저장하지 않는다 — %s', async (_, reread) => {
    mocks.decide.mockRejectedValue(Object.assign(new Error('conflict'), { response: { status: 409, data: { message: '다른 사람이 먼저 저장했습니다.' } } }));
    await open();
    await select('사용자1');
    fireEvent.click(screen.getByRole('button', { name: /^회수/ }));
    const dialog = await screen.findByRole('dialog', { name: '권한 회수' });
    expect(within(dialog).getByText('사용자1(user1) · 관리자(ROLE_ADMIN)')).toBeInTheDocument();
    fill('회수하는 사유', '인사 이동');
    reread();
    fireEvent.click(within(dialog).getByRole('button', { name: '지금 회수' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('창을 연 뒤에 점검이나 배정이 바뀌어');
    expect(mocks.decide).toHaveBeenCalledWith(7, expect.objectContaining({ version: 3, targetIds: [1] }));
    expect(within(dialog).getByLabelText(/회수하는 사유/)).toHaveValue('인사 이동');
    expect(within(dialog).getByRole('button', { name: '지금 회수' })).toBeDisabled();
    fireEvent.submit(document.getElementById('access-review-text-form')!);
    await waitFor(() => expect(mocks.getTargets.mock.calls.length).toBeGreaterThan(1));
    expect(mocks.decide).toHaveBeenCalledTimes(1);
  });

  it('회수할 줄이 많아도 모두 확인할 수 있다', async () => {
    const targets = Array.from({ length: 12 }, (_, index) => target(index + 1));
    show(<ReviewTextDialog review={review() as never} task={{ kind: 'decide', decision: 'REVOKE', targets: targets as never }} stale={false}
      onClose={() => {}} onSaved={() => {}} onFailed={() => {}} />);
    fireEvent.click(await screen.findByText('그 밖에 2줄 보기'));
    expect(screen.getByText('사용자12(user12) · 관리자(ROLE_ADMIN)')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(12);
  });

  it('서버가 준 칸 오류를 창의 칸에 보인다', async () => {
    mocks.cancel.mockRejectedValue(Object.assign(new Error('bad'), { response: { status: 400, data: { errors: [{ field: 'reason', message: '취소 사유를 확인해 주세요.' }] } } }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: '점검 취소' }));
    const dialog = await screen.findByRole('dialog', { name: '점검 취소' });
    fill('취소 사유', '범위를 잘못 고름');
    fireEvent.click(within(dialog).getByRole('button', { name: '점검 취소' }));
    await waitFor(() => expect(within(dialog).getByLabelText(/취소 사유/)).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).getAllByText('취소 사유를 확인해 주세요.').length).toBeGreaterThan(0);
  });

  it('ReviewTextDialog 는 짧은 글을 보내지 않고, 저장하는 동안 다시 보내지 않는다', async () => {
    let settle: (value: unknown) => void = () => {};
    mocks.cancel.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: '점검 취소' }));
    const dialog = await screen.findByRole('dialog', { name: '점검 취소' });
    const submit = within(dialog).getByRole('button', { name: '점검 취소' });
    fill('취소 사유', '잘');
    fireEvent.click(submit);
    await waitFor(() => expect(within(dialog).getByLabelText(/취소 사유/)).toHaveAttribute('aria-invalid', 'true'));
    expect(mocks.cancel).not.toHaveBeenCalled();
    fill('취소 사유', '잘못 시작함');
    fireEvent.click(submit);
    const saving = await within(dialog).findByRole('button', { name: '저장 중…' });
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute('aria-busy', 'true');
    fireEvent.submit(document.getElementById('access-review-text-form')!);
    settle(review({ status: 'RTRCN' }, { version: 4, cancelReason: '잘못 시작함' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
  });

  it('완료한 점검은 사유를 적고 증적을 받는다', async () => {
    mocks.get.mockResolvedValue(review({ status: 'DONE', completedAt: '2026-12-28T11:00:00', counts: { ...COUNTS, undecided: 0, keep: 2 } }, { hash: 'abc', opinion: '이상 없음' }));
    mocks.exportEvidence.mockResolvedValue(new Blob(['x']));
    await open();
    expect(mocks.getTargets).toHaveBeenCalledWith(7, { pending: false, page: 1, size: 50 });
    expect(within(await row('사용자1')).queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '증적 받기' }));
    fill('내보내기 사유', '감사 제출');
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    await waitFor(() => expect(mocks.exportEvidence).toHaveBeenCalledWith(7, '감사 제출'));
    await waitFor(() => expect(mocks.saveBlob).toHaveBeenCalledWith(expect.any(Blob), 'access-review-7.xlsx'));
  });

  it('상세 조회가 403 이면 권한 없음 안내를 보이고 다시 불러오기 단추를 숨긴다', async () => {
    mocks.get.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
    show(<AccessReviewClient id={7} />);

    expect(await screen.findByRole('heading', { level: 1, name: '점검을 볼 권한이 없습니다.' })).toBeInTheDocument();
    expect(screen.getByText('접근 권한이 없거나 변경되었습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '목록으로' })).toBeInTheDocument();
  });

  it('기간은 서버와 같은 규칙으로 센다', () => {
    expect(shiftYmd('20261130', { months: 3 })).toBe('20270228');
    expect(shiftYmd('20260301', { days: -1 })).toBe('20260228');
    expect(lastMonth('20270115')).toEqual({ from: '20261201', to: '20261231' });
    const problem = (fromYmd: string, toYmd: string) => privacyReviewFormSchema.safeParse({ name: '점검', fromYmd, toYmd }).error?.issues[0]?.message;
    expect(problem('2026-01-01', '2026-03-31')).toBeUndefined();
    expect(problem('2026-01-01', '2026-04-01')).toContain('3개월');
    expect(problem('2026-02-01', '2026-01-31')).toContain('첫날');
    expect(problem('2026-01-01', '9999-01-01')).toContain('끝나지 않은 날');
  });
});
