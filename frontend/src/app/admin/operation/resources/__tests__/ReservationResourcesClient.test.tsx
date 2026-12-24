import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReservationServiceModule from '@/services/business/reservation/reservationService';
import ReservationResourcesClient from '../ReservationResourcesClient';

const mocks = vi.hoisted(() => ({ permissions: [] as string[], getResources: vi.fn(), createResource: vi.fn(), updateResource: vi.fn(), toast: vi.fn(), confirm: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'manager', authorizationVersion: '1', permissions: mocks.permissions } }),
  useOptionalAuth: () => ({ user: { id: 'manager', authorizationVersion: '1', permissions: mocks.permissions } }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/reservation/reservationService', async (load) => ({
  ...await load<typeof ReservationServiceModule>(),
  reservationService: { getResources: mocks.getResources, createResource: mocks.createResource, updateResource: mocks.updateResource },
}));

const VAN = { rsrcSn: 9, version: 2, rsrcSeCd: 'VHCL', rsrcNm: '승합차 12가3456', rsrcPstnNm: '지하 1층', actcNope: 11, rsrcExpln: '', useYn: 'Y' };
const field = (name: RegExp) => within(screen.getByRole('dialog')).getByLabelText(name);
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ReservationResourcesClient /></QueryClientProvider>,
);

describe('예약 자원 관리', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
    mocks.permissions = ['RSRC_READ', 'RSRC_CREATE', 'RSRC_UPDATE'];
    mocks.getResources.mockResolvedValue({ list: [VAN], total: 1 });
  });

  it('등록은 한 번만 보내고, 같은 이름이 있으면 까닭을 알리고 입력을 남긴다', async () => {
    let reject!: (reason: unknown) => void;
    mocks.createResource.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: '예약 자원 등록' }));
    fireEvent.change(field(/^이름/), { target: { value: ' 소회의실 ' } });
    fireEvent.change(field(/^수용 인원/), { target: { value: '6' } });
    const save = screen.getByRole('button', { name: '등록' });

    act(() => { fireEvent.click(save); fireEvent.click(save); });

    await waitFor(() => expect(mocks.createResource).toHaveBeenCalledTimes(1));
    expect(mocks.createResource).toHaveBeenCalledWith({ rsrcSeCd: 'ROOM', rsrcNm: '소회의실', rsrcPstnNm: '', actcNope: 6, rsrcExpln: '', useYn: 'Y' });
    expect(save).toBeDisabled();
    await act(async () => reject(Object.assign(new Error('dup'), { isAxiosError: true, response: { status: 409, data: { message: '같은 이름의 회의실이 있습니다.' } } })));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('같은 이름의 회의실이 있습니다.', 'error'));
    expect(field(/^이름/)).toHaveValue(' 소회의실 ');
    expect(mocks.createResource).toHaveBeenCalledTimes(1);
  });

  it('빈 이름과 0명은 보내지 않고, 비운 수용 인원은 받는다', async () => {
    mocks.createResource.mockResolvedValue(undefined);
    show();
    fireEvent.click(await screen.findByRole('button', { name: '예약 자원 등록' }));
    fireEvent.change(field(/^수용 인원/), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '등록' }));

    expect(await screen.findAllByText('이름을 입력하세요.')).not.toHaveLength(0);
    expect(screen.getAllByText('수용 인원은 1명 이상이어야 합니다.')).not.toHaveLength(0);
    expect(mocks.createResource).not.toHaveBeenCalled();

    fireEvent.change(field(/^이름/), { target: { value: '소회의실' } });
    fireEvent.change(field(/^수용 인원/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '등록' }));
    await waitFor(() => expect(mocks.createResource).toHaveBeenCalledWith(expect.objectContaining({ rsrcNm: '소회의실', actcNope: undefined })));
  });

  it('수정은 구분을 잠그고 연 버전으로 보낸다', async () => {
    mocks.updateResource.mockResolvedValue(undefined);
    show();
    fireEvent.click(await screen.findByRole('button', { name: '승합차 12가3456 수정' }));
    expect(field(/^구분/)).toBeDisabled();
    expect(field(/^구분/)).toHaveValue('VHCL');
    fireEvent.change(field(/^사용 여부/), { target: { value: 'N' } });
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.updateResource).toHaveBeenCalledWith(9, expect.objectContaining({ rsrcSeCd: 'VHCL', useYn: 'N', version: 2 })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('조회만 맡은 사람에게는 등록과 수정이 없다', async () => {
    mocks.permissions = ['RSRC_READ'];
    show();
    expect(await screen.findByText('승합차 12가3456')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /등록|수정/ })).not.toBeInTheDocument();
  });
});
