import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const render = (ui: React.ReactElement) => rtlRender(ui, {
  wrapper: ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  ),
});

const harness = vi.hoisted(() => ({
  getFaqs: vi.fn(),
  getFaqDetail: vi.fn(),
  getQnas: vi.fn(),
  getHelpGuides: vi.fn(),
  getOnlineManuals: vi.fn(),
  getManualDocuments: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/services/business/user/help/HelpUserService', () => ({
  helpUserService: {
    getFaqs: harness.getFaqs,
    getFaqDetail: harness.getFaqDetail,
    getQnas: harness.getQnas,
    getHelpGuides: harness.getHelpGuides,
    getOnlineManuals: harness.getOnlineManuals,
    getManualDocuments: harness.getManualDocuments,
  },
  isQnaSolved: () => false,
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}));

vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => null }));

import HelpClient from '../HelpClient';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

const page = <T,>(list: T[]) => ({ list, total: list.length, size: 10, page: 1, totalPage: list.length ? 1 : 0 });

/**
 * [2026-10-19] 도움말(HPCM)·온라인 매뉴얼은 관리 화면에서 등록만 되고 일반 사용자가 읽는 화면이 없었다. 도움말 센터의 두 탭이
 * 그것을 읽는다. 비어 있으면 '아직 등록된 … 없다' 는 사실만 말하고, 조회 중·실패를 빈 상태로 말하지 않는다.
 */
