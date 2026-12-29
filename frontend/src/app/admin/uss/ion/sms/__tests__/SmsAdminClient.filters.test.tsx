import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageResponse } from '@/types/foundation/system';
import type { SmsDto } from '@/services/foundation/operation/SmsAdminService';

const mocks = vi.hoisted(() => ({
  query: '',
  getSmsList: vi.fn(),
  getDeliveryStatus: vi.fn(),
  replace: vi.fn(),
}));

vi.mock('@/services/foundation/operation/SmsAdminService', () => ({
  smsAdminService: {
    getSmsList: mocks.getSmsList,
    getDeliveryStatus: mocks.getDeliveryStatus,
    getSmsRecipients: vi.fn(),
    sendSms: vi.fn(),
  },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/uss/ion/sms',
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/AuthContext', () => {
  const current = () => ({ user: { permissions: ['SMS_READ', 'SMS_SEND'], authorizationVersion: 'v1' } });
  return { useAuth: current, useOptionalAuth: current };
});

import SmsAdminClient from '../SmsAdminClient';

function renderSms() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <SmsAdminClient initialSmsList={null} />
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, rerenderTree: () => view.rerender(tree()) };
}

const samplePage: PageResponse<SmsDto> = {
  list: [{ smsTrsmSn: 1, sndngTelno: '02-0000-0000', sndngCn: '점검 안내', recptnCnt: 1, successCnt: 1, failureCnt: 0, pendingCnt: 0, crtDt: '2026-12-20T09:00:00' }],
  total: 1,
  page: 1,
  size: 10,
  totalPage: 1,
};

describe('SmsAdminClient 하이브리드 필터·초안 배너·0건 복구·PII 비저장', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.clearAllMocks();
    mocks.query = '';
    mocks.getDeliveryStatus.mockResolvedValue({ deliveryConfigured: false, defaultSenderTelno: null });
    mocks.getSmsList.mockResolvedValue(samplePage);
  });

  it('검색 조건 변경은 즉시 조회하지 않고 초안 배너를 보인 뒤 조회 시 키워드와 함께 적용한다', async () => {
    renderSms();
    expect(await screen.findByText('점검 안내')).toBeInTheDocument();
    expect(mocks.getSmsList).toHaveBeenCalledTimes(1);

    const conditionSelect = screen.getByRole('combobox', { name: '문자 발송 이력 검색 조건' });
    const keywordInput = screen.getByRole('textbox', { name: '문자 발송 이력 검색어' });

    fireEvent.change(conditionSelect, { target: { value: '0' } });
    expect(keywordInput).toHaveAttribute('placeholder', '수신번호 검색');
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeVisible();
    expect(mocks.getSmsList).toHaveBeenCalledTimes(1);

    mocks.getSmsList.mockResolvedValue({ list: [], total: 0, totalPage: 0 });
    fireEvent.change(keywordInput, { target: { value: '0109999' } });
    // IME 조합 중 Esc 는 초기화하지 않는다.
    fireEvent.keyDown(keywordInput, { key: 'Escape', isComposing: true });
    expect(keywordInput).toHaveValue('0109999');

    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenLastCalledWith({
      searchCondition: '0',
      searchKeyword: '0109999',
      page: 1,
      size: 10,
    }));

    expect(await screen.findByText('"0109999"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    const recovery = await screen.findByTestId('empty-recovery-bar');
    fireEvent.click(within(recovery).getByRole('button', { name: '내용으로 검색' }));
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenLastCalledWith({
      searchCondition: '1',
      searchKeyword: '0109999',
      page: 1,
      size: 10,
    }));

    fireEvent.keyDown(keywordInput, { key: 'Escape' });
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenLastCalledWith({
      searchCondition: undefined,
      searchKeyword: undefined,
      page: 1,
      size: 10,
    }));
    expect(keywordInput).toHaveValue('');
    expect(conditionSelect).toHaveValue('1');
    expect(window.sessionStorage.getItem('egov.list-session.v1:uss-sms')).toBeNull();
  });

  it('세션에 저장된 페이지당 건수를 복원하고 검색어·조건은 저장하지 않는다', async () => {
    window.sessionStorage.setItem('egov.list-session.v1:uss-sms', JSON.stringify({ pageUnit: 20 }));
    renderSms();
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenCalledWith({
      searchCondition: undefined,
      searchKeyword: undefined,
      page: 1,
      size: 20,
    }));
    expect(JSON.parse(window.sessionStorage.getItem('egov.list-session.v1:uss-sms') ?? '{}')).toEqual({ pageUnit: 20 });
  });

  it.each(['2.5', '1e3'])('형식이 아닌 ?page=%s 는 1쪽으로 조회한다', async (raw) => {
    mocks.query = `page=${raw}`;
    renderSms();
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenCalled());
    expect(mocks.getSmsList.mock.calls.every(([params]) => params.page === 1)).toBe(true);
  });

  it('같은 경로에서 ?page= 가 바뀌면 현재 쪽을 주소와 맞춘다', async () => {
    mocks.getSmsList.mockResolvedValue({ ...samplePage, total: 30, totalPage: 3 });
    const view = renderSms();
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenCalledWith(expect.objectContaining({ page: 1 })));

    mocks.query = 'page=3';
    view.rerenderTree();
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3 })));

    mocks.query = '';
    view.rerenderTree();
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })));
  });
});
