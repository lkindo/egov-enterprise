import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';

const mocks = vi.hoisted(() => ({ getManualDocument: vi.fn(), canOpenPage: vi.fn() }));

vi.mock('@/services/business/user/help/HelpUserService', () => ({ helpUserService: { getManualDocument: mocks.getManualDocument } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'USR_1' } }) }));
vi.mock('@/lib/auth/page-access', () => ({ canOpenPage: (_user: unknown, route: string) => mocks.canOpenPage(route) }));

const { default: ManualPage } = await import('../page');

async function renderManual() {
  render((await ManualPage({ params: Promise.resolve({ documentId: 'help-user-help-center' }) })) as ReactElement);
}

const failure = (status: number) => Object.assign(new Error('실패'), { response: { status } });

const MANUAL = {
  documentId: 'help-user-help-center',
  title: '도움말 센터 이용',
  routes: ['/help', '/admin/uss/olh/online-manual'],
  sections: [
    { anchor: 'section-1', level: 2, heading: '1. 개요', body: '**도움말**(`/help`)에서 <ID> 를 찾습니다. [보고함](/help/manuals/report-user-report-box)과 [바깥](https://example.com)' },
    { anchor: 'section-2', level: 2, heading: '2. 화면', body: '' },
    { anchor: 'section-2-1', level: 3, heading: '2.1 목록(`/help`)', body: '| 번호 | 설명 |\n|---|---|\n| ① | **제목** |\n\n1. 첫째\n2. 둘째\n\n- 항목' },
  ],
};

beforeEach(() => {
  mocks.getManualDocument.mockReset().mockResolvedValue(MANUAL);
  mocks.canOpenPage.mockReset().mockReturnValue(true);
});

describe('매뉴얼 화면', () => {
  it('제목과 절을 근거 링크가 가리키는 위치 이름과 함께 그린다', async () => {
    await renderManual();
    expect(mocks.getManualDocument).toHaveBeenCalledWith('help-user-help-center');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('도움말 센터 이용');
    expect(screen.getByRole('heading', { level: 2, name: '1. 개요' })).toHaveAttribute('id', 'section-1');
    expect(screen.getByRole('heading', { level: 3, name: '2.1 목록(/help)' })).toHaveAttribute('id', 'section-2-1');
    expect(screen.getByRole('link', { name: '도움말' })).toHaveAttribute('href', '/help');
    expect(screen.getByText('도움말 센터 이용', { selector: '[aria-current="page"]' })).toBeInTheDocument();
    const contents = within(screen.getByRole('navigation', { name: '목차' })).getAllByRole('link');
    expect(contents.map((link) => link.getAttribute('href'))).toEqual(['#section-1', '#section-2']);
  });

  it('목차에서 고른 절과 주소가 가리키는 절에 키보드 초점을 둔다', async () => {
    window.history.replaceState(null, '', '#section-2-1');
    onTestFinished(() => window.history.replaceState(null, '', '/'));
    await renderManual();
    expect(screen.getByRole('heading', { level: 3 })).toHaveFocus();

    // 같은 매뉴얼을 새 창으로 여는 챗봇 링크는 이 창의 초점을 옮기지 않는다.
    render(<a href="#section-2" target="_blank">다른 근거 (새 창)</a>);
    await userEvent.click(screen.getByRole('link', { name: '다른 근거 (새 창)' }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(screen.getByRole('heading', { level: 2, name: '2. 화면' })).not.toHaveFocus();

    await userEvent.click(screen.getByRole('link', { name: '1. 개요' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: '1. 개요' })).toHaveFocus());
  });

  it('본문의 표·목록·강조를 그리고, 태그처럼 적힌 글자는 글자로 보인다', async () => {
    await renderManual();
    expect(screen.getByText('도움말', { selector: 'strong' })).toBeInTheDocument();
    expect(within(screen.getByRole('article')).getAllByText('/help', { selector: 'code' })[0]).toBeInTheDocument();
    expect(screen.getByText(/<ID> 를 찾습니다/)).toBeInTheDocument();
    const table = within(screen.getByRole('region', { name: '2.1 목록(/help) 표 1' })).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['번호', '설명']);
    expect(within(table).getByRole('cell', { name: '제목' })).toBeInTheDocument();
    expect(screen.getByText('둘째').closest('ol')).not.toBeNull();
  });

  it('본문 링크는 사이트 안의 화면만 잇는다', async () => {
    await renderManual();
    expect(screen.getByRole('link', { name: '보고함' })).toHaveAttribute('href', '/help/manuals/report-user-report-box');
    expect(screen.queryByRole('link', { name: '바깥' })).toBeNull();
    expect(screen.getByText(/바깥/)).toBeInTheDocument();
  });

  it('관련 화면은 열 수 있는 곳만 보인다', async () => {
    mocks.canOpenPage.mockImplementation((route: string) => route === '/help');
    await renderManual();
    const screens = within(screen.getByRole('navigation', { name: '관련 화면' })).getAllByRole('link');
    expect(screens.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['도움말 열기', '/help']]);
  });

  it('없는 매뉴얼과 불러오지 못한 것을 나누어 말한다', async () => {
    mocks.getManualDocument.mockRejectedValueOnce(failure(404));
    await renderManual();
    expect(screen.getByRole('status')).toHaveTextContent('매뉴얼을 찾을 수 없거나 볼 권한이 없습니다.');
  });

  it('서버 오류는 불러오지 못했다고 말한다', async () => {
    mocks.getManualDocument.mockRejectedValueOnce(failure(500));
    await renderManual();
    expect(screen.getByRole('status')).toHaveTextContent('매뉴얼을 불러오지 못했습니다.');
  });
});
