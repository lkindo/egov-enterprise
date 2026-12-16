import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SurveyStatsClient from './SurveyStatsClient';
const mocks = vi.hoisted(() => ({ push: vi.fn(), getSurveys: vi.fn(), search: '' }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }), useSearchParams: () => new URLSearchParams(mocks.search) }));
vi.mock('@/services/foundation/survey/SurveyParticipationService', () => ({ surveyParticipationService: { getSurveys: mocks.getSurveys } }));
vi.mock('@/lib/hooks/use-debounced-value', () => ({ useDebouncedValue: (value: string) => value }));
vi.mock('../components/SurveyStatsPanel', () => ({ SurveyStatsPanel: ({ srvySn }: { srvySn: number | null }) => <p>조회 대상: {srvySn ?? '미선택'}</p> }));
function setup(staleTime = 0) {return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } })}><SurveyStatsClient /></QueryClientProvider>);}

describe('survey statistics selection', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.search = ''; mocks.getSurveys.mockImplementation(async ({ page }) => ({ list: [{ srvySn: page > 1 ? 22 : 11, srvyTtl: page > 1 ? '두 번째 설문' : '첫 설문' }], total: 12 })); });
  it('selects by name across pages and resets the query page when searching', async () => {
    setup(); await screen.findByRole('button', { name: '첫 설문' });
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    fireEvent.click(await screen.findByRole('button', { name: '두 번째 설문' }));
    expect(mocks.push).toHaveBeenCalledWith('/survey/stats?srvySn=22');
    fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), { target: { value: '검색' } });
    await waitFor(() => expect(mocks.getSurveys).toHaveBeenLastCalledWith({ page: 1, size: 10, keyword: '검색' }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
  });
  it('설문이 11건에서 10건으로 줄면 첫 쪽의 이전 캐시를 갱신한다', async () => {
    mocks.getSurveys
      .mockResolvedValueOnce({ list: [{ srvySn: 1, srvyTtl: '이전 설문' }], total: 11 })
      .mockResolvedValueOnce({ list: [], total: 10 })
      .mockResolvedValue({ list: [{ srvySn: 2, srvyTtl: '남은 설문' }], total: 10 });
    setup(60_000);
    fireEvent.click(await screen.findByRole('button', { name: '2' }));
    expect(await screen.findByRole('button', { name: '남은 설문' })).toBeInTheDocument();
    expect(mocks.getSurveys.mock.calls.map(([params]) => params.page)).toEqual([1, 2, 1]);
    expect(screen.queryByRole('button', { name: '2' })).not.toBeInTheDocument();
  });

  it('사라진 2쪽이 바로 다시 생겨도 빈 캐시로 1쪽에 되돌아가지 않는다', async () => {
    mocks.getSurveys
      .mockResolvedValueOnce({ list: [{ srvySn: 1, srvyTtl: '처음 목록' }], total: 11 })
      .mockResolvedValueOnce({ list: [], total: 10 })
      .mockResolvedValueOnce({ list: [{ srvySn: 2, srvyTtl: '다시 늘어난 목록' }], total: 11 })
      .mockResolvedValue({ list: [{ srvySn: 3, srvyTtl: '새 둘째 쪽' }], total: 11 });
    setup(60_000);
    fireEvent.click(await screen.findByRole('button', { name: '2' }));
    await screen.findByRole('button', { name: '다시 늘어난 목록' });
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    expect(await screen.findByRole('button', { name: '새 둘째 쪽' })).toBeInTheDocument();
    expect(mocks.getSurveys.mock.calls.map(([params]) => params.page)).toEqual([1, 2, 1, 2]);
  });

  it('renders a bookmarked result even when the optional selection list fails', async () => {
    mocks.search = 'srvySn=22'; mocks.getSurveys.mockRejectedValue(new Error('synthetic failure'));
    setup();
    expect(screen.getByText('조회 대상: 22')).toBeVisible();
    fireEvent.click(screen.getByText('다른 설문지 선택'));
    expect(await screen.findByRole('alert')).toHaveTextContent('설문지를 불러오지 못했습니다.');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });
});
