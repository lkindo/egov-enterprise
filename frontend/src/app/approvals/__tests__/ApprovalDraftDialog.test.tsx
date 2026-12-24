import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createDraft: vi.fn(), resubmit: vi.fn(), getDetail: vi.fn(), getTaskTypes: vi.fn(), getForms: vi.fn(), getLineSuggestions: vi.fn(), checkApprovers: vi.fn(), searchAssignableUsers: vi.fn(), toast: vi.fn(), confirm: vi.fn(),
  listTemporaryDrafts: vi.fn(), getTemporaryDraft: vi.fn(), createTemporaryDraft: vi.fn(), updateTemporaryDraft: vi.fn(), deleteTemporaryDraft: vi.fn(),
  listSavedLines: vi.fn(), getSavedLine: vi.fn(), createSavedLine: vi.fn(), updateSavedLine: vi.fn(), deleteSavedLine: vi.fn() }));
// 기안자. 임시저장 동작은 기안 권한(APPROVAL_CREATE)이 있어야 보인다 — 권한을 빼는 시험은 permissions 를 바꾼다.
const auth = vi.hoisted(() => ({ user: { esntlId: 'DRAFTER', authorizationVersion: 'test-v1', permissions: ['APPROVAL_READ', 'APPROVAL_CREATE'] as string[] } }));
// 피커가 찾는 사람들. 홍기안은 기안자 본인이다.
const PEOPLE = [['BOSS', '김결재'], ['PEER', '이합의'], ['FINAL', '박최종'], ['DRAFTER', '홍기안']].map(([esntlId, userNm]) => ({ esntlId, userNm, deptNm: '기획팀', absent: false }));
const searchPeople = async (keyword: string) => PEOPLE.filter(person => person.userNm!.includes(keyword));
// 업로더는 useToast() 가 돌려준 객체의 success·error 를 직접 부른다.
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast, success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock('@/services/business/user/approval/ApprovalUserService', () => ({ approvalUserService: mocks }));
vi.mock('@/services/business/user/UserSearchService', () => ({ userSearchService: { searchAssignableUsers: mocks.searchAssignableUsers } }));
// 첨부 묶음 조회 — 붙인 첨부 목록과, 임시저장을 지운 뒤 묶음이 함께 수거됐는지 보는 확인이 같은 함수를 쓴다.
const fileMocks = vi.hoisted(() => ({ getFileList: vi.fn(), uploadFiles: vi.fn(), downloadFile: vi.fn() }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: fileMocks }));
vi.mock('@/app/components/ui/standard-modal', () => ({
  StandardModal: ({ isOpen, title, children, closeDisabled, onClose }: { isOpen: boolean; title: string; children: React.ReactNode; closeDisabled?: boolean; onClose: () => void }) => isOpen ? <div role="dialog" aria-label={title}><button disabled={closeDisabled} onClick={onClose}>모달 닫기</button>{children}</div> : null,
}));
// 한 화면에 선택 상자가 둘이다(업무 구분, 입력 양식). '양식 없이 글로 쓰기' 항목이 있는 쪽이 입력 양식이다.
vi.mock('@/components/ui/select', async () => {
  const { createContext, useContext } = await import('react');
  type Props = { value?: string; onValueChange?: (value: string) => void; children?: React.ReactNode };
  const Current = createContext<Props>({});
  return {
    Select: (props: Props) => <Current.Provider value={props}>{props.children}</Current.Provider>,
    SelectTrigger: () => null, SelectValue: () => null,
    SelectContent: ({ children }: Props) => {
      const { value, onValueChange } = useContext(Current);
      const task = !React.Children.toArray(children).some(child => React.isValidElement<Props>(child) && child.props.value === 'FREE_TEXT');
      return <select aria-label={task ? '업무 구분' : '입력 양식'} value={value} onChange={event => onValueChange?.(event.target.value)}>{task && <option value="">업무 구분을 선택하세요</option>}{children}</select>;
    },
    SelectItem: ({ value, children }: Props) => <option value={value}>{children}</option>,
  };
});
// [2026-10-16 GAP-COMPOSE-001] 알림 기능(전달 채널)이 구성에 있는지를 시험마다 정한다. 실제 레지스트리를 그대로 쓰면 알림이
//   빠진 생성물에서 이 파일의 기대가 달라지므로 레지스트리를 감싸 두 구성을 모두 고정한다. 기본은 알림이 있는 구성(전체 제품)이다.
const channels = vi.hoisted(() => ({ notification: true }));
vi.mock('@/extensions/generated-delivery-channels', () => ({
  get deliveryChannels() { return channels.notification ? [[{ id: 'notification', visibleWhen: { always: '시험' } }]] : []; },
}));
beforeEach(() => { channels.notification = true; });
import { ApprovalDraftDialog } from '../ApprovalDraftDialog';

function renderDialog(props: Partial<React.ComponentProps<typeof ApprovalDraftDialog>> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  const onClose = vi.fn(); const onCreated = vi.fn();
  return { onClose, onCreated, ...render(<QueryClientProvider client={queryClient}><ApprovalDraftDialog isOpen onClose={onClose} onCreated={onCreated} {...props} /></QueryClientProvider>) };
}
async function fillContent(date = '2026-09-16') {
  fireEvent.change(await screen.findByRole('combobox', { name: '업무 구분' }), { target: { value: '01' } });
  fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '출장 승인 요청' } });
  fireEvent.change(screen.getByLabelText('본문 (선택)'), { target: { value: '출장 일정과 예산을 확인해 주세요.' } });
  fireEvent.change(screen.getByLabelText('신청일'), { target: { value: date } });
  fireEvent.click(screen.getByRole('button', { name: '다음' }));
}
/** 단계의 피커를 펼쳐 이름으로 찾고, 한 사람을 넣은 뒤 접는다. */
async function pick(stage: number, name: string, adding = false) {
  fireEvent.click(screen.getByRole('button', { name: `${stage}단계 결재자 ${adding ? '추가' : '선택'}` }));
  const picker = await screen.findByRole('group', { name: `${stage}단계 결재자 고르기` });
  await search(picker, name);
  fireEvent.click(await within(picker).findByRole('button', { name: new RegExp(`^${name}`) }));
  fireEvent.click(within(picker).getByRole('button', { name: '후보 목록 닫기' }));
}
async function search(picker: HTMLElement, name: string) {
  fireEvent.change(within(picker).getByRole('textbox', { name: '결재자 이름 검색' }), { target: { value: name } });
  fireEvent.click(within(picker).getByRole('button', { name: '찾기' }));
  await within(picker).findByText(/명을 찾았습니다|찾는 사람이 없습니다/);
}
async function reviewSingle() { await fillContent(); await pick(1, '김결재'); fireEvent.click(screen.getByRole('button', { name: '다음' })); }

