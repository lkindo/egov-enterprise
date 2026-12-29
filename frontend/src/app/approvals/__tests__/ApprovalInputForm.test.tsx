import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createDraft: vi.fn(), resubmit: vi.fn(), getDetail: vi.fn(), getTaskTypes: vi.fn(), getForms: vi.fn(), getLineSuggestions: vi.fn(), checkApprovers: vi.fn(),
  listTemporaryDrafts: vi.fn(), getTemporaryDraft: vi.fn(), createTemporaryDraft: vi.fn(), updateTemporaryDraft: vi.fn(), deleteTemporaryDraft: vi.fn(),
  listSavedLines: vi.fn(), getSavedLine: vi.fn(), createSavedLine: vi.fn(), updateSavedLine: vi.fn(), deleteSavedLine: vi.fn(), toast: vi.fn(), confirm: vi.fn() }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast, success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { esntlId: 'DRAFTER', authorizationVersion: 'test-v1', permissions: ['APPROVAL_READ', 'APPROVAL_CREATE'] } }) }));
vi.mock('@/services/business/user/approval/ApprovalUserService', () => ({ approvalUserService: mocks }));
vi.mock('@/services/business/user/UserSearchService', () => ({ userSearchService: { searchAssignableUsers: vi.fn() } }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: vi.fn(), uploadFiles: vi.fn(), downloadFile: vi.fn() } }));
vi.mock('@/extensions/generated-delivery-channels', () => ({ deliveryChannels: [] }));
vi.mock('@/app/components/ui/standard-modal', () => ({
  StandardModal: ({ isOpen, title, children }: { isOpen: boolean; title: string; children: React.ReactNode }) => (isOpen ? <div role="dialog" aria-label={title}>{children}</div> : null),
}));
// 선택 상자를 label 이 가리키는 기본 select 로 바꾼다. 한 화면에 여러 개라 이름으로 구분해야 한다.
vi.mock('@/components/ui/select', async () => {
  const { Children, createContext, isValidElement, useContext } = await import('react');
  type Props = { value?: string; disabled?: boolean; onValueChange?: (value: string) => void; children?: React.ReactNode };
  const Current = createContext<Props>({});
  const SelectItem = ({ value, children }: Props) => <option value={value}>{children}</option>;
  const optionsIn = (node: React.ReactNode): React.ReactNode[] => Children.toArray(node).flatMap((child) => (
    isValidElement<Props>(child) ? (child.type === SelectItem ? [child] : optionsIn(child.props.children)) : []));
  return {
    Select: (props: Props) => <Current.Provider value={props}>{props.children}</Current.Provider>,
    SelectTrigger: ({ id, 'aria-invalid': invalid }: { id?: string; 'aria-invalid'?: boolean }) => {
      const { value, disabled, onValueChange, children } = useContext(Current);
      return <select id={id} aria-invalid={invalid} disabled={disabled} value={value} onChange={(event) => onValueChange?.(event.target.value)}><option value="">고르지 않음</option>{optionsIn(children)}</select>;
    },
    SelectValue: () => null, SelectContent: () => null, SelectItem,
  };
});
import { ApprovalDraftDialog } from '../ApprovalDraftDialog';
import { approvalQueryOptions } from '@/queries/approval-query-options';
import { fromFormItems, previewTable, toFormValueRequests } from '../approval-form-values';

