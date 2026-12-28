import { act, renderHook, screen, waitFor, within, render } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getDetail: vi.fn(), getFileList: vi.fn(), toast: vi.fn(), print: vi.fn() }));
vi.mock('@/services/business/user/approval/ApprovalUserService', async (load) => ({
  ...(await load<typeof import('@/services/business/user/approval/ApprovalUserService')>()), approvalUserService: { getDetail: mocks.getDetail },
}));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: mocks.getFileList } }));

import { ApprovalPrintDocument, type ApprovalPrintData } from '../ApprovalPrintDocument';
import { useApprovalPrint } from '../useApprovalPrint';

const DOCUMENT = {
  ifmlAtrzSn: 88, atrzCycl: 2, version: 7, aprvYn: 'A', docTtl: '노트북 구매', docCn: '개발 장비 교체', aplcntNm: '이기안', reqYmd: '20261228', taskSeNm: '구매',
  atchFileSn: 5, references: [{ userId: 'R1', userNm: '박참조' }],
  stages: [
    { order: 1, kind: 'AGREEMENT', status: 'APPROVED', approvers: [{ userId: 'A1', userNm: '김합의', status: 'APPROVED', decidedAt: '2026-12-28T10:00:00', opinion: '예산 확인', substituteId: 'S1', substituteNm: '최대리' }] },
    { order: 2, kind: 'APPROVAL', status: 'ACTIVE', approvers: [{ userId: 'A2', userNm: '정결재', status: 'ACTIVE' }, { userId: 'A3', userNm: '한결재', status: 'ACTIVE' }] },
  ],
} as never;
const data = (document: unknown): ApprovalPrintData => ({ document: document as never, files: [{ name: '견적서.pdf', size: '12 KB' }], printedBy: '이기안', printedAt: '2026-12-28 15:00:00' });
const paper = () => within(window.document.querySelector<HTMLElement>('[data-print-document]')!);

function setup(shown: unknown = DOCUMENT) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook((props: { shown: unknown }) => {
    const print = useApprovalPrint({ queryClient, toast: mocks.toast, authScopeKey: 'u/v1', shown: props.shown as never, printedBy: '이기안' });
    return { ...print, view: print.printData ? render(<ApprovalPrintDocument data={print.printData} />) : null };
  }, { initialProps: { shown } });
}

describe('결재 문서 인쇄', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    window.print = mocks.print;
    mocks.getDetail.mockResolvedValue(DOCUMENT);
    mocks.getFileList.mockResolvedValue([{ fileSn: 1, orignlFileNm: '견적서.pdf', fileMg: 12288 }]);
  });

  it('body 바로 아래에 저장된 것만 적고, 끝나지 않은 문서와 처리하지 않은 칸을 그렇게 보인다', () => {
    const view = render(<ApprovalPrintDocument data={data(DOCUMENT)} />);
    expect(window.document.querySelector('[data-print-document]')?.parentElement).toBe(window.document.body);
    expect(paper().getByText('결재 진행 중')).toBeInTheDocument();
    const cells = [...window.document.querySelectorAll('[data-print-sign] > li')].map((cell) => cell.textContent);
    expect(cells).toEqual(['1단계 합의김합의동의2026-12-28 10:00:00대리결재: 최대리', '2단계 결재정결재처리 전', '2단계 결재한결재처리 전']);
    for (const text of ['88 (2차)', '박참조', '견적서.pdf (12 KB)', '최대리']) expect(paper().getAllByText(text, { exact: false }).length).toBeGreaterThan(0);
    view.rerender(<ApprovalPrintDocument data={data({ ...(DOCUMENT as object), aprvYn: 'C' })} />);
    expect(paper().getByText('승인 완료')).toBeInTheDocument();
  });

  it('상세와 첨부를 다시 읽은 뒤에만 인쇄하고, 다른 문서로 옮기면 비운다', async () => {
    const { result, rerender } = setup();
    await act(async () => { await result.current.print(); });
    expect(mocks.getDetail).toHaveBeenCalledWith(88);
    expect(mocks.getFileList).toHaveBeenCalledWith(5, { suppressErrorToast: true });
    expect(result.current.printData?.files).toEqual([{ name: '견적서.pdf', size: '12 KB' }]);
    rerender({ shown: { ...(DOCUMENT as object), ifmlAtrzSn: 89 } });
    expect(result.current.printData).toBeNull();
  });

  it('그사이 문서가 바뀌었거나 첨부 목록을 읽지 못하면 인쇄하지 않는다', async () => {
    mocks.getDetail.mockResolvedValueOnce({ ...(DOCUMENT as object), aprvYn: 'C', version: 8 });
    const { result } = setup();
    await act(async () => { await result.current.print(); });
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('그사이 문서가 바뀌었습니다'), 'info');
    expect(mocks.getFileList).not.toHaveBeenCalled();

    mocks.getFileList.mockRejectedValueOnce(new Error('Network Error'));
    await act(async () => { await result.current.print(); });
    await waitFor(() => expect(mocks.toast).toHaveBeenLastCalledWith(expect.any(String), 'error'));
    expect(mocks.print).not.toHaveBeenCalled();
    expect(result.current.printData).toBeNull();
    expect(screen.queryByText('노트북 구매')).not.toBeInTheDocument();
  });
});
