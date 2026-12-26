/**
 * 메모보고 — 열람 경로와 상태 문구 계약.
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * 목록은 제목·작성자·수신자·상태를 보여 주지만 **행을 여는 어포던스가 물리적으로 없었다** —
 * `onRowClick` 을 넘기지 않으면 `StandardDataTable` 이 행 액션 셀 자체를 렌더하지 않는다.
 * 그래서 보고 본문(`rptCn`)을 읽을 방법이 없었고, 화면 설명이 약속한 '지시사항'(`drctnMttr`)도
 * 어디에도 표시되지 않았다. `getMemoReport` 는 프런트 서비스에 이미 있었고 호출부가 0건이었다.
 *
 * '미열람' 상태도 해소할 수 없었다 — 열람 기록은 `GET /{memoRptSn}` 이 남기는데
 * (`MemoReportApiController` 가 `readMemoReport` 를 부른다) 그 호출부가 없었기 때문이다.
 *
 * 현재 `MemoReportService.readMemoReport` 는 수신자의 첫 열람만 기록한다.
 * 작성자·관리자의 열람은 수신자 읽음으로 바뀌지 않으며 화면 안내도 이 의미를 따른다.
 */

import { useRef } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MemoReportManagementClient from '../MemoReportManagementClient';
import { MemoReportComposeModal, type MemoReportComposeModalHandle } from '../MemoReportComposeModal';

const mocks = vi.hoisted(() => {
  const toast = vi.fn();
  return {
    getReceivedReports: vi.fn(),
    getMyReports: vi.fn(),
    getMemoReports: vi.fn(),
    getMemoReport: vi.fn(),
    createMemoReport: vi.fn(),
    updateDrctMatter: vi.fn(),
    updateMemoReport: vi.fn(),
    deleteMemoReport: vi.fn(),
    confirm: vi.fn(),
    toast,
    toastApi: {
      toast,
      success: vi.fn(),
      error: vi.fn(),
      removeToast: vi.fn(),
    },
    replace: vi.fn(),
    downloadFile: vi.fn(),
    uploadFiles: vi.fn(),
    user: { role: 'ROLE_ADMIN', permissions: ['MEMO_RPT_READ_ALL'], authorizationVersion: 'v1' } as { role: string; esntlId?: string; permissions?: string[]; authorizationVersion?: string } | null,
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => '/admin/operation/memo-reports',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/services/foundation/file/FileService', () => ({
  fileService: { downloadFile: mocks.downloadFile, uploadFiles: mocks.uploadFiles },
}));
vi.mock('@/services/business/memoreport/memoReportService', () => ({
  memoReportService: {
    getReceivedReports: mocks.getReceivedReports,
    getMyReports: mocks.getMyReports,
    getMemoReports: mocks.getMemoReports,
    getMemoReport: mocks.getMemoReport,
    createMemoReport: mocks.createMemoReport,
    updateDrctMatter: mocks.updateDrctMatter,
    updateMemoReport: mocks.updateMemoReport,
    deleteMemoReport: mocks.deleteMemoReport,
  },
}));
// [2026-10-16 GAP-COMPOSE-001] 알림 기능(전달 채널)이 구성에 있는지를 시험마다 정한다. 실제 레지스트리를 그대로 쓰면 알림이
//   빠진 생성물에서 이 파일의 기대가 달라지므로 레지스트리를 감싸 두 구성을 모두 고정한다. 기본은 알림이 있는 구성(전체 제품)이다.
const channels = vi.hoisted(() => ({ notification: true }));
vi.mock('@/extensions/generated-delivery-channels', () => ({
  get deliveryChannels() { return channels.notification ? [[{ id: 'notification', visibleWhen: { always: '시험' } }]] : []; },
}));
beforeEach(() => { channels.notification = true; window.sessionStorage.clear(); window.localStorage.clear(); });
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => mocks.toastApi }));
vi.mock('@/app/components/ui/user-picker', () => ({
  UserPicker: ({ isOpen, onSelect }: { isOpen: boolean; onSelect: (u: { esntlId?: string; userNm?: string }) => void }) =>
    isOpen ? (
      <div>
        <button type="button" onClick={() => onSelect({ esntlId: 'USR_B', userNm: '박수신' })}>박수신 선택</button>
        {/* esntlId 가 없는 결과 — 조용히 담으면 아무도 열 수 없는 수신자가 된다. */}
        <button type="button" onClick={() => onSelect({ userNm: '식별자 없음' })}>식별자 없는 사용자 선택</button>
        <button type="button" onClick={() => onSelect({ esntlId: 'U'.repeat(21), userNm: '긴 식별자' })}>긴 식별자 선택</button>
      </div>
    ) : null,
}));

const ROW = {
  memoRptSn: 5,
  rptTtl: '3분기 운영 보고',
  rptCn: '서버 증설이 필요합니다.',
  userId: 'USR_A',
  wrterNm: '김작성',
  rptrId: 'USR_B',
  rptrNm: '박수신',
  memoRptYmd: '20260828',
  crtDt: '2026-08-28T09:00:00',
};
const READ_TOKEN = 'a'.repeat(64);
const DETAIL = { ...ROW, instructionReadToken: READ_TOKEN, attachments: [], version: 0 };
const FILE = { atchFileSn: 77, fileSn: 1, orignlFileNm: '검토자료.txt', fileExtsn: 'txt', fileMg: 42 };

function renderClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={client}>
      <MemoReportManagementClient />
    </QueryClientProvider>,
  );
  return { ...result, client, rerenderClient: () => result.rerender(<QueryClientProvider client={client}><MemoReportManagementClient /></QueryClientProvider>) };
}

