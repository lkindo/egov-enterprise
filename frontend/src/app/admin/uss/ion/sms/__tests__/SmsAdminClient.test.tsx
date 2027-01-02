import type * as React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { codeWithoutComments } from '../../../../../../../../scripts/code-without-comments.mjs';
import path from 'node:path';

const mocks = vi.hoisted(() => ({
  refetch: vi.fn(),
  invalidateQueries: vi.fn(),
  replace: vi.fn(),
  sendSms: vi.fn(),
  getSmsList: vi.fn(),
  getDeliveryStatus: vi.fn(),
  toast: vi.fn(),
  queries: {} as Record<string, { queryFn?: () => unknown; initialData?: unknown }>,
  /** 발송 가능 상태 조회 결과. undefined = 아직 판정 못 함(배너를 띄워야 하는 쪽). */
  deliveryStatusData: undefined as { senderImplementation?: string; deliveryConfigured?: boolean; defaultSenderTelno?: string | null; senderTelnoLocked?: boolean; dispatchesPerHour?: number; maxRecipientsPerRequest?: number } | undefined,
  /** 피커 stub 이 마지막으로 받은 주소록 출처. 조합 지점이 무엇을 주입했는지 동일성으로 본다. */
  pickerProps: { addressBook: undefined as unknown },
  /** 목록 조회 결과. 비우면 빈 목록이다. */
  listData: undefined as { list: unknown[]; total: number; totalPage: number } | undefined,
  /** 수신자 결과 조회 결과. */
  recipientsData: undefined as { rcptnTelno: string; rsltCd: string; rsltMsg?: string }[] | undefined,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/uss/ion/sms',
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(),
}));

// [2026-08-29] useQuery 가 받은 options 를 붙잡는다. 종전에는 통째로 대체해 queryFn 이 한 번도
//   실행되지 않았고, 그래서 "요청에 무엇을 싣는가" 를 이 스펙이 볼 수 없었다(조회 조건 누락이
//   여기서 안 잡힌 이유다). 반환값은 그대로라 기존 스펙 거동은 변하지 않는다.
vi.mock('@tanstack/react-query', () => ({
  // 목록 조회의 자리표시 함수가 캐시를 확인할 때만 쓴다 — 이 대역의 useQuery 는 자리표시를 계산하지 않는다.
  useQueryClient: () => ({
    getQueryCache: () => ({ get: () => undefined }),
    invalidateQueries: mocks.invalidateQueries,
  }),
  useQuery: (options: { queryKey: unknown[]; queryFn?: () => unknown }) => {
    // 이 화면에는 useQuery 가 셋이다(목록·수신자·발송가능상태). queryKey 로 갈라 담지 않으면
    // 마지막 것만 남아 목록 요청을 검사할 수 없다.
    const key = String(options.queryKey?.[0]);
    mocks.queries[key] = options;
    return {
      // 발송 가능 상태는 테스트가 키별로 덮어쓸 수 있게 한다 — 배너의 두 방향을 모두 검증한다.
      data: key === 'admin-sms-delivery-status'
        ? mocks.deliveryStatusData
        : key === 'sms-recipients' && mocks.recipientsData
          ? mocks.recipientsData
          : key === 'admin-sms' && mocks.listData ? mocks.listData : { list: [], total: 0, totalPage: 1 },
      isLoading: false,
      isError: false,
      error: null,
      refetch: mocks.refetch,
      isFetching: false,
    };
  },
}));

vi.mock('@/services/foundation/operation/SmsAdminService', () => ({
  smsAdminService: {
    getSmsList: mocks.getSmsList,
    getSmsRecipients: vi.fn(),
    sendSms: mocks.sendSms,
    getDeliveryStatus: mocks.getDeliveryStatus,
  },
}));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
// 작성 버튼은 발송 권한으로, 주소록 출처는 주소록 조회 권한(ADBK_READ)으로 보인다 — 기본은 둘 다 가진 관리자이고, 표시 판정 테스트만
// 권한을 줄인다. 두 훅은 실제처럼 같은 사용자를 돌려준다. 부서 탭(DEPT_READ·USER_READ)은 이 스펙의 대상이 아니라 주지 않는다.
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => {
  const current = () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } });
  return { useAuth: current, useOptionalAuth: current };
});
beforeEach(() => {
  window.sessionStorage.clear();
  auth.permissions = ['SMS_READ', 'SMS_SEND', 'ADBK_READ'];
});
vi.mock('@/app/components/patterns/empty-result-message', () => ({ emptyResultMessage: (_value: string, fallback: string) => fallback }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, filter, children }: React.PropsWithChildren<{ actions?: React.ReactNode; filter?: React.ReactNode }>) => (
    <main>{actions}{filter}{children}</main>
  ),
}));
// 목록 데이터를 준 테스트에서만 행을 그린다 — 열 accessor 가 무엇을 보이는지 검사한다.
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data }: { columns: { accessor: (row: unknown, index: number) => unknown }[]; data: unknown[] }) => (
    mocks.listData
      ? <div>{data.map((row, rowIndex) => <div key={rowIndex}>{columns.map((column, columnIndex) => <div key={columnIndex}>{column.accessor(row, rowIndex) as React.ReactNode}</div>)}</div>)}</div>
      : <div />
  ),
}));

