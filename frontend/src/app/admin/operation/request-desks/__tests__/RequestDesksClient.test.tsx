import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failure } from '@/components/business/workrequest/__tests__/work-request-fixture';
import type * as WorkRequestServiceModule from '@/services/business/workrequest/workRequestService';
import RequestDesksClient from '../RequestDesksClient';

const mocks = vi.hoisted(() => ({ permissions: [] as string[], picked: { esntlId: 'H9', userNm: '새 담당자' }, getManagedDesks: vi.fn(), getManagedDesk: vi.fn(), createDesk: vi.fn(), updateDesk: vi.fn(), toast: vi.fn(), confirm: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'admin', esntlId: 'ME', authorizationVersion: '1', permissions: mocks.permissions } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/user-picker', () => ({
  UserPicker: ({ isOpen, onSelect }: { isOpen: boolean; onSelect: (user: typeof mocks.picked) => void }) => (isOpen ? <button type="button" onClick={() => onSelect(mocks.picked)}>고르기</button> : null),
}));
vi.mock('@/services/business/workrequest/workRequestService', async (load) => ({ ...await load<typeof WorkRequestServiceModule>(), workRequestService: mocks }));

const DETAIL = { dmndCnterSn: 1, version: 5, dmndCnterNm: '전산 지원', dmndCnterExpln: '자산 번호를 적어 주세요.', useYn: 'Y',
  handlers: [{ picId: 'H1', picNm: '박담당', ready: true }, { picId: 'H2', picNm: '이담당', ready: false }],
  changes: [{ chgTypeCd: 'ADD', picNm: '이담당', changedByNm: null, crtDt: '2026-12-25T09:00:00' }] };
let client: QueryClient;
const show = () => render(<QueryClientProvider client={client}><RequestDesksClient /></QueryClientProvider>);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('요청 창구 관리', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
    mocks.permissions = ['DMND_CNTER_READ', 'DMND_CNTER_CREATE', 'DMND_CNTER_UPDATE'];
    mocks.picked = { esntlId: 'H9', userNm: '새 담당자' };
    mocks.getManagedDesks.mockResolvedValue({ total: 2, list: [
      { dmndCnterSn: 1, dmndCnterNm: '전산 지원', useYn: 'Y', handlerCount: 2, readyCount: 1, openCount: 4 },
      { dmndCnterSn: 2, dmndCnterNm: '시설 관리', useYn: 'N', handlerCount: 1, readyCount: 0, openCount: 0 },
    ] });
    mocks.getManagedDesk.mockResolvedValue(DETAIL);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  it('건수와 처리할 담당자가 없는 창구를 보이고, 권한이 없으면 등록·수정 단추가 없다', async () => {
    mocks.permissions = ['DMND_CNTER_READ'];
    show();
    const row = (await screen.findByRole('button', { name: '시설 관리 보기' })).closest('tr') as HTMLElement;
    expect(within(row).getByText('처리할 담당자 없음')).toBeInTheDocument();
    expect(within(row).getByText('사용 안 함')).toBeInTheDocument();
    expect(screen.getByText('4건')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /수정|등록/ })).not.toBeInTheDocument();
  });

  it('조회 권한만 있으면 담당자와 변경 기록을 읽기만 한다', async () => {
    mocks.permissions = ['DMND_CNTER_READ'];
    show();
    fireEvent.click(await screen.findByRole('button', { name: '전산 지원 보기' }));
    await screen.findByText('자산 번호를 적어 주세요.');
    const dialog = screen.getByRole('dialog', { name: '요청 창구 정보' });
    const handlers = within(within(dialog).getByRole('list', { name: '담당자 목록' })).getAllByRole('listitem');
    expect(handlers.map((handler) => handler.textContent)).toEqual(['박담당', '이담당처리할 수 없음']);
    expect(within(dialog).getByText('삭제된 사용자님이 이담당님을 넣었습니다.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /저장|빼기|추가/ })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getAllByRole('button', { name: '닫기' })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('자기 자신은 고를 수 없고, 담당자를 정해야 등록된다', async () => {
    mocks.createDesk.mockResolvedValue(9);
    show();
    await screen.findByRole('button', { name: '시설 관리 수정' });
    press('요청 창구 등록');
    expect(screen.getByRole('group', { name: /^담당자 \(0명\).*필수$/ })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: /^창구 이름/ }), { target: { value: ' 총무 지원 ' } });
    press('등록');
    expect(await screen.findAllByText('담당자를 한 명 이상 정하세요.')).not.toHaveLength(0);
    expect(mocks.createDesk).not.toHaveBeenCalled();

    press('담당자 추가');
    mocks.picked = { esntlId: 'ME', userNm: '나' };
    press('고르기');
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('자기 자신은'), 'info');
    expect(screen.queryByRole('list', { name: '담당자 목록' })).not.toBeInTheDocument();
    mocks.picked = { esntlId: 'H9', userNm: '새 담당자' };
    press('고르기');
    press('고르기');
    expect(within(screen.getByRole('list', { name: '담당자 목록' })).getAllByRole('listitem')).toHaveLength(1);
    let finish!: () => void;
    mocks.createDesk.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    press('등록');
    await waitFor(() => expect(mocks.createDesk).toHaveBeenCalledWith({ dmndCnterNm: '총무 지원', dmndCnterExpln: '', handlerIds: ['H9'], useYn: 'Y' }));
    expect(screen.getByLabelText(/^안내글/), '저장하는 동안 고친 내용은 함께 사라진다').toBeDisabled();
    await act(async () => finish());
  });

  it('고칠 때는 지금 상태로 열고, 거절되면 고치던 내용을 남긴 채 처음 읽은 버전으로만 저장한다', async () => {
    mocks.updateDesk.mockRejectedValue(failure(409, '진행 중인 요청을 맡고 있어 뺄 수 없는 담당자가 있습니다: 박담당.'));
    show();
    await screen.findByRole('button', { name: '시설 관리 수정' });
    press('전산 지원 수정');
    expect(await screen.findByText('처리할 수 없음')).toBeInTheDocument();
    expect(screen.getByText('삭제된 사용자님이 이담당님을 넣었습니다.')).toBeInTheDocument();
    press('박담당 빼기');
    fireEvent.change(screen.getByLabelText(/^안내글/), { target: { value: '새 안내' } });
    mocks.getManagedDesk.mockResolvedValue({ ...DETAIL, version: 6, dmndCnterExpln: '남이 고친 안내' });
    press('수정 저장');
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('박담당'), 'error'));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByLabelText(/^안내글/)).toHaveValue('새 안내');
    press('수정 저장');
    await waitFor(() => expect(mocks.updateDesk).toHaveBeenCalledTimes(2));
    expect(mocks.updateDesk).toHaveBeenLastCalledWith(1, { dmndCnterNm: '전산 지원', dmndCnterExpln: '새 안내', handlerIds: ['H2'], useYn: 'Y', version: 5 });
  });
});