const LEAVE = { code: 'LEAVE', name: '휴가 신청', description: '사유는 본문에 적어 주세요.', fields: [
  { key: 'leaveType', label: '휴가 종류', type: 'SELECT', required: true, options: [{ value: 'ANNUAL', label: '연차' }, { value: 'HALF_AM', label: '오전 반차' }] },
  { key: 'startYmd', label: '시작일', type: 'DATE', required: true, options: [] },
  { key: 'endYmd', label: '종료일', type: 'DATE', required: true, notBefore: 'startYmd', options: [] },
  { key: 'days', label: '사용 일수', type: 'NUMBER', required: true, min: 0.5, max: 366, step: 0.5, unit: '일', options: [] },
] };
const PURCHASE = { code: 'PURCHASE', name: '구매 신청', description: '견적서는 첨부로 올려 주세요.', fields: [
  { key: 'items', label: '품목', type: 'TABLE', required: true, maxRows: 3, options: [], columns: [
    { key: 'item', label: '품목', type: 'TEXT', required: true, maxLength: 50, factors: [] },
    { key: 'qty', label: '수량', type: 'NUMBER', required: true, min: 1, max: 99999, factors: [] },
    { key: 'price', label: '단가', type: 'NUMBER', required: true, min: 0, max: 99999999, unit: '원', factors: [] },
    { key: 'amount', label: '금액', type: 'PRODUCT', required: false, unit: '원', factors: ['qty', 'price'] },
  ] },
] };
const STAGES = [{ order: 1, kind: 'APPROVAL', status: 'APPROVED', approvers: [{ userId: 'BOSS', userNm: '김결재', status: 'APPROVED' }] }];
const LEAVE_ITEMS = [
  { key: 'leaveType', label: '휴가 종류', value: 'ANNUAL', text: '연차' }, { key: 'startYmd', label: '시작일', value: '20261228', text: '2026-12-28' },
  { key: 'endYmd', label: '종료일', value: '20261230', text: '2026-12-30' }, { key: 'days', label: '사용 일수', value: '3', text: '3일' },
];
const document = (form?: unknown) => ({ ifmlAtrzSn: 88, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '연말 휴가', docCn: '가족 행사', version: 7, aprvYn: 'R', atrzCycl: 1, stages: STAGES, form });

function open(props: Partial<React.ComponentProps<typeof ApprovalDraftDialog>> = {},
  queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } })) {
  return render(<QueryClientProvider client={queryClient}><ApprovalDraftDialog isOpen onClose={vi.fn()} onCreated={vi.fn()} {...props} /></QueryClientProvider>);
}
const next = () => fireEvent.click(screen.getByRole('button', { name: '다음' }));
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const chooseForm = async (value: string) => {
  await screen.findByRole('option', { name: '휴가 신청' });
  fill('입력 양식', value);
};

