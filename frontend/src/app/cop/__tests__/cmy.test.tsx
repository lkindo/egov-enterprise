vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'test-user', userNm: '테스트' },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
    checkAuth: vi.fn(),
  }),
}));

const { getCommunityListMock } = vi.hoisted(() => ({
  getCommunityListMock: vi.fn(),
}));

vi.mock('@/services/business/user/community/CommunityUserService', () => ({
  communityUserService: {
    getCommunityList: getCommunityListMock,
  },
}));

import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import CommunityHubClient from '../cmy/selectCommunityList/CommunityHubClient';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Mock UI Components
vi.mock('@/components/ui/hub/HubHeader', () => ({
  HubHeader: ({ title, highlight }: any) => <div>{title} {highlight}</div>
}));
vi.mock('@/components/ui/hub/HubSectionCard', () => ({
  HubSectionCard: ({ title, children }: any) => <div><h2>{title}</h2>{children}</div>
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, error }: any) => (
    <div>
      {error ? <div role="alert">{String(error)}</div> : null}
      <table>
        <tbody>
          {data.map((item: any) => (
            <tr key={item.cmntySn}>
              {columns.map((column: any, index: number) => (
                <td key={`${item.cmntySn}-${index}`}>{column.accessor(item)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}));
vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: () => null
}));

const renderWithClient = (ui: React.ReactElement) => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      {ui}
    </QueryClientProvider>
  );
};

describe('CommunityHubClient', () => {
  const mockInitialData = {
    list: [
      {
        cmntySn: 101,
        cmntyNm: '개발자 커뮤니티',
        cmntyIntroCn: '개발 관련 논의',
        crtDt: '2024-05-01',
        createdByMe: true,
        useYn: 'Y',
      },
      {
        cmntySn: 102,
        cmntyNm: '보안 커뮤니티',
        cmntyIntroCn: '',
        crtDt: '2024-06-01',
        createdByMe: false,
        useYn: 'Y',
      }
    ],
    total: 2,
    totalPage: 1,
    page: 0,
    size: 10
  };

  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    getCommunityListMock.mockReset();
    getCommunityListMock.mockResolvedValue(mockInitialData);
  });

  it('renders community details from initialData', () => {
    renderWithClient(<CommunityHubClient initialData={mockInitialData} />);

    expect(screen.getByText('개발자 커뮤니티')).toBeInTheDocument();
    expect(screen.getByText('개발 관련 논의', { exact: false })).toBeInTheDocument();
    const detail = screen.getByRole('link', { name: '개발자 커뮤니티 상세 보기' });
    expect(detail).toHaveAttribute('href', '/cop/cmy/selectCommunityDetail/101');
    expect(within(detail).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('등록된 소개 정보가 없습니다.', { exact: false })).toBeInTheDocument();
  });

  it('filters managed communities via server managed=true instead of current-page slice', async () => {
    let resolveManaged: ((value: typeof mockInitialData) => void) | undefined;
    getCommunityListMock.mockImplementationOnce(
      () => new Promise<typeof mockInitialData>((resolve) => {
        resolveManaged = resolve;
      }),
    );
    renderWithClient(<CommunityHubClient initialData={mockInitialData} />);

    const managed = within(screen.getByRole('group', { name: '조회 범위' })).getByRole('button', { name: '관리 중인 공간' });
    fireEvent.click(managed);
    expect(managed).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => {
      expect(getCommunityListMock).toHaveBeenCalledWith({
        page: 1,
        size: 10,
        searchCnd: '0',
        searchWrd: '',
        managed: true,
      });
    });
    // 범위 전환 응답 대기 중에는 이전 범위('전체 목록') 행이 자리표시 데이터로 남지 않아야 한다.
    expect(screen.queryByText('보안 커뮤니티')).not.toBeInTheDocument();

    await act(async () => {
      resolveManaged?.(mockInitialData);
    });
  });

  it('[GAP-CMTY-001] 내 가입 커뮤니티는 서버에 joined=true 로 묻는다 — 현재 페이지만 거르지 않는다', async () => {
    renderWithClient(<CommunityHubClient initialData={mockInitialData} />);
    const joined = within(screen.getByRole('group', { name: '조회 범위' })).getByRole('button', { name: '내 가입 커뮤니티' });
    expect(joined).toBeEnabled();
    fireEvent.click(joined);
    expect(joined).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      expect(getCommunityListMock).toHaveBeenCalledWith({
        page: 1,
        size: 10,
        searchCnd: '0',
        searchWrd: '',
        joined: true,
      });
    });
  });

  it('검색 기준(소개)·초안 배너·Esc 초기화·접힘 칩·0건 복구 막대를 제공하고 오류 시 복구 막대를 숨긴다', async () => {
    getCommunityListMock.mockResolvedValue({ list: [], total: 0, totalPage: 1, page: 1, size: 10 });
    renderWithClient(<CommunityHubClient initialData={mockInitialData} />);

    // 이름 검색(searchCnd='0') 0건일 때 '소개에서 찾기' 복구 액션이 searchCnd='1' 로 재조회한다.
    const input = screen.getByPlaceholderText('커뮤니티 검색');
    fireEvent.change(input, { target: { value: '지식' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => {
      expect(getCommunityListMock).toHaveBeenCalledWith({
        page: 1,
        size: 10,
        searchCnd: '0',
        searchWrd: '지식',
      });
    });
    const introRecovery = await screen.findByTestId('empty-recovery-bar');
    fireEvent.click(within(introRecovery).getByRole('button', { name: '소개에서 찾기' }));
    await waitFor(() => {
      expect(getCommunityListMock).toHaveBeenCalledWith({
        page: 1,
        size: 10,
        searchCnd: '1',
        searchWrd: '지식',
      });
    });

    // 검색 기준 초안 변경 시 배너 노출
    fireEvent.change(screen.getByRole('combobox', { name: '검색 기준' }), { target: { value: '0' } });
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeInTheDocument();
    expect(within(screen.getByTestId('work-list-active-filters')).getByText('소개: 지식')).toBeInTheDocument();

    // 캐시된 0건 데이터가 남은 상태에서 재조회가 실패하면 !error 가드가 복구 막대를 숨겨야 한다.
    getCommunityListMock.mockRejectedValueOnce(new Error('재조회 실패'));
    fireEvent.click(screen.getByRole('button', { name: '커뮤니티 목록 새로고침' }));
    await screen.findByRole('alert');
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    // IME 조합 중 Esc 무시, 일반 Esc 초기화
    getCommunityListMock.mockResolvedValueOnce({ list: [], total: 0, totalPage: 1, page: 1, size: 10 });
    getCommunityListMock.mockClear();
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(getCommunityListMock).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => {
      expect(getCommunityListMock).toHaveBeenCalledWith({
        page: 1,
        size: 10,
        searchCnd: '0',
        searchWrd: '',
      });
    });
  });

  it('서버가 실제로 읽는 파라미터로 조회한다(page/size/searchCnd/searchWrd)', async () => {
    renderWithClient(<CommunityHubClient initialData={mockInitialData} />);

    // [2026-08-24 A1 이행] 조회 조건이 WorkListPage 조회 조건 영역으로 올라가면서
    //   placeholder 의 말줄임표가 사라졌다. 검사 의도(1-base pageIndex 계약)는 그대로다.
    fireEvent.change(screen.getByPlaceholderText('커뮤니티 검색'), {
      target: { value: '보안' },
    });
    // [2026-10-01] 입력만으로는 조회하지 않는다 — '조회'·Enter 가 조회 시점이다(G2).
    expect(getCommunityListMock).not.toHaveBeenCalledWith(expect.objectContaining({ searchWrd: '보안' }));
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    /*
     * [2026-08-25 실측 수정] 종전 단언은 `{ pageIndex, searchKeyword }` 였다. 그러나
     * CommunityApiController 는 page(1부터, ADR-0036)·size 와 `searchCnd`·`searchWrd`
     * 를 읽는다 — 두 값 모두 서버에 닿지 않았고, 이 테스트는 **동작하지 않는 계약을 green 으로
     * 고정하고 있었다**(클라이언트가 자기 관례를 스스로 확인한 셈이다).
     * 서버는 이름 검색을 `searchCnd === '0'` 분기로만 지원한다.
     */
    await waitFor(() => {
      expect(getCommunityListMock).toHaveBeenCalledWith({
        page: 1,
        size: 10,
        searchCnd: '0',
        searchWrd: '보안',
      });
    });
  });
});