describe('읽은 본문·첨부에 결속된 지시', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.clearAllMocks();
    mocks.user = { role: 'ROLE_USER', esntlId: 'USR_B', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_INSTRUCT', 'FILE_DOWNLOAD'], authorizationVersion: 'v1' };
    mocks.getReceivedReports.mockResolvedValue({ list: [ROW], total: 1 });
    mocks.getMemoReport.mockReset().mockResolvedValue({ ...DETAIL, instructable: true, attachments: [FILE] });
    mocks.updateDrctMatter.mockReset().mockResolvedValue(undefined);
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.downloadFile.mockReset().mockResolvedValue(undefined);
  });

  const openReport = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    return screen.findByRole('textbox', { name: /지시사항 남기기/ });
  };

  it('본문과 함께 받은 첨부 이름·형식·크기를 표시하고 기존 인증 다운로드를 호출한다', async () => {
    renderClient();
    await openReport();
    expect(screen.getByText(/42 bytes/)).toBeVisible();
    expect(screen.getByText(/txt · 42 bytes/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '검토자료.txt 다운로드' }));
    await waitFor(() => expect(mocks.downloadFile).toHaveBeenCalledWith(77, 1, '검토자료.txt'));
    expect(screen.queryByText(READ_TOKEN)).not.toBeInTheDocument();
  });

  it.each([null, undefined])('첨부가 공개되지 않은 응답 %s를 파일 0개로 표시하거나 지시 저장에 사용하지 않는다', async (attachments) => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, attachments, instructionReadToken: null, instructable: true });
    renderClient();
    await openReport();
    expect(screen.getByText('첨부 정보를 확인할 수 없습니다.')).toBeVisible();
    expect(screen.queryByText('첨부파일이 없습니다.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
    expect(mocks.updateDrctMatter).not.toHaveBeenCalled();
  });

  it('조회 성공의 빈 첨부 목록만 파일 없음으로 표시한다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, instructable: true });
    renderClient();
    await openReport();
    expect(screen.getByText('첨부파일이 없습니다.')).toBeVisible();
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeEnabled();
  });

  it('파일 다운로드 권한이 없으면 기존 파일 작업을 열지 않는다', async () => {
    mocks.user = { role: 'ROLE_USER', esntlId: 'USR_B', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_INSTRUCT', 'FILE_READ'], authorizationVersion: 'v1' };
    renderClient();
    await openReport();
    const download = screen.getByRole('button', { name: '검토자료.txt 다운로드' });
    expect(download).toBeDisabled();
    expect(screen.getByText('첨부파일 다운로드 권한이 없습니다.')).toBeVisible();
    fireEvent.click(download);
    expect(mocks.downloadFile).not.toHaveBeenCalled();
  });

  it('첨부 목록이 있어도 읽은 내용 정보가 없으면 지시를 저장하지 않는다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, instructionReadToken: null, instructable: true });
    renderClient();
    await openReport();
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '최신 내용 불러오기' })).toBeEnabled();
  });

  it('첨부 목록 권한이 없는 수신자에게 지시 불가 사유를 알리고 반복 조회를 제안하지 않는다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, atchFileSn: 77, attachments: null, instructionReadToken: null, instructable: false });
    renderClient();
    const draft = await openReport();
    expect(screen.getByText('첨부 목록 열람 권한이 없어 지시를 저장할 수 없습니다. 권한 담당자에게 문의해 주세요.')).toBeVisible();
    expect(screen.getByText(ROW.rptCn)).toBeVisible();
    expect(draft).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '최신 내용 불러오기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '내용을 확인했습니다' })).not.toBeInTheDocument();
    expect(mocks.getMemoReport).toHaveBeenCalledTimes(1);
    expect(mocks.updateDrctMatter).not.toHaveBeenCalled();
  });

  // 현재 resource ACCESS_DENIED는 GET 403이다. 불완전한 서버 응답이 온 경우에도 성공으로 안내하지 않는 방어적 UI 계약이다.
  it.each(['FILE_READ', 'FILE_READ_ALL'])('%s가 있는데 명시적인 미공개 첨부 응답이 오면 반복 조회 대신 제한을 안내한다', async (permission) => {
    mocks.user!.permissions!.push(permission);
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, atchFileSn: 77, attachments: null, instructionReadToken: null, instructable: false });
    renderClient();
    await openReport();
    expect(screen.getByText('첨부를 열람할 수 없어 지시를 저장할 수 없습니다. 보고 작성자나 권한 담당자에게 문의해 주세요.')).toBeVisible();
    expect(screen.queryByText(/첨부 목록 열람 권한이 없어/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '최신 내용 불러오기' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
  });

  it.each([
    { esntlId: 'USR_A', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_INSTRUCT'] },
    { esntlId: 'USR_B', permissions: ['MEMO_RPT_READ'] },
  ])('수신자·지시 권한 조건을 충족하지 않으면 제한 안내나 초안 입력을 새로 열지 않는다: %j', async (authorization) => {
    mocks.user = { role: 'ROLE_USER', ...authorization, authorizationVersion: 'v1' };
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, atchFileSn: 77, attachments: null, instructionReadToken: null, instructable: false });
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    expect(await screen.findByText(ROW.rptCn)).toBeVisible();
    expect(screen.queryByText(/지시를 저장할 수 없습니다/)).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /지시사항 남기기/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '최신 내용 불러오기' })).not.toBeInTheDocument();
    expect(mocks.updateDrctMatter).not.toHaveBeenCalled();
  });

  it('재조회 후 첨부 열람 불가 응답이면 성공 안내 없이 초안을 확인·복사할 수 있게 남긴다', async () => {
    mocks.user!.permissions!.push('FILE_READ');
    mocks.updateDrctMatter.mockRejectedValueOnce({ response: { status: 409 } });
    renderClient();
    const draft = await openReport();
    fireEvent.change(draft, { target: { value: '복사할 기존 초안' } });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));
    const reload = await screen.findByRole('button', { name: '최신 내용 불러오기' });
    mocks.getMemoReport.mockResolvedValueOnce({ ...DETAIL, rptCn: '변경된 본문', atchFileSn: 77, attachments: null, instructionReadToken: null, instructable: false });
    fireEvent.click(reload);
    expect(await screen.findByText('첨부를 열람할 수 없어 지시를 저장할 수 없습니다. 보고 작성자나 권한 담당자에게 문의해 주세요.')).toBeVisible();
    expect(screen.getByText('변경된 본문')).toBeVisible();
    expect(draft).toHaveValue('복사할 기존 초안');
    expect(draft).toHaveAttribute('readonly');
    expect(draft).not.toBeDisabled();
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
    expect(screen.queryByText(/최신 본문과 첨부를 불러왔습니다/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '내용을 확인했습니다' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '최신 내용 불러오기' })).not.toBeInTheDocument();
    await act(async () => { fireEvent.submit(draft.closest('form')!); });
    expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(1);
  });

  it.each([
    { attachments: undefined, instructionReadToken: null },
    { attachments: [], instructionReadToken: '잘못된 확인 정보' },
  ])('첨부 스냅샷 누락·형식 오류를 확정된 권한 없음으로 간주하지 않는다: %j', async (snapshot) => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, ...snapshot, atchFileSn: 77, instructable: true });
    renderClient();
    await openReport();
    expect(screen.queryByText(/권한 담당자에게 문의해 주세요/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '최신 내용 불러오기' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
  });

  it('재조회가 유효하지 않은 확인 정보를 반환하면 확인 완료로 진행하지 않고 초안과 재시도를 유지한다', async () => {
    mocks.updateDrctMatter.mockRejectedValueOnce({ response: { status: 409 } });
    renderClient();
    const draft = await openReport();
    fireEvent.change(draft, { target: { value: '불완전한 조회 후 보존' } });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));
    const reload = await screen.findByRole('button', { name: '최신 내용 불러오기' });
    mocks.getMemoReport.mockResolvedValueOnce({ ...DETAIL, instructionReadToken: '잘못된 확인 정보', instructable: true });
    fireEvent.click(reload);
    expect(await screen.findByRole('alert', { name: '메모 보고 재확인 안내' })).toHaveTextContent('보고의 본문과 첨부를 확인하는 정보가 올바르지 않습니다. 다시 불러와 주세요.');
    expect(draft).toHaveValue('불완전한 조회 후 보존');
    expect(screen.queryByText(/최신 본문과 첨부를 불러왔습니다/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '내용을 확인했습니다' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '최신 내용 불러오기' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
    expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(1);
  });

  it('배경 재조회는 작성 중인 화면의 본문·첨부·읽은 내용 정보를 교체하지 않는다', async () => {
    const { client } = renderClient();
    const draft = await openReport();
    fireEvent.change(draft, { target: { value: '보존할 초안' } });
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, rptCn: '새 보고 본문', instructionReadToken: 'b'.repeat(64), attachments: [] });
    await act(async () => { await client.invalidateQueries({ queryKey: ['memo-report-detail'] }); });
    expect(screen.getByText(ROW.rptCn)).toBeVisible();
    expect(screen.queryByText('새 보고 본문')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '검토자료.txt 다운로드' })).toBeVisible();
    expect(draft).toHaveValue('보존할 초안');
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));
    await waitFor(() => expect(mocks.updateDrctMatter).toHaveBeenCalledWith(5, { drctnMttr: '보존할 초안', instructionReadToken: READ_TOKEN }));
  });

  it('409 뒤 초안을 유지하고 최신 본문·첨부 표시, 확인, 별도 저장을 차례로 요구한다', async () => {
    mocks.updateDrctMatter.mockRejectedValueOnce({ response: { status: 409, data: { code: 'C013' } } });
    renderClient();
    const draft = await openReport();
    fireEvent.change(draft, { target: { value: '읽고 작성한 지시' } });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));
    const reload = await screen.findByRole('button', { name: '최신 내용 불러오기' });
    expect(draft).toHaveValue('읽고 작성한 지시');
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
    expect(mocks.getMemoReport).toHaveBeenCalledTimes(1);
    const latest = { ...DETAIL, rptCn: '최신 보고 본문', instructionReadToken: 'b'.repeat(64), attachments: [{ ...FILE, fileSn: 2, orignlFileNm: '수정자료.txt' }], instructable: true };
    mocks.getMemoReport.mockResolvedValue(latest);
    fireEvent.click(reload);
    expect(await screen.findByText('최신 보고 본문')).toBeVisible();
    expect(screen.queryByRole('button', { name: '검토자료.txt 다운로드' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '수정자료.txt 다운로드' })).toBeVisible();
    expect(draft).toHaveValue('읽고 작성한 지시');
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
    expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '내용을 확인했습니다' }));
    expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));
    await waitFor(() => expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(2));
    expect(mocks.updateDrctMatter).toHaveBeenLastCalledWith(5, { drctnMttr: '읽고 작성한 지시', instructionReadToken: latest.instructionReadToken });
  });

  it('지시사항 등록 시 다른 탭을 포함한 memo-reports 목록 쿼리를 무효화한다', async () => {
    const { client } = renderClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    client.setQueryData(['memo-reports', 'MY', '', 1, 10], { list: [ROW], total: 1 });
    client.setQueryData(['memo-reports', 'RECEIVED', '', 1, 10], { list: [ROW], total: 1 });
    const draft = await openReport();
    fireEvent.change(draft, { target: { value: '목록 갱신 지시' } });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));

    await waitFor(() => expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['memo-reports'] }));
    expect(client.getQueryState(['memo-reports', 'MY', '', 1, 10])?.isInvalidated).toBe(true);
  });

  it.each([401, 403, 404, 503])('최신 조회가 %s이면 초안을 보존하고 실패한 채 확인·저장을 열지 않는다', async (status) => {
    mocks.updateDrctMatter.mockRejectedValueOnce({ response: { status: 409 } });
    renderClient();
    const draft = await openReport();
    fireEvent.change(draft, { target: { value: '실패해도 보존할 초안' } });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));
    const reload = await screen.findByRole('button', { name: '최신 내용 불러오기' });
    mocks.getMemoReport.mockRejectedValueOnce({ response: { status } });
    fireEvent.click(reload);
    await waitFor(() => expect(screen.getByRole('alert', { name: '메모 보고 재확인 안내' })).toHaveTextContent(/불러오지 못했습니다|권한|로그인|찾을 수 없습니다/));
    expect(draft).toHaveValue('실패해도 보존할 초안');
    expect(screen.queryByRole('button', { name: '내용을 확인했습니다' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
    expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(1);
    mocks.getMemoReport.mockResolvedValueOnce({ ...DETAIL, instructionReadToken: 'b'.repeat(64), instructable: true });
    fireEvent.click(screen.getByRole('button', { name: '최신 내용 불러오기' }));
    expect(await screen.findByRole('button', { name: '내용을 확인했습니다' })).toBeEnabled();
    expect(draft).toHaveValue('실패해도 보존할 초안');
  });

  it('다운로드 실패를 파일 없음으로 숨기지 않고 초안과 첨부를 남긴다', async () => {
    mocks.downloadFile.mockRejectedValueOnce(new Error('download failed'));
    renderClient();
    const draft = await openReport();
    fireEvent.change(draft, { target: { value: '작성 중' } });
    fireEvent.click(screen.getByRole('button', { name: '검토자료.txt 다운로드' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('내려받지 못했습니다'), 'error'));
    expect(draft).toHaveValue('작성 중');
    expect(screen.getByRole('button', { name: '검토자료.txt 다운로드' })).toBeVisible();
    expect(screen.queryByText('첨부파일이 없습니다.')).not.toBeInTheDocument();
  });

  it('지시 저장의 연속 클릭은 요청 한 번만 보낸다', async () => {
    let finish!: () => void;
    mocks.updateDrctMatter.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    renderClient();
    const draft = await openReport();
    fireEvent.change(draft, { target: { value: '한 번만 저장' } });
    const save = screen.getByRole('button', { name: '지시사항 등록' });
    act(() => { fireEvent.click(save); fireEvent.click(save); });
    await waitFor(() => expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(1));
    await act(async () => finish());
  });

  it('지시 교체 확인 중 계정 권한 범위가 바뀌면 확인 후에도 이전 보고에 쓰지 않는다', async () => {
    let confirm!: (answer: boolean) => void;
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: '기존 지시', instructable: true });
    mocks.confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => { confirm = resolve; }));
    const view = renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    fireEvent.change(await screen.findByRole('textbox', { name: /지시사항 다시 남기기/ }), { target: { value: '이전 계정 초안' } });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 바꾸기' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    mocks.user = { role: 'ROLE_USER', esntlId: 'OTHER', permissions: ['MEMO_RPT_READ'], authorizationVersion: 'v2' };
    view.rerenderClient();
    await act(async () => confirm(true));
    expect(mocks.updateDrctMatter).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('이전 계정 초안')).not.toBeInTheDocument();
  });

  it('닫은 보고의 늦은 응답은 새 보고의 본문이나 읽은 내용 정보가 되지 않는다', async () => {
    let finishOld!: (value: unknown) => void;
    const other = { ...DETAIL, memoRptSn: 6, rptTtl: '다른 보고', rptCn: '다른 보고 본문', instructionReadToken: 'b'.repeat(64), instructable: true };
    mocks.getReceivedReports.mockResolvedValue({ list: [ROW, other], total: 2 });
    mocks.getMemoReport.mockImplementation((sn: number) => sn === 5 ? new Promise((resolve) => { finishOld = resolve; }) : Promise.resolve(other));
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledWith(5));
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' }).at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: '다른 보고 보고 열기' }));
    expect(await screen.findByText('다른 보고 본문')).toBeVisible();
    await act(async () => finishOld({ ...DETAIL, rptCn: '늦게 온 본문' }));
    expect(screen.queryByText('늦게 온 본문')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: /지시사항 남기기/ }), { target: { value: '다른 보고 지시' } });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));
    await waitFor(() => expect(mocks.updateDrctMatter).toHaveBeenCalledWith(6, { drctnMttr: '다른 보고 지시', instructionReadToken: other.instructionReadToken }));
  });

  it('이전 계정 범위의 늦은 상세 응답은 같은 보고를 다시 열어도 채택하지 않는다', async () => {
    let finishOld!: (value: unknown) => void;
    const latest = { ...DETAIL, rptCn: '새 계정에서 읽은 본문', instructionReadToken: 'c'.repeat(64), instructable: true };
    mocks.getMemoReport.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; })).mockResolvedValue(latest);
    const view = renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledTimes(1));
    mocks.user = { role: 'ROLE_USER', esntlId: 'NEW_ACCOUNT', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_INSTRUCT'], authorizationVersion: 'v2' };
    view.rerenderClient();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    expect(await screen.findByText('새 계정에서 읽은 본문')).toBeVisible();
    await act(async () => finishOld({ ...DETAIL, rptCn: '이전 계정의 늦은 본문' }));
    expect(screen.queryByText('이전 계정의 늦은 본문')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: /지시사항 남기기/ }), { target: { value: '새 계정 지시' } });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));
    await waitFor(() => expect(mocks.updateDrctMatter).toHaveBeenCalledWith(5, { drctnMttr: '새 계정 지시', instructionReadToken: latest.instructionReadToken }));
  });

  it('다른 보고 번호의 상세 응답을 본문이나 지시 기준으로 채택하지 않는다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, memoRptSn: 99, rptCn: '대상이 다른 본문', instructable: true });
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    expect(await screen.findByText('보고를 불러오지 못했습니다.')).toBeVisible();
    expect(screen.queryByText('대상이 다른 본문')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '지시사항 등록' })).not.toBeInTheDocument();
    expect(mocks.updateDrctMatter).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('메모보고 열람', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 수신자(ROW.rptrId) 본인으로 연다 — 지시사항은 수신자만 남긴다(DIP I7, GAP-MEMO-001).
    mocks.user = { role: 'ROLE_ADMIN', esntlId: 'USR_B', permissions: ['MEMO_RPT_READ_ALL', 'MEMO_RPT_INSTRUCT'], authorizationVersion: 'v1' };
    const page = { list: [ROW], total: 1 };
    mocks.getReceivedReports.mockResolvedValue(page);
    mocks.getMyReports.mockResolvedValue(page);
    mocks.getMemoReports.mockResolvedValue(page);
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: '9월까지 검토 바랍니다.', editable: true, deletable: true });
    mocks.updateMemoReport.mockResolvedValue(undefined);
    mocks.deleteMemoReport.mockResolvedValue(undefined);
    mocks.confirm.mockReset();
    mocks.confirm.mockResolvedValue(true);
  });

  it('행을 열면 본문과 지시사항을 보여 준다 — 종전에는 여는 방법이 없었다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledWith(5));
    expect(await screen.findByText('서버 증설이 필요합니다.')).toBeVisible();
    expect(screen.getByText('9월까지 검토 바랍니다.')).toBeVisible();
    // 목록 행에도 수신자가 있으므로 모달 안으로 범위를 좁힌다.
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('박수신')).toBeVisible();
  });

  /**
   * [2026-08-28] 이 계약은 **한계를 고지하는 것**에서 **기능이 있는 것**으로 바뀐다.
   *
   * 종전에는 지시사항을 남기는 경로가 화면에 없어서 "아직 제공되지 않습니다" 라고 고지만
   * 했다(그 고지 자체는 옳았다 — 빈칸으로 두면 '아직 안 왔다'와 '남길 방법이 없다'를 구분할
   * 수 없다). 이제 PATCH /{sn}/instr-cn 을 배선했으므로 그 고지가 거짓이 된다.
   */
  // 받은 사람의 첫 열람은 상세 조회가 남긴다. 목록 행은 열기 전 값이라 다시 읽지 않으면 방금 읽은 보고가 '미열람'으로 남는다.
  it('미열람 보고를 열어 열람 시각이 남으면 목록을 다시 읽어 그 행을 열람됨으로 보인다', async () => {
    mocks.getReceivedReports.mockResolvedValueOnce({ list: [ROW], total: 1 });
    mocks.getReceivedReports.mockResolvedValue({ list: [{ ...ROW, rptrInqDt: '2026-08-28T10:00:00' }], total: 1 });
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, rptrInqDt: '2026-08-28T10:00:00' });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByText('서버 증설이 필요합니다.')).toBeVisible();
    await waitFor(() => expect(mocks.getReceivedReports).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('열람됨')).toBeInTheDocument();
    // 다시 읽은 뒤에도 연 행의 판정은 그대로라 되풀이해 읽지 않는다.
    await act(async () => { await Promise.resolve(); });
    expect(mocks.getReceivedReports).toHaveBeenCalledTimes(2);
  });

  it('상세 응답에 열람 시각이 없으면 목록을 다시 읽지 않는다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByText('서버 증설이 필요합니다.')).toBeVisible();
    await act(async () => { await Promise.resolve(); });
    expect(mocks.getReceivedReports).toHaveBeenCalledTimes(1);
  });

  it('지시사항이 없으면 남길 수 있는 입력을 제공한다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: undefined });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByText('등록된 지시사항이 없습니다.')).toBeVisible();
    expect(screen.getByLabelText('지시사항 남기기', { exact: false })).toBeInTheDocument();
    // 이제 기능이 있으므로 없다고 말하면 안 된다.
    expect(screen.queryByText(/아직 화면에 제공되지 않습니다/)).not.toBeInTheDocument();
  });

  it('지시사항을 입력해 등록하면 서버로 나가고 상세를 다시 읽는다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: undefined });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    fireEvent.change(await screen.findByLabelText('지시사항 남기기', { exact: false }), {
      target: { value: '9월까지 검토 바랍니다.' },
    });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 등록' }));

    await waitFor(() => expect(mocks.updateDrctMatter)
      .toHaveBeenCalledWith(5, { drctnMttr: '9월까지 검토 바랍니다.', instructionReadToken: READ_TOKEN }));
  });

  it('작성자에게는 지시사항 입력을 보이지 않는다 — 지시는 받은 사람이 남긴다 (DIP I7)', async () => {
    mocks.user = { role: 'ROLE_USER', esntlId: 'USR_A', permissions: ['MEMO_RPT_READ'], authorizationVersion: 'v1' };
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: undefined });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByText('등록된 지시사항이 없습니다.')).toBeVisible();
    expect(screen.queryByLabelText('지시사항 남기기', { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '지시사항 등록' })).not.toBeInTheDocument();
  });

  /**
   * [2026-10-16 GAP-MEMO-001] 지시는 수신자만 남긴다. 종전에는 전체 수정 권한(MEMO_RPT_UPDATE_ALL)이 지시도 열었는데,
   * 지시에는 작성자 칸이 없어 보고한 사람에게는 수신자의 지시처럼 보였다. 힌트 없는 행에서 화면이 계산할 때도 같다.
   */
  it('전체 수정 권한자라도 수신자가 아니면 힌트 없는 행에서 지시 입력을 계산해 내지 않는다 (GAP-MEMO-001)', async () => {
    mocks.user = { role: 'ROLE_ADMIN', esntlId: 'USR_ADMIN', permissions: ['MEMO_RPT_READ_ALL', 'MEMO_RPT_UPDATE_ALL', 'MEMO_RPT_INSTRUCT'], authorizationVersion: 'v1' };
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: undefined });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByText('등록된 지시사항이 없습니다.')).toBeVisible();
    expect(screen.queryByLabelText('지시사항 남기기', { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '지시사항 등록' })).not.toBeInTheDocument();
  });

  it('서버 판정(instructable=true)이 오면 그대로 따른다 — 화면은 서버 판정을 먼저 쓴다', async () => {
    mocks.user = { role: 'ROLE_ADMIN', esntlId: 'USR_ADMIN', permissions: ['MEMO_RPT_READ_ALL', 'MEMO_RPT_INSTRUCT'], authorizationVersion: 'v1' };
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: undefined, instructable: true });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByLabelText('지시사항 남기기', { exact: false })).toBeInTheDocument();
  });

  it('서버 판정(instructable=false)이 오면 수신자에게도 지시 입력을 보이지 않는다 — 지시 권한을 회수한 경우', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: undefined, instructable: false });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByText('등록된 지시사항이 없습니다.')).toBeVisible();
    expect(screen.queryByLabelText('지시사항 남기기', { exact: false })).not.toBeInTheDocument();
  });

  it('지시 기능 권한이 없으면 수신자라도 힌트 없는 행에서 지시 입력을 계산해 내지 않는다', async () => {
    mocks.user = { role: 'ROLE_USER', esntlId: 'USR_B', permissions: ['MEMO_RPT_READ'], authorizationVersion: 'v1' };
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: undefined });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByText('등록된 지시사항이 없습니다.')).toBeVisible();
    expect(screen.queryByLabelText('지시사항 남기기', { exact: false })).not.toBeInTheDocument();
  });

  it('이미 있는 지시를 다른 내용으로 바꾸면 먼저 확인하고, 취소하면 보내지 않는다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: '9월까지 검토 바랍니다.', instructable: true });
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    fireEvent.change(await screen.findByLabelText('지시사항 다시 남기기', { exact: false }), {
      target: { value: '10월로 미룹니다.' },
    });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 바꾸기' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: '지시 바꾸기' })));
    expect(mocks.updateDrctMatter).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '지시사항 바꾸기' }));
    await waitFor(() => expect(mocks.updateDrctMatter).toHaveBeenCalledWith(5, { drctnMttr: '10월로 미룹니다.', instructionReadToken: READ_TOKEN }));
    expect(mocks.toast).toHaveBeenCalledWith('지시사항을 바꿨습니다.', 'success');
  });

  it.each([
    [true, '이전 지시를 새 지시로 바꿉니다. 이전 지시는 남지 않고, 보고한 사람에게 지시가 변경되었다고 알립니다.'],
    [false, '이전 지시를 새 지시로 바꿉니다. 이전 지시는 남지 않습니다.'],
  ])('지시 바꾸기 확인은 알림 기능이 있을 때만 보고한 사람에게 알린다고 말한다(알림 %s, GAP-COMPOSE-001)', async (notifies, message) => {
    channels.notification = notifies;
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: '9월까지 검토 바랍니다.', instructable: true });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    fireEvent.change(await screen.findByLabelText('지시사항 다시 남기기', { exact: false }), {
      target: { value: '10월로 미룹니다.' },
    });
    fireEvent.click(screen.getByRole('button', { name: '지시사항 바꾸기' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm.mock.calls[0]![0]).toEqual(expect.objectContaining({ title: '지시 바꾸기', message }));
    await waitFor(() => expect(mocks.updateDrctMatter).toHaveBeenCalledWith(5, { drctnMttr: '10월로 미룹니다.', instructionReadToken: READ_TOKEN }));
  });

  it('목록에서 지시가 달린 보고를 구분한다', async () => {
    const page = { list: [{ ...ROW, drctnMttr: '9월까지 검토 바랍니다.' }, { ...ROW, memoRptSn: 6, rptTtl: '4분기 계획', drctnMttr: undefined }], total: 2 };
    mocks.getReceivedReports.mockResolvedValue(page);
    renderClient();

    expect(await screen.findByText('지시 있음')).toBeInTheDocument();
    expect(screen.getAllByText('지시 있음')).toHaveLength(1);
  });

  it('빈 지시사항은 보내지 않고 그 사실을 말한다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, drctnMttr: undefined });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    fireEvent.click(await screen.findByRole('button', { name: '지시사항 등록' }));

    expect(await screen.findByText('지시사항을 입력해 주세요.')).toBeVisible();
    expect(mocks.updateDrctMatter).not.toHaveBeenCalled();
  });

  it('상세 조회가 실패하면 빈 보고로 위장하지 않고 재시도를 제공한다', async () => {
    mocks.getMemoReport.mockRejectedValue(new Error('boom'));
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));

    expect(await screen.findByText('보고를 불러오지 못했습니다.')).toBeVisible();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  it('열람 상태와 안내는 수신자의 첫 열람 의미를 설명한다', async () => {
    mocks.getReceivedReports.mockResolvedValue({
      list: [{ ...ROW, rptrInqDt: '2026-08-28T10:00:00' }],
      total: 1,
    });
    renderClient();

    const readStatus = await screen.findByText('열람됨');
    expect(readStatus).toBeVisible();
    // 상태 표지는 대비가 계약된 공용 배지 변형을 쓴다 — 낱색 팔레트 글자는 카드 위 4.5:1 을 보장하지 못한다.
    expect(readStatus).toHaveAttribute('data-slot', 'badge');
    expect(readStatus).toHaveAttribute('data-variant', 'success-soft');
    expect(screen.getByText('(수신자가 처음 열람한 시각을 기록합니다)')).toBeVisible();
    expect(screen.queryByText('수신확인')).not.toBeInTheDocument();
  });

  it('이름 매핑이 비어도 작성자와 수신자 식별 축을 숨기지 않는다', async () => {
    const page = { list: [{ ...ROW, wrterNm: null, rptrNm: null }], total: 1 };
    mocks.getReceivedReports.mockResolvedValue(page);
    mocks.getMyReports.mockResolvedValue(page);
    mocks.getMemoReports.mockResolvedValue(page);

    renderClient();

    expect(await screen.findByText('USR_A')).toBeVisible();
    expect(screen.getByText('USR_B')).toBeVisible();
  });
  /*
    [2026-09-08 PD-RPT-001] 수정·삭제.

    서버는 완비였지만 화면이 "내가 고칠 수 있는가" 를 판정할 정보를 못 받았다 — 쓰기 인가는
    owner 가드는 loginId 축인데 열람 인가는 esntlId 축(userId·rptrId)이다.
    서버가 수정(editable)·삭제(deletable)를 각각 판정하고 화면은 그 결과로 액션 노출을 정한다.
  */
  it('수정·삭제 capability가 모두 false이면 두 액션을 노출하지 않는다', async () => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, editable: false, deletable: false });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await screen.findByText('서버 증설이 필요합니다.');

    expect(screen.queryByRole('button', { name: '수정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '삭제' })).toBeNull();
    // 모달 자체의 X 버튼도 '닫기' 라 이름이 겹친다 — footer 의 것만 센다.
    expect(screen.getAllByRole('button', { name: '닫기' }).length).toBeGreaterThan(0);
  });

  it.each([
    { editable: true, deletable: false },
    { editable: false, deletable: true },
    { editable: undefined, deletable: undefined },
  ])('수정($editable)·삭제($deletable) capability를 각각 적용한다', async ({ editable, deletable }) => {
    mocks.getMemoReport.mockResolvedValue({ ...DETAIL, editable, deletable });
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await screen.findByText('서버 증설이 필요합니다.');

    expect(Boolean(screen.queryByRole('button', { name: '수정' }))).toBe(Boolean(editable));
    expect(Boolean(screen.queryByRole('button', { name: '삭제' }))).toBe(Boolean(deletable));
    expect(mocks.updateMemoReport).not.toHaveBeenCalled();
    expect(mocks.deleteMemoReport).not.toHaveBeenCalled();
  });

  it('수정은 바꾸지 않은 필드까지 함께 보낸다 — 서버 update 가 전체 치환이다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await screen.findByText('서버 증설이 필요합니다.');
    fireEvent.click(screen.getByRole('button', { name: '수정' }));

    const title = await screen.findByDisplayValue('3분기 운영 보고');
    fireEvent.change(title, { target: { value: '3분기 운영 보고(정정)' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));
    const [sn, body] = mocks.updateMemoReport.mock.calls[0]!;
    expect(sn).toBe(ROW.memoRptSn);
    // 화면이 묻지 않는 수신자·보고일자·버전도 상세에서 읽어 되돌려 보낸다 — 빠지면 서버가 지우거나 충돌을 모른다.
    expect(body).toMatchObject({
      rptTtl: '3분기 운영 보고(정정)',
      rptCn: '서버 증설이 필요합니다.',
      rptrId: ROW.rptrId,
      version: 0,
    });
  });

  /*
    [회귀 · P1 데이터 파괴] 상세 편집 상태가 **대상 전환 때 따라오던** 결함.

    `detailTarget` 은 어느 보고를 보는지이고 `isEditing`·editForm 은 그 보고에 대한 작성
    상태인데, 닫기 3경로와 행 클릭이 앞의 것만 바꿨다. 그래서 보고 A 를 수정하다 닫고 B 를
    열면 B 가 '수정 중' 상태로 **A 의 제목·본문·수신자** 를 담고 열렸고, 그대로 저장하면
    서버 update 가 전체 치환이라 B 의 원본이 복구 불가로 사라졌다(수신자까지 A 의 것으로
    재배정). 관리자는 모든 보고가 editable 이라 남의 보고도 덮어썼다.

    같은 파일의 '보고 작성' 은 openCompose 가 열 때마다 reset 해 이미 이 규율을 지켰다.
  */
  it('수정 중 닫고 다른 보고를 열면 읽기 상태로 열리고 앞 보고의 입력을 들고 가지 않는다', async () => {
    const OTHER = { ...ROW, memoRptSn: 9, rptTtl: '보안 점검 보고', rptCn: '패치 적용 완료', rptrId: 'USR_C' };
    mocks.getReceivedReports.mockResolvedValue({ list: [ROW, OTHER], total: 2 });
    mocks.getMemoReport.mockImplementation(async (sn: number) =>
      sn === OTHER.memoRptSn ? { ...OTHER, editable: true } : { ...ROW, editable: true });

    renderClient();

    // A 를 열어 수정 모드로 들어가 제목을 고친다(저장하지 않는다).
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await screen.findByText('서버 증설이 필요합니다.');
    fireEvent.click(screen.getByRole('button', { name: '수정' }));
    fireEvent.change(await screen.findByDisplayValue('3분기 운영 보고'), {
      target: { value: '저장하지 않을 임시 제목' },
    });

    // 저장하지 않고 닫는다.
    const footerClose = screen.getAllByRole('button', { name: '닫기' });
    fireEvent.click(footerClose[footerClose.length - 1]!);

    // B 를 연다.
    fireEvent.click(await screen.findByRole('button', { name: '보안 점검 보고 보고 열기' }));
    await screen.findByText('패치 적용 완료');

    // ① 읽기 상태로 열려야 한다 — '수정' 버튼이 보이고 저장 버튼은 없다.
    expect(screen.getByRole('button', { name: '수정' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '저장' }), 'B 가 수정 모드로 열리면 안 된다').toBeNull();
    // ② 앞 보고의 입력이 남아 있으면 안 된다.
    expect(screen.queryByDisplayValue('저장하지 않을 임시 제목'), 'A 의 입력이 B 로 따라왔다').toBeNull();

    // ③ B 에서 수정을 열면 B 자신의 값이 보여야 한다.
    fireEvent.click(screen.getByRole('button', { name: '수정' }));
    expect(await screen.findByDisplayValue('보안 점검 보고')).toBeVisible();

    // ④ 저장 본문이 B 의 수신자로 나가야 한다 — A 의 rptrId 가 실리면 수신자 재배정이다.
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));
    const [sn, body] = mocks.updateMemoReport.mock.calls[0]!;
    expect(sn).toBe(OTHER.memoRptSn);
    expect(body).toMatchObject({ rptTtl: '보안 점검 보고', rptrId: OTHER.rptrId });
  });

  it('삭제는 중복 실행을 막고 진행을 드러내며 실패 사유를 그대로 알린다', async () => {
    let reject: (error: unknown) => void = () => undefined;
    mocks.deleteMemoReport.mockReturnValue(new Promise((_resolve, next) => { reject = next; }));
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await screen.findByText('서버 증설이 필요합니다.');
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(mocks.deleteMemoReport).toHaveBeenCalledTimes(1));
    expect(mocks.deleteMemoReport).toHaveBeenCalledWith(5, 0);
    const pending = screen.getByRole('button', { name: '삭제 중…' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(pending);
    expect(mocks.deleteMemoReport).toHaveBeenCalledTimes(1);

    reject({ response: { data: { message: '이미 처리된 보고입니다.' } } });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('이미 처리된 보고입니다.'),
      'error',
    ));
  });

  it('삭제 응답이 도착하기 전에 화면을 떠나도 이전 목록을 다시 쓸 수 없게 한다', async () => {
    let finish!: () => void;
    mocks.deleteMemoReport.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const { client, unmount } = renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await screen.findByText('서버 증설이 필요합니다.');
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(mocks.deleteMemoReport).toHaveBeenCalledWith(5, 0));
    const list = client.getQueryCache().find({ queryKey: ['memo-reports'], exact: false });
    expect(list?.state.isInvalidated).toBe(false);
    unmount();
    await act(async () => { finish(); });
    expect(list?.state.isInvalidated).toBe(true);
    expect(mocks.toast).not.toHaveBeenCalledWith('보고를 삭제했습니다.', 'success');
  });

  it('삭제는 대상을 밝힌 확인을 거치고 취소하면 아무것도 지우지 않는다', async () => {
    mocks.confirm.mockResolvedValue(false);
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await screen.findByText('서버 증설이 필요합니다.');
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm.mock.calls[0]![0].message).toContain('3분기 운영 보고');
    expect(mocks.deleteMemoReport).not.toHaveBeenCalled();
  });
});