describe('ApprovalDraftDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user.permissions = ['APPROVAL_READ', 'APPROVAL_CREATE'];
    mocks.listTemporaryDrafts.mockResolvedValue([]); mocks.listSavedLines.mockResolvedValue([]);
    mocks.confirm.mockResolvedValue(false);
    mocks.getTaskTypes.mockResolvedValue([{ dtlCd: '01', dtlCdNm: '일반', useYn: 'Y' }, { dtlCd: '99', dtlCdNm: '폐기', useYn: 'N' }]);
    mocks.getForms.mockResolvedValue([]);
    mocks.createDraft.mockResolvedValue(88); mocks.resubmit.mockResolvedValue(88);
    mocks.searchAssignableUsers.mockImplementation(searchPeople);
    mocks.getLineSuggestions.mockResolvedValue({ lines: [], otherLines: [], recentApprovers: [] }); mocks.checkApprovers.mockResolvedValue([]);
  });
  it('업무 구분이 없으면 사실을 표시하고 상신 흐름을 막는다', async () => {
    mocks.getTaskTypes.mockResolvedValue([]); renderDialog();
    expect(await screen.findByText('등록된 업무 구분이 없어 결재를 올릴 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: '결재 기안 폼' }));
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });
  it('목록 조회 실패를 빈 선택지와 구분하고 재시도한다', async () => {
    mocks.getTaskTypes.mockRejectedValueOnce(new Error('synthetic network failure')); renderDialog();
    expect(await screen.findByText('업무 구분을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('등록된 업무 구분이 없어 결재를 올릴 수 없습니다.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('option', { name: '일반' })).toBeInTheDocument();
  });
  it('필수 제목과 업무 구분을 요약하고 내용 작성 단계에 머무른다', async () => {
    renderDialog(); await screen.findByRole('combobox', { name: '업무 구분' });
    expect(screen.queryByRole('option', { name: '폐기' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('제목을 입력해 주세요.');
    expect(summary).toHaveTextContent('업무 구분을 선택해 주세요.');
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });
  it('각 단계와 최종 확인을 통과한 단일 결재 요청만 전송한다', async () => {
    const { onCreated, onClose } = renderDialog(); await fillContent();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('이 단계의 결재자를 선택해 주세요.');
    expect(mocks.createDraft).not.toHaveBeenCalled();
    await pick(1, '김결재'); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(screen.getByLabelText('상신 결재선 미리보기')).toHaveTextContent('전원 승인 (1명)');
    expect(screen.getByText(/누구든 한 명이 반려하면 문서 전체가 반려/)).toBeInTheDocument();
    expect(mocks.createDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith({ taskSeCd: '01', docTtl: '출장 승인 요청', docCn: '출장 일정과 예산을 확인해 주세요.', formSeCd: '', formValues: [], reqYmd: '20260916', stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }] }));
    expect(onCreated).toHaveBeenCalledWith(88); expect(onClose).toHaveBeenCalled();
  });
  it('신청일을 지우면 최종 확인에서 한국 기준 상신일을 안내하고 서버가 날짜를 채운다', async () => {
    renderDialog(); await fillContent('');
    await pick(1, '김결재');
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByText('상신일 (한국 시간 기준)')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(1));
    expect(mocks.createDraft.mock.calls[0]![0].reqYmd).toBeUndefined();
  });
  it('나의 결재선 저장은 결재자 없는 단계가 있으면 상신과 같이 그 단계의 결재자 칸을 편집기 번호로 가리키고 그 칸으로 옮긴다', async () => {
    renderDialog(); await fillContent();
    fireEvent.click(screen.getByRole('button', { name: '다음 단계 추가' })); await pick(2, '김결재');
    fireEvent.click(screen.getByRole('button', { name: '이 결재선 저장' }));
    fireEvent.change(await screen.findByLabelText('결재선 이름'), { target: { value: '가운데 빈 결재선' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const emptyStagePicker = screen.getByRole('button', { name: '1단계 결재자 선택' });
    await waitFor(() => expect(emptyStagePicker).toHaveFocus());
    expect(emptyStagePicker).toHaveAttribute('aria-invalid', 'true');
    const summaries = await screen.findAllByRole('alert');
    expect(summaries.some(alert => alert.textContent?.includes('1단계 결재자') && alert.textContent.includes('이 단계의 결재자를 선택해 주세요.'))).toBe(true);
    expect(screen.getByRole('button', { name: '2단계 결재자 추가' })).not.toHaveAttribute('aria-invalid');
    expect(mocks.createSavedLine).not.toHaveBeenCalled();
  });
  it('순차 단계 안의 여러 명과 합의 전원 동의를 미리보기와 요청에 보존한다', async () => {
    renderDialog(); await fillContent(); await pick(1, '김결재'); await pick(1, '이합의', true);
    fireEvent.click(screen.getByRole('button', { name: '다음 단계 추가' })); await pick(2, '박최종');
    const kinds = screen.getAllByLabelText('단계 유형'); fireEvent.change(kinds[1]!, { target: { value: 'AGREEMENT' } });
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const preview = screen.getByLabelText('상신 결재선 미리보기');
    expect(preview).toHaveTextContent('1단계 · 결재 · 전원 승인 (2명)');
    expect(preview).toHaveTextContent('2단계 · 합의 · 전원 동의 (1명)');
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(expect.objectContaining({ stages: [{ kind: 'APPROVAL', approverIds: ['BOSS', 'PEER'] }, { kind: 'AGREEMENT', approverIds: ['FINAL'] }] })));
  });
  it('다른 단계에 있는 사람과 기안자 본인은 피커에서 사유와 함께 고를 수 없다', async () => {
    renderDialog(); await fillContent(); await pick(1, '김결재');
    expect(within(screen.getByLabelText('1단계 결재자')).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '다음 단계 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '2단계 결재자 선택' }));
    const picker = await screen.findByRole('group', { name: '2단계 결재자 고르기' });
    await search(picker, '김결재');
    expect(within(picker).getByRole('button', { name: /^김결재.*이미 다른 단계에 있습니다/ })).toBeDisabled();
    await search(picker, '홍기안');
    expect(within(picker).getByRole('button', { name: /^홍기안.*본인/ })).toBeDisabled();
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });
  it('펼친 피커는 여러 명을 차례로 넣고 다시 누르면 빼며, 결재 권한이 없는 사람은 막는다 (2026-10-03)', async () => {
    mocks.checkApprovers.mockImplementation(async (ids: string[]) => ids.map(id => ({ esntlId: id, eligible: id !== 'FINAL', ineligibleReason: id === 'FINAL' ? 'NO_PERMISSION' : undefined })));
    mocks.searchAssignableUsers.mockImplementation(async () => PEOPLE);
    renderDialog(); await fillContent();
    fireEvent.click(screen.getByRole('button', { name: '1단계 결재자 선택' }));
    expect(screen.getByRole('button', { name: '1단계 결재자 선택' })).toHaveAttribute('aria-expanded', 'true');
    const picker = await screen.findByRole('group', { name: '1단계 결재자 고르기' });
    await search(picker, '결재');
    await waitFor(() => expect(within(picker).getByRole('button', { name: /^박최종.*결재 권한 없음/ })).toBeDisabled());
    // 동명이인을 가르는 식별자는 어떤 ID 인지 밝힌다(맨 'ID:' 라벨 금지).
    expect(within(picker).getByRole('button', { name: /^김결재/ })).toHaveTextContent('고유 ID: BOSS');
    fireEvent.click(within(picker).getByRole('button', { name: /^김결재/ }));
    fireEvent.click(within(picker).getByRole('button', { name: /^이합의/ }));
    expect(within(screen.getByLabelText('1단계 결재자')).getAllByRole('listitem')).toHaveLength(2);
    expect(within(picker).getByRole('button', { name: /^김결재/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(picker).getByRole('button', { name: /^김결재/ }));
    expect(within(screen.getByLabelText('1단계 결재자')).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('김결재를 1단계에서 뺐습니다.')).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole('button', { name: '후보 목록 닫기' }));
    expect(screen.queryByRole('group', { name: '1단계 결재자 고르기' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(expect.objectContaining({ stages: [{ kind: 'APPROVAL', approverIds: ['PEER'] }] })));
  });
  it('피커는 사람 찾기가 실패하면 결과 없음이 아니라 실패라고 말하고, 자격 확인이 실패해도 고르게 둔다', async () => {
    mocks.searchAssignableUsers.mockRejectedValueOnce(new Error('network'));
    mocks.checkApprovers.mockRejectedValue(new Error('network'));
    renderDialog(); await fillContent();
    fireEvent.click(screen.getByRole('button', { name: '1단계 결재자 선택' }));
    const picker = await screen.findByRole('group', { name: '1단계 결재자 고르기' });
    fireEvent.change(within(picker).getByRole('textbox', { name: '결재자 이름 검색' }), { target: { value: '김결재' } });
    fireEvent.click(within(picker).getByRole('button', { name: '찾기' }));
    expect(await within(picker).findByText('사용자를 찾지 못했습니다. 잠시 후 다시 시도해 주세요.')).toBeInTheDocument();
    await search(picker, '김결재');
    expect(within(picker).getByRole('button', { name: /^김결재/ })).toBeEnabled();
  });
  it('키보드로 단계 순서를 바꾸고 이동한 카드에 초점을 유지한다', async () => {
    const user = userEvent.setup(); renderDialog(); await fillContent(); await pick(1, '김결재');
    fireEvent.click(screen.getByRole('button', { name: '다음 단계 추가' })); await pick(2, '이합의');
    fireEvent.change(screen.getAllByLabelText('단계 유형')[1]!, { target: { value: 'AGREEMENT' } });
    screen.getByRole('button', { name: '2단계 위로 이동' }).focus(); await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('heading', { name: '1단계 · 합의' })).toHaveFocus());
    expect(screen.getByRole('status')).toHaveTextContent('2단계를 1단계로 이동했습니다.');
    fireEvent.click(screen.getByRole('button', { name: '다음' })); fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(expect.objectContaining({ stages: [{ kind: 'AGREEMENT', approverIds: ['PEER'] }, { kind: 'APPROVAL', approverIds: ['BOSS'] }] })));
  });
  it('10단계를 넘겨 추가할 수 없다', async () => {
    renderDialog(); await fillContent(); for (let index = 1; index < 10; index++) fireEvent.click(screen.getByRole('button', { name: '다음 단계 추가' }));
    expect(within(screen.getByLabelText('결재선 단계')).getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByRole('button', { name: '다음 단계 추가' })).toBeDisabled();
  });
  it('단계별 10명과 전체 50명 한도를 구분하고 제외 후 여유를 반영한다', async () => {
    const stages = Array.from({ length: 5 }, (_, stageIndex) => ({ order: stageIndex + 1, kind: 'APPROVAL' as const, status: 'CANCELLED' as const,
      approvers: Array.from({ length: 10 }, (_, personIndex) => ({ userId: `member_${stageIndex}_${personIndex}`, userNm: `검토자${stageIndex}_${personIndex}`, status: 'CANCELLED' as const })),
    }));
    renderDialog({ resubmission: { ifmlAtrzSn: 88, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '한도 시험', docCn: '', version: 1, stages } });
    await screen.findByRole('combobox', { name: '업무 구분' }); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(screen.getByText('5/10단계 · 50/50명')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다음 단계 추가' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '1단계 결재자 추가' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '2단계 결재자 추가' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '검토자0_0 결재선에서 제외' }));
    expect(screen.getByText('5/10단계 · 49/50명')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다음 단계 추가' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '1단계 결재자 추가' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '2단계 결재자 추가' })).toBeDisabled();
  });
  it('서버 실패 후 작성 내용과 결재선을 유지하고 재시도할 수 있다', async () => {
    mocks.createDraft.mockRejectedValueOnce(new Error('synthetic API failure')); const { onClose, onCreated } = renderDialog(); await reviewSingle();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('synthetic API failure');
    expect(onClose).not.toHaveBeenCalled(); expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByLabelText('상신 결재선 미리보기')).toHaveTextContent('김결재');
    fireEvent.click(screen.getByRole('button', { name: '이전' })); fireEvent.click(screen.getByRole('button', { name: '이전' }));
    expect(screen.getByLabelText('제목 (필수)')).toHaveValue('출장 승인 요청'); expect(screen.getByLabelText('본문 (선택)')).toHaveValue('출장 일정과 예산을 확인해 주세요.');
  });
  it('요청 중 반복 제출과 모달 닫기를 즉시 막고 실패 후 잠금을 해제한다', async () => {
    let reject!: (error: Error) => void; mocks.createDraft.mockImplementation(() => new Promise((_resolve, failure) => { reject = failure; }));
    const { onClose } = renderDialog(); await reviewSingle();
    const submit = screen.getByRole('button', { name: '결재 상신' });
    act(() => { fireEvent.click(submit); fireEvent.submit(screen.getByRole('form', { name: '결재 기안 폼' })); });
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: '상신 중…' })).toBeDisabled();
    const close = screen.getByRole('button', { name: '모달 닫기' }); expect(close).toBeDisabled(); fireEvent.click(close); expect(onClose).not.toHaveBeenCalled();
    await act(async () => reject(new Error('synthetic failure')));
    await waitFor(() => expect(close).toBeEnabled());
  });
  it('작성 중 닫기를 취소하면 입력을 보존한다', async () => {
    const { onClose } = renderDialog(); await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '작성 중 제목' } }); fireEvent.click(screen.getByRole('button', { name: '모달 닫기' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled(); expect(screen.getByLabelText('제목 (필수)')).toHaveValue('작성 중 제목');
  });
  it('재상신은 기존 내용을 채우고 결재선을 재확인한 후 동일 id와 버전을 보낸다', async () => {
    renderDialog({ resubmission: { ifmlAtrzSn: 88, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '반려된 문서', docCn: '이전 내용', version: 7, aprvYn: 'R', atrzCycl: 1, stages: [{ order: 1, kind: 'APPROVAL', status: 'REJECTED', approvers: [{ userId: 'BOSS', userNm: '김결재', status: 'REJECTED' }] }] } });
    await screen.findByRole('combobox', { name: '업무 구분' }); expect(screen.getByLabelText('제목 (필수)')).toHaveValue('반려된 문서');
    fireEvent.change(screen.getByLabelText('본문 (선택)'), { target: { value: '수정한 내용' } }); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(screen.getByText(/결재자와 순서를 다시 확인/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' })); fireEvent.click(screen.getByRole('button', { name: '새 차수로 재상신' }));
    await waitFor(() => expect(mocks.resubmit).toHaveBeenCalledWith(88, expect.objectContaining({ docCn: '수정한 내용', stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }], version: 7 })));
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });
  it('409 재상신은 입력을 보존하고 최신 상태 확인 후에만 최신 버전으로 재시도한다', async () => {
    const draft = { ifmlAtrzSn: 88, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '기존 제목', docCn: '이전 내용', version: 7, aprvYn: 'W', atrzCycl: 1, stages: [{ order: 1, kind: 'APPROVAL' as const, status: 'CANCELLED' as const, approvers: [{ userId: 'BOSS', userNm: '김결재', status: 'CANCELLED' as const }] }] };
    mocks.resubmit.mockRejectedValueOnce({ response: { status: 409 } }); mocks.getDetail.mockResolvedValue({ ...draft, version: 8, docCn: '서버에서 수정한 내용', canResubmit: true });
    renderDialog({ resubmission: draft }); await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.change(screen.getByLabelText('본문 (선택)'), { target: { value: '내가 작성한 내용' } });
    fireEvent.click(screen.getByRole('button', { name: '다음' })); fireEvent.click(screen.getByRole('button', { name: '다음' })); fireEvent.click(screen.getByRole('button', { name: '새 차수로 재상신' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('입력은 유지됩니다.'); expect(screen.getByRole('button', { name: '새 차수로 재상신' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '최신 문서 확인' }));
    await screen.findByText('서버에서 수정한 내용');
    expect(screen.getByText(/최신 문서를 불러왔습니다/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' })); fireEvent.click(screen.getByRole('button', { name: '새 차수로 재상신' }));
    await waitFor(() => expect(mocks.resubmit).toHaveBeenLastCalledWith(88, expect.objectContaining({ version: 8, docCn: '내가 작성한 내용' })));
  });
});

/** 2026-10-03 결재 동선 개선 — 기안을 빠르게: 내가 썼던 결재선·최근 결재자·업무 양식·마지막 업무 구분·복제·사전 확인. */
describe('ApprovalDraftDialog 기안 보조', () => {
  const suggestionData = {
    lines: [{ taskSeCd: '01', taskSeNm: '일반', useCount: 3, lastReqYmd: '20260930', stages: [
      { kind: 'APPROVAL', approvers: [{ esntlId: 'BOSS', userNm: '김결재', eligible: true }] },
      { kind: 'AGREEMENT', approvers: [{ esntlId: 'PEER', userNm: '이합의', eligible: true }] },
    ] }],
    otherLines: [],
    recentApprovers: [
      { esntlId: 'FINAL', userNm: '박최종', eligible: true, absent: true },
      { esntlId: 'GONE', userNm: '퇴사자', eligible: false, ineligibleReason: 'INACTIVE' },
    ],
  };
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    auth.user.permissions = ['APPROVAL_READ', 'APPROVAL_CREATE'];
    mocks.listTemporaryDrafts.mockResolvedValue([]);
    mocks.confirm.mockResolvedValue(false);
    mocks.getTaskTypes.mockResolvedValue([{ dtlCd: '01', dtlCdNm: '일반', useYn: 'Y', dtlCdExpln: '목적:\n금액:' }, { dtlCd: '99', dtlCdNm: '폐기', useYn: 'N' }]);
    mocks.createDraft.mockResolvedValue(88);
    mocks.searchAssignableUsers.mockImplementation(searchPeople);
    mocks.getLineSuggestions.mockResolvedValue(suggestionData);
    mocks.checkApprovers.mockImplementation(async (ids: string[]) => ids.map(id => ({ esntlId: id, eligible: true, absent: id === 'FINAL' })));
  });

  it('내가 썼던 결재선을 가져오고 최근 결재자를 더해 상신하며, 부재 중인 결재자를 미리 알린다', async () => {
    renderDialog(); await fillContent();
    await waitFor(() => expect(mocks.getLineSuggestions).toHaveBeenCalledWith('01'));
    fireEvent.click(await screen.findByRole('button', { name: /일반 결재선 가져오기/ }));
    expect(screen.getByRole('list', { name: '2단계 결재자' })).toHaveTextContent('이합의');
    // [2026-10-03 F22] 지정할 수 없는 사유는 화면에 보인다(종전에는 aria-label 에만 있었다). 누를 수 없는 사람은 버튼이 아니다.
    expect(screen.getByText('· 지정할 수 없음(사용 중이 아닌 계정)')).toBeVisible();
    expect(screen.queryByRole('button', { name: /퇴사자/ })).not.toBeInTheDocument();
    // 이름에 부재 표시가 함께 실린다 — 종전 aria-label 은 '부재 중' 을 덮었다.
    fireEvent.click(screen.getByRole('button', { name: '박최종 부재 중 결재자로 더하기' }));
    expect(screen.getByRole('list', { name: '2단계 결재자' })).toHaveTextContent('박최종');

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(mocks.checkApprovers).toHaveBeenCalledWith(['BOSS', 'PEER', 'FINAL']));
    expect(await screen.findByText(/부재 중인 결재자가 있습니다/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(expect.objectContaining({
      stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }, { kind: 'AGREEMENT', approverIds: ['PEER', 'FINAL'] }],
    })));
  });

  it('결재자가 될 수 없는 사람이 있으면 이름과 사유를 밝히고 상신을 막는다', async () => {
    // 피커에서 고를 때는 결재자가 될 수 있었는데, 상신 직전에 권한이 회수된 경우다.
    mocks.checkApprovers.mockResolvedValueOnce([{ esntlId: 'BOSS', eligible: true }]).mockResolvedValue([{ esntlId: 'BOSS', userNm: '김결재', eligible: false, ineligibleReason: 'NO_PERMISSION' }]);
    renderDialog(); await reviewSingle();
    expect(await screen.findByText(/결재자로 지정할 수 없는 사람이 있습니다: 김결재\(결재 권한 없음\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '결재 상신' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: '결재 기안 폼' }));
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it('결재선을 고친 뒤 늦게 도착한 앞 사전 확인은 고친 결재선의 상신을 막지 않는다 (F7)', async () => {
    // 피커도 같은 확인을 부른다 — 최종 확인으로 넘어갈 때의 첫 사전 확인만 붙잡아 늦게 돌려준다.
    let holdNext = false;
    let resolveFirst!: (profiles: unknown) => void;
    mocks.checkApprovers.mockImplementation((ids: string[]) => {
      if (holdNext) { holdNext = false; return new Promise((resolve) => { resolveFirst = resolve; }); }
      return Promise.resolve(ids.map(id => ({ esntlId: id, eligible: true })));
    });
    renderDialog(); await fillContent(); await pick(1, '김결재');
    holdNext = true;
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(resolveFirst).toBeTypeOf('function'));

    // 확인을 기다리는 사이 이전으로 돌아가 김결재를 빼고 이합의를 넣는다.
    fireEvent.click(screen.getByRole('button', { name: '이전' }));
    fireEvent.click(screen.getByRole('button', { name: '김결재 결재선에서 제외' }));
    await pick(1, '이합의');
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(mocks.checkApprovers).toHaveBeenCalledWith(['PEER']));

    await act(async () => { resolveFirst([{ esntlId: 'BOSS', userNm: '김결재', eligible: false, ineligibleReason: 'NO_PERMISSION' }]); });
    expect(screen.queryByText(/결재자로 지정할 수 없는 사람이 있습니다/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '결재 상신' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(expect.objectContaining({ stages: [{ kind: 'APPROVAL', approverIds: ['PEER'] }] })));
  });

  it('사전 확인이 실패해도 상신은 막지 않는다 — 서버가 상신 때 같은 규칙으로 다시 본다', async () => {
    mocks.checkApprovers.mockRejectedValue(new Error('network'));
    renderDialog(); await reviewSingle();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(1));
  });

  it('업무 구분의 본문 양식을 넣고, 상신하면 그 업무 구분을 다음 기안에 기억한다', async () => {
    const first = renderDialog();
    fireEvent.change(await screen.findByRole('combobox', { name: '업무 구분' }), { target: { value: '01' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 양식 넣기' }));
    expect(screen.getByLabelText('본문 (선택)')).toHaveValue('목적:\n금액:');
    fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '양식 요청' } });
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await pick(1, '김결재'); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(expect.objectContaining({ taskSeCd: '01', docCn: '목적:\n금액:' })));
    first.unmount();

    renderDialog();
    expect(await screen.findByRole('combobox', { name: '업무 구분' })).toHaveValue('01');
  });

  it('기억한 업무 구분이 더는 쓰이지 않으면 고르지 않은 상태로 시작한다', async () => {
    window.localStorage.setItem('approval.lastTaskType.DRAFTER', '99');
    renderDialog();
    expect(await screen.findByRole('combobox', { name: '업무 구분' })).toHaveValue('');
  });

  it('복제해서 새로 기안하면 내용과 결재선을 가져오되 새 문서로 상신한다', async () => {
    const template = { ifmlAtrzSn: 5, taskSeCd: '01', aplcntId: 'DRAFTER', docTtl: '지난 출장', docCn: '지난 본문', version: 9,
      stages: [{ order: 1, kind: 'APPROVAL', status: 'APPROVED', approvers: [{ userId: 'BOSS', userNm: '김결재', status: 'APPROVED' }] }] };
    renderDialog({ template: template as never });
    expect(screen.getByRole('dialog', { name: '복제해서 새로 기안' })).toBeInTheDocument();
    expect(screen.getByLabelText('제목 (필수)')).toHaveValue('지난 출장');
    await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByText(/복제한 문서의 결재선입니다/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(expect.objectContaining({ docTtl: '지난 출장', stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }] })));
    expect(mocks.resubmit).not.toHaveBeenCalled();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
/** 서버 오류 응답 — 409 는 상태가 같아도 코드(C013 버전 충돌·C014 상한)로 길이 갈린다. */
const serverError = (status: number, code: string, message = '서버 거절') => ({ response: { status, data: { success: false, code, message } } });

/** 2026-10-03 D3 — 기안 서버 임시저장: 저장·이어 쓰기·삭제·충돌. */
describe('ApprovalDraftDialog 기안 임시저장 (D3)', () => {
  const SUMMARY = { temporaryDraftSn: 7, taskSeCd: '01', taskSeNm: '일반', docTtl: '출장 준비', approverCount: 2, version: 3, mdfcnDt: '2026-10-03T09:30:00' };
  const DETAIL = { ...SUMMARY, docCn: '숙박 예산 확인', stages: [{ kind: 'APPROVAL', approvers: [
    { esntlId: 'BOSS', userNm: '김결재', deptNm: '기획팀', eligible: true },
    // 사용 중이 아닌 계정은 서버가 이름을 싣지 않는다 — 식별자를 이름 자리에 보이지 않는다.
    { esntlId: 'GONE', eligible: false, ineligibleReason: 'INACTIVE' },
  ] }] };
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    auth.user.permissions = ['APPROVAL_READ', 'APPROVAL_CREATE'];
    mocks.confirm.mockResolvedValue(false);
    mocks.getTaskTypes.mockResolvedValue([{ dtlCd: '01', dtlCdNm: '일반', useYn: 'Y' }]);
    mocks.createDraft.mockResolvedValue(88);
    mocks.searchAssignableUsers.mockImplementation(searchPeople);
    mocks.getLineSuggestions.mockResolvedValue({ lines: [], otherLines: [], recentApprovers: [] });
    mocks.checkApprovers.mockImplementation(async (ids: string[]) => ids.map(id => ({ esntlId: id, eligible: true })));
    mocks.listTemporaryDrafts.mockResolvedValue([]);
    mocks.createTemporaryDraft.mockResolvedValue({ temporaryDraftSn: 7, version: 0, mdfcnDt: '2026-10-03T14:05:12' });
    mocks.updateTemporaryDraft.mockResolvedValue({ temporaryDraftSn: 7, version: 1, mdfcnDt: '2026-10-03T14:06:40' });
    mocks.getTemporaryDraft.mockResolvedValue(DETAIL);
    mocks.deleteTemporaryDraft.mockResolvedValue(undefined);
    fileMocks.getFileList.mockResolvedValue([]);
  });

  it('기안 임시저장은 저장하는 동안 다시 누를 수 없고 입력을 잠그며, 실패하면 입력을 유지하고 사유를 보인다', async () => {
    // 지역 이름은 census 가 세는 write sink(saveTemporaryMutation.mutateAsync)와 같은 이름으로 둔다.
    const saveTemporaryMutation = mocks.createTemporaryDraft;
    const pending = deferred<unknown>();
    saveTemporaryMutation.mockReturnValueOnce(pending.promise);
    const { onClose } = renderDialog(); await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '쓰다 만 기안' } });
    const save = screen.getByRole('button', { name: '기안 임시저장' });

    act(() => { fireEvent.click(save); fireEvent.click(save); });

    await waitFor(() => expect(saveTemporaryMutation).toHaveBeenCalledTimes(1));
    expect(saveTemporaryMutation).toHaveBeenCalledWith({ taskSeCd: '', docTtl: '쓰다 만 기안', docCn: '', formSeCd: '', formValues: [], stages: [] });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    // 저장 중에 고친 내용이 저장된 것으로 표시되지 않도록 입력과 닫기를 잠근다.
    expect(screen.getByLabelText('제목 (필수)')).toBeDisabled();
    expect(screen.getByRole('button', { name: '모달 닫기' })).toBeDisabled();
    await act(async () => { pending.reject(new Error('잠시 후 다시 시도해 주세요.')); });

    expect(await screen.findByText('잠시 후 다시 시도해 주세요.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('잠시 후 다시 시도해 주세요.');
    expect(screen.getByLabelText('제목 (필수)')).toHaveValue('쓰다 만 기안');
    expect(save).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('결재자가 없는 단계는 빼고 저장하며 저장 전·후에 말하고, 다시 저장하면 받은 버전으로 같은 임시저장을 바꾼다', async () => {
    const { onClose } = renderDialog(); await fillContent();
    expect(screen.getByText('결재자가 없는 단계는 임시저장하지 않습니다.')).toBeInTheDocument();
    await pick(1, '김결재');
    expect(screen.queryByText('결재자가 없는 단계는 임시저장하지 않습니다.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음 단계 추가' }));
    expect(screen.getByText('결재자가 없는 단계는 임시저장하지 않습니다.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    await waitFor(() => expect(mocks.createTemporaryDraft).toHaveBeenCalledWith({
      taskSeCd: '01', docTtl: '출장 승인 요청', docCn: '출장 일정과 예산을 확인해 주세요.', formSeCd: '', formValues: [], stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }],
    }));
    // 신청일(2026-09-16)은 오늘이 아니고 임시저장하지 않는다 — 그 사실을 함께 말한다.
    expect(await screen.findByText('임시저장했습니다 · 2026-10-03 14:05. 결재자가 없는 단계 1개는 저장하지 않았습니다. 신청일은 저장하지 않습니다 — 이어 쓰면 오늘 날짜로 시작합니다.')).toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('임시저장했습니다'), 'success');

    fireEvent.click(screen.getByRole('button', { name: '이전' }));
    fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '출장 승인 요청(수정)' } });
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    await waitFor(() => expect(mocks.updateTemporaryDraft).toHaveBeenCalledWith(7, expect.objectContaining({ docTtl: '출장 승인 요청(수정)', version: 0 })));
    expect(mocks.createTemporaryDraft).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/임시저장했습니다 · 2026-10-03 14:06/)).toBeInTheDocument();

    // 오늘이 아닌 신청일은 저장되지 않은 변경으로 남는다 — 저장한 뒤에도 닫을 때 묻는다(신청일이 오늘이면 묻지 않는 것은 위 증거 테스트가 본다).
    fireEvent.click(screen.getByRole('button', { name: '모달 닫기' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('저장할 내용이 하나도 없으면 보내지 않고 그 사실을 말한다', async () => {
    renderDialog(); await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('저장할 내용이 없습니다.');
    expect(mocks.createTemporaryDraft).not.toHaveBeenCalled();
  });

  it('창을 열 때 이어 쓸지 묻지 않고, 목록에서 고르면 본문·결재선을 채우며 지금 지정할 수 없는 결재자를 사유와 함께 밝힌다', async () => {
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY, { temporaryDraftSn: 9, version: 0, approverCount: 0, mdfcnDt: '2026-10-02T18:00:00' }]);
    mocks.checkApprovers.mockImplementation(async (ids: string[]) => ids.map(id => ({ esntlId: id, eligible: id !== 'GONE', ineligibleReason: id === 'GONE' ? 'INACTIVE' : undefined })));
    renderDialog();
    expect(await screen.findByRole('heading', { name: '임시저장한 기안 (2/20)' })).toBeInTheDocument();
    expect(screen.getByText(/제목 없는 기안 · 결재자 0명 · 2026-10-02 18:00/)).toBeInTheDocument();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.getTemporaryDraft).not.toHaveBeenCalled();
    expect(screen.getByLabelText('제목 (필수)')).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: '‘출장 준비’ 이어 쓰기' }));
    await waitFor(() => expect(mocks.getTemporaryDraft).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.getByLabelText('제목 (필수)')).toHaveValue('출장 준비'));
    expect(screen.getByLabelText('본문 (선택)')).toHaveValue('숙박 예산 확인');
    expect(screen.getByRole('combobox', { name: '업무 구분' })).toHaveValue('01');
    expect(screen.getByText(/결재자로 지정할 수 없는 사람이 있습니다: 알 수 없는 사용자\(사용 중이 아닌 계정\)/)).toBeInTheDocument();
    expect(screen.getByText('지금 이어 쓰는 중')).toBeInTheDocument();
    expect(mocks.confirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const firstStage = screen.getByRole('list', { name: '1단계 결재자' });
    expect(firstStage).toHaveTextContent('김결재');
    expect(firstStage).toHaveTextContent('알 수 없는 사용자');
    expect(firstStage).not.toHaveTextContent('GONE');
    // 기존 사전 확인이 상신을 막는다.
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByText(/결재자로 지정할 수 없는 사람이 있습니다: 알 수 없는 사용자\(사용 중이 아닌 계정\)\. ‘이전’/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '결재 상신' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '이전' }));
    fireEvent.click(screen.getByRole('button', { name: '알 수 없는 사용자 결재선에서 제외' }));
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '결재 상신' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({ docTtl: '출장 준비', stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }] }),
      { temporaryDraftSn: 7, version: 3 },
    ));
  });

  it('작성 중에 다른 임시저장을 이어 쓰려 하면 바꿀지 묻고, 계속 작성을 고르면 입력을 그대로 둔다', async () => {
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    renderDialog(); await screen.findByRole('heading', { name: '임시저장한 기안 (1/20)' });
    fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '지금 쓰는 기안' } });
    fireEvent.click(screen.getByRole('button', { name: '‘출장 준비’ 이어 쓰기' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmText: '임시저장으로 바꾸기', cancelText: '계속 작성' })));
    expect(mocks.getTemporaryDraft).not.toHaveBeenCalled();
    expect(screen.getByLabelText('제목 (필수)')).toHaveValue('지금 쓰는 기안');
  });

  it('임시저장 삭제는 확인 뒤 한 번만 지우고, 지우는 동안 다시 누를 수 없으며, 실패하면 사유를 보인다', async () => {
    // 지역 이름은 census 가 세는 write sink(deleteTemporaryMutation.mutateAsync)와 같은 이름으로 둔다.
    const deleteTemporaryMutation = mocks.deleteTemporaryDraft;
    const pending = deferred<void>();
    deleteTemporaryMutation.mockReturnValueOnce(pending.promise);
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    mocks.confirm.mockResolvedValue(true);
    renderDialog();
    const remove = await screen.findByRole('button', { name: '‘출장 준비’ 임시저장 삭제' });

    act(() => { fireEvent.click(remove); fireEvent.click(remove); });

    await waitFor(() => expect(deleteTemporaryMutation).toHaveBeenCalledTimes(1));
    expect(deleteTemporaryMutation).toHaveBeenCalledWith(7);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmText: '임시저장 삭제', variant: 'destructive' }));
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    await act(async () => { pending.reject(new Error('임시저장을 지울 수 없습니다.')); });

    expect(await screen.findByRole('alert')).toHaveTextContent('임시저장을 지울 수 없습니다.');
    expect(remove).toBeEnabled();
  });

  it('삭제를 확인하지 않으면 지우지 않는다', async () => {
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '‘출장 준비’ 임시저장 삭제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.deleteTemporaryDraft).not.toHaveBeenCalled();
  });

  it('이어 쓴 임시저장이 이미 상신·변경되어 상신이 409(C013)이면 갇히지 않고, 연결을 끊으면 새 문서로 상신한다', async () => {
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    mocks.getTemporaryDraft.mockResolvedValue({ ...DETAIL, stages: [{ kind: 'APPROVAL', approvers: [{ esntlId: 'BOSS', userNm: '김결재', eligible: true }] }] });
    mocks.createDraft.mockRejectedValueOnce(serverError(409, 'C013'));
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '‘출장 준비’ 이어 쓰기' }));
    await waitFor(() => expect(screen.getByLabelText('제목 (필수)')).toHaveValue('출장 준비'));
    fireEvent.click(screen.getByRole('button', { name: '다음' })); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(await screen.findByRole('button', { name: '결재 상신' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('이어 쓴 임시저장이 이미 상신되었거나 다른 곳에서 바뀌었습니다.');
    expect(screen.getByRole('button', { name: '결재 상신' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '기안 임시저장' })).toBeDisabled();
    // 편집해도 안내와 선택지는 남는다 — 사라지면 이유 없이 상신이 잠긴다.
    fireEvent.click(screen.getByRole('button', { name: '이전' }));
    fireEvent.click(screen.getByRole('button', { name: '다음 단계 추가' }));
    expect(screen.getByRole('alert')).toHaveTextContent('이어 쓴 임시저장이');
    fireEvent.click(screen.getByRole('button', { name: '2단계 삭제' }));

    fireEvent.click(screen.getByRole('button', { name: '연결을 끊고 계속 작성' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(await screen.findByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(2));
    expect(mocks.createDraft.mock.lastCall).toEqual([expect.objectContaining({ docTtl: '출장 준비' })]);
  });

  it('임시저장 없는 새 기안의 409 는 최신 문서 확인에 가두지 않고 다시 상신할 수 있다', async () => {
    mocks.createDraft.mockRejectedValueOnce(serverError(409, 'C008', '같은 요청이 이미 처리되었습니다.'));
    renderDialog(); await reviewSingle();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('같은 요청이 이미 처리되었습니다.');
    expect(screen.queryByRole('button', { name: '최신 문서 확인' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '결재 상신' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(2));
  });

  it('임시저장 상한(409 C014)은 지우라고 안내하고 버전 충돌로 다루지 않으며, 목록이 가득 차면 저장 버튼을 사유와 함께 막는다', async () => {
    mocks.createTemporaryDraft.mockRejectedValueOnce(serverError(409, 'C014'));
    const first = renderDialog(); await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '스무 번째 넘는 기안' } });
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('임시저장은 20건까지 둘 수 있습니다.');
    expect(alert).toHaveTextContent('쓰지 않는 임시저장을 지운 뒤');
    expect(alert).not.toHaveTextContent('다른 곳에서');
    expect(screen.queryByRole('button', { name: '연결을 끊고 계속 작성' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '기안 임시저장' })).toBeEnabled();
    first.unmount();

    mocks.listTemporaryDrafts.mockResolvedValue(Array.from({ length: 20 }, (_, index) => ({ ...SUMMARY, temporaryDraftSn: index + 1, docTtl: `기안 ${index + 1}` })));
    renderDialog();
    expect(await screen.findByRole('heading', { name: '임시저장한 기안 (20/20)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '기안 임시저장' })).toBeDisabled();
    expect(screen.getByText(/임시저장은 20건까지 둘 수 있습니다\. .*지워야 새로 저장할 수 있습니다\./)).toBeInTheDocument();
  });

  it('다시 저장이 409(C013)이면 덮어쓰지 않고, 최신 임시저장을 불러온 뒤 그 버전으로 저장한다', async () => {
    mocks.updateTemporaryDraft.mockRejectedValueOnce(serverError(409, 'C013'));
    mocks.getTemporaryDraft.mockResolvedValue({ ...DETAIL, version: 5, docTtl: '다른 곳에서 고친 제목', stages: [] });
    mocks.confirm.mockResolvedValue(true);
    renderDialog(); await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '처음 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    await waitFor(() => expect(mocks.createTemporaryDraft).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText('제목 (필수)')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('제목 (필수)'), { target: { value: '고친 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('다른 곳에서 이 임시저장을 고쳤습니다.');
    expect(screen.getByRole('button', { name: '기안 임시저장' })).toBeDisabled();
    expect(screen.getByLabelText('제목 (필수)')).toHaveValue('고친 제목');

    fireEvent.click(screen.getByRole('button', { name: '최신 임시저장 불러오기' }));
    await waitFor(() => expect(screen.getByLabelText('제목 (필수)')).toHaveValue('다른 곳에서 고친 제목'));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmText: '최신 내용으로 바꾸기' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    await waitFor(() => expect(mocks.updateTemporaryDraft).toHaveBeenLastCalledWith(7, expect.objectContaining({ version: 5 })));
  });

  it('임시저장 목록을 못 읽으면 경고로 끼어들지 않고 상태로 알리며 다시 불러온다', async () => {
    mocks.listTemporaryDrafts.mockRejectedValueOnce(new Error('network'));
    renderDialog();
    expect(await screen.findByText(/임시저장한 기안을 불러오지 못했습니다\./)).toBeInTheDocument();
    expect(screen.getByText(/임시저장한 기안을 불러오지 못했습니다\./).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    fireEvent.click(screen.getByRole('button', { name: '임시저장 목록 다시 불러오기' }));
    expect(await screen.findByRole('heading', { name: '임시저장한 기안 (1/20)' })).toBeInTheDocument();
  });

  it('기억해 둔 업무 구분만으로는 저장할 내용으로 보지 않는다 — 빈 임시저장이 상한을 차지하지 않고, 직접 고르면 저장한다', async () => {
    mocks.getTaskTypes.mockResolvedValue([{ dtlCd: '01', dtlCdNm: '일반', useYn: 'Y' }, { dtlCd: '02', dtlCdNm: '출장', useYn: 'Y' }]);
    window.localStorage.setItem('approval.lastTaskType.DRAFTER', '01');
    renderDialog();
    await waitFor(() => expect(screen.getByRole('combobox', { name: '업무 구분' })).toHaveValue('01'));
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('저장할 내용이 없습니다.');
    expect(mocks.createTemporaryDraft).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('combobox', { name: '업무 구분' }), { target: { value: '02' } });
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    await waitFor(() => expect(mocks.createTemporaryDraft).toHaveBeenCalledWith(expect.objectContaining({ taskSeCd: '02' })));
  });

  it('복제 기안 창에도 임시저장 목록이 있고, 이어 쓰면 복제한 내용을 바꾸기 전에 묻는다', async () => {
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    renderDialog({ template: { ifmlAtrzSn: 50, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '복제한 기안', docCn: '복제 본문', stages: [] } });
    expect(await screen.findByRole('heading', { name: '임시저장한 기안 (1/20)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '‘출장 준비’ 이어 쓰기' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmText: '임시저장으로 바꾸기' })));
    expect(mocks.getTemporaryDraft).not.toHaveBeenCalled();
    expect(screen.getByLabelText('제목 (필수)')).toHaveValue('복제한 기안');
  });

  it('이어 쓰던 임시저장을 지우면 함께 수거된 첨부를 떼어 상신에 싣지 않고, 다른 임시저장이 쓰는 첨부는 그대로 둔다', async () => {
    // 서버는 지운 임시저장의 묶음을 다른 업무가 쓰지 않으면 수거한다(목록 404). 붙인 채로 두면 상신이 사라진 묶음을 가리킨다.
    let bundleAlive = true;
    fileMocks.getFileList.mockImplementation(async () => {
      if (!bundleAlive) throw serverError(404, 'C007', '대상을 찾을 수 없습니다.');
      return [{ atchFileSn: 55, fileSn: 1, orignlFileNm: '예산안.xlsx', fileExtsn: 'xlsx', fileMg: 2048 }];
    });
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    mocks.getTemporaryDraft.mockResolvedValue({ ...DETAIL, atchFileSn: 55, stages: [{ kind: 'APPROVAL', approvers: [{ esntlId: 'BOSS', userNm: '김결재', eligible: true }] }] });
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '‘출장 준비’ 이어 쓰기' }));
    expect(await screen.findByRole('button', { name: '예산안.xlsx 내려받기' })).toBeInTheDocument();

    mocks.confirm.mockResolvedValue(true);
    bundleAlive = false;
    fireEvent.click(screen.getByRole('button', { name: '‘출장 준비’ 임시저장 삭제' }));
    await waitFor(() => expect(mocks.deleteTemporaryDraft).toHaveBeenCalledWith(7));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('이 임시저장에 붙여 둔 첨부 파일은 다른 곳에서 쓰지 않으면 함께 지워집니다.'),
    }));
    expect(await screen.findByText(/붙여 둔 첨부 파일도 함께 지워졌습니다\. 필요하면 파일을 다시 골라 주세요\./)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '붙인 첨부 파일' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '다음' })); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(await screen.findByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(1));
    const [request, temporaryLink] = mocks.createDraft.mock.calls[0] ?? [];
    expect(request).not.toHaveProperty('atchFileSn');
    expect(temporaryLink).toBeUndefined();
  });

  it('지운 임시저장의 첨부가 다른 임시저장에도 붙어 있어 남으면 떼지 않는다', async () => {
    fileMocks.getFileList.mockResolvedValue([{ atchFileSn: 55, fileSn: 1, orignlFileNm: '예산안.xlsx', fileExtsn: 'xlsx', fileMg: 2048 }]);
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    mocks.getTemporaryDraft.mockResolvedValue({ ...DETAIL, atchFileSn: 55 });
    mocks.confirm.mockResolvedValue(true);
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '‘출장 준비’ 이어 쓰기' }));
    expect(await screen.findByRole('button', { name: '예산안.xlsx 내려받기' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '‘출장 준비’ 임시저장 삭제' }));
    expect(await screen.findByText('‘출장 준비’ 임시저장을 지웠습니다.')).toBeInTheDocument();
    expect(fileMocks.getFileList).toHaveBeenCalledWith(55, expect.objectContaining({ suppressErrorToast: true }));
    expect(screen.getByRole('region', { name: '붙인 첨부 파일' })).toHaveTextContent('예산안.xlsx');
  });

  describe('지운 임시저장의 첨부를 다시 확인할 때', () => {
    const BUDGET = { atchFileSn: 55, fileSn: 1, orignlFileNm: '예산안.xlsx', fileExtsn: 'xlsx', fileMg: 2048 };
    /** 화면의 첨부 목록 조회(signal 있음)는 늘 묶음을 돌려주고, 삭제 뒤 확인 조회(signal 없음)만 손으로 끝낸다. */
    const holdRecheck = () => {
      const recheck: { resolve?: (files: unknown[]) => void; reject?: (error: unknown) => void } = {};
      fileMocks.getFileList.mockImplementation((_sn: number, options?: { signal?: AbortSignal }) => options?.signal
        ? Promise.resolve([BUDGET])
        : new Promise((resolve, reject) => { recheck.resolve = resolve; recheck.reject = reject; }));
      return recheck;
    };
    const openAndDelete = async () => {
      mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
      mocks.getTemporaryDraft.mockResolvedValue({ ...DETAIL, atchFileSn: 55, stages: [{ kind: 'APPROVAL', approvers: [{ esntlId: 'BOSS', userNm: '김결재', eligible: true }] }] });
      mocks.confirm.mockResolvedValue(true);
      renderDialog();
      fireEvent.click(await screen.findByRole('button', { name: '‘출장 준비’ 이어 쓰기' }));
      expect(await screen.findByRole('button', { name: '예산안.xlsx 내려받기' })).toBeInTheDocument();
    };

    it('확인하는 동안에는 저장·다음을 막고, 확인하지 못하면(403·연결 실패) 첨부를 붙인 채 확인하지 못했다고 알린다', async () => {
      const recheck = holdRecheck();
      await openAndDelete();
      fireEvent.click(screen.getByRole('button', { name: '‘출장 준비’ 임시저장 삭제' }));
      await waitFor(() => expect(recheck.reject).toBeDefined());
      // 확인이 끝나기 전에 상신하면 수거된 묶음을 가리킬 수 있다.
      expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
      expect(screen.getByRole('button', { name: /기안 임시저장/ })).toBeDisabled();

      await act(async () => { recheck.reject?.(serverError(403, 'C006', '접근 권한이 없습니다.')); });
      expect(await screen.findByText(/붙여 둔 첨부 파일이 남았는지 확인하지 못했습니다\./)).toBeInTheDocument();
      expect(screen.getByRole('region', { name: '붙인 첨부 파일' })).toHaveTextContent('예산안.xlsx');
      expect(screen.getByRole('button', { name: '다음' })).toBeEnabled();
    });

    it('빈 목록이면 수거된 것으로 보고 떼되, 새로 고른 파일은 그대로 올려 상신한다', async () => {
      const recheck = holdRecheck();
      auth.user.permissions = ['APPROVAL_READ', 'APPROVAL_CREATE', 'FILE_UPLOAD'];
      fileMocks.uploadFiles.mockResolvedValue(900);
      await openAndDelete();
      fireEvent.change(screen.getByLabelText('파일 첨부 선택'), { target: { files: [new File(['x'], '새자료.pdf', { type: 'application/pdf' })] } });
      expect(await screen.findByText('새자료.pdf')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '‘출장 준비’ 임시저장 삭제' }));
      await waitFor(() => expect(recheck.resolve).toBeDefined());
      await act(async () => { recheck.resolve?.([]); });
      expect(await screen.findByText(/붙여 둔 첨부 파일도 함께 지워졌습니다\./)).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: '붙인 첨부 파일' })).not.toBeInTheDocument();
      expect(screen.getByText('새자료.pdf')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '다음' })); fireEvent.click(screen.getByRole('button', { name: '다음' }));
      fireEvent.click(await screen.findByRole('button', { name: '결재 상신' }));
      await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledTimes(1));
      expect(fileMocks.uploadFiles).toHaveBeenCalledWith([expect.objectContaining({ name: '새자료.pdf' })]);
      expect(mocks.createDraft.mock.calls[0]?.[0]).toMatchObject({ atchFileSn: 900 });
    });
  });

  it('삭제가 실패하면(다른 곳에서 이미 상신·삭제) 사유를 말하고 목록을 다시 읽어 사라진 행을 남기지 않는다', async () => {
    mocks.listTemporaryDrafts.mockResolvedValueOnce([SUMMARY]).mockResolvedValue([]);
    mocks.deleteTemporaryDraft.mockRejectedValueOnce(serverError(404, 'C006', '대상을 찾을 수 없습니다.'));
    mocks.confirm.mockResolvedValue(true);
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '‘출장 준비’ 임시저장 삭제' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('임시저장을 찾을 수 없습니다.');
    await waitFor(() => expect(screen.queryByRole('button', { name: '‘출장 준비’ 임시저장 삭제' })).not.toBeInTheDocument());
    expect(mocks.listTemporaryDrafts.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('복제 창에서 임시저장을 이어 쓰면 더는 복제한 문서라고 말하지 않는다 — 창 제목과 결재선 안내가 바뀐다', async () => {
    mocks.listTemporaryDrafts.mockResolvedValue([SUMMARY]);
    mocks.confirm.mockResolvedValue(true);
    mocks.getTemporaryDraft.mockResolvedValue({ ...DETAIL, stages: [{ kind: 'APPROVAL', approvers: [{ esntlId: 'BOSS', userNm: '김결재', eligible: true }] }] });
    renderDialog({ template: { ifmlAtrzSn: 50, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '복제한 기안', docCn: '복제 본문', stages: [] } });
    expect(await screen.findByRole('dialog', { name: '복제해서 새로 기안' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '‘출장 준비’ 이어 쓰기' }));
    await waitFor(() => expect(screen.getByLabelText('제목 (필수)')).toHaveValue('출장 준비'));

    expect(screen.getByRole('dialog', { name: '새 결재 기안' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByRole('button', { name: /1단계 결재자/ })).toBeInTheDocument();
    expect(screen.queryByText('복제한 문서의 결재선입니다. 결재자와 순서를 다시 확인해 주세요.')).not.toBeInTheDocument();
  });

  it('제목이 같은 임시저장은 이어 쓰기·삭제 버튼과 삭제 확인에 저장 시각을 붙여 가른다', async () => {
    mocks.listTemporaryDrafts.mockResolvedValue([
      { temporaryDraftSn: 11, docTtl: '', approverCount: 1, version: 0, mdfcnDt: '2026-10-03T09:30:00' },
      { temporaryDraftSn: 12, docTtl: '  ', approverCount: 0, version: 0, mdfcnDt: '2026-10-02T18:00:00' },
      SUMMARY,
    ]);
    renderDialog();
    expect(await screen.findByRole('button', { name: '‘제목 없는 기안 · 2026-10-03 09:30’ 이어 쓰기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '‘제목 없는 기안 · 2026-10-02 18:00’ 이어 쓰기' })).toBeInTheDocument();
    // 제목이 하나뿐인 임시저장은 종전처럼 제목만 쓴다.
    expect(screen.getByRole('button', { name: '‘출장 준비’ 이어 쓰기' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '‘제목 없는 기안 · 2026-10-02 18:00’ 임시저장 삭제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('‘제목 없는 기안 · 2026-10-02 18:00’ 임시저장을 지웁니다.'),
    })));
  });

  it('최종 확인은 신청일도 보인다 — 임시저장이 신청일을 저장하지 않으므로 상신 전에 다시 볼 수 있어야 한다', async () => {
    renderDialog(); await fillContent(); await pick(1, '김결재');
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const summary = await screen.findByText('신청일');
    expect(summary.closest('div')).toHaveTextContent('2026-09-16');
  });

  it('재상신과 기안 권한이 없는 사람에게는 임시저장을 보이지 않고 목록도 읽지 않는다', async () => {
    renderDialog({ resubmission: { ifmlAtrzSn: 88, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '반려된 문서', version: 7, stages: [] } });
    await screen.findByRole('combobox', { name: '업무 구분' });
    expect(screen.queryByRole('button', { name: '기안 임시저장' })).not.toBeInTheDocument();
    expect(mocks.listTemporaryDrafts).not.toHaveBeenCalled();
    cleanup();

    auth.user.permissions = ['APPROVAL_READ'];
    renderDialog(); await screen.findByRole('combobox', { name: '업무 구분' });
    expect(screen.queryByRole('button', { name: '기안 임시저장' })).not.toBeInTheDocument();
    expect(mocks.listTemporaryDrafts).not.toHaveBeenCalled();
  });

  it('APPROVAL_CREATE 만 있고 APPROVAL_READ 가 없으면 업무 구분 API 를 호출하지 않고 권한 안내를 보인다', async () => {
    auth.user.permissions = ['APPROVAL_CREATE'];
    renderDialog();
    expect(await screen.findByText('업무 구분을 조회할 권한(결재 조회)이 없어 새 결재를 기안할 수 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(mocks.getTaskTypes).not.toHaveBeenCalled();
  });
});

/**
 * 2026-10-04 D4 — 참조자. 결재하지 않고 읽기만 하는 사람을 상신·재상신·복제·임시저장에 함께 지정한다.
 * 참조자는 결재 권한이 아니라 결재 조회 권한·사용 중 여부로 고르고(서버의 referenceEligible), 같은 차수 결재선과 겹칠 수 없다.
 */
describe('ApprovalDraftDialog 참조자 (D4)', () => {
  // 최참조는 결재 권한이 없지만 결재 조회 권한이 있다. 정참조는 결재 조회 권한이 없다. 구참조는 이전 차수에 이미 지정된 참조자다.
  const REFEREE_PEOPLE = [...PEOPLE, ...[['READER', '최참조'], ['NOREAD', '정참조'], ['OLDREF', '구참조']].map(([esntlId, userNm]) => ({ esntlId, userNm, deptNm: '총무팀', absent: false }))];
  const profile = (id: string) => ({
    esntlId: id, eligible: id !== 'READER', ineligibleReason: id === 'READER' ? 'NO_PERMISSION' : undefined,
    referenceEligible: id !== 'NOREAD', referenceIneligibleReason: id === 'NOREAD' ? 'NO_READ_PERMISSION' : undefined,
  });
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    auth.user.permissions = ['APPROVAL_READ', 'APPROVAL_CREATE'];
    mocks.listTemporaryDrafts.mockResolvedValue([]);
    mocks.confirm.mockResolvedValue(false);
    mocks.getTaskTypes.mockResolvedValue([{ dtlCd: '01', dtlCdNm: '일반', useYn: 'Y' }]);
    mocks.getForms.mockResolvedValue([]);
    mocks.createDraft.mockResolvedValue(88); mocks.resubmit.mockResolvedValue(88);
    mocks.searchAssignableUsers.mockImplementation(async (keyword: string) => REFEREE_PEOPLE.filter(person => person.userNm!.includes(keyword)));
    mocks.getLineSuggestions.mockResolvedValue({ lines: [], otherLines: [], recentApprovers: [] });
    mocks.checkApprovers.mockImplementation(async (ids: string[]) => ids.map(profile));
    mocks.createTemporaryDraft.mockResolvedValue({ temporaryDraftSn: 7, version: 0, mdfcnDt: '2026-10-04T10:00:00' });
  });
  async function searchReferee(picker: HTMLElement, name: string) {
    fireEvent.change(within(picker).getByRole('textbox', { name: '참조자 이름 검색' }), { target: { value: name } });
    fireEvent.click(within(picker).getByRole('button', { name: '찾기' }));
    await within(picker).findByText(/명을 찾았습니다|찾는 사람이 없습니다/);
  }
  /** 참조자 피커를 펼쳐 한 사람을 넣고 접는다. */
  async function pickReferee(name: string) {
    fireEvent.click(screen.getByRole('button', { name: /^참조자 (선택|추가)$/ }));
    const picker = await screen.findByRole('group', { name: '참조자 고르기' });
    await searchReferee(picker, name);
    const candidate = await within(picker).findByRole('button', { name: new RegExp(`^${name}`) });
    await waitFor(() => expect(candidate).toBeEnabled());
    fireEvent.click(candidate);
    fireEvent.click(within(picker).getByRole('button', { name: '후보 목록 닫기' }));
  }

  it('참조자는 결재 권한이 아니라 결재 조회 권한으로 고르고, 결재선에 든 사람과 본인은 사유와 함께 막으며, 상신 본문에 실린다', async () => {
    renderDialog(); await fillContent(); await pick(1, '김결재');
    fireEvent.click(screen.getByRole('button', { name: '참조자 선택' }));
    expect(screen.getByRole('button', { name: '참조자 선택' })).toHaveAttribute('aria-expanded', 'true');
    const picker = await screen.findByRole('group', { name: '참조자 고르기' });
    await searchReferee(picker, '참조');
    // 결재 조회 권한이 없으면 사유와 함께 막는다. 그 판정이 온 뒤에도 결재 권한만 없는 사람은 고를 수 있다.
    await waitFor(() => expect(within(picker).getByRole('button', { name: /^정참조.*결재 조회 권한 없음/ })).toBeDisabled());
    expect(within(picker).getByRole('button', { name: /^최참조/ })).toBeEnabled();
    expect(within(picker).getByRole('button', { name: /^최참조/ })).not.toHaveTextContent('결재 권한 없음');
    await searchReferee(picker, '김결재');
    expect(within(picker).getByRole('button', { name: /^김결재.*결재선에 있습니다/ })).toBeDisabled();
    await searchReferee(picker, '홍기안');
    expect(within(picker).getByRole('button', { name: /^홍기안.*본인/ })).toBeDisabled();
    await searchReferee(picker, '최참조');
    fireEvent.click(await within(picker).findByRole('button', { name: /^최참조/ }));
    expect(within(screen.getByRole('list', { name: '참조자' })).getByText(/최참조/)).toBeInTheDocument();
    expect(screen.getByText('참조자 1/20명')).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole('button', { name: '후보 목록 닫기' }));

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const preview = screen.getByRole('region', { name: '상신 참조자 미리보기' });
    expect(preview).toHaveTextContent('참조자 · 읽기만 함 (1명)');
    expect(preview).toHaveTextContent('이번 차수 지정: 최참조');
    expect(screen.getByText(/지정은 되돌릴 수 없으며, 참조자는 문서가 반려·회수되어도, 다음 차수에도/)).toBeInTheDocument();
    await waitFor(() => expect(mocks.checkApprovers).toHaveBeenCalledWith(['READER']));
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith({
      taskSeCd: '01', docTtl: '출장 승인 요청', docCn: '출장 일정과 예산을 확인해 주세요.', formSeCd: '', formValues: [], reqYmd: '20260916',
      stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }], references: ['READER'],
    }));
  });

  it('참조자로 고른 사람은 결재선 피커에서 막고, 가져온 결재선에 든 참조자는 참조자에서 빼며 그 사실을 알린다', async () => {
    mocks.getLineSuggestions.mockResolvedValue({ lines: [{ taskSeCd: '01', taskSeNm: '일반', useCount: 2, stages: [
      { kind: 'APPROVAL', approvers: [{ esntlId: 'BOSS', userNm: '김결재', eligible: true }, { esntlId: 'PEER', userNm: '이합의', eligible: true }] },
    ] }], otherLines: [], recentApprovers: [] });
    renderDialog(); await fillContent();
    await pickReferee('이합의');
    fireEvent.click(screen.getByRole('button', { name: '1단계 결재자 선택' }));
    const linePicker = await screen.findByRole('group', { name: '1단계 결재자 고르기' });
    await search(linePicker, '이합의');
    expect(within(linePicker).getByRole('button', { name: /^이합의.*참조자로 지정되어 있습니다/ })).toBeDisabled();
    fireEvent.click(within(linePicker).getByRole('button', { name: '후보 목록 닫기' }));

    fireEvent.click(await screen.findByRole('button', { name: /일반 결재선 가져오기/ }));
    expect(screen.getByRole('list', { name: '1단계 결재자' })).toHaveTextContent('이합의');
    expect(screen.queryByRole('list', { name: '참조자' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('결재선에 든 이합의는 참조자에서 뺐습니다.');
  });

  it('최종 확인에서 지정할 수 없게 된 참조자가 있으면 이름과 사유를 밝히고 상신을 막는다', async () => {
    // 고를 때는 참조자가 될 수 있었는데 상신 직전에 결재 조회 권한이 회수된 경우다.
    let revoked = false;
    mocks.checkApprovers.mockImplementation(async (ids: string[]) => ids.map(id => (revoked && id === 'READER'
      ? { ...profile(id), userNm: '최참조', referenceEligible: false, referenceIneligibleReason: 'NO_READ_PERMISSION' }
      : profile(id))));
    renderDialog(); await fillContent(); await pick(1, '김결재'); await pickReferee('최참조');
    revoked = true;
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByText(/참조자로 지정할 수 없는 사람이 있습니다: 최참조\(결재 조회 권한 없음\)\. ‘이전’ 으로 돌아가 참조자에서 빼 주세요\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '결재 상신' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: '결재 기안 폼' }));
    expect(mocks.createDraft).not.toHaveBeenCalled();

    // 참조자에서 빼면 다시 확인하고 상신할 수 있다.
    fireEvent.click(screen.getByRole('button', { name: '이전' }));
    fireEvent.click(screen.getByRole('button', { name: '최참조 참조자에서 제외' }));
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '결재 상신' })).toBeEnabled());
  });

  it('서버의 참조자 칸 오류는 결재선 단계에 남는다 — 내용 작성 단계로 튀지 않는다', async () => {
    mocks.createDraft.mockRejectedValueOnce({ response: { status: 400, data: { errors: [{ field: 'references', message: '참조자는 최대 20명입니다.' }] } } });
    renderDialog(); await fillContent(); await pick(1, '김결재'); await pickReferee('최참조');
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    expect(await screen.findByRole('heading', { name: '결재선 지정' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '내용 작성' })).not.toBeInTheDocument();
    expect(screen.getAllByText('참조자는 최대 20명입니다.').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '참조자 추가' })).toHaveAttribute('aria-invalid', 'true');
  });

  it('임시저장은 참조자를 함께 저장하고, 이어 쓰면 참조자를 채우며 지금 지정할 수 없는 참조자를 사유와 함께 밝힌다', async () => {
    renderDialog(); await fillContent(); await pick(1, '김결재'); await pickReferee('최참조');
    fireEvent.click(screen.getByRole('button', { name: '기안 임시저장' }));
    await waitFor(() => expect(mocks.createTemporaryDraft).toHaveBeenCalledWith({
      taskSeCd: '01', docTtl: '출장 승인 요청', docCn: '출장 일정과 예산을 확인해 주세요.', formSeCd: '', formValues: [],
      stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }], references: ['READER'],
    }));
    cleanup();

    const summary = { temporaryDraftSn: 9, taskSeCd: '01', docTtl: '참조 있는 기안', approverCount: 1, referenceCount: 2, version: 4, mdfcnDt: '2026-10-04T09:00:00' };
    mocks.listTemporaryDrafts.mockResolvedValue([summary]);
    mocks.getTemporaryDraft.mockResolvedValue({ ...summary, docCn: '', stages: [{ kind: 'APPROVAL', approvers: [{ esntlId: 'BOSS', userNm: '김결재', eligible: true }] }],
      // 사용 중이 아닌 계정은 서버가 이름을 싣지 않는다.
      references: [{ esntlId: 'READER', userNm: '최참조', eligible: false, referenceEligible: true }, { esntlId: 'GONE', eligible: false, referenceEligible: false, referenceIneligibleReason: 'INACTIVE' }] });
    renderDialog();
    expect(await screen.findByText(/참조 있는 기안 · 결재자 1명 · 참조자 2명 · 2026-10-04 09:00/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '‘참조 있는 기안’ 이어 쓰기' }));
    expect(await screen.findByText(/참조자로 지정할 수 없는 사람이 있습니다: 알 수 없는 사용자\(사용 중이 아닌 계정\)\. 참조자에서 빼 주세요\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const referees = screen.getByRole('list', { name: '참조자' });
    expect(referees).toHaveTextContent('최참조');
    expect(referees).toHaveTextContent('알 수 없는 사용자');
    expect(referees).not.toHaveTextContent('GONE');
  });

  it('이어 쓴 임시저장의 참조자가 본인이거나 결재선과 겹치면 결재선 단계에서 막는다 — 피커를 거치지 않은 참조자도 같은 규칙이다', async () => {
    const summary = { temporaryDraftSn: 9, taskSeCd: '01', docTtl: '겹치는 기안', approverCount: 1, referenceCount: 1, version: 4, mdfcnDt: '2026-10-04T09:00:00' };
    const stages = [{ kind: 'APPROVAL', approvers: [{ esntlId: 'BOSS', userNm: '김결재', eligible: true }] }];
    mocks.listTemporaryDrafts.mockResolvedValue([summary]);
    mocks.getTemporaryDraft.mockResolvedValue({ ...summary, docCn: '', stages, references: [{ esntlId: 'DRAFTER', userNm: '홍기안', referenceEligible: false, referenceIneligibleReason: 'SELF' }] });
    const first = renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '‘겹치는 기안’ 이어 쓰기' }));
    await waitFor(() => expect(screen.getByLabelText('제목 (필수)')).toHaveValue('겹치는 기안'));
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('자신을 참조자로 지정할 수 없습니다.');
    expect(screen.getByRole('heading', { name: '결재선 지정' })).toBeInTheDocument();
    first.unmount();

    mocks.getTemporaryDraft.mockResolvedValue({ ...summary, docCn: '', stages, references: [{ esntlId: 'BOSS', userNm: '김결재', referenceEligible: true }] });
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '‘겹치는 기안’ 이어 쓰기' }));
    await waitFor(() => expect(screen.getByLabelText('제목 (필수)')).toHaveValue('겹치는 기안'));
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('결재선에 있는 사람은 참조자로 지정할 수 없습니다.');
    expect(screen.getByRole('heading', { name: '결재선 지정' })).toBeInTheDocument();
    expect(mocks.createDraft).not.toHaveBeenCalled();
  });

  it('재상신은 이전 참조자를 미리 채우지 않고 다시 지정하게 하며, 빼도 계속 읽는다고 말한다 — 한 명이라도 지정하면 그 차수에는 결재자가 참조자를 더할 수 없다', async () => {
    // 2차를 고쳐 3차로 올린다. 구참조는 2차에, 초참조는 1차에만 지정됐다(참조는 차수마다 기록된다).
    const resubmission = { ifmlAtrzSn: 88, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '반려된 문서', docCn: '', version: 7, aprvYn: 'R', atrzCycl: 2,
      stages: [{ order: 1, kind: 'APPROVAL' as const, status: 'REJECTED' as const, approvers: [{ userId: 'BOSS', userNm: '김결재', status: 'REJECTED' as const }] }],
      references: [
        { userId: 'OLDREF', userNm: '구참조', deptNm: '총무팀', atrzCycl: 2, designator: 'DRAFTER' as const },
        { userId: 'EARLY', userNm: '초참조', deptNm: '총무팀', atrzCycl: 1, designator: 'DRAFTER' as const },
      ] };
    const first = renderDialog({ resubmission });
    await screen.findByRole('combobox', { name: '업무 구분' }); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    // 미리 채우면 기안자가 고르지 않았는데도 '기안자가 지정한 차수' 가 되어 결재자가 참조자를 더할 수 없게 된다(D4 규칙 3).
    expect(screen.queryByRole('list', { name: '참조자' })).not.toBeInTheDocument();
    expect(screen.getByText('이번 차수에 지정할 참조자가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText(/이번 차수에 참조자를 한 명이라도 지정하면 이 차수에는 결재자가 참조자를 더할 수 없습니다\./)).toBeInTheDocument();
    const earlier = screen.getByRole('list', { name: '계속 읽는 이전 참조자' });
    expect(earlier).toHaveTextContent('구참조 · 총무팀 · 2차 지정');
    expect(earlier).toHaveTextContent('초참조 · 총무팀 · 1차 지정');
    expect(screen.getByText('참조자 2/20명 · 이번 차수 0명')).toBeInTheDocument();

    // 다시 지정했다가 빼면 열람을 회수하는 것처럼 말하지 않는다 — 이전 참조자 목록으로 돌아간다.
    fireEvent.click(screen.getByRole('button', { name: '구참조 이번 차수 참조자로 다시 지정' }));
    expect(screen.getByRole('list', { name: '참조자' })).toHaveTextContent('구참조');
    fireEvent.click(screen.getByRole('button', { name: '구참조 참조자에서 제외' }));
    expect(screen.getByRole('status')).toHaveTextContent('구참조를 이번 차수 참조자에서 뺐습니다. 이미 참조된 사람이라 이 문서는 계속 읽습니다.');
    expect(screen.getByRole('list', { name: '계속 읽는 이전 참조자' })).toHaveTextContent('구참조');
    fireEvent.click(screen.getByRole('button', { name: '초참조 이번 차수 참조자로 다시 지정' }));
    await pickReferee('최참조');
    expect(screen.getByText('참조자 3/20명 · 이번 차수 2명')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    const preview = screen.getByRole('region', { name: '상신 참조자 미리보기' });
    expect(preview).toHaveTextContent('참조자 · 읽기만 함 (3명)');
    expect(preview).toHaveTextContent('계속 읽는 이전 참조자: 구참조');
    fireEvent.click(screen.getByRole('button', { name: '새 차수로 재상신' }));
    await waitFor(() => expect(mocks.resubmit).toHaveBeenCalledWith(88, expect.objectContaining({ references: ['EARLY', 'READER'], version: 7 })));
    first.unmount();

    // 문서에 이미 20명이 참조돼 있으면 처음 지정하는 사람은 더할 수 없지만, 이전 참조자를 다시 지정하는 것은 자리를 더 차지하지 않는다.
    renderDialog({ resubmission: { ...resubmission, references: Array.from({ length: 20 }, (_, index) => ({ userId: `R${index}`, userNm: `참조${index}`, atrzCycl: 1 })) } });
    await screen.findByRole('combobox', { name: '업무 구분' }); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(screen.getByText('참조자 20/20명 · 이번 차수 0명')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '참조자 선택' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '참조0 이번 차수 참조자로 다시 지정' }));
    expect(screen.getByRole('list', { name: '참조자' })).toHaveTextContent('참조0');
    expect(screen.getByText('참조자 20/20명 · 이번 차수 1명')).toBeInTheDocument();
    cleanup();

    // 피커에서도 같다 — 마지막 자리를 채운 뒤에도 이미 참조된 사람은 고를 수 있고, 처음 참조되는 사람은 막힌다.
    const eighteen = Array.from({ length: 18 }, (_, index) => ({ userId: `R${index}`, userNm: `참조${index}`, atrzCycl: 1 }));
    renderDialog({ resubmission: { ...resubmission, references: [{ userId: 'OLDREF', userNm: '구참조', atrzCycl: 1 }, ...eighteen] } });
    await screen.findByRole('combobox', { name: '업무 구분' }); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '참조자 선택' }));
    const fullPicker = await screen.findByRole('group', { name: '참조자 고르기' });
    await searchReferee(fullPicker, '최참조');
    const newcomer = await within(fullPicker).findByRole('button', { name: /^최참조/ });
    await waitFor(() => expect(newcomer).toBeEnabled());
    fireEvent.click(newcomer);
    expect(screen.getByText('참조자 20/20명 · 이번 차수 1명')).toBeInTheDocument();
    await searchReferee(fullPicker, '이합의');
    expect(within(fullPicker).getByRole('button', { name: /^이합의.*지정 한도에 도달했습니다/ })).toBeDisabled();
    await searchReferee(fullPicker, '구참조');
    await waitFor(() => expect(within(fullPicker).getByRole('button', { name: /^구참조/ })).toBeEnabled());
  });

  it('복제한 문서의 참조자가 모두 결재선·본인과 겹쳐 하나도 가져오지 못하면 가져왔다고 말하지 않는다', async () => {
    const template = { ifmlAtrzSn: 5, taskSeCd: '01', aplcntId: 'DRAFTER', docTtl: '지난 출장', docCn: '지난 본문',
      stages: [{ order: 1, kind: 'APPROVAL', status: 'APPROVED', approvers: [{ userId: 'BOSS', userNm: '김결재', status: 'APPROVED' }] }],
      references: [{ userId: 'BOSS', userNm: '김결재', atrzCycl: 1 }, { userId: 'DRAFTER', userNm: '홍기안', atrzCycl: 1 }] };
    renderDialog({ template: template as never });
    await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(screen.queryByText(/복제한 문서의 참조자/)).not.toBeInTheDocument();
    expect(screen.getByText('참조자를 지정하지 않았습니다.')).toBeInTheDocument();
  });

  it('복제하면 참조자를 결재선처럼 가져오되 복제한 결재선에 든 사람과 본인은 빼고, 상신 본문에 싣는다', async () => {
    const template = { ifmlAtrzSn: 5, taskSeCd: '01', aplcntId: 'DRAFTER', docTtl: '지난 출장', docCn: '지난 본문',
      stages: [{ order: 1, kind: 'APPROVAL', status: 'APPROVED', approvers: [{ userId: 'BOSS', userNm: '김결재', status: 'APPROVED' }] }],
      references: [{ userId: 'READER', userNm: '최참조', atrzCycl: 1 }, { userId: 'BOSS', userNm: '김결재', atrzCycl: 1 }, { userId: 'DRAFTER', userNm: '홍기안', atrzCycl: 1 }] };
    renderDialog({ template: template as never });
    await screen.findByRole('combobox', { name: '업무 구분' });
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    // 원 문서 참조자 셋 중 결재선(BOSS)·본인(DRAFTER)을 빼고 실제로 가져온 1명만 말한다.
    expect(screen.getByText('복제한 문서의 참조자 1명을 가져왔습니다. 참조자는 상신할 때 다시 확인합니다.')).toBeInTheDocument();
    const referees = screen.getByRole('list', { name: '참조자' });
    expect(within(referees).getAllByRole('listitem')).toHaveLength(1);
    expect(referees).toHaveTextContent('최참조');
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    fireEvent.click(screen.getByRole('button', { name: '결재 상신' }));
    await waitFor(() => expect(mocks.createDraft).toHaveBeenCalledWith(expect.objectContaining({ stages: [{ kind: 'APPROVAL', approverIds: ['BOSS'] }], references: ['READER'] })));
  });

  /**
   * [2026-10-16 GAP-COMPOSE-001] 알림 기능이 없는 구성에서는 참조자 안내(도움말·이전 참조자·최종 확인)가 알림을 말하지 않는다. 서버
   * 동작은 그대로다. 알림이 있는 구성의 문장은 종전과 같다 — 글자 그대로 대조한다.
   */
  it.each([
    [true,
      '참조자는 결재하지 않고 문서를 읽기만 합니다. 지정하면 참조 알림을 끄지 않은 사람에게 알림이 가고, 문서가 승인·반려·회수되어도 계속 읽을 수 있으며 지정은 되돌릴 수 없습니다. 결재 조회 권한이 있는 사용 중인 사람을 결재선과 겹치지 않게 한 문서에 20명까지 지정할 수 있습니다.',
      '이번 차수에 지정하지 않았지만 이 문서를 계속 읽는 참조자입니다. 다시 지정하면 이번 차수의 최종 결과 알림도 갑니다(참조 알림을 끈 사람 제외).',
      '이번 차수에 지정한 참조자는 이 차수가 최종 승인·반려되면 알림을 받고, 이 문서에 처음 지정되는 사람은 상신할 때도 알림을 받습니다(참조 알림을 끈 사람 제외). 지정은 되돌릴 수 없으며, 참조자는 문서가 반려·회수되어도, 다음 차수에도 결재 의견과 처리 이력을 포함한 이 문서의 모든 내용을 계속 읽습니다.'],
    [false,
      '참조자는 결재하지 않고 문서를 읽기만 합니다. 지정하면 문서가 승인·반려·회수되어도 계속 읽을 수 있으며 지정은 되돌릴 수 없습니다. 결재 조회 권한이 있는 사용 중인 사람을 결재선과 겹치지 않게 한 문서에 20명까지 지정할 수 있습니다.',
      '이번 차수에 지정하지 않았지만 이 문서를 계속 읽는 참조자입니다.',
      '지정은 되돌릴 수 없으며, 참조자는 문서가 반려·회수되어도, 다음 차수에도 결재 의견과 처리 이력을 포함한 이 문서의 모든 내용을 계속 읽습니다.'],
  ])('참조자 안내는 알림 기능이 있을 때만 알림을 말한다(알림 %s)', async (notifies, help, earlierNote, warning) => {
    channels.notification = notifies;
    const resubmission = { ifmlAtrzSn: 88, aplcntId: 'DRAFTER', taskSeCd: '01', docTtl: '반려된 문서', docCn: '', version: 7, aprvYn: 'R', atrzCycl: 2,
      stages: [{ order: 1, kind: 'APPROVAL' as const, status: 'REJECTED' as const, approvers: [{ userId: 'BOSS', userNm: '김결재', status: 'REJECTED' as const }] }],
      references: [{ userId: 'OLDREF', userNm: '구참조', deptNm: '총무팀', atrzCycl: 2, designator: 'DRAFTER' as const }] };
    renderDialog({ resubmission });
    await screen.findByRole('combobox', { name: '업무 구분' }); fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(document.getElementById('approval-referee-help')?.textContent).toBe(help);
    expect(screen.getByRole('list', { name: '계속 읽는 이전 참조자' }).previousElementSibling?.textContent).toBe(earlierNote);
    if (!notifies) expect(screen.getByRole('dialog')).not.toHaveTextContent(/알림/);

    fireEvent.click(screen.getByRole('button', { name: '구참조 이번 차수 참조자로 다시 지정' }));
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(screen.getByText(warning)).toBeInTheDocument();
    if (!notifies) expect(screen.getByRole('dialog')).not.toHaveTextContent(/알림/);
  });

  it('임시저장 삭제 확인 중 권한이 회수되면 AbortSignal 을 중단하고 삭제 API 를 호출하지 않는다', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveConfirm!: (value: boolean) => void;
    mocks.listTemporaryDrafts.mockResolvedValue([{ temporaryDraftSn: 501, docTtl: '삭제 대상 초안', version: 1, mdfcnDt: '2026-10-03T01:00:00Z' }]);
    mocks.confirm.mockImplementationOnce((options: { signal?: AbortSignal }) => {
      capturedSignal = options.signal;
      return new Promise<boolean>((resolve) => { resolveConfirm = resolve; });
    });
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ApprovalDraftDialog isOpen onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /삭제 대상 초안.*삭제/ }));
    await waitFor(() => expect(capturedSignal?.aborted).toBe(false));

    auth.user.permissions = ['APPROVAL_READ'];
    auth.user.authorizationVersion = 'test-v2';
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ApprovalDraftDialog isOpen onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(capturedSignal?.aborted).toBe(true));
    await act(async () => { resolveConfirm(true); });
    expect(mocks.deleteTemporaryDraft).not.toHaveBeenCalled();
  });

  it('임시저장 상세 응답 대기 중 권한 버전이 바뀌면 늦은 응답으로 폼을 덮어쓰지 않는다', async () => {
    let resolveDraft!: (value: Record<string, unknown>) => void;
    mocks.listTemporaryDrafts.mockResolvedValue([{ temporaryDraftSn: 502, docTtl: '이전 계정 초안', version: 1, mdfcnDt: '2026-10-03T01:00:00Z' }]);
    mocks.getTemporaryDraft.mockReturnValueOnce(new Promise((resolve) => { resolveDraft = resolve; }));
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ApprovalDraftDialog isOpen onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );

    const titleInput = await screen.findByLabelText('제목 (필수)');
    fireEvent.click(await screen.findByRole('button', { name: /이전 계정 초안.*이어 쓰기/ }));
    await waitFor(() => expect(mocks.getTemporaryDraft).toHaveBeenCalledWith(502));

    auth.user.authorizationVersion = 'test-v3';
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ApprovalDraftDialog isOpen onClose={vi.fn()} onCreated={vi.fn()} />
      </QueryClientProvider>,
    );
    await act(async () => {
      resolveDraft({ temporaryDraftSn: 502, version: 1, taskSeCd: '01', docTtl: '덮어쓰면 안 되는 제목', docCn: '비밀 본문', stages: [], references: [] });
    });

    expect(titleInput).toHaveValue('');
    expect(screen.queryByDisplayValue('덮어쓰면 안 되는 제목')).not.toBeInTheDocument();
  });
});