describe('HelpClient 도움말·온라인 매뉴얼 열람', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // [2026-10-26 ADR-0043 UX-04] 화면이 탭·쪽·검색어를 세션에 기억한다 — 시험마다 새 탭에서 시작한다.
    window.sessionStorage.clear();
    harness.getFaqs.mockResolvedValue(page([]));
    harness.getQnas.mockResolvedValue(page([]));
    harness.getManualDocuments.mockResolvedValue([]);
  });

  it('도움말 탭은 열람 목록을 불러와 제목과 설명(줄바꿈 포함)을 보인다', async () => {
    harness.getHelpGuides.mockResolvedValue(page([
      { id: '1', title: '비밀번호 변경', description: '내 정보에서 바꿉니다.\n임시 비밀번호는 먼저 바꿔야 합니다.' },
    ]));
    const user = userEvent.setup();
    render(<HelpClient />);

    await user.click(screen.getByRole('tab', { name: /^도움말$/ }));

    const list = await screen.findByRole('list', { name: '도움말 목록' });
    const item = within(list).getByRole('article', { name: '비밀번호 변경' });
    expect(item).toHaveTextContent('내 정보에서 바꿉니다.');
    expect(item).toHaveTextContent('임시 비밀번호는 먼저 바꿔야 합니다.');
    expect(harness.getHelpGuides).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, size: 10, keyword: '' }));
    expect(harness.getOnlineManuals).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: /^도움말$/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('온라인 매뉴얼 탭은 리소스 경로가 있을 때만 그것을 보인다', async () => {
    harness.getOnlineManuals.mockResolvedValue(page([
      { id: '7', title: '전자결재 사용법', description: '결재 상신과 승인 절차', resourcePath: '/docs/manuals/approval' },
      { id: '8', title: '쪽지 사용법', description: '' },
    ]));
    const user = userEvent.setup();
    render(<HelpClient />);

    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));

    const list = await screen.findByRole('list', { name: '온라인 매뉴얼 목록' });
    expect(within(list).getByRole('article', { name: '전자결재 사용법' })).toHaveTextContent('리소스 경로: /docs/manuals/approval');
    const empty = within(list).getByRole('article', { name: '쪽지 사용법' });
    expect(empty).toHaveTextContent('등록된 설명이 없습니다.');
    expect(empty).not.toHaveTextContent('리소스 경로');
  });

  it.each([
    ['도움말', /^도움말$/, harness.getHelpGuides, '아직 등록된 도움말이 없습니다.'],
    ['온라인 매뉴얼', /온라인 매뉴얼/, harness.getOnlineManuals, '아직 등록된 온라인 매뉴얼이 없습니다.'],
  ] as const)('%s 이 비어 있으면 아직 등록된 것이 없다고 말하고, 검색어가 있으면 검색 결과가 없다고 말한다', async (_label, tabName, load, empty) => {
    load.mockResolvedValue(page([]));
    const user = userEvent.setup();
    render(<HelpClient />);

    await user.click(screen.getByRole('tab', { name: tabName }));
    expect(await screen.findByText(empty)).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: '도움말 키워드 검색' }), { target: { value: '결재' } });
    await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, keyword: '결재' })));
    expect(await screen.findByText('"결재"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(empty)).toBeNull();
  });

  const LIBRARY = [
    { documentId: 'core-user-login', title: '로그인', adminOnly: false },
    { documentId: 'informalsanction-user-approval', title: '결재 허브 조회', adminOnly: false },
    { documentId: 'core-admin-menu', title: '시스템 메뉴 관리', adminOnly: true },
  ];

  it('온라인 매뉴얼 탭은 사용 매뉴얼을 사용자·관리자로 나눠 잇고, 등록된 것과 합친 건수를 보인다', async () => {
    harness.getManualDocuments.mockResolvedValue(LIBRARY);
    harness.getOnlineManuals.mockResolvedValue(page([{ id: '7', title: '기관 안내', description: '설명' }]));
    const user = userEvent.setup();
    render(<HelpClient />);
    expect(harness.getManualDocuments).not.toHaveBeenCalled();

    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));

    const forUsers = await screen.findByRole('list', { name: '사용자 매뉴얼' });
    expect(within(forUsers).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['로그인', '/help/manuals/core-user-login'],
      ['결재 허브 조회', '/help/manuals/informalsanction-user-approval'],
    ]);
    expect(within(screen.getByRole('list', { name: '관리자 매뉴얼' })).getByRole('link', { name: '시스템 메뉴 관리' }))
      .toHaveAttribute('href', '/help/manuals/core-admin-menu');
    expect(await screen.findByRole('article', { name: '기관 안내' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '등록된 온라인 매뉴얼' })).toBeInTheDocument();
    expect(screen.getByText(/^총/)).toHaveTextContent('총 4건');
  });

  it('볼 수 있는 관리자 매뉴얼이 없으면 그 제목도 보이지 않고, 등록된 매뉴얼이 없으면 빈 상자를 두지 않는다', async () => {
    harness.getManualDocuments.mockResolvedValue(LIBRARY.filter((manual) => !manual.adminOnly));
    harness.getOnlineManuals.mockResolvedValue(page([]));
    const user = userEvent.setup();
    render(<HelpClient />);

    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));

    expect(await screen.findByRole('link', { name: '로그인' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/^총/)).toHaveTextContent('총 2건'));
    expect(screen.queryByText('관리자 매뉴얼')).toBeNull();
    expect(screen.queryByText('등록된 온라인 매뉴얼')).toBeNull();
    expect(screen.queryByText('아직 등록된 온라인 매뉴얼이 없습니다.')).toBeNull();
  });

  it('검색어는 사용 매뉴얼의 제목도 거르고, 하나라도 찾으면 결과가 없다고 말하지 않는다', async () => {
    harness.getManualDocuments.mockResolvedValue(LIBRARY);
    harness.getOnlineManuals.mockResolvedValue(page([]));
    const user = userEvent.setup();
    render(<HelpClient />);
    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));
    await screen.findByRole('link', { name: '로그인' });

    fireEvent.change(screen.getByRole('textbox', { name: '도움말 키워드 검색' }), { target: { value: '결재' } });
    await waitFor(() => expect(screen.getByText(/^총/)).toHaveTextContent('총 1건'));
    expect(screen.getByRole('link', { name: '결재 허브 조회' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '로그인' })).toBeNull();
    expect(screen.queryByText(/검색 결과가 없습니다/)).toBeNull();
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: '도움말 키워드 검색' }), { target: { value: '없는말' } });
    expect(await screen.findByText('"없는말"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('기능별 사용 매뉴얼')).toBeNull();
    expect(screen.getByTestId('empty-recovery-bar')).toBeInTheDocument();
  });

  it.each([
    ['사용 매뉴얼', harness.getManualDocuments, harness.getOnlineManuals, '사용 매뉴얼 목록을 불러오지 못했습니다.', () => screen.findByRole('article', { name: '기관 안내' })],
    ['등록된 매뉴얼', harness.getOnlineManuals, harness.getManualDocuments, '온라인 매뉴얼을 불러오지 못했습니다.', () => screen.findByRole('link', { name: '로그인' })],
  ] as const)('앱의 조회 설정에서 %s 조회가 서버 오류로 처음부터 실패해도 다른 목록은 보인다', async (_label, broken, working, message, other) => {
    broken.mockRejectedValue({ response: { status: 503 } });
    working.mockResolvedValue(working === harness.getManualDocuments ? LIBRARY : page([{ id: '7', title: '기관 안내', description: '설명' }]));
    const user = userEvent.setup();
    rtlRender(<QueryClientProvider client={createAppQueryClient()}><HelpClient /></QueryClientProvider>);
    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(await other()).toBeInTheDocument();
  });

  it('사용 매뉴얼을 받지 못한 동안에는 검색 결과가 없다고 말하지 않고, 두 목록을 같은 말로 찾는다', async () => {
    harness.getManualDocuments.mockRejectedValue(new Error('network'));
    harness.getOnlineManuals.mockResolvedValue(page([]));
    const user = userEvent.setup();
    render(<HelpClient />);
    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));
    fireEvent.change(screen.getByRole('textbox', { name: '도움말 키워드 검색' }), { target: { value: ' 결재 ' } });

    await waitFor(() => expect(harness.getOnlineManuals).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '결재' })));
    expect(await screen.findByText('사용 매뉴얼 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('온라인 매뉴얼을 불러오는 중…')).toBeNull());
    expect(screen.queryByText(/검색 결과가 없습니다/)).toBeNull();
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();
  });

  it('사용 매뉴얼 목록을 받지 못하면 등록된 매뉴얼은 그대로 보이고 목록만 다시 받는다', async () => {
    harness.getManualDocuments.mockRejectedValueOnce(new Error('network')).mockResolvedValue(LIBRARY);
    harness.getOnlineManuals.mockResolvedValue(page([{ id: '7', title: '기관 안내', description: '설명' }]));
    const user = userEvent.setup();
    render(<HelpClient />);
    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));

    expect(await screen.findByText('사용 매뉴얼 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(await screen.findByRole('article', { name: '기관 안내' })).toBeInTheDocument();
    expect(screen.queryByText(/^총/)).toBeNull();

    await user.click(screen.getByRole('button', { name: '다시 시도 데이터 불러오기' }));
    expect(await screen.findByRole('link', { name: '로그인' })).toBeInTheDocument();
    expect(harness.getOnlineManuals).toHaveBeenCalledOnce();
  });

  it('조회 중과 조회 실패를 빈 상태로 말하지 않고, 실패는 다시 시도할 수 있다', async () => {
    let fail = true;
    let release!: () => void;
    harness.getHelpGuides.mockImplementation(() => (fail
      ? Promise.reject(new Error('network'))
      : new Promise((resolve) => { release = () => resolve(page([{ id: '1', title: '다시 불러온 도움말', description: '설명' }])); })));
    const user = userEvent.setup();
    render(<HelpClient />);

    await user.click(screen.getByRole('tab', { name: /^도움말$/ }));
    expect(await screen.findByText('도움말을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('아직 등록된 도움말이 없습니다.')).toBeNull();

    fail = false;
    await user.click(screen.getByRole('button', { name: '다시 시도 데이터 불러오기' }));
    expect(await screen.findByText('도움말을 불러오는 중…')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('아직 등록된 도움말이 없습니다.')).toBeNull();
    release();
    expect(await screen.findByRole('article', { name: '다시 불러온 도움말' })).toBeInTheDocument();
  });

  it('도움말에서 온라인 매뉴얼로 옮기면 앞 탭의 목록을 다음 탭의 내용처럼 남기지 않는다', async () => {
    harness.getHelpGuides.mockResolvedValue(page([{ id: '1', title: '도움말 한 건', description: '설명' }]));
    let release!: () => void;
    harness.getOnlineManuals.mockImplementation(() => new Promise((resolve) => { release = () => resolve(page([])); }));
    const user = userEvent.setup();
    render(<HelpClient />);

    await user.click(screen.getByRole('tab', { name: /^도움말$/ }));
    expect(await screen.findByRole('article', { name: '도움말 한 건' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));
    expect(screen.queryByRole('article', { name: '도움말 한 건' })).toBeNull();
    await waitFor(() => expect(harness.getOnlineManuals).toHaveBeenCalled());
    release();
    expect(await screen.findByText('아직 등록된 온라인 매뉴얼이 없습니다.')).toBeInTheDocument();
  });

  it('도움말 탭은 navigation 슬롯에 있고 지우기 버튼·IME 보호 Esc·접힘 칩·0건 복구 막대를 제공하며 오류 시 복구 막대를 숨긴다', async () => {
    harness.getHelpGuides.mockResolvedValue(page([]));
    const user = userEvent.setup();
    render(<HelpClient />);

    const tablist = screen.getByRole('tablist', { name: '도움말 구분' });
    expect(tablist.closest('header')).toBeNull();
    await user.click(within(tablist).getByRole('tab', { name: /^도움말$/ }));
    expect(await screen.findByText('아직 등록된 도움말이 없습니다.')).toBeInTheDocument();

    const searchInput = screen.getByRole('textbox', { name: '도움말 키워드 검색' });
    fireEvent.change(searchInput, { target: { value: '결재' } });
    await waitFor(() => expect(harness.getHelpGuides).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '결재' })));
    expect(within(screen.getByTestId('work-list-active-filters')).getByText('검색어: 결재')).toBeInTheDocument();
    expect(await screen.findByTestId('empty-recovery-bar')).toBeInTheDocument();

    // IME 조합 중 Esc 무시
    fireEvent.keyDown(searchInput, { key: 'Escape', isComposing: true });
    expect(searchInput).toHaveValue('결재');

    // 일반 Esc 초기화
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    await waitFor(() => expect(searchInput).toHaveValue(''));
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    // 지우기 버튼 클릭
    fireEvent.change(searchInput, { target: { value: '오류' } });
    await user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(searchInput).toHaveValue('');

    // 조회 오류 시 0건 복구 막대를 숨긴다.
    harness.getHelpGuides.mockRejectedValueOnce(new Error('조회 실패'));
    fireEvent.change(searchInput, { target: { value: '장애' } });
    expect(await screen.findByText('도움말을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();
  });
});