// 피커 자체의 계약은 recipient-picker.test.tsx 가 본다. 여기서는 조합 지점이 무엇을 넘기는지만 기록한다.
vi.mock('@/app/components/ui/recipient-picker', async () => {
  const actual = await vi.importActual<typeof import('@/app/components/ui/recipient-picker')>('@/app/components/ui/recipient-picker');
  return {
    ...actual,
    RecipientPicker: ({ addressBook }: { addressBook?: unknown }) => {
      mocks.pickerProps.addressBook = addressBook;
      return <div data-testid="sms-recipient-picker-stub" />;
    },
  };
});

import SmsAdminClient from '../SmsAdminClient';
import { useRecipientAddressBook } from '@/app/components/ui/recipient-picker-sources';
import { inProjection } from '@/test-utils/projection';

async function openSmsForm(user: ReturnType<typeof userEvent.setup>) {
  const view = render(<SmsAdminClient initialSmsList={null} />);
  await user.click(screen.getByRole('button', { name: /새 메시지 구성/ }));
  const dialog = await screen.findByRole('dialog');
  const scope = within(dialog);
  const recipient = scope.getByPlaceholderText('010-0000-0000');
  const content = scope.getByPlaceholderText('메시지 내용을 입력하세요...');
  const submit = scope.getByRole('button', { name: /발송/ });
  return { recipient, content, submit, form: submit.closest('form')!, refresh: () => view.rerender(<SmsAdminClient initialSmsList={null} />) };
}

/**
 * [2026-08-29] 조회 조건이 서버까지 실제로 전달된다.
 *
 * 종전에는 키워드만 보냈다. 서버의 SmsRepositoryImpl.searchExpression 은 조건이
 * '0'(수신전화번호)·'1'(전송내용) 이 아니면 null(= 필터 없음)을 돌려주므로, 무엇을
 * 입력해도 전체 목록이 그대로 나왔고 화면은 그것을 검색 결과처럼 보여 줬다. 관리자는
 * "그 번호로 보낸 이력이 이만큼" 이라고 잘못 읽는다.
 *
 * 라벨도 실제 축과 달랐다 — 서버가 번호로 거르는 축은 **수신**전화번호이고 발신번호로
 * 거르는 경로는 없는데 화면은 '발신번호 · 내용' 이라고 말했다.
 */
describe('SMS 발송 건별 결과 수', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('목록 행마다 수신자 수와 완료·실패·대기 수를 보인다 — 실패는 강조한다', () => {
    mocks.listData = {
      list: [
        { smsTrsmSn: 1, sndngTelno: '0212345678', sndngCn: '점검 안내', recptnCnt: 4, successCnt: 2, failureCnt: 1, pendingCnt: 1 },
        { smsTrsmSn: 2, sndngTelno: '0212345678', sndngCn: '완료 안내', recptnCnt: 3, successCnt: 3, failureCnt: 0, pendingCnt: 0 },
      ],
      total: 2,
      totalPage: 1,
    };
    try {
      render(<SmsAdminClient initialSmsList={null} />);
      const summary = (text: string) => screen.getAllByText((_content, element) => element?.tagName === 'SPAN'
        && element.parentElement?.tagName !== 'SPAN' && element.textContent === text);
      expect(summary('4명 · 완료 2 · 실패 1 · 대기·미확정 1').length).toBeGreaterThan(0);
      expect(screen.getAllByText('· 실패 1', { exact: false })[0]).toHaveClass('text-destructive-emphasis');
      expect(summary('3명 · 완료 3').length).toBeGreaterThan(0);
    } finally {
      mocks.listData = undefined;
    }
  });

  it('타인 발송 건으로 sndngCn 이 null 이면 발신자 전용 안내 문구를 보인다', () => {
    mocks.listData = {
      list: [
        { smsTrsmSn: 9, sndngTelno: '010****5678', sndngCn: null, recptnCnt: 1, successCnt: 1, failureCnt: 0, pendingCnt: 0 },
      ],
      total: 1,
      totalPage: 1,
    };
    try {
      render(<SmsAdminClient initialSmsList={null} />);
      expect(screen.getByText('발신자 본인만 내용을 볼 수 있습니다.')).toBeInTheDocument();
    } finally {
      mocks.listData = undefined;
    }
  });
});