describe('메모보고 수정 첨부파일', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user = { role: 'ROLE_USER', permissions: ['FILE_UPLOAD'], authorizationVersion: 'v1' };
    const page = { list: [ROW], total: 1 };
    mocks.getReceivedReports.mockResolvedValue(page);
    mocks.getMyReports.mockResolvedValue(page);
    mocks.getMemoReports.mockResolvedValue(page);
    mocks.getMemoReport.mockReset().mockResolvedValue({
      ...DETAIL,
      atchFileSn: 77,
      attachments: [FILE],
      editable: true,
    });
    mocks.updateMemoReport.mockReset().mockResolvedValue(undefined);
    mocks.uploadFiles.mockReset();
  });

  const openEditForm = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '3분기 운영 보고 보고 열기' }));
    await screen.findByText('서버 증설이 필요합니다.');
    fireEvent.click(await screen.findByRole('button', { name: '수정' }));
    return within(screen.getByRole('dialog', { name: '3분기 운영 보고' }));
  };

  it('FILE_UPLOAD 권한이 있으면 수정에서 새 첨부파일을 올려 교체하고 재시도 시 중복 업로드를 피한다', async () => {
    mocks.uploadFiles.mockResolvedValue(99);
    mocks.updateMemoReport
      .mockRejectedValueOnce(new Error('일시 저장 오류'))
      .mockResolvedValueOnce(undefined);
    renderClient();
    const dialog = await openEditForm();

    const replacement = new File(['next'], 'replacement.pdf', { type: 'application/pdf' });
    fireEvent.change(dialog.getByLabelText('파일 첨부 선택'), { target: { files: [replacement] } });
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));
    expect(mocks.uploadFiles.mock.calls[0]![0]).toEqual([replacement]);
    expect(mocks.updateMemoReport.mock.calls[0]![1]).toMatchObject({ atchFileSn: 99 });

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(2));
    expect(mocks.uploadFiles).toHaveBeenCalledTimes(1);
    expect(mocks.updateMemoReport.mock.calls[1]![1]).toMatchObject({ atchFileSn: 99 });
  });

  it('수정 저장 409 시 작성 중 제목·본문·첨부를 보존하고 최신 버전으로 재저장하거나 되돌릴 수 있으며 목록을 무효화한다', async () => {
    mocks.uploadFiles.mockResolvedValue(99);
    mocks.updateMemoReport
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } })
      .mockResolvedValueOnce(undefined);
    const { client } = renderClient();
    client.setQueryData(['memo-reports', 'MY', '', 1, 10], { list: [ROW], total: 1 });
    const dialog = await openEditForm();
    const titleInput = dialog.getByRole('textbox', { name: /^제목/ });
    const bodyInput = dialog.getByRole('textbox', { name: /^내용/ });
    const replacement = new File(['next'], 'replacement.pdf', { type: 'application/pdf' });
    fireEvent.change(titleInput, { target: { value: '초안 제목' } });
    fireEvent.change(bodyInput, { target: { value: '초안 본문' } });
    fireEvent.change(dialog.getByLabelText('파일 첨부 선택'), { target: { files: [replacement] } });
    mocks.getMemoReport.mockResolvedValueOnce({
      ...DETAIL,
      rptTtl: '서버 최신 제목',
      rptCn: '다른 사용자가 먼저 저장한 본문',
      version: 9,
      atchFileSn: 77,
      attachments: [FILE],
      editable: true,
    });

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    expect(await dialog.findByText('다른 사용자가 먼저 저장한 본문')).toBeVisible();
    expect(dialog.getByText(/최신 서버 제목: 서버 최신 제목/)).toBeVisible();
    expect(titleInput).toHaveValue('초안 제목');
    expect(bodyInput).toHaveValue('초안 본문');
    expect(dialog.getByRole('button', { name: '저장' })).toBeEnabled();
    expect(client.getQueryState(['memo-reports', 'MY', '', 1, 10])?.isInvalidated).toBe(true);

    // 최신 버전(9)과 이미 올린 첨부(99)로 재업로드 없이 다시 저장할 수 있다.
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(2));
    expect(mocks.uploadFiles).toHaveBeenCalledTimes(1);
    expect(mocks.updateMemoReport.mock.calls[1]![1]).toMatchObject({
      rptTtl: '초안 제목',
      rptCn: '초안 본문',
      atchFileSn: 99,
      version: 9,
    });
  });

  it('수정 저장 409 복구 배너에서 최신 내용으로 되돌리기를 누르면 최신 서버 값으로 교체하고 첨부 초안을 비운다', async () => {
    mocks.updateMemoReport.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();
    const dialog = await openEditForm();
    fireEvent.change(dialog.getByRole('textbox', { name: /^제목/ }), { target: { value: '버릴 초안 제목' } });
    fireEvent.change(dialog.getByRole('textbox', { name: /^내용/ }), { target: { value: '버릴 초안 본문' } });
    mocks.getMemoReport.mockResolvedValueOnce({
      ...DETAIL,
      rptTtl: '서버 최신 제목',
      rptCn: '서버 최신 본문',
      version: 4,
      atchFileSn: 77,
      attachments: [FILE],
      editable: true,
    });

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    fireEvent.click(await dialog.findByRole('button', { name: '최신 내용으로 되돌리기' }));

    expect(dialog.getByRole('textbox', { name: /^제목/ })).toHaveValue('서버 최신 제목');
    expect(dialog.getByRole('textbox', { name: /^내용/ })).toHaveValue('서버 최신 본문');
    expect(dialog.queryByRole('button', { name: '최신 내용으로 되돌리기' })).toBeNull();
  });

  it('수정 저장 409 뒤 지시가 등록돼 editable=false 이면 초안을 유지하고 저장 버튼을 비활성화한다', async () => {
    mocks.updateMemoReport.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();
    const dialog = await openEditForm();
    const bodyInput = dialog.getByRole('textbox', { name: /^내용/ });
    fireEvent.change(bodyInput, { target: { value: '복사할 초안 본문' } });
    mocks.getMemoReport.mockResolvedValueOnce({
      ...DETAIL,
      drctnMttr: '검토 완료',
      version: 5,
      atchFileSn: 77,
      attachments: [FILE],
      editable: false,
    });

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    expect(await dialog.findByText(/지시사항이 등록되어 더 이상 수정할 수 없습니다/)).toBeVisible();
    expect(bodyInput).toHaveValue('복사할 초안 본문');
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('수정 저장 409 시 최신 상세 재조회에 실패하면 수정 내용과 모드를 유지한다 (I5)', async () => {
    mocks.updateMemoReport.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();
    const dialog = await openEditForm();
    const bodyInput = dialog.getByRole('textbox', { name: /^내용/ });
    fireEvent.change(bodyInput, { target: { value: '보존할 수정 본문' } });
    mocks.getMemoReport.mockRejectedValueOnce(new Error('재조회 장애'));

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('수정 내용을 유지했습니다.'), 'error'));
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: '최신 내용 다시 불러오기' })).toBeEnabled();
    expect(bodyInput).toHaveValue('보존할 수정 본문');
  });

  it('409 자동 재조회 실패 뒤 수동 복구가 충돌 배너·editable·첨부 해제 결속을 복원하고 두 번째 실패에서는 이전 되돌리기를 비운다 (B1·B2)', async () => {
    mocks.updateMemoReport
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();
    const dialog = await openEditForm();
    const bodyInput = dialog.getByRole('textbox', { name: /^내용/ });
    fireEvent.change(bodyInput, { target: { value: '유지할 본문 초안' } });
    // 기존 첨부 77 해제 의도 선택
    fireEvent.click(dialog.getByRole('button', { name: '기존 첨부 해제' }));
    // 첫 409 뒤 자동 재조회 실패
    mocks.getMemoReport.mockRejectedValueOnce(new Error('일시 장애'));
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    const retryBtn = await dialog.findByRole('button', { name: '최신 내용 다시 불러오기' });
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(dialog.queryByRole('button', { name: '최신 내용으로 되돌리기' })).toBeNull();

    // 수동 재조회 성공 — 다른 사용자가 첨부를 88로 교체하고 버전 2로 올렸다.
    mocks.getMemoReport.mockResolvedValueOnce({
      ...DETAIL,
      rptTtl: 'v2 서버 제목',
      rptCn: 'v2 서버 본문',
      version: 2,
      atchFileSn: 88,
      attachments: [{ ...FILE, atchFileSn: 88, orignlFileNm: '새첨부.txt' }],
      editable: true,
    });
    fireEvent.click(retryBtn);

    expect(await dialog.findByText(/최신 서버 제목: v2 서버 제목/)).toBeVisible();
    expect(dialog.getByRole('button', { name: '최신 내용으로 되돌리기' })).toBeEnabled();
    expect(dialog.getByText(/다른 사용자가 첨부파일을 변경하여 기존 첨부 해제 선택을 초기화했습니다/)).toBeVisible();
    expect(bodyInput).toHaveValue('유지할 본문 초안');

    // 재저장 시 기존 첨부 88이 조용히 해제되지 않고 유지되며, 두 번째 409 재조회 실패 시 이전 되돌리기 버튼이 사라진다.
    mocks.getMemoReport.mockRejectedValueOnce(new Error('두 번째 재조회 장애'));
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(2));
    expect(mocks.updateMemoReport.mock.calls[1]![1]).toMatchObject({
      version: 2,
      atchFileSn: 88,
    });
    expect(await dialog.findByRole('button', { name: '최신 내용 다시 불러오기' })).toBeEnabled();
    expect(dialog.queryByRole('button', { name: '최신 내용으로 되돌리기' })).toBeNull();
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('409 자동 재조회 실패 뒤 수동 복구 응답이 editable=false 이면 저장 버튼을 비활성화한다 (B1)', async () => {
    mocks.updateMemoReport.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();
    const dialog = await openEditForm();
    fireEvent.change(dialog.getByRole('textbox', { name: /^내용/ }), { target: { value: '복사할 초안' } });
    mocks.getMemoReport.mockRejectedValueOnce(new Error('네트워크 오류'));
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    const retryBtn = await dialog.findByRole('button', { name: '최신 내용 다시 불러오기' });
    mocks.getMemoReport.mockResolvedValueOnce({
      ...DETAIL,
      drctnMttr: '지시 등록됨',
      version: 3,
      editable: false,
    });
    fireEvent.click(retryBtn);

    expect(await dialog.findByText(/지시사항이 등록되어 더 이상 수정할 수 없습니다/)).toBeVisible();
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('목록 무효화 전 진행 중인 memo-reports GET을 cancelQueries로 취소한다 (N1)', async () => {
    const { client } = renderClient();
    const cancelSpy = vi.spyOn(client, 'cancelQueries');
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    const dialog = await openEditForm();
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith({ queryKey: ['memo-reports'] }));
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['memo-reports'] }));
  });

  it('수정 중 첨부 해제나 파일 선택만 변경해도 닫기 확인을 거친다 (N3)', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    renderClient();
    const dialog = await openEditForm();
    fireEvent.click(dialog.getByRole('button', { name: '기존 첨부 해제' }));
    fireEvent.click(dialog.getAllByRole('button', { name: '닫기' })[0]!);

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(dialog.getByRole('button', { name: '기존 첨부 유지' })).toBeVisible();
  });

  it('이전 보고의 늦은 409 응답은 닫고 연 다음 보고의 저장을 잠그지 않는다 (B1-A)', async () => {
    let rejectStaleEdit!: (error: unknown) => void;
    mocks.updateMemoReport.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectStaleEdit = reject; }));
    const reportB = { ...DETAIL, memoRptSn: 9, rptTtl: '두 번째 보고', rptCn: 'B 본문', editable: true, deletable: false, version: 1 };
    mocks.getReceivedReports.mockResolvedValue({ list: [ROW, reportB], total: 2, page: 1, size: 10, totalPage: 1 });
    mocks.getMemoReport.mockImplementation(async (sn: number) => (sn === 9 ? reportB : { ...DETAIL, editable: true }));
    renderClient();

    const dialogA = await openEditForm();
    fireEvent.click(dialogA.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));
    fireEvent.click(dialogA.getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(await screen.findByRole('button', { name: '두 번째 보고 보고 열기' }));
    const dialogB = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(dialogB.getByRole('button', { name: '수정' })).toBeEnabled());

    await act(async () => {
      rejectStaleEdit({ isAxiosError: true, response: { status: 409, data: {} } });
    });

    fireEvent.click(dialogB.getByRole('button', { name: '수정' }));
    expect(dialogB.getByRole('button', { name: '저장' })).toBeEnabled();
    expect(dialogB.queryByRole('button', { name: '최신 내용 다시 불러오기' })).toBeNull();
  });

  it('수동 재조회 중 수정 취소 뒤 다시 편집에 들어가도 이전 재조회 실패가 새 편집을 잠그지 않는다 (B1-A)', async () => {
    let rejectManualReload!: (error: unknown) => void;
    mocks.updateMemoReport.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    mocks.getMemoReport
      .mockResolvedValueOnce({ ...DETAIL, editable: true, version: 1 })
      .mockRejectedValueOnce(new Error('첫 재조회 실패'))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectManualReload = reject; }));
    renderClient();

    const dialog = await openEditForm();
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    const retryBtn = await dialog.findByRole('button', { name: '최신 내용 다시 불러오기' });

    fireEvent.click(retryBtn);
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledTimes(3));
    fireEvent.click(dialog.getByRole('button', { name: '취소' }));
    // 진행 중인 수동 재조회가 끝나기 전에는 수정 버튼이 잠겨 있어 stale 재진입을 막는다.
    expect(dialog.getByRole('button', { name: '수정' })).toBeDisabled();

    await act(async () => {
      rejectManualReload(new Error('늦은 수동 재조회 실패'));
    });

    await waitFor(() => expect(dialog.getByRole('button', { name: '수정' })).toBeEnabled());
    fireEvent.click(dialog.getByRole('button', { name: '수정' }));
    expect(dialog.getByRole('button', { name: '저장' })).toBeEnabled();
    expect(dialog.queryByRole('button', { name: '최신 내용 다시 불러오기' })).toBeNull();
  });

  it('편집 중 백그라운드 재조회로 최신 버전(v2)이 반영되면 충돌 배너가 뜨고 저장을 잠근다 (R4 B1-A)', async () => {
    let resolveReload!: (value: unknown) => void;
    const v1 = { ...DETAIL, editable: true, instructable: true, instructionReadToken: 'a'.repeat(64), version: 1 };
    const v2 = { ...v1, rptTtl: 'v2 서버 제목', rptCn: 'v2 서버 본문', instructionReadToken: 'b'.repeat(64), version: 2 };
    mocks.getMemoReport
      .mockResolvedValueOnce(v1)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveReload = resolve; }));
    mocks.updateDrctMatter.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();

    const dialog = await openEditForm();
    fireEvent.change(dialog.getByRole('textbox', { name: /지시사항 남기기/ }), { target: { value: '지시 초안' } });
    fireEvent.click(dialog.getByRole('button', { name: '지시사항 등록' }));
    const reloadBtn = await dialog.findByRole('button', { name: '최신 내용 불러오기' });
    fireEvent.click(reloadBtn);
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveReload(v2);
    });

    expect(await dialog.findByText(/최신 서버 제목: v2 서버 제목/)).toBeVisible();
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();
    fireEvent.click(dialog.getByRole('button', { name: '최신 버전 기준으로 계속 수정' }));
    expect(dialog.getByRole('button', { name: '저장' })).toBeEnabled();
  });

  it('저장 성공 뒤 후속 상세 재조회가 끝나기 전에는 재편집을 열지 않고 완료 후 최신 본문으로 연다 (R4 B1-A)', async () => {
    let resolveRefetch!: (value: unknown) => void;
    mocks.getMemoReport
      .mockResolvedValueOnce({ ...DETAIL, editable: true, version: 1 })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRefetch = resolve; }));
    mocks.updateMemoReport.mockResolvedValueOnce(undefined);
    renderClient();

    const dialog = await openEditForm();
    fireEvent.change(dialog.getByRole('textbox', { name: /^내용/ }), { target: { value: '새 저장 본문' } });
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledTimes(2));
    // 재조회 완료 전에는 편집 모드가 유지되고 저장 버튼이 잠겨 있어 저장 전 본문 재편집이 불가능하다.
    expect(dialog.getByRole('button', { name: '저장 중…' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: '수정' })).toBeDisabled();

    await act(async () => {
      resolveRefetch({ ...DETAIL, rptCn: '새 저장 본문', editable: true, version: 2 });
    });

    await waitFor(() => expect(dialog.getByRole('button', { name: '수정' })).toBeEnabled());
    fireEvent.click(dialog.getByRole('button', { name: '수정' }));
    expect(dialog.getByRole('textbox', { name: /^내용/ })).toHaveValue('새 저장 본문');
  });

  it('보고 A 의 PUT 이 진행 중일 때 닫고 연 보고 B 의 첫 저장이 useAppForm 잠금에 막히지 않는다 (R4 B1-A)', async () => {
    let resolvePutA!: () => void;
    mocks.updateMemoReport
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolvePutA = resolve; }))
      .mockResolvedValueOnce(undefined);
    const reportB = { ...DETAIL, memoRptSn: 9, rptTtl: '두 번째 보고', rptCn: 'B 본문', editable: true, deletable: false, version: 1 };
    mocks.getReceivedReports.mockResolvedValue({ list: [ROW, reportB], total: 2, page: 1, size: 10, totalPage: 1 });
    mocks.getMemoReport.mockImplementation(async (sn: number) => (sn === 9 ? reportB : { ...DETAIL, editable: true }));
    renderClient();

    const dialogA = await openEditForm();
    fireEvent.click(dialogA.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));
    fireEvent.click(dialogA.getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(await screen.findByRole('button', { name: '두 번째 보고 보고 열기' }));
    const dialogB = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(dialogB.getByRole('button', { name: '수정' })).toBeEnabled());
    fireEvent.click(dialogB.getByRole('button', { name: '수정' }));
    fireEvent.click(dialogB.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(2));
    expect(mocks.updateMemoReport.mock.calls[1]![0]).toBe(9);
    await act(async () => { resolvePutA(); });
  });

  it('편집 PUT 중 지시 409 가 먼저 도착하고 이어서 편집 409 가 도착해도 최신 조회 후 확인 단계를 요구한다 (R4 B1-B)', async () => {
    let rejectEdit!: (error: unknown) => void;
    const baseCompound = { ...DETAIL, editable: true, instructable: true, instructionReadToken: 'a'.repeat(64), version: 1 };
    const latestCompound = { ...baseCompound, rptTtl: '동시 변경 제목', instructionReadToken: 'b'.repeat(64), version: 2 };
    mocks.getMemoReport
      .mockResolvedValueOnce(baseCompound)
      .mockResolvedValueOnce(latestCompound);
    mocks.updateMemoReport.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectEdit = reject; }));
    mocks.updateDrctMatter.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();

    const dialog = await openEditForm();
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));

    fireEvent.change(dialog.getByRole('textbox', { name: /지시사항 남기기/ }), { target: { value: '동시 지시 초안' } });
    fireEvent.click(dialog.getByRole('button', { name: '지시사항 등록' }));
    await dialog.findByRole('status', { name: '메모 보고 재확인 안내' });

    await act(async () => {
      rejectEdit({ isAxiosError: true, response: { status: 409, data: {} } });
    });

    expect(await dialog.findByRole('button', { name: '내용을 확인했습니다' })).toBeEnabled();
    expect(dialog.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
  });

  it('지시 409 뒤 첨부 열람 제한 v2 를 거쳐 열람 가능한 v3 를 불러와도 확인 전까지 지시 등록을 막는다 (R4 B1-B)', async () => {
    mocks.user = { role: 'ROLE_USER', esntlId: 'RECV', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_INSTRUCT', 'MEMO_RPT_UPDATE'], authorizationVersion: 'v1' };
    const v1 = { ...DETAIL, rptrId: 'RECV', atchFileSn: null, attachments: [], editable: true, instructable: true, instructionReadToken: 'a'.repeat(64), version: 1 };
    const restrictedV2 = { ...v1, atchFileSn: 77, attachments: null, instructionReadToken: null, version: 2 };
    const readableV3 = { ...v1, atchFileSn: 77, attachments: [FILE], instructionReadToken: 'c'.repeat(64), version: 3 };
    mocks.getMemoReport
      .mockResolvedValueOnce(v1)
      .mockResolvedValueOnce(restrictedV2)
      .mockResolvedValueOnce(readableV3);
    mocks.updateDrctMatter.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    mocks.updateMemoReport
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();

    const dialog = await openEditForm();
    fireEvent.change(dialog.getByRole('textbox', { name: /지시사항 남기기/ }), { target: { value: '열람 제한 경유 지시' } });
    fireEvent.click(dialog.getByRole('button', { name: '지시사항 등록' }));
    await dialog.findByRole('status', { name: '메모 보고 재확인 안내' });

    // 편집 409 → 첨부 열람 제한 v2
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledTimes(2));
    expect(dialog.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();

    // 다시 편집 409 → 열람 가능 v3 (미완료 재확인 의무 유지)
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledTimes(3));
    expect(await dialog.findByRole('button', { name: '내용을 확인했습니다' })).toBeEnabled();
    expect(dialog.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();
  });

  it('지시 409 뒤 첨부 열람 제한 v2 를 거쳐 편집 저장 성공으로 열람 가능 v3 를 받아도 확인 전까지 지시 등록을 막는다 (R5 B1-B)', async () => {
    mocks.user = { role: 'ROLE_USER', esntlId: 'RECV', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_INSTRUCT', 'MEMO_RPT_UPDATE'], authorizationVersion: 'v1' };
    const v1 = { ...DETAIL, rptrId: 'RECV', atchFileSn: null, attachments: [], editable: true, instructable: true, instructionReadToken: 'a'.repeat(64), version: 1 };
    const restrictedV2 = { ...v1, atchFileSn: 77, attachments: null, instructionReadToken: null, version: 2 };
    const readableV3 = { ...v1, atchFileSn: null, attachments: [], editable: true, instructable: true, instructionReadToken: 'c'.repeat(64), version: 3 };
    mocks.getMemoReport
      .mockResolvedValueOnce(v1)
      .mockResolvedValueOnce(restrictedV2)
      .mockResolvedValueOnce(readableV3);
    mocks.updateDrctMatter.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    mocks.updateMemoReport
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } })
      .mockResolvedValueOnce(undefined);
    renderClient();

    const dialog = await openEditForm();
    fireEvent.change(dialog.getByRole('textbox', { name: /지시사항 남기기/ }), { target: { value: '저장 성공 경유 지시' } });
    fireEvent.click(dialog.getByRole('button', { name: '지시사항 등록' }));
    await dialog.findByRole('status', { name: '메모 보고 재확인 안내' });

    // 편집 409 → 첨부 열람 제한 v2
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledTimes(2));
    expect(dialog.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();

    // 기존 첨부 해제 후 편집 저장 성공 → 열람 가능 v3 (미완료 재확인 의무 유지)
    fireEvent.click(dialog.getByRole('button', { name: '기존 첨부 해제' }));
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.getMemoReport).toHaveBeenCalledTimes(3));
    expect(await dialog.findByRole('button', { name: '내용을 확인했습니다' })).toBeEnabled();
    expect(dialog.getByRole('button', { name: '지시사항 등록' })).toBeDisabled();

    fireEvent.click(dialog.getByRole('button', { name: '지시사항 등록' }));
    expect(mocks.updateDrctMatter).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog.getByRole('button', { name: '내용을 확인했습니다' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: '지시사항 등록' })).toBeEnabled());
  });

  it('닫힌 보고 A 의 늦은 PUT 성공이 새로 연 보고 B 의 상세 조회를 추가로 호출하지 않는다 (R5 stale PUT)', async () => {
    let resolvePutA!: () => void;
    mocks.updateMemoReport.mockImplementationOnce(() => new Promise<void>((resolve) => { resolvePutA = resolve; }));
    const reportB = { ...DETAIL, memoRptSn: 9, rptTtl: '두 번째 보고', rptCn: 'B 본문', editable: true, deletable: false, version: 1 };
    mocks.getReceivedReports.mockResolvedValue({ list: [ROW, reportB], total: 2, page: 1, size: 10, totalPage: 1 });
    mocks.getMemoReport.mockImplementation(async (sn: number) => (sn === 9 ? reportB : { ...DETAIL, editable: true }));
    renderClient();

    const dialogA = await openEditForm();
    fireEvent.click(dialogA.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));
    fireEvent.click(dialogA.getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(await screen.findByRole('button', { name: '두 번째 보고 보고 열기' }));
    const dialogB = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(dialogB.getByText('B 본문')).toBeVisible());
    expect(mocks.getMemoReport.mock.calls.map((call) => call[0])).toEqual([DETAIL.memoRptSn, 9]);

    await act(async () => {
      resolvePutA();
    });
    await waitFor(() => expect(mocks.getReceivedReports).toHaveBeenCalledTimes(2));
    expect(mocks.getMemoReport.mock.calls.map((call) => call[0])).toEqual([DETAIL.memoRptSn, 9]);
  });

  it('새 파일 2개 선택 뒤 409(첨부 88)에서 1개만 삭제해도 교체 확인 의무가 유지된다 (R4 B2)', async () => {
    const emptyBase = { ...DETAIL, atchFileSn: null, attachments: [], editable: true, version: 1 };
    const otherAdded = {
      ...DETAIL,
      atchFileSn: 88,
      attachments: [{ ...FILE, atchFileSn: 88, orignlFileNm: '타인첨부.txt' }],
      editable: true,
      version: 2,
    };
    mocks.uploadFiles.mockResolvedValueOnce(99);
    mocks.updateMemoReport.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    mocks.getMemoReport
      .mockResolvedValueOnce(emptyBase)
      .mockResolvedValueOnce(otherAdded);
    renderClient();

    const dialog = await openEditForm();
    const fileA = new File(['a'], 'a.txt', { type: 'text/plain' });
    const fileB = new File(['b'], 'b.txt', { type: 'text/plain' });
    const input = dialog.getByLabelText('파일 첨부 선택');
    fireEvent.change(input, { target: { files: [fileA, fileB] } });
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    expect(await dialog.findByText(/다른 사용자가 첨부파일을 변경했습니다/)).toBeVisible();
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();

    // 선택한 파일 중 1개만 삭제해도 남은 1개에 대해 교체 확인 의무가 그대로 유지된다.
    fireEvent.click(dialog.getByRole('button', { name: 'a.txt 첨부 파일 삭제' }));
    expect(dialog.getByText(/다른 사용자가 첨부파일을 변경했습니다/)).toBeVisible();
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1);
  });

  it('본문과 지시사항 복합 충돌 시 지시 안내의 최신 내용 불러오기가 두 복구 상태를 함께 갱신한다 (B1-B)', async () => {
    const baseCompound = { ...DETAIL, editable: true, instructable: true, instructionReadToken: 'a'.repeat(64), version: 1 };
    const reloadedCompound = {
      ...baseCompound,
      rptTtl: '복합 최신 제목',
      rptCn: '복합 최신 본문',
      instructionReadToken: 'b'.repeat(64),
      version: 2,
    };
    mocks.getMemoReport
      .mockResolvedValueOnce(baseCompound)
      .mockRejectedValueOnce(new Error('편집 자동 재조회 실패'))
      .mockResolvedValueOnce(reloadedCompound);
    mocks.updateDrctMatter.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    mocks.updateMemoReport.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } });
    renderClient();

    const dialog = await openEditForm();
    fireEvent.change(dialog.getByRole('textbox', { name: /지시사항 남기기/ }), { target: { value: '복합 지시 초안' } });
    fireEvent.click(dialog.getByRole('button', { name: '지시사항 등록' }));
    await dialog.findByRole('status', { name: '메모 보고 재확인 안내' });

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await dialog.findByRole('button', { name: '최신 내용 다시 불러오기' });

    fireEvent.click(dialog.getByRole('button', { name: '최신 내용 불러오기' }));

    expect(await dialog.findByRole('button', { name: '내용을 확인했습니다' })).toBeEnabled();
    expect(await dialog.findByText(/최신 서버 제목: 복합 최신 제목/)).toBeVisible();
    expect(dialog.getByRole('button', { name: '최신 내용으로 되돌리기' })).toBeEnabled();
    fireEvent.click(dialog.getByRole('button', { name: '내용을 확인했습니다' }));
    expect(dialog.getByRole('button', { name: '지시사항 등록' })).toBeEnabled();
  });

  it('동시 첨부 추가(null → 88) 409 시 확인 없이 99로 덮어쓰지 않고 교체 확인 또는 새 첨부 취소로 복구한다 (B2)', async () => {
    const emptyBase = { ...DETAIL, atchFileSn: null, attachments: [], editable: true, version: 1 };
    const otherAdded = {
      ...DETAIL,
      rptTtl: '타인 제목',
      rptCn: '타인 본문',
      atchFileSn: 88,
      attachments: [{ ...FILE, atchFileSn: 88, orignlFileNm: '타인첨부.txt' }],
      editable: true,
      version: 2,
    };
    mocks.uploadFiles.mockResolvedValueOnce(99);
    mocks.updateMemoReport
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } })
      .mockResolvedValueOnce(undefined);
    mocks.getMemoReport
      .mockResolvedValueOnce(emptyBase)
      .mockResolvedValueOnce(otherAdded);
    renderClient();

    const dialog = await openEditForm();
    const titleInput = dialog.getByRole('textbox', { name: /^제목/ });
    const bodyInput = dialog.getByRole('textbox', { name: /^내용/ });
    fireEvent.change(titleInput, { target: { value: '내 제목' } });
    fireEvent.change(bodyInput, { target: { value: '내 본문' } });
    const file = new File(['mine'], 'mine.txt', { type: 'text/plain' });
    fireEvent.change(dialog.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    expect(await dialog.findByText(/다른 사용자가 첨부파일을 변경했습니다/)).toBeVisible();
    expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();

    // 새 첨부로 교체 확인 시 기존 업로드(99)를 재사용해 version 2로 저장한다.
    fireEvent.click(dialog.getByRole('button', { name: '새 첨부로 교체 확인' }));
    expect(dialog.getByRole('button', { name: '저장' })).toBeEnabled();
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(2));
    expect(mocks.uploadFiles).toHaveBeenCalledTimes(1);
    expect(mocks.updateMemoReport.mock.calls[1]![1]).toMatchObject({
      rptTtl: '내 제목',
      rptCn: '내 본문',
      atchFileSn: 99,
      version: 2,
    });
  });

  it('동시 첨부 추가(null → 88) 409 뒤 선택한 새 첨부 취소를 누르면 초안과 타인 첨부(88)를 함께 보존한다 (B2)', async () => {
    const emptyBase = { ...DETAIL, atchFileSn: null, attachments: [], editable: true, version: 1 };
    const otherAdded = {
      ...DETAIL,
      atchFileSn: 88,
      attachments: [{ ...FILE, atchFileSn: 88, orignlFileNm: '타인첨부.txt' }],
      editable: true,
      version: 2,
    };
    mocks.uploadFiles.mockResolvedValueOnce(99);
    mocks.updateMemoReport
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: {} } })
      .mockResolvedValueOnce(undefined);
    mocks.getMemoReport
      .mockResolvedValueOnce(emptyBase)
      .mockResolvedValueOnce(otherAdded);
    renderClient();

    const dialog = await openEditForm();
    fireEvent.change(dialog.getByRole('textbox', { name: /^제목/ }), { target: { value: '보존 제목' } });
    fireEvent.change(dialog.getByRole('textbox', { name: /^내용/ }), { target: { value: '보존 본문' } });
    fireEvent.change(dialog.getByLabelText('파일 첨부 선택'), { target: { files: [new File(['mine'], 'mine.txt', { type: 'text/plain' })] } });

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await dialog.findByRole('button', { name: '선택한 새 첨부 취소' });
    fireEvent.click(dialog.getByRole('button', { name: '선택한 새 첨부 취소' }));

    expect(dialog.getByRole('textbox', { name: /^제목/ })).toHaveValue('보존 제목');
    expect(dialog.getByRole('textbox', { name: /^내용/ })).toHaveValue('보존 본문');
    expect(dialog.getByRole('button', { name: '저장' })).toBeEnabled();
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(2));
    expect(mocks.updateMemoReport.mock.calls[1]![1]).toMatchObject({
      rptTtl: '보존 제목',
      rptCn: '보존 본문',
      atchFileSn: 88,
      version: 2,
    });
  });

  it('FILE_UPLOAD 권한이 없어도 기존 첨부를 유지하거나 해제해 저장할 수 있다', async () => {
    mocks.user = { role: 'ROLE_USER', permissions: [], authorizationVersion: 'v1' };
    renderClient();
    const dialog = await openEditForm();

    expect(dialog.queryByLabelText('파일 첨부 선택')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(1));
    expect(mocks.updateMemoReport.mock.calls[0]![1]).toMatchObject({ atchFileSn: 77 });
    expect(mocks.uploadFiles).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: '수정' }));
    fireEvent.click(dialog.getByRole('button', { name: '기존 첨부 해제' }));
    expect(dialog.getByText('저장 시 기존 첨부파일을 해제합니다.')).toBeVisible();
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(mocks.updateMemoReport).toHaveBeenCalledTimes(2));
    expect(mocks.updateMemoReport.mock.calls[1]![1].atchFileSn).toBeUndefined();
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('수정 첨부 업로드가 실패하거나 업로드 중 첨부 목록이 바뀌면 updateMemoReport 를 호출하지 않는다', async () => {
    mocks.uploadFiles.mockRejectedValueOnce({
      isAxiosError: true,
      response: { data: { message: '허용하지 않는 수정 첨부입니다.' } },
    });
    renderClient();
    const dialog = await openEditForm();

    const first = new File(['v1'], 'v1.pdf', { type: 'application/pdf' });
    fireEvent.change(dialog.getByLabelText('파일 첨부 선택'), { target: { files: [first] } });
    fireEvent.click(dialog.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('허용하지 않는 수정 첨부입니다.', 'error'));
    expect(mocks.updateMemoReport).not.toHaveBeenCalled();

    let resolveUpload!: (sn: number) => void;
    mocks.uploadFiles.mockImplementationOnce(() => {
      fireEvent.click(dialog.getByRole('button', { name: 'v1.pdf 첨부 파일 삭제' }));
      return new Promise<number>((resolve) => {
        resolveUpload = resolve;
      });
    });

    fireEvent.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(2));
    await act(async () => {
      resolveUpload(105);
    });

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      '첨부파일 목록이 바뀌어 수정을 중단했습니다. 첨부파일을 확인한 뒤 다시 저장해 주세요.',
      'error',
    ));
    expect(mocks.updateMemoReport).not.toHaveBeenCalled();
  });
});

