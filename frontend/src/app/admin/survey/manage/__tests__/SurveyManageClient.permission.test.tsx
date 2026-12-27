/**
 * 여론조사 목록 — 등록 버튼의 권한 표시 계약.
 *
 * [2026-10-01] 이 목록은 설문 조회 권한만으로 들어올 수 있다. 종전에는 등록 버튼이 누구에게나 보였고, 등록 권한
 * (POLL_CREATE)이 없는 사람은 모달을 다 채운 뒤에야 403 을 만났다. 표시 판정일 뿐이며 서버 인가는 그대로 집행된다.
 */

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SurveyManageClient from '../SurveyManageClient';
import { getPollList } from '@/services/business/user/poll/PollUserService';

const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));
vi.mock('@/services/business/user/poll/PollUserService', () => ({
  getPollList: vi.fn().mockResolvedValue({ list: [], total: 0 }),
  createPoll: vi.fn(),
  pollUserService: { updatePoll: vi.fn() },
}));
// 셸과 표의 계약은 각자의 테스트가 본다. 여기서는 목록이 셸에 넘기는 액션만 본다.
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, filter, totalCount, children }: React.PropsWithChildren<{ actions?: React.ReactNode; filter?: React.ReactNode; totalCount?: number }>) => (
    <main>
      <output data-testid="shell-total-count">{totalCount === undefined ? '없음' : String(totalCount)}</output>
      {actions}{filter}{children}
    </main>
  ),
}));
// 표는 상태 열의 칸만 그린다 — 다른 열은 각자의 시험이 본다.
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ data = [], columns = [] }: { data?: unknown[]; columns?: Array<{ header: string; accessor: unknown }> }) => (
    <div>
      {data.map((row, index) => (
        <div key={index} data-testid="status-cell">
          {columns.filter((column) => column.header === '상태')
            .map((column) => (typeof column.accessor === 'function' ? (column.accessor as (row: unknown) => React.ReactNode)(row) : null))}
        </div>
      ))}
    </div>
  ),
}));

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SurveyManageClient />
    </QueryClientProvider>,
  );
}

describe('여론조사 목록 — 등록 버튼은 등록 권한으로 보인다', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });
  it('등록 권한이 없으면 등록 버튼을 보이지 않는다 — 새로고침은 남는다', () => {
    auth.permissions = ['POLL_READ', 'POLL_READ_ALL', 'SURVEY_READ_ALL'];
    renderList();

    expect(screen.getByRole('button', { name: '여론조사 목록 새로고침' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '여론조사 등록' })).not.toBeInTheDocument();
  });

  it.each(['POLL_READ', 'POLL_READ_ALL'])('%s가 빠지면 등록 권한만으로 등록할 수 없다', (missing) => {
    auth.permissions = ['POLL_READ', 'POLL_READ_ALL', 'SURVEY_READ_ALL', 'POLL_CREATE'].filter(code => code !== missing);
    renderList();
    expect(screen.queryByRole('button', { name: '여론조사 등록' })).not.toBeInTheDocument();
  });

  it('두 조회 권한과 등록 권한이 있으면 등록 버튼이 보인다', () => {
    auth.permissions = ['POLL_READ', 'POLL_READ_ALL', 'SURVEY_READ_ALL', 'POLL_CREATE'];
    renderList();

    expect(screen.getByRole('button', { name: '여론조사 등록' })).toBeInTheDocument();
  });
});

// [2026-11-07 화면 용어 원장 검토] 총계를 `data?.total || 0` 으로 만들고 오류일 때만 비워, 조회가 끝나기 전 툴바가
//   "총 0건" 을 보이고 읽어 줬다(불러오는 중을 '데이터 없음' 으로 말한다).
describe('여론조사 목록 — 셸 툴바의 총 건수', () => {
  it('조회가 끝나기 전에는 총 건수를 내지 않는다', async () => {
    auth.permissions = ['POLL_READ', 'SURVEY_READ_ALL'];
    vi.mocked(getPollList).mockReturnValueOnce(new Promise(() => undefined) as never);
    renderList();

    await waitFor(() => expect(getPollList).toHaveBeenCalled());
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음');
  });

  it('조회가 끝나면 서버가 센 총 건수를 낸다 — 0건도 센 값이면 낸다', async () => {
    auth.permissions = ['POLL_READ', 'SURVEY_READ_ALL'];
    vi.mocked(getPollList).mockResolvedValueOnce({ list: [], total: 0 } as never);
    renderList();

    await waitFor(() => expect(screen.getByTestId('shell-total-count')).toHaveTextContent('0'));
  });
});

// 표 칸의 상태 칩은 10px 치수를 지키고, 자기 색 연한 틴트 위 글자는 대비가 계약된 토큰만 쓴다(원색 팔레트 글자는 틴트 위 4.5:1 에 못 미쳤다).
describe('여론조사 목록 — 상태 열', () => {
  it('진행중·예정·종료를 10px 칩의 연한 토큰 틴트로 그린다', async () => {
    auth.permissions = ['POLL_READ', 'SURVEY_READ_ALL'];
    vi.mocked(getPollList).mockResolvedValueOnce({
      list: [
        { pollId: 'P1', pollNm: '진행', pollBgngYmd: '20000101', pollEndYmd: '29991231', pollDsuseYn: 'N' },
        { pollId: 'P2', pollNm: '예정', pollBgngYmd: '29990101', pollEndYmd: '29991231', pollDsuseYn: 'N' },
        { pollId: 'P3', pollNm: '끝남', pollBgngYmd: '20000101', pollEndYmd: '20000102', pollDsuseYn: 'N' },
      ],
      total: 3,
    } as never);
    renderList();

    const cells = await screen.findAllByTestId('status-cell');
    expect(cells).toHaveLength(3);
    const chip = (cell: HTMLElement) => cell.firstElementChild as HTMLElement;
    expect(chip(cells[0]!)).toHaveTextContent('진행중');
    expect(chip(cells[0]!)).toHaveClass('text-success-emphasis', 'bg-success/15');
    expect(chip(cells[1]!)).toHaveTextContent('예정');
    expect(chip(cells[1]!)).toHaveClass('bg-warning/15', 'text-foreground');
    expect(chip(cells[2]!)).toHaveTextContent('종료');
    expect(chip(cells[2]!)).toHaveClass('bg-muted');
    for (const cell of cells) {
      expect(chip(cell)).toHaveClass('text-[10px]');
      expect(chip(cell).className).not.toMatch(/\b(?:emerald|amber)-\d/);
    }
  });

  it('상태 칩을 고르면 SATISFACTION 종류와 status 파라미터로 1쪽을 조회한다', async () => {
    const user = userEvent.setup();
    auth.permissions = ['POLL_READ', 'SURVEY_READ_ALL'];
    vi.mocked(getPollList).mockResolvedValue({ list: [], total: 0 } as never);
    renderList();

    await user.click(screen.getByRole('button', { name: '중지' }));
    await waitFor(() => expect(getPollList).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, kind: 'SATISFACTION', status: 'SUSPENDED' }),
    ));
  });
});