describe('SMS 조회 조건 전달', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSmsList.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
  });

  it('검색어와 함께 서버가 해석하는 조회 조건을 보낸다', async () => {
    const user = userEvent.setup();
    render(<SmsAdminClient initialSmsList={null} />);

    // [DIP C9] 검색어는 조회/Enter 로 적용한다.
    await user.type(screen.getByRole('textbox', { name: '문자 발송 이력 검색어' }), '안내{Enter}');
    await act(async () => { await mocks.queries['admin-sms']?.queryFn?.(); });

    expect(mocks.getSmsList).toHaveBeenCalledWith(
      expect.objectContaining({ searchCondition: '1', searchKeyword: '안내' }),
    );
  });

  it('수신번호 축을 고르면 그 축으로 보낸다', async () => {
    const user = userEvent.setup();
    render(<SmsAdminClient initialSmsList={null} />);

    await user.selectOptions(
      screen.getByRole('combobox', { name: '문자 발송 이력 검색 조건' }), '0');
    await user.type(screen.getByRole('textbox', { name: '문자 발송 이력 검색어' }), '010{Enter}');
    await act(async () => { await mocks.queries['admin-sms']?.queryFn?.(); });

    expect(mocks.getSmsList).toHaveBeenCalledWith(
      expect.objectContaining({ searchCondition: '0', searchKeyword: '010' }),
    );
  });

  it('화면이 서버에 없는 검색 축을 약속하지 않는다', () => {
    render(<SmsAdminClient initialSmsList={null} />);
    // 발신번호로 거르는 경로가 서버에 없다 — 있는 것처럼 말하지 않는다.
    expect(screen.queryByText(/발신번호/)).toBeNull();
  });
});

/**
 * [2026-10-11 슬롯 단계 PR-4] 주소록 출처는 주소록 기능의 슬롯 기여(recipient-picker-sources)에서 온다. 화면은 core 도우미
 * useRecipientAddressBook 으로 받아 피커에 넘긴다. 주소록이 빠진 구성에서는 투영이 기여 파일을 지우고 레지스트리를 빈 배열로 다시
 * 만들어 피커는 사용자·부서 검색 탭만 보인다. 이 시험은 두 구성 모두에서 등록되고, 기대값을 투영 원장으로 가른다.
 * 권한 축(PR-5): 주소록 조회 권한(ADBK_READ)이 없으면 기여가 있어도 출처가 없다.
 */
const addressBookInProjection = inProjection('frontend/src/extensions/addressbook/recipient-picker-sources.ts');

describe('SmsAdminClient 재사용 base 조합 지점', () => {
  it('문자 수신자 피커에는 주소록 기여가 있을 때만 그 출처를 넘긴다', async () => {
    const user = userEvent.setup();
    const offered = renderHook(() => useRecipientAddressBook('sms')).result.current;
    expect(offered === undefined).toBe(!addressBookInProjection);
    mocks.pickerProps.addressBook = 'not-rendered';
    await openSmsForm(user);

    await user.click(screen.getByTestId('sms-recipient-picker-btn'));
    await screen.findByTestId('sms-recipient-picker-stub');

    expect(mocks.pickerProps.addressBook).toBe(offered?.source);
  });

  it('주소록 조회 권한(ADBK_READ)이 없으면 문자 수신자 피커에 주소록 출처를 넘기지 않는다', async () => {
    auth.permissions = ['SMS_READ', 'SMS_SEND']; // '메일·문자·알림 운영' 묶음만 준 그룹과 같은 권한
    const user = userEvent.setup();
    mocks.pickerProps.addressBook = 'not-rendered';
    await openSmsForm(user);

    await user.click(screen.getByTestId('sms-recipient-picker-btn'));
    await screen.findByTestId('sms-recipient-picker-stub');
    expect(mocks.pickerProps.addressBook).toBeUndefined();
  });
});

/*
 * [2026-10-01] 작성 버튼은 발송 권한으로 보인다.
 * 이 화면은 조회 권한(SMS_READ)만으로 들어올 수 있어, 종전에는 메시지를 다 쓴 뒤에야 403 을 만났다.
 */