/**
 * 보고 작성 — 없던 발신 경로.
 *
 * 백엔드는 `POST /memo-reports` 를 갖췄고 프런트 서비스에도 `createMemoReport` 가 있었는데
 * **호출부가 0건**이었다. 그래서 '내 보고' 탭은 이 앱만 쓰는 사용자에게 영원히 비어 있었다.
 *
 * ⚠ 식별자 축: `rptrId` 는 **esntlId** 다(`MemoReportService.assertParticipantOrAdmin` 이
 * esntlId 로 참여자를 판정한다). 사람이 타이핑할 수 있는 값이 아니므로 UserPicker 로 고르며,
 * 검색 결과에 esntlId 가 없으면 **조용히 보내지 않는다** — 그렇게 보내면 보고가 아무도 열 수
 * 없는 수신자에게 저장된다.
 */
describe('메모보고 작성', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user = { role: 'ROLE_USER', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_CREATE'], authorizationVersion: 'v1' };
    const page = { list: [ROW], total: 1 };
    mocks.getReceivedReports.mockResolvedValue(page);
    mocks.getMyReports.mockResolvedValue(page);
    mocks.getMemoReports.mockResolvedValue(page);
    mocks.createMemoReport.mockResolvedValue(9);
  });

  const openCompose = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '보고 작성' }));
    return within(await screen.findByRole('dialog', { name: '보고 작성' }));
  };

  it('전체 조회와 첨부 권한으로는 보고를 작성할 수 없다', async () => {
    mocks.user = { role: 'ROLE_ADMIN', permissions: ['MEMO_RPT_READ', 'MEMO_RPT_READ_ALL', 'FILE_UPLOAD'], authorizationVersion: 'v1' };
    renderClient();
    await waitFor(() => expect(mocks.getReceivedReports).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '보고 작성' })).not.toBeInTheDocument();
  });

  it('작성 권한을 회수하면 열어 둔 보고 작성 창에서도 등록할 수 없다', async () => {
    const { rerenderClient } = renderClient();
    await openCompose();
    mocks.user = { role: 'ROLE_USER', permissions: ['MEMO_RPT_READ'], authorizationVersion: 'v2' };
    rerenderClient();
    expect(screen.queryByRole('dialog', { name: '보고 작성' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '보고 작성' })).not.toBeInTheDocument();
  });

  it('작성 권한이 있으면 보고 작성 버튼을 제공한다', async () => {
    renderClient();

    expect(await screen.findByRole('button', { name: '보고 작성' })).toBeEnabled();
  });

  it('제목·내용·받는 사람을 채우면 esntlId 로 등록된다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // UTC 9월 5일이지만 서울은 9월 6일이다. UTC 절단으로 전날 보고가 되면 안 된다.
    vi.setSystemTime(new Date('2026-09-05T15:30:00.000Z'));
    renderClient();
    const form = await openCompose();

    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '4분기 계획' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '증설 예산이 필요합니다.' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '박수신 선택' }));
    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    await waitFor(() => expect(mocks.createMemoReport).toHaveBeenCalledTimes(1));
    expect(mocks.createMemoReport.mock.calls[0]![0]).toMatchObject({
      rptTtl: '4분기 계획',
      rptCn: '증설 예산이 필요합니다.',
      rptrId: 'USR_B',
      memoRptYmd: '20260906',
    });
  });

  it('제목은 물리 100자 상한에서 화면과 제출 검증이 함께 닫힌다', async () => {
    renderClient();
    const form = await openCompose();
    const title = form.getByLabelText('제목', { exact: false });

    expect(title).toHaveAttribute('maxlength', '100');
    fireEvent.change(title, { target: { value: '가'.repeat(101) } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '내용' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '박수신 선택' }));
    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    expect(await form.findByText('제목은 100자까지 입력할 수 있습니다.')).toBeVisible();
    expect(mocks.createMemoReport).not.toHaveBeenCalled();
  });

  it('식별자를 확인할 수 없는 사용자는 수신자로 담지 않는다', async () => {
    renderClient();
    const form = await openCompose();

    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '식별자 없는 사용자 선택' }));

    // 오류 요약과 인라인 메시지 두 곳에 뜬다 — 둘 다 있어야 요약에서 필드로 이동할 수 있다.
    const shown = await form.findAllByText(/식별자를 확인할 수 없습니다/);
    expect(shown.length).toBeGreaterThanOrEqual(1);
    // 담기지 않았으므로 여전히 선택된 사람이 없다.
    expect(form.getByText('선택된 사람이 없습니다.')).toBeVisible();
  });

  it('물리 20자 상한을 넘는 수신자 식별자는 네트워크 전에 거절한다', async () => {
    renderClient();
    const form = await openCompose();

    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '제목' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '내용' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '긴 식별자 선택' }));
    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    expect(await form.findByText('받는 사람 식별자는 20자까지 허용됩니다.')).toBeVisible();
    expect(mocks.createMemoReport).not.toHaveBeenCalled();
  });

  it('받는 사람 없이 등록하지 않는다', async () => {
    renderClient();
    const form = await openCompose();

    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '제목' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '내용' } });
    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    expect(await form.findByText('받는 사람을 선택해 주세요.')).toBeVisible();
    expect(mocks.createMemoReport).not.toHaveBeenCalled();
    // 오류 초점은 요약에 머물지 않고 고르기 단추로 가고, 그 단추에서 오류 이유와 필수 여부를 들을 수 있다.
    const picker = form.getByRole('button', { name: '받는 사람 선택' });
    await waitFor(() => expect(picker).toHaveFocus());
    expect(picker).toHaveAttribute('aria-invalid', 'true');
    expect(picker).toHaveAccessibleErrorMessage('받는 사람을 선택해 주세요.');
    // button 역할은 aria-required 를 가질 수 없다(axe aria-allowed-attr) — 필수 사실은 설명으로 전한다.
    expect(picker).not.toHaveAttribute('aria-required');
    expect(picker).toHaveAccessibleDescription(/^\(필수\) 선택된 사람이 없습니다\./);
  });

  it('등록에 실패하면 입력을 지우지 않고 사유를 남긴다', async () => {
    mocks.createMemoReport.mockRejectedValueOnce(new Error('보고 등록 권한이 없습니다.'));
    renderClient();
    const form = await openCompose();

    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '제목' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '내용' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '박수신 선택' }));
    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    // 구조적 필드 오류가 아니면 토스트가 사유를 알린다. 입력은 지우지 않는다.
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      '보고를 등록하지 못했습니다. 입력 내용은 유지됩니다.', 'error'));
    expect(form.getByLabelText('제목', { exact: false })).toHaveValue('제목');
    expect(form.getByLabelText('내용', { exact: false })).toHaveValue('내용');
  });

  it('FILE_UPLOAD 권한이 있으면 첨부파일을 올려 받은 atchFileSn 을 싣고 재시도 시 중복 업로드를 피한다', async () => {
    mocks.user!.permissions!.push('FILE_UPLOAD');
    mocks.uploadFiles.mockResolvedValue(88);
    mocks.createMemoReport
      .mockRejectedValueOnce(new Error('일시 저장 오류'))
      .mockResolvedValueOnce(12);
    renderClient();
    const form = await openCompose();

    const attachment = new File(['hello'], 'report.pdf', { type: 'application/pdf' });
    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '첨부 보고' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '첨부 본문' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '박수신 선택' }));
    fireEvent.change(form.getByLabelText('파일 첨부 선택'), { target: { files: [attachment] } });

    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.createMemoReport).toHaveBeenCalledTimes(1));
    expect(mocks.uploadFiles.mock.calls[0]![0]).toEqual([attachment]);
    expect(mocks.createMemoReport.mock.calls[0]![0]).toMatchObject({
      rptTtl: '첨부 보고',
      rptCn: '첨부 본문',
      rptrId: 'USR_B',
      atchFileSn: 88,
    });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      '보고를 등록하지 못했습니다. 입력 내용은 유지됩니다.', 'error'));

    // 파일 변경 없이 재시도하면 이미 발급된 atchFileSn(88)을 재사용한다.
    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));
    await waitFor(() => expect(mocks.createMemoReport).toHaveBeenCalledTimes(2));
    expect(mocks.uploadFiles).toHaveBeenCalledTimes(1);
    expect(mocks.createMemoReport.mock.calls[1]![0]).toMatchObject({ atchFileSn: 88 });
  });

  it('첨부파일 업로드에 실패하면 보고 등록을 호출하지 않고 사유와 입력을 유지한다', async () => {
    mocks.user!.permissions!.push('FILE_UPLOAD');
    mocks.uploadFiles.mockRejectedValueOnce({
      isAxiosError: true,
      response: { data: { message: '허용하지 않는 파일 형식입니다.' } },
    });
    renderClient();
    const form = await openCompose();

    const attachment = new File(['corrupt'], 'corrupt.pdf', { type: 'application/pdf' });
    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '업로드 실패 보고' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '본문 유지' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '박수신 선택' }));
    fireEvent.change(form.getByLabelText('파일 첨부 선택'), { target: { files: [attachment] } });

    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('허용하지 않는 파일 형식입니다.', 'error'));
    expect(mocks.createMemoReport).not.toHaveBeenCalled();
    expect(form.getByLabelText('제목', { exact: false })).toHaveValue('업로드 실패 보고');
    expect(form.getByLabelText('내용', { exact: false })).toHaveValue('본문 유지');
  });

  it('첨부 업로드 대기 중에는 파일 선택·드롭·삭제를 잠그고 완료 후 등록한다', async () => {
    mocks.user!.permissions!.push('FILE_UPLOAD');
    let resolveUpload!: (sn: number) => void;
    mocks.uploadFiles.mockImplementationOnce(
      () => new Promise<number>((resolve) => {
        resolveUpload = resolve;
      }),
    );
    mocks.createMemoReport.mockResolvedValueOnce(15);
    renderClient();
    const form = await openCompose();

    const first = new File(['first'], 'first.pdf', { type: 'application/pdf' });
    const extra = new File(['extra'], 'extra.pdf', { type: 'application/pdf' });
    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '잠금 검증 보고' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '대기 중 첨부 고정' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '박수신 선택' }));
    fireEvent.change(form.getByLabelText('파일 첨부 선택'), { target: { files: [first] } });

    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(form.getByRole('button', { name: '등록 중…' })).toBeDisabled());

    const fileInput = form.getByLabelText('파일 첨부 선택') as HTMLInputElement;
    const dropZone = fileInput.closest('label') as HTMLLabelElement;
    const deleteButton = form.getByRole('button', { name: 'first.pdf 첨부 파일 삭제' });
    expect(fileInput).toBeDisabled();
    expect(deleteButton).toBeDisabled();

    fireEvent.click(deleteButton);
    fireEvent.change(fileInput, { target: { files: [extra] } });
    fireEvent.drop(dropZone, { dataTransfer: { files: [extra] } });

    expect(form.getByText('first.pdf')).toBeInTheDocument();
    expect(form.queryByText('extra.pdf')).not.toBeInTheDocument();

    await act(async () => {
      resolveUpload(77);
    });

    await waitFor(() => expect(mocks.createMemoReport).toHaveBeenCalledTimes(1));
    expect(mocks.createMemoReport.mock.calls[0]![0]).toMatchObject({ atchFileSn: 77 });
  });

  it('업로드 중 첨부가 동기적으로 바뀌면 이전 atchFileSn 으로 등록하지 않고 다음 재시도에 반영한다', async () => {
    mocks.user!.permissions!.push('FILE_UPLOAD');
    let resolveUpload!: (sn: number) => void;
    renderClient();
    const form = await openCompose();

    const first = new File(['first'], 'first.pdf', { type: 'application/pdf' });
    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '경합 차단 보고' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '삭제 후 재등록' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '박수신 선택' }));
    fireEvent.change(form.getByLabelText('파일 첨부 선택'), { target: { files: [first] } });

    mocks.uploadFiles.mockImplementationOnce(() => {
      fireEvent.click(form.getByRole('button', { name: 'first.pdf 첨부 파일 삭제' }));
      return new Promise<number>((resolve) => {
        resolveUpload = resolve;
      });
    });
    mocks.createMemoReport.mockResolvedValueOnce(16);

    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));
    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveUpload(77);
    });

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      '첨부파일 목록이 바뀌어 등록을 중단했습니다. 첨부파일을 확인한 뒤 다시 등록해 주세요.',
      'error',
    ));
    expect(mocks.createMemoReport).not.toHaveBeenCalled();
    expect(form.getByLabelText('제목', { exact: false })).toHaveValue('경합 차단 보고');
    expect(form.getByLabelText('내용', { exact: false })).toHaveValue('삭제 후 재등록');

    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));
    await waitFor(() => expect(mocks.createMemoReport).toHaveBeenCalledTimes(1));
    expect(mocks.uploadFiles).toHaveBeenCalledTimes(1);
    expect(mocks.createMemoReport.mock.calls[0]![0]).not.toHaveProperty('atchFileSn');
  });

  it('FILE_UPLOAD 권한이 없으면 작성 모달에 파일 업로더를 보이지 않고 첨부 없이 등록한다', async () => {
    renderClient();
    const form = await openCompose();

    expect(form.queryByLabelText('파일 첨부 선택')).not.toBeInTheDocument();

    fireEvent.change(form.getByLabelText('제목', { exact: false }), { target: { value: '무첨부 보고' } });
    fireEvent.change(form.getByLabelText('내용', { exact: false }), { target: { value: '본문' } });
    fireEvent.click(form.getByRole('button', { name: '받는 사람 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '박수신 선택' }));
    fireEvent.click(form.getByRole('button', { name: '보고 등록' }));

    await waitFor(() => expect(mocks.createMemoReport).toHaveBeenCalledTimes(1));
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
    expect(mocks.createMemoReport.mock.calls[0]![0]).not.toHaveProperty('atchFileSn');
  });
});

describe('메모보고 전체 탭 노출', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const page = { list: [ROW], total: 1 };
    mocks.getReceivedReports.mockResolvedValue(page);
    mocks.getMyReports.mockResolvedValue(page);
    mocks.getMemoReports.mockResolvedValue(page);
    mocks.getMemoReport.mockResolvedValue(DETAIL);
  });

  it('SYSTEM 관리자에게도 전체 탭이 보인다 — 리터럴 비교는 이 역할을 빠뜨렸다', async () => {
    /*
     * /auth/me 의 role 은 authority id 원문이다. 종전 `role === 'ROLE_ADMIN' || 'ADMIN'` 은
     * SYSTEM·ROLE_SYSTEM 을 빠뜨려, 라우트는 통과하는데 화면 기능만 사라지는 비대칭을 만들었다.
     */
    mocks.user = { role: 'ROLE_SYSTEM', permissions: ['MEMO_RPT_READ_ALL'], authorizationVersion: 'v1' };
    renderClient();

    expect(await screen.findByRole('tab', { name: '전체' })).toBeInTheDocument();
  });

  it('일반 사용자에게는 전체 탭을 노출하지 않는다 — 백엔드가 403 으로 무언 실패한다', async () => {
    mocks.user = { role: 'ROLE_USER' };
    renderClient();

    await screen.findByRole('tab', { name: '수신함' });
    expect(screen.queryByRole('tab', { name: '전체' })).not.toBeInTheDocument();
  });

  it('MemoReportComposeModal 은 필수 입력 없이 제출하면 요약 오류를 보이고 등록 요청을 보내지 않는다', async () => {
    function Harness() {
      const ref = useRef<MemoReportComposeModalHandle>(null);
      return (
        <>
          <button type="button" onClick={() => ref.current?.openCompose()}>열기</button>
          <MemoReportComposeModal ref={ref} canUploadAttachments={false} onCreated={vi.fn()} />
        </>
      );
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: '열기' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '보고 등록' }));
    expect(await within(dialog).findByText('입력 오류 3개 — 입력 내용을 확인해 주세요.')).toBeInTheDocument();
    expect(mocks.createMemoReport).not.toHaveBeenCalled();
  });

});
