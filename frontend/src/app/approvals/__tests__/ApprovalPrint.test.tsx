import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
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

/** 화면과 같이 훅과 인쇄본을 한 컴포넌트에서 그린다. */
function Screen({ shown, scope }: { shown: unknown; scope: string }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const { print, printData } = useApprovalPrint({ queryClient, toast: mocks.toast, authScopeKey: scope, shown: shown as never, printedBy: '이기안' });
  return <><button type="button" onClick={() => { void print(); }}>인쇄</button>{printData && <ApprovalPrintDocument data={printData} />}</>;
}
const onScreen = (shown: unknown = DOCUMENT, scope = 'u/v1') => <Screen shown={shown} scope={scope} />;
const printed = () => window.document.querySelector('[data-print-document]');
const pressPrint = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: '인쇄' })); });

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

  it('첨부와 상세를 다시 읽은 뒤에 한 번 인쇄하고, 돌아와 화면을 만지면 인쇄본을 지운다', async () => {
    const order: string[] = [];
    mocks.getFileList.mockImplementation(async () => { order.push('files'); return [{ fileSn: 1, orignlFileNm: '견적서.pdf', fileMg: 12288 }]; });
    mocks.getDetail.mockImplementation(async () => { order.push('detail'); return DOCUMENT; });
    mocks.print.mockImplementation(() => { order.push(printed()?.textContent?.includes('견적서.pdf (12 KB)') ? 'print' : 'empty'); });
    render(onScreen());
    await pressPrint();
    expect(order, '문서를 마지막에 확인해 첨부를 읽는 사이의 변경도 알아챈다').toEqual(['files', 'detail', 'print']);
    expect(mocks.getFileList).toHaveBeenCalledWith(5, { suppressErrorToast: true });
    act(() => { window.dispatchEvent(new Event('afterprint')); });
    expect(printed(), '끝났다는 신호는 뽑기 전에 오기도 한다').not.toBeNull();
    fireEvent.keyDown(window.document.body, { key: 'Control' });
    expect(printed(), 'Ctrl+P 는 옛 인쇄본을 뽑지 않는다').toBeNull();
    await pressPrint();
    expect(mocks.print).toHaveBeenCalledTimes(2);
  });

  it('다른 문서로 옮겼다 돌아오거나 권한이 바뀌면 앞서 만든 인쇄본은 되살아나지 않는다', async () => {
    const { rerender } = render(onScreen());
    await pressPrint();
    expect(printed()).not.toBeNull();
    rerender(onScreen({ ...(DOCUMENT as object), ifmlAtrzSn: 89 }));
    expect(printed()).toBeNull();
    rerender(onScreen());
    expect(printed()).toBeNull();
    await pressPrint();
    rerender(onScreen(DOCUMENT, 'u/v2'));
    expect(printed()).toBeNull();
  });

  it('그사이 문서가 바뀌었거나 읽지 못하면 인쇄하지 않고, 앞서 만든 인쇄본도 남기지 않는다', async () => {
    render(onScreen());
    await pressPrint();
    expect(mocks.print).toHaveBeenCalledTimes(1);

    mocks.getDetail.mockResolvedValueOnce({ ...(DOCUMENT as object), aprvYn: 'C', version: 8 });
    await pressPrint();
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('그사이 문서가 바뀌었습니다'), 'info');
    expect(printed()).toBeNull();

    for (const failing of [mocks.getFileList, mocks.getDetail]) {
      await pressPrint();
      expect(printed()).not.toBeNull();
      failing.mockRejectedValueOnce(new Error('Network Error'));
      await pressPrint();
      expect(mocks.toast).toHaveBeenLastCalledWith(expect.any(String), 'error');
      expect(printed()).toBeNull();
    }
    expect(mocks.print).toHaveBeenCalledTimes(3);
  });
});