describe('결재 입력 양식', () => {
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => {
    // 최종 확인에는 오늘이 기안일로 함께 나온다. 오늘이 양식의 날짜와 같으면 같은 글이 두 번 나와 어느 쪽인지 가릴 수 없다.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T12:00:00+09:00') });
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.getTaskTypes.mockResolvedValue([{ dtlCd: '01', dtlCdNm: '일반', useYn: 'Y' }]);
    mocks.getForms.mockResolvedValue([LEAVE, PURCHASE]);
    mocks.listTemporaryDrafts.mockResolvedValue([]); mocks.listSavedLines.mockResolvedValue([]);
    mocks.getLineSuggestions.mockResolvedValue({ lines: [], otherLines: [], recentApprovers: [] });
    mocks.checkApprovers.mockResolvedValue([]);
    mocks.createDraft.mockResolvedValue(90); mocks.resubmit.mockResolvedValue(88);
    mocks.createTemporaryDraft.mockResolvedValue({ temporaryDraftSn: 3, version: 0 });
  });

  it('정의대로 항목을 그리고, 빠뜨리거나 어긋난 값을 그 항목에서 알리며, 올릴 값을 상신 전에 모두 보인다', async () => {
    open({ template: document() as never });
    await chooseForm('LEAVE');
    next();
    const summary = await screen.findByRole('alert');
    for (const message of ['휴가 종류 항목을 선택해 주세요.', '시작일 항목을 선택해 주세요.', '사용 일수 항목을 입력해 주세요.']) expect(summary).toHaveTextContent(message);

    fill('휴가 종류 (필수)', 'ANNUAL'); fill('시작일 (필수)', '2026-12-28'); fill('종료일 (필수)', '2026-12-27'); fill('사용 일수 (일) (필수)', '1.3');
    next();
    expect(await screen.findByRole('alert')).toHaveTextContent('종료일 항목은 시작일과 같거나 그 뒤여야 합니다.');
    expect(screen.getByRole('alert')).toHaveTextContent('사용 일수 항목은 0.5일 단위로 입력해 주세요.');

    fill('종료일 (필수)', '2026-12-30'); fill('사용 일수 (일) (필수)', '3');
    next();
    await screen.findByRole('heading', { name: '결재선 지정' });
    next();
    const review = (await screen.findByRole('heading', { name: '상신 전 최종 확인' })).closest('form')!;
    for (const text of ['연차', '2026-12-28', '2026-12-30', '3일']) expect(within(review).getByText(text)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));

    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(1));
    expect(mocks.createDraft.mock.calls[0]![0]).toMatchObject({ formSeCd: 'LEAVE', formValues: [
      { key: 'leaveType', value: 'ANNUAL' }, { key: 'startYmd', value: '20261228' }, { key: 'endYmd', value: '20261230' }, { key: 'days', value: '3' }] });
  });

  it('표는 줄을 늘리며 적고, 빈 줄을 건너뛴 화면의 줄 번호로 오류를 알리며, 금액과 합계를 미리 보인다', async () => {
    open({ template: document() as never });
    await chooseForm('PURCHASE');
    next();
    expect(await screen.findByRole('alert')).toHaveTextContent('품목 항목을 한 줄 이상 입력해 주세요.');
    expect(screen.getByLabelText('1번째 줄 품목 (필수)')).toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(screen.getByRole('button', { name: '줄 추가 (1/3)' }));
    fill('2번째 줄 품목 (필수)', '모니터'); fill('2번째 줄 수량 (필수)', '0'); fill('2번째 줄 단가 (원) (필수)', '350,000');
    next();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('2번째 줄의 수량 항목은 1 이상 99,999 이하의 정수로 입력해 주세요.');
    expect(alert).not.toHaveTextContent('1번째 줄');
    expect(screen.getByLabelText('2번째 줄 수량 (필수)')).toHaveAttribute('aria-invalid', 'true');

    // 한 칸을 고치면 그 칸의 오류만 지운다.
    fill('2번째 줄 단가 (원) (필수)', 'x'); next();
    await waitFor(() => expect(screen.getByLabelText('2번째 줄 단가 (원) (필수)')).toHaveAttribute('aria-invalid', 'true'));
    fill('2번째 줄 수량 (필수)', '2');
    expect(screen.getByLabelText('2번째 줄 수량 (필수)')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('2번째 줄 단가 (원) (필수)')).toHaveAttribute('aria-invalid', 'true');
    fill('2번째 줄 단가 (원) (필수)', '350,000');
    expect(screen.getByText('합계 700,000원')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '줄 추가 (2/3)' }));
    fill('3번째 줄 품목 (필수)', '케이블'); fill('3번째 줄 수량 (필수)', '3'); fill('3번째 줄 단가 (원) (필수)', '1000');
    expect(screen.getByRole('button', { name: '줄 추가 (3/3)' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '1번째 줄 삭제' }));
    expect(screen.getByLabelText('1번째 줄 품목 (필수)')).toHaveValue('모니터');
    expect(screen.getByText('합계 703,000원')).toBeInTheDocument();

    next(); await screen.findByRole('heading', { name: '결재선 지정' });
    next();
    const review = (await screen.findByRole('heading', { name: '상신 전 최종 확인' })).closest('form')!;
    const table = within(review).getByRole('table', { name: '품목' });
    expect(within(table).getByText('350,000원')).toBeInTheDocument();
    expect(within(table).getByText('703,000원')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(1));
    const [sent] = mocks.createDraft.mock.calls[0]![0].formValues;
    expect(sent.key).toBe('items');
    expect(JSON.parse(sent.value)).toEqual([{ item: '모니터', qty: '2', price: '350000' }, { item: '케이블', qty: '3', price: '1000' }]);
  });

  it('저장한 표는 계산한 금액을 빼고 입력칸으로 돌아오며, 셀 수 없는 줄이 있으면 합계를 말하지 않는다', () => {
    const field = PURCHASE.fields[0]! as never;
    const table = { columns: [{ key: 'item', label: '품목' }, { key: 'qty', label: '수량', number: true }, { key: 'price', label: '단가', number: true, unit: '원' },
      { key: 'amount', label: '금액', number: true, unit: '원', calculated: true }], rows: [['의자', '2', '100', '200'], ['', '둘', '', '']], total: undefined };
    const restored = fromFormItems([{ key: 'items', table }]);
    expect(JSON.parse(restored.items!)).toEqual([{ item: '의자', qty: '2', price: '100' }, { item: '', qty: '둘', price: '' }]);
    expect(previewTable(field, restored.items)).toMatchObject({ rows: [['의자', '2', '100', '200'], ['', '둘', '', '']], total: undefined });
    expect(toFormValueRequests(PURCHASE as never, { items: '[{},{"qty":" "}]' })).toEqual([]);
    expect(toFormValueRequests(PURCHASE as never, { items: '[{},{},{}]' }, { keepBlankRows: true }), '임시저장은 늘려 둔 빈 줄을 남긴다')
      .toEqual([{ key: 'items', value: expect.any(String) }]);
  });

  it('줄을 늘려도 있던 칸 오류는 남고, 줄을 모두 비우면 그 줄의 오류가 사라진다', async () => {
    open({ template: document() as never });
    await chooseForm('PURCHASE');
    fill('1번째 줄 품목 (필수)', '의자');
    fireEvent.click(screen.getByRole('button', { name: '줄 추가 (1/3)' }));
    fill('2번째 줄 품목 (필수)', '책상');
    next();
    await waitFor(() => expect(screen.getByLabelText('2번째 줄 수량 (필수)')).toHaveAttribute('aria-invalid', 'true'));
    fireEvent.click(screen.getByRole('button', { name: '줄 추가 (2/3)' }));
    for (const row of [1, 2]) expect(screen.getByLabelText(`${row}번째 줄 수량 (필수)`)).toHaveAttribute('aria-invalid', 'true');
    fill('2번째 줄 품목 (필수)', ' ');
    expect(screen.getByLabelText('2번째 줄 수량 (필수)')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('1번째 줄 수량 (필수)')).toHaveAttribute('aria-invalid', 'true');
  });

  it('임시저장은 늘려 둔 빈 줄까지 보낸다', async () => {
    open({ template: document() as never });
    await chooseForm('PURCHASE');
    fireEvent.click(screen.getByRole('button', { name: '줄 추가 (1/3)' }));
    fireEvent.click(screen.getByRole('button', { name: '줄 추가 (2/3)' }));
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    await waitFor(() => expect(mocks.createTemporaryDraft).toHaveBeenCalledTimes(1));
    const [sent] = mocks.createTemporaryDraft.mock.calls[0]![0].formValues;
    expect(JSON.parse(sent.value)).toHaveLength(3);
  });

  it('재상신은 앞 문서의 값을 채우고, 글로 바꾸면 양식을 뺀다고 말한다', async () => {
    const first = open({ resubmission: document({ code: 'LEAVE', name: '휴가 신청', items: LEAVE_ITEMS }) as never });
    await waitFor(() => expect(screen.getByLabelText('시작일 (필수)')).toHaveValue('2026-12-28'));
    expect(screen.getByLabelText('휴가 종류 (필수)')).toHaveValue('ANNUAL');
    first.unmount();

    open({ resubmission: document({ code: 'LEAVE', name: '휴가 신청', items: LEAVE_ITEMS }) as never });
    await chooseForm('FREE_TEXT');
    next(); await screen.findByRole('heading', { name: '결재선 지정' });
    next(); fireEvent.click(await screen.findByRole('button', { name: '새 차수로 재상신' }));
    await waitFor(() => expect(mocks.resubmit).toHaveBeenCalledWith(88, expect.objectContaining({ formSeCd: '', formValues: [] })));
  });

  it('앞 문서의 양식을 지금 쓸 수 없으면 적혀 있던 값을 보이고, 다시 고르기 전에는 올리거나 임시저장하지 않는다', async () => {
    open({ template: document({ code: 'OLD', name: '옛 출장 신청', items: [{ key: 'place', label: '출장지', value: '부산', text: '부산' }] }) as never });
    expect(await screen.findByText(/앞 문서의 입력 양식\(옛 출장 신청\)을 지금은 쓸 수 없습니다/)).toBeInTheDocument();
    expect(screen.getByText('부산')).toBeInTheDocument();
    expect(screen.getByLabelText('입력 양식')).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    expect((await screen.findAllByText('입력 양식을 확인할 수 없습니다. 양식을 다시 골라 주세요.')).length).toBeGreaterThan(0);
    next();
    expect(screen.queryByRole('heading', { name: '결재선 지정' })).not.toBeInTheDocument();
    expect(mocks.createTemporaryDraft).not.toHaveBeenCalled();

    await chooseForm('FREE_TEXT');
    expect(screen.queryByText('부산')).not.toBeInTheDocument();
    next();
    expect(await screen.findByRole('heading', { name: '결재선 지정' })).toBeInTheDocument();
  });

  it('결재선을 고르는 사이 양식이 사용 중지되면 글로 쓴 문서로 올리지 않고 양식을 다시 고르게 한다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
    open({ template: document({ code: 'LEAVE', name: '휴가 신청', items: LEAVE_ITEMS }) as never }, queryClient);
    await waitFor(() => expect(screen.getByLabelText('휴가 종류 (필수)')).toHaveValue('ANNUAL'));
    next(); await screen.findByRole('heading', { name: '결재선 지정' });
    next(); await screen.findByRole('button', { name: '결재 상신' });
    mocks.getForms.mockResolvedValue([]);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: approvalQueryOptions.forms().queryKey }); });
    await waitFor(() => expect(screen.queryByText('2026-12-28')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));

    expect(await screen.findByRole('heading', { name: '내용 작성' })).toBeInTheDocument();
    expect(screen.getAllByText('입력 양식을 확인할 수 없습니다. 양식을 다시 골라 주세요.').length).toBeGreaterThan(0);
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it('바꿔 고른 양식이 사용 중지되면 앞 문서의 다른 양식을 탓하지 않는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
    mocks.getForms.mockResolvedValue([LEAVE, { code: 'EXPENSE', name: '지출 신청', fields: [{ key: 'payee', label: '지급처', type: 'TEXT', required: true, options: [] }] }]);
    open({ template: document({ code: 'LEAVE', name: '휴가 신청', items: LEAVE_ITEMS }) as never }, queryClient);
    await waitFor(() => expect(screen.getByLabelText('휴가 종류 (필수)')).toHaveValue('ANNUAL'));
    await chooseForm('EXPENSE');
    expect(await screen.findByLabelText('지급처 (필수)')).toBeInTheDocument();
    mocks.getForms.mockResolvedValue([LEAVE]);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: approvalQueryOptions.forms().queryKey }); });
    await waitFor(() => expect(screen.queryByLabelText('지급처 (필수)')).not.toBeInTheDocument());
    expect(screen.getByLabelText('입력 양식')).toHaveValue('');
    expect(screen.queryByText(/앞 문서의 입력 양식/)).not.toBeInTheDocument();
    expect(screen.queryByText('2026-12-28')).not.toBeInTheDocument();
  });

  it('양식을 바꿨다가 돌아오면 적던 값을 되살린다', async () => {
    open({ template: document() as never });
    await chooseForm('LEAVE');
    fill('휴가 종류 (필수)', 'ANNUAL'); fill('시작일 (필수)', '2026-12-28');
    await chooseForm('FREE_TEXT');
    expect(screen.queryByLabelText('시작일 (필수)')).not.toBeInTheDocument();
    await chooseForm('LEAVE');
    expect(screen.getByLabelText('휴가 종류 (필수)')).toHaveValue('ANNUAL');
    expect(screen.getByLabelText('시작일 (필수)')).toHaveValue('2026-12-28');
  });

  it('잘못 찍은 쉼표를 지워 다른 수로 만들지 않고, 덜 적은 날짜는 빈칸으로 다룬다', async () => {
    const items = LEAVE_ITEMS.map(item => (item.key === 'startYmd' ? { ...item, value: '2027' } : item));
    open({ template: document({ code: 'LEAVE', name: '휴가 신청', items }) as never });
    await waitFor(() => expect(screen.getByLabelText('휴가 종류 (필수)')).toHaveValue('ANNUAL'));
    fill('사용 일수 (일) (필수)', '1,5');
    next();
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('사용 일수 항목은 숫자로 입력해 주세요.');
    expect(summary).toHaveTextContent('시작일 항목을 선택해 주세요.');
    expect(screen.getByLabelText('사용 일수 (일) (필수)')).toHaveValue('1,5');

    expect(summary).not.toHaveTextContent('종료일 항목은');
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    await waitFor(() => expect(mocks.createTemporaryDraft).toHaveBeenCalled());
    // 화면에 보이지 않는 덜 적은 날짜를 다시 저장하지 않는다.
    expect(mocks.createTemporaryDraft).toHaveBeenCalledWith(expect.objectContaining({ formValues: [
      { key: 'leaveType', value: 'ANNUAL' }, { key: 'endYmd', value: '20261230' }, { key: 'days', value: '1,5' }] }));

    const amount = { code: 'EXPENSE', fields: [{ key: 'amount', type: 'NUMBER' as const }] };
    expect(toFormValueRequests(amount, { amount: '1,234,000' })).toEqual([{ key: 'amount', value: '1234000' }]);
    expect(toFormValueRequests(amount, { amount: '100,50' })).toEqual([{ key: 'amount', value: '100,50' }]);
  });

  it('임시저장이 항목을 가리켜 거절돼도 그 칸에 이유를 붙인다', async () => {
    mocks.createTemporaryDraft.mockRejectedValue({ response: { status: 400, data: { code: 'C001', message: '입력값을 확인해 주세요.', errors: [{ field: 'formSeCd', message: '사용할 수 없는 입력 양식입니다. 양식을 다시 골라 주세요.' }] } } });
    open({ template: document({ code: 'LEAVE', name: '휴가 신청', items: LEAVE_ITEMS }) as never });
    await waitFor(() => expect(screen.getByLabelText('휴가 종류 (필수)')).toHaveValue('ANNUAL'));
    next(); await screen.findByRole('heading', { name: '결재선 지정' });
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));

    expect(await screen.findByRole('heading', { name: '내용 작성' })).toBeInTheDocument();
    expect(screen.getByLabelText('입력 양식')).toHaveAttribute('aria-invalid', 'true');
  });

  it('양식을 불러오는 동안 임시저장해 앞 문서의 값을 떨어뜨리지 않는다', async () => {
    mocks.getForms.mockReturnValue(new Promise(() => {}));
    open({ template: document({ code: 'LEAVE', name: '휴가 신청', items: LEAVE_ITEMS }) as never });
    await screen.findByRole('option', { name: '일반' });
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    expect((await screen.findAllByText('입력 양식을 확인할 수 없습니다. 양식을 다시 골라 주세요.')).length).toBeGreaterThan(0);
    expect(mocks.createTemporaryDraft).not.toHaveBeenCalled();
  });

  it('서버가 항목을 가리켜 거절하면 내용 작성으로 돌아가 그 칸에 이유를 붙인다', async () => {
    mocks.createDraft.mockRejectedValue({ response: { status: 400, data: { code: 'C001', message: '입력값을 확인해 주세요.', errors: [{ field: 'formValues.days', message: '반차의 사용 일수는 0.5일입니다.' }] } } });
    open({ template: document({ code: 'LEAVE', name: '휴가 신청', items: LEAVE_ITEMS }) as never });
    await waitFor(() => expect(screen.getByLabelText('휴가 종류 (필수)')).toHaveValue('ANNUAL'));
    next(); await screen.findByRole('heading', { name: '결재선 지정' });
    next(); fireEvent.click(await screen.findByRole('button', { name: '결재 상신' }));

    expect(await screen.findByRole('heading', { name: '내용 작성' })).toBeInTheDocument();
    expect(screen.getAllByText('반차의 사용 일수는 0.5일입니다.').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('사용 일수 (일) (필수)')).toHaveAttribute('aria-invalid', 'true');
  });
});