describe('SmsAdminClient 발송 권한 표시', () => {
  it('발송 권한이 없으면 작성 버튼 대신 사유를 보인다 — 이력 새로고침은 남는다', () => {
    auth.permissions = ['SMS_READ'];
    mocks.deliveryStatusData = { deliveryConfigured: true, defaultSenderTelno: '1588-0000' };
    render(<SmsAdminClient initialSmsList={null} />);

    expect(screen.queryByRole('button', { name: /새 메시지 구성/ })).not.toBeInTheDocument();
    expect(screen.getByText('문자를 보낼 권한이 없습니다.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('button', { name: /새로고침/ })).toBeInTheDocument();
  });

  it('발송 권한이 있으면 작성 버튼이 보이고 사유는 없다', () => {
    mocks.deliveryStatusData = { deliveryConfigured: true, defaultSenderTelno: '1588-0000' };
    render(<SmsAdminClient initialSmsList={null} />);

    expect(screen.getByRole('button', { name: /새 메시지 구성/ })).toBeInTheDocument();
    expect(screen.queryByText('문자를 보낼 권한이 없습니다.')).not.toBeInTheDocument();
  });
});

describe('SmsAdminClient send validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sendSms.mockResolvedValue(1);
    mocks.deliveryStatusData = { deliveryConfigured: false, defaultSenderTelno: '1588-0000' };
  });

  it('발신 번호는 배포에 등록된 번호를 기본값으로 보이고 그 번호로 보낸다', async () => {
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    const sender = within(screen.getByRole('dialog')).getByRole('textbox', { name: /발신 번호/ });
    expect(sender).toHaveValue('1588-0000');
    expect(screen.getByText('기본값은 이 배포에 등록된 발신 번호입니다.')).toBeInTheDocument();
    expect(sender).toHaveAccessibleDescription('기본값은 이 배포에 등록된 발신 번호입니다.');
    expect(fields.recipient).toHaveAccessibleDescription(/수신자별 결과/);
    expect(fields.content).toHaveAccessibleDescription(/입력 한도/);
    expect(fields.submit).toHaveClass('bg-primary', 'text-primary-foreground', 'hover:bg-primary-hover');
    await user.type(fields.recipient, '010-1234-5678');
    await user.type(fields.content, '안내 문자');

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.sendSms).toHaveBeenCalledWith(expect.objectContaining({ sndngTelno: '1588-0000' })));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('접수했습니다'), 'info'));
    expect(mocks.sendSms).not.toHaveBeenCalledWith(expect.objectContaining({ sndngTelno: '02-1234-5678' }));
  });

  it('등록된 발신 번호가 없으면 예시 번호를 채우지 않고 입력을 요구한다', async () => {
    mocks.deliveryStatusData = { deliveryConfigured: false, defaultSenderTelno: null };
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    const sender = within(screen.getByRole('dialog')).getByRole('textbox', { name: /발신 번호/ });
    expect(sender).toHaveValue('');
    expect(screen.getByText(/등록된 기본 발신 번호가 없습니다/)).toBeInTheDocument();
    await user.type(fields.recipient, '010-1234-5678');
    await user.type(fields.content, '안내 문자');

    fireEvent.submit(fields.form);

    expect(await screen.findAllByText('발신 번호를 입력해 주세요.')).not.toHaveLength(0);
    expect(mocks.sendSms).not.toHaveBeenCalled();
  });

  it('발신 번호 잠금 설정이 뒤늦게 도착해도 등록 번호로 바꾸고 작성 중인 내용과 수신자는 보존한다', async () => {
    mocks.deliveryStatusData = undefined;
    const fields = await openSmsForm(userEvent.setup());
    const sender = screen.getByLabelText(/발신 번호/);
    fireEvent.change(sender, { target: { value: '1588-0000' } });
    fireEvent.change(fields.recipient, { target: { value: '010-1234-5678' } });
    fireEvent.change(fields.content, { target: { value: '작성 중' } });
    mocks.deliveryStatusData = { deliveryConfigured: true, defaultSenderTelno: '0212345678', senderTelnoLocked: true };
    fields.refresh();
    expect(sender).toHaveAttribute('readonly');
    expect(sender).toHaveValue('0212345678');
    fireEvent.click(fields.submit);
    await waitFor(() => expect(mocks.sendSms).toHaveBeenCalledWith(expect.objectContaining({
      sndngTelno: '0212345678', sndngCn: '작성 중', recipients: [{ rcptnTelno: '01012345678' }],
    })));
  });

  it('작성 한도는 80자이고 SENS에서는 단문 90바이트 경계에 맞춰 장문 전환을 알린다', async () => {
    mocks.deliveryStatusData = {
      deliveryConfigured: true, senderImplementation: 'NaverSensSmsSender', defaultSenderTelno: '0212345678', senderTelnoLocked: true,
    };
    const fields = await openSmsForm(userEvent.setup());
    expect(fields.content).toHaveAttribute('maxlength', '80');
    fireEvent.change(fields.content, { target: { value: '가'.repeat(45) } });
    expect(screen.getByText(/45 \/ 80자/)).toBeInTheDocument();
    expect(screen.queryByText(/장문으로 발송됩니다/)).not.toBeInTheDocument();
    fireEvent.change(fields.content, { target: { value: '가'.repeat(46) } });
    expect(screen.getByText(/92 \/ 90바이트.*장문으로 발송됩니다/)).toBeInTheDocument();
    expect(screen.getByText(/EUC-KR로 표현할 수 없는 문자는 발송할 수 없습니다/)).toBeInTheDocument();
  });

  it('작성 중 권한이 사라지면 열린 양식에서 발송할 수 없다', async () => {
    mocks.deliveryStatusData = { deliveryConfigured: true, defaultSenderTelno: '1588-0000' };
    const fields = await openSmsForm(userEvent.setup());
    fireEvent.change(fields.recipient, { target: { value: '010-1234-5678' } });
    fireEvent.change(fields.content, { target: { value: '작성 중' } });
    auth.permissions = ['SMS_READ'];
    fields.refresh();
    expect(fields.submit).toBeDisabled();
    await act(async () => { fireEvent.submit(fields.form); });
    expect(mocks.sendSms).not.toHaveBeenCalled();
  });

  it('메시지 바이트 수를 한글 2바이트 기준으로 세고 단문 한도를 넘으면 알린다', async () => {
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    expect(screen.getByText('0 / 90바이트')).toBeInTheDocument();
    fireEvent.change(fields.content, { target: { value: '가나다abc' } });
    expect(screen.getByText('9 / 90바이트')).toBeInTheDocument();
    fireEvent.change(fields.content, { target: { value: '가'.repeat(46) } });
    expect(screen.getByText(/92 \/ 90바이트.*단문 한도를 넘었습니다/)).toBeInTheDocument();
  });

  it('라벨을 실제 입력 컨트롤의 접근 가능한 이름으로 연결한다', async () => {
    const fields = await openSmsForm(userEvent.setup());

    expect(fields.recipient).toHaveAccessibleName(/수신 번호.*필수/);
    expect(fields.content).toHaveAccessibleName(/메시지 내용.*필수/);
  });

  it('공백 수신 번호를 write sink로 보내지 않고 summary와 첫 오류 이동을 제공한다', async () => {
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    await user.type(fields.recipient, '   ');
    await user.type(fields.content, '전송할 문자');

    fireEvent.submit(fields.form);

    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/수신 번호.*입력/)).not.toHaveLength(0);
    expect(document.querySelector('[data-form-error-summary="true"]')).toBeInTheDocument();
    await waitFor(() => expect(fields.recipient).toHaveFocus());
  });

  it('숫자와 하이픈 외 문자가 포함된 수신 번호를 차단한다', async () => {
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    await user.type(fields.recipient, '010-ABCD-1234');
    await user.type(fields.content, '전송할 문자');

    fireEvent.submit(fields.form);

    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/숫자와 하이픈/)).not.toHaveLength(0);
    await waitFor(() => expect(fields.recipient).toHaveFocus());
  });

  it('80자를 넘는 메시지는 write sink로 보내지 않는다', async () => {
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    await user.type(fields.recipient, '010-1234-5678');
    fireEvent.change(fields.content, { target: { value: '가'.repeat(81) } });

    fireEvent.submit(fields.form);

    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/최대 80자/)).not.toHaveLength(0);
    expect(document.querySelector('[data-form-error-summary="true"]')).toBeInTheDocument();
  });

  it('서버 필드 오류를 수신 번호에 연결하고 입력값을 보존한다', async () => {
    mocks.sendSms.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'rcptnTelno', message: '발송할 수 없는 수신 번호입니다.' }] } },
    });
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    await user.type(fields.recipient, '010-1234-5678');
    await user.type(fields.content, '보존할 문자 내용');

    fireEvent.submit(fields.form);

    expect(await screen.findAllByText('발송할 수 없는 수신 번호입니다.')).not.toHaveLength(0);
    expect(fields.recipient).toHaveValue('010-1234-5678');
    expect(fields.content).toHaveValue('보존할 문자 내용');
    await waitFor(() => expect(fields.recipient).toHaveFocus());
  });

  it('일반 서버 오류는 실제 메시지를 안내하고 입력값을 보존한다', async () => {
    mocks.sendSms.mockRejectedValueOnce(new Error('문자 게이트웨이에 연결할 수 없습니다.'));
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    await user.type(fields.recipient, '010-1234-5678');
    await user.type(fields.content, '보존할 문자 내용');

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('문자 게이트웨이에 연결할 수 없습니다.', 'error'));
    expect(fields.recipient).toHaveValue('010-1234-5678');
    expect(fields.content).toHaveValue('보존할 문자 내용');
  });

  it('발송 pending 중 동기 재제출해도 write sink를 한 번만 호출한다', async () => {
    let resolveSend!: (value: number) => void;
    mocks.sendSms.mockReturnValueOnce(new Promise<number>((resolve) => { resolveSend = resolve; }));
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    await user.type(fields.recipient, '010-1234-5678');
    await user.type(fields.content, '중복 방지 문자');

    act(() => {
      fireEvent.submit(fields.form);
      fireEvent.submit(fields.form);
    });

    await waitFor(() => expect(mocks.sendSms).toHaveBeenCalledTimes(1));
    expect(fields.submit).toBeDisabled();
    resolveSend(1);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('발송 요청을 접수했습니다. 전달 결과는 목록의 ‘수신자 결과’에서 확인하세요.', 'info'));
  });

  it('발송 중 취소·Escape를 막고 서버 필드 오류 뒤에도 입력 위치를 보존한다', async () => {
    let rejectSend!: (reason?: unknown) => void;
    mocks.sendSms.mockReturnValueOnce(new Promise<number>((_resolve, reject) => { rejectSend = reject; }));
    const user = userEvent.setup();
    const fields = await openSmsForm(user);
    await user.type(fields.recipient, '010-1234-5678');
    await user.type(fields.content, '오류 뒤에도 보존할 문자');

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.sendSms).toHaveBeenCalledTimes(1));
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(cancel).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeVisible();

    await act(async () => rejectSend({
      response: { data: { errors: [{ field: 'rcptnTelno', message: '발송 대상을 다시 확인하세요.' }] } },
    }));
    expect(await screen.findAllByText('발송 대상을 다시 확인하세요.')).not.toHaveLength(0);
    expect(fields.recipient).toHaveValue('010-1234-5678');
    expect(fields.content).toHaveValue('오류 뒤에도 보존할 문자');
    expect(cancel).toBeEnabled();
  });
});

/**
 * 발송 결과를 **말할 수 있는지**를 고정한다.
 *
 * SmsSender 구현체는 LoggingSmsSender(@Profile !prod)·UnavailableSmsSender(@Profile prod)
 * 둘뿐이고 **둘 다 무조건 false 를 반환**한다. SmsAsyncProcessor 가 재시도 3회를 소진한 뒤
 * @Recover 에서 전 수신자를 rsltCd='F'(Gateway delivery failed)로 확정한다. 그런데 화면은
 * HTTP 200 직후 초록 '문자 메시지를 발송했습니다.' 를 띄웠다 — 관리자가 인증 문자가 나갔다고
 * 믿고 업무를 진행하는 것이 실제 피해다.
 *
 * 문구만 고치면 다음 사람이 되돌린다. '전달을 단정하지 않는다'와 '결과를 볼 경로가 있다'
 * 두 축을 함께 고정한다.
 */
describe('SMS 발송 결과 고지', () => {
  // 주석 안의 문자열을 세면 "주석만 남기면 통과"가 되어 계약이 무력해진다.
  const source = codeWithoutComments(readFileSync(path.resolve(__dirname, '..', 'SmsAdminClient.tsx'), 'utf8'), 'SmsAdminClient.tsx');

  it('성공 경로가 전달 완료를 단정하지 않는다', () => {
    expect(source).not.toContain('발송했습니다');
    expect(source).not.toContain('성공적으로 전송되었습니다');
    expect(source).toContain('접수했습니다');
  });

  it('수신자별 실제 결과를 볼 경로가 화면에 있다', () => {
    // 결과를 볼 방법이 없으면 '접수했다'는 안내조차 확인할 수 없다.
    expect(source).toContain('getSmsRecipients');
  });

  it('서버 결과 코드 세 가지를 모두 사용자 어휘로 옮긴다', () => {
    // 'P'(대기)를 빠뜨리면 아직 처리 중인 건이 '알 수 없음'으로 보인다.
    for (const code of ["'S'", "'F'", "'P'"]) {
      expect(source, `결과 코드 ${code} 처리가 없다`).toContain(code);
    }
  });

  /**
   * 결과를 사후에 정직하게 말하는 것만으로는 부족하다 — **보내기 전에** 알려야 한다.
   *
   * 전송 구현체는 두 프로필 모두 무조건 실패다. 즉 이 화면에서 누르는 발송은 100% 실패가
   * 확정돼 있는데, 종전에는 아무 사전 고지 없이 작성·발송을 유도했다. 관리자는 인증 문자를
   * 다 쓴 뒤에야 결과를 뒤져 실패를 알게 된다.
   */
  it('게이트웨이 미연동을 보내기 전에 고지한다', () => {
    expect(source).toContain('문자 게이트웨이가 연동되어 있지 않아');
    expect(source).toContain('‘실패’로 기록됩니다');
  });

  /**
   * [2026-09-02] 배너를 **런타임 사실**에 결속한다.
   *
   * 저장소 계약(cross-stack 의 '모든 sender 가 실패를 돌려준다')은 이 저장소 안의 구현만 본다. 그런데
   * 이 저장소는 재사용 base 라, 파생 제품이 자기 게이트웨이를 붙이면 배너가 반대로 거짓말한다
   * (연결됐는데 "연동되어 있지 않다"). 서버가 알려 주는 상태로 두 방향을 모두 고정한다.
   */
  describe('배너가 런타임 발송 가능 상태를 따른다', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      mocks.deliveryStatusData = undefined;
    });

    it('게이트웨이가 연결되면 미연동 배너를 띄우지 않는다', () => {
      mocks.deliveryStatusData = { deliveryConfigured: true };

      render(<SmsAdminClient initialSmsList={null} />);

      expect(screen.queryByText(/문자 게이트웨이가 연동되어 있지 않아/)).toBeNull();
    });

    it('게이트웨이가 없으면 미연동 배너를 띄운다', () => {
      mocks.deliveryStatusData = { deliveryConfigured: false };

      render(<SmsAdminClient initialSmsList={null} />);

      expect(screen.getByText(/문자 게이트웨이가 연동되어 있지 않아/)).toBeInTheDocument();
    });

    /**
     * 판정 불가(조회 실패·로딩)에서 배너를 감추면 관리자가 전달을 기대하게 된다.
     * 확인되지 않은 안심보다 불필요한 경고가 낫다.
     */
    it('상태를 판정할 수 없으면 경고하는 쪽으로 기운다', () => {
      mocks.deliveryStatusData = undefined;

      render(<SmsAdminClient initialSmsList={null} />);

      expect(screen.getByText(/문자 게이트웨이가 연동되어 있지 않아/)).toBeInTheDocument();
    });

    it('시간당 한도(30)가 요청 상한(100)보다 작으면 작성 화면에 실제 상한을 안내하고 31명 발송을 막는다 (MF-045)', async () => {
      mocks.deliveryStatusData = {
        deliveryConfigured: false,
        defaultSenderTelno: '1588-0000',
        dispatchesPerHour: 30,
        maxRecipientsPerRequest: 30,
      };
      render(<SmsAdminClient initialSmsList={null} />);
      fireEvent.click(screen.getByRole('button', { name: '새 메시지 구성' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/1회 최대 30명 · 시간당 30건 한도/)).toBeInTheDocument();

      const addBtn = within(dialog).getByRole('button', { name: '수신 번호 추가' });
      const phoneInput = within(dialog).getByRole('textbox', { name: /수신 번호/ });
      for (let i = 1; i <= 31; i += 1) {
        fireEvent.change(phoneInput, { target: { value: `010-1234-${String(i).padStart(4, '0')}` } });
        fireEvent.click(addBtn);
      }
      fireEvent.change(within(dialog).getByLabelText(/메시지 내용/), { target: { value: '한도 테스트' } });
      fireEvent.click(within(dialog).getByRole('button', { name: '발송' }));

      const messages = await within(dialog).findAllByText(/현재 시간당 발송 한도\(30건\)로 인해 한 번에 최대 30명까지/);
      expect(messages.length).toBeGreaterThanOrEqual(2);
      expect(mocks.sendSms).not.toHaveBeenCalled();
    });
  });

  // 그 고지를 실제 구현체와 양방향으로 묶는 계약('모든 sender 가 실패를 돌려준다')은 전송 구현체(Java)를 읽으므로
  // cross-stack/sms-gateway-banner-binding.test.ts 에 있다 — 구현체만 바꾸는 백엔드-only PR 에서도 돈다.

  /**
   * 전달은 비동기이고 전역 캐시는 60초 fresh 다. 성공 경로에 새로고침이 없으면 토스트가
   * 시키는 대로 결과를 보러 와도 '대기 중'만 보고, 그 뒤 60초 동안 실제 실패를 볼 수 없다.
   */
  it('수신자 결과를 성공 경로에서도 다시 읽을 수 있다', () => {
    expect(source).toContain('결과 새로고침');
  });

  it.each([
    ['2026-03-08T02:30:00', '2026-03-08', '02:30:00'],
    ['2026-03-07T17:30:00Z', '2026-03-08', '02:30:00'],
  ])('발송 일시 %s는 브라우저 시간대와 무관하게 한국 시각으로 표시한다', (crtDt, date, time) => {
    mocks.listData = {
      list: [{ smsTrsmSn: 1, sndngCn: '안내', crtDt, recptnCnt: 1, successCnt: 1, failureCnt: 0, pendingCnt: 0 }],
      total: 1, totalPage: 1,
    };
    try {
      render(<SmsAdminClient initialSmsList={null} />);
      expect(screen.getByText(date)).toBeVisible();
      expect(screen.getByText(time)).toBeVisible();
    } finally {
      mocks.listData = undefined;
    }
  });

  it('동일한 마스킹 수신 번호가 중복 렌더링되어도 React duplicate key 경고가 발생하지 않는다 (MF-046)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const smsRow = { smsTrsmSn: 1, sndngTelno: '02-1234-5678', sndngCn: '공지', crtDt: '2026-10-01T09:00:00', recptnCnt: 2, successCnt: 2, failureCnt: 0, pendingCnt: 0 };
      const duplicateRows = [
        { rcptnTelno: '010-****-1234', rsltCd: 'S' },
        { rcptnTelno: '010-****-1234', rsltCd: 'S' },
      ];
      mocks.listData = { list: [smsRow], total: 1, totalPage: 1 };
      mocks.recipientsData = duplicateRows;
      const { smsAdminService } = await import('@/services/foundation/operation/SmsAdminService');
      vi.mocked(smsAdminService.getSmsRecipients).mockResolvedValue(duplicateRows);
      render(<SmsAdminClient initialSmsList={null} />);
      fireEvent.click(await screen.findByRole('button', { name: '수신자 결과' }));
      await act(async () => {
        await mocks.queries['sms-recipients']?.queryFn?.();
      });
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getAllByText('010-****-1234')).toHaveLength(2);
      expect(smsAdminService.getSmsRecipients).toHaveBeenCalledWith(1);
      expect(errorSpy.mock.calls.flat().join(' ')).not.toMatch(/same key/i);
    } finally {
      mocks.listData = undefined;
      mocks.recipientsData = undefined;
      errorSpy.mockRestore();
    }
  });

  it('senderTelnoLocked=true 이면 발신 번호 입력칸이 readOnly 로 잠긴다 (MF-053)', async () => {
    mocks.deliveryStatusData = {
      deliveryConfigured: true,
      defaultSenderTelno: '0212345678',
      senderTelnoLocked: true,
      dispatchesPerHour: 30,
      maxRecipientsPerRequest: 30,
    };
    render(<SmsAdminClient initialSmsList={null} />);
    fireEvent.click(screen.getByRole('button', { name: '새 메시지 구성' }));
    const dialog = await screen.findByRole('dialog');
    const senderInput = within(dialog).getByLabelText(/발신 번호/);
    expect(senderInput).toHaveAttribute('readonly');
  });

  it('발송 성공 시 smsKeys.all 목록 쿼리를 무효화한다', async () => {
    mocks.deliveryStatusData = { deliveryConfigured: true, defaultSenderTelno: '0212345678', dispatchesPerHour: 30, maxRecipientsPerRequest: 30 };
    mocks.sendSms.mockResolvedValueOnce(1);
    const user = userEvent.setup();
    const { recipient, content, submit } = await openSmsForm(user);
    await user.type(recipient, '010-1234-5678');
    await user.type(content, '무효화 확인');
    await user.click(submit);

    await waitFor(() => expect(mocks.sendSms).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['admin-sms'] }));
  });

  it('발송 성공 뒤에는 SSR initialSmsList 를 다른 검색 조건 쿼리의 초기값으로 재사용하지 않는다 (N2)', async () => {
    mocks.sendSms.mockClear();
    mocks.deliveryStatusData = { deliveryConfigured: true, defaultSenderTelno: '0212345678', dispatchesPerHour: 30, maxRecipientsPerRequest: 30 };
    mocks.sendSms.mockResolvedValueOnce(1);
    const staleInitial = { list: [{ smsTrsmSn: 1, sndngCn: 'SSR 구목록' }], total: 1, page: 1, size: 10, totalPage: 1 };
    const user = userEvent.setup();
    render(<SmsAdminClient initialSmsList={staleInitial as never} />);

    expect(typeof mocks.queries['admin-sms']?.initialData).toBe('function');
    expect((mocks.queries['admin-sms']!.initialData as () => unknown)()).toEqual(staleInitial);
    await user.click(screen.getByRole('button', { name: /새 메시지 구성/ }));
    const dialog = await screen.findByRole('dialog');
    const scope = within(dialog);
    await user.type(scope.getByPlaceholderText('010-0000-0000'), '010-1234-5678');
    await user.type(scope.getByPlaceholderText('메시지 내용을 입력하세요...'), '초기값 비활성화 확인');
    await user.click(scope.getByRole('button', { name: /발송/ }));
    await waitFor(() => expect(mocks.sendSms).toHaveBeenCalledTimes(1));

    await user.selectOptions(screen.getByRole('combobox', { name: '문자 발송 이력 검색 조건' }), '0');
    await waitFor(() => expect(mocks.queries['admin-sms']?.initialData).toBeUndefined());
  });
});
