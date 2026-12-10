import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommonCodeHubClient from '../CommonCodeHubClient';

const ALL_READ = ['CODE_READ', 'ADMCODE_READ', 'INST_CODE_READ'];

const mocks = vi.hoisted(() => ({
  activeTab: 'STANDARD',
  replace: vi.fn(),
  seeds: [] as Array<{ tab: string; initialData: unknown }>,
  permissions: [] as string[],
  version: 'v1',
  loading: false,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u', permissions: mocks.permissions, authorizationVersion: mocks.version }, loading: mocks.loading }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => '/admin/system/common-code',
  useSearchParams: () => new URLSearchParams(`tab=${mocks.activeTab}`),
}));

vi.mock('../CommonCodeClient', () => ({
  default: ({ embedded }: { embedded?: boolean }) => (
    <section>
      {!embedded && <nav aria-label="현재 위치" />}
      {embedded ? <h2>공통 코드 관리</h2> : <h1>공통 코드 관리</h1>}
      <button type="button">표준 코드 작업</button>
    </section>
  ),
}));
vi.mock('../../codes/administ/AdministCodeClient', () => ({ default: (props: { embedded?: boolean; initialData?: unknown }) => {
  mocks.seeds.push({ tab: 'ADMINIST', initialData: props.initialData });
  const { embedded } = props;
  return (
    <section>{!embedded && <nav aria-label="현재 위치" />}{embedded ? <h2>행정 구역 코드 관리</h2> : <h1>행정 구역 코드 관리</h1>}<div>행정 표준 목록</div></section>
  );
} }));
vi.mock('../../codes/institution/InstitutionCodeClient', () => ({ default: (props: { embedded?: boolean; initialData?: unknown }) => {
  mocks.seeds.push({ tab: 'INSTITUTION', initialData: props.initialData });
  const { embedded } = props;
  return (
    <section>{!embedded && <nav aria-label="현재 위치" />}{embedded ? <h2>공공기관 코드 관리</h2> : <h1>공공기관 코드 관리</h1>}<div>기관 코드 목록</div></section>
  );
} }));
vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => (
    <header data-testid="common-code-page-header">
      <nav aria-label="현재 위치" /><h1>{title}</h1>
    </header>
  ),
}));

function renderHub() {
  const props = {
    clCodes: [],
    groups: [],
    details: [],
    selectedGroupId: null,
  };
  const view = render(<CommonCodeHubClient {...props} />);
  return {
    ...view,
    rerenderHub: () => view.rerender(<CommonCodeHubClient {...props} />),
  };
}

describe('CommonCodeHubClient tabs', () => {
  beforeEach(() => {
    mocks.activeTab = 'STANDARD';
    mocks.seeds = [];
    mocks.permissions = ALL_READ;
    mocks.version = 'v1';
    mocks.loading = false;
    mocks.replace.mockReset();
    mocks.replace.mockImplementation((url: string) => {
      const nextUrl = new URL(url, 'http://localhost');
      mocks.activeTab = nextUrl.searchParams.get('tab') ?? 'STANDARD';
    });
  });

  it('uses roving tab focus and restores focus across STANDARD and A1 branch remounts', async () => {
    const view = renderHub();
    const standard = screen.getByRole('tab', { name: '표준 코드' });
    const administ = screen.getByRole('tab', { name: '행정 표준' });
    const institution = screen.getByRole('tab', { name: '기관 코드' });

    expect(standard).toHaveAttribute('aria-selected', 'true');
    expect(standard).toHaveAttribute('tabindex', '0');
    expect(administ).toHaveAttribute('tabindex', '-1');
    expect(institution).toHaveAttribute('tabindex', '-1');
    const tabList = screen.getByRole('tablist', { name: '코드 유형 전환' });
    const standardPanel = screen.getByRole('tabpanel');
    const pageHeading = screen.getByRole('heading', { level: 1, name: '코드 관리' });
    expect(pageHeading.compareDocumentPosition(tabList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabList.compareDocumentPosition(standardPanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(standardPanel).toHaveAttribute('aria-labelledby', 'code-hub-tab-standard');
    expect(within(standardPanel).getByRole('heading', { level: 2, name: '공통 코드 관리' })).toBeVisible();
    expect(within(standardPanel).queryAllByRole('heading', { level: 1 })).toHaveLength(0);
    expect(within(standardPanel).queryAllByRole('navigation', { name: '현재 위치' })).toHaveLength(0);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole('navigation', { name: '현재 위치' })).toHaveLength(1);
    expect(within(standardPanel).queryByText('행정 표준 목록')).not.toBeInTheDocument();
    expect(within(standardPanel).queryByText('기관 코드 목록')).not.toBeInTheDocument();

    standard.focus();
    fireEvent.keyDown(standard, { key: 'ArrowRight' });
    expect(mocks.replace).toHaveBeenLastCalledWith(
      '/admin/system/common-code?tab=ADMINIST',
      { scroll: false },
    );
    view.rerenderHub();

    await waitFor(() => expect(screen.getByRole('tab', { name: '행정 표준' })).toHaveFocus());
    expect(screen.getByRole('tab', { name: '행정 표준' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'code-hub-tab-administ');
    expect(within(screen.getByRole('tabpanel')).getByText('행정 표준 목록')).toBeVisible();
    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { level: 2, name: '행정 구역 코드 관리' })).toBeVisible();
    expect(within(screen.getByRole('tabpanel')).queryAllByRole('heading', { level: 1 })).toHaveLength(0);
    expect(within(screen.getByRole('tabpanel')).queryAllByRole('navigation', { name: '현재 위치' })).toHaveLength(0);
    expect(within(screen.getByRole('tabpanel')).queryByText('기관 코드 목록')).not.toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).queryByText('표준 코드 작업')).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('tab', { name: '행정 표준' }), { key: 'End' });
    view.rerenderHub();
    await waitFor(() => expect(screen.getByRole('tab', { name: '기관 코드' })).toHaveFocus());
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'code-hub-tab-institution');
    expect(within(screen.getByRole('tabpanel')).getByText('기관 코드 목록')).toBeVisible();
    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { level: 2, name: '공공기관 코드 관리' })).toBeVisible();
    expect(within(screen.getByRole('tabpanel')).queryAllByRole('heading', { level: 1 })).toHaveLength(0);
    expect(within(screen.getByRole('tabpanel')).queryAllByRole('navigation', { name: '현재 위치' })).toHaveLength(0);
    expect(within(screen.getByRole('tabpanel')).queryByText('행정 표준 목록')).not.toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).queryByText('표준 코드 작업')).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('tab', { name: '기관 코드' }), { key: 'Home' });
    view.rerenderHub();
    await waitFor(() => expect(screen.getByRole('tab', { name: '표준 코드' })).toHaveFocus());
    expect(within(screen.getByRole('tabpanel')).getByRole('heading', { level: 2, name: '공통 코드 관리' })).toBeVisible();
  });

  it('행정·기관 탭에는 선채움을 넘기지 않는다 — 허브는 서버에서 미리 조회하지 않아 빈 목록은 확인된 0건이 아니다', () => {
    mocks.activeTab = 'ADMINIST';
    const administView = renderHub();
    expect(within(screen.getByRole('tabpanel')).getByText('행정 표준 목록')).toBeVisible();
    administView.unmount();

    mocks.activeTab = 'INSTITUTION';
    renderHub();
    expect(within(screen.getByRole('tabpanel')).getByText('기관 코드 목록')).toBeVisible();

    expect(mocks.seeds.map(({ tab }) => tab)).toEqual(expect.arrayContaining(['ADMINIST', 'INSTITUTION']));
    for (const seed of mocks.seeds) expect(seed.initialData ?? null).toBeNull();
  });

  /*
   * 탭별 권한. 탭은 그 탭에서 할 수 있는 일(행정 표준은 조회 또는 신규 등록)이 있거나 지금 연 탭일 때 보이고, 활성 탭은 주소만으로 정한다.
   * 숨김과 안내는 화면의 노출 판정이다 — 자료는 서버가 요청마다 거부한다.
   */
  const NOTICE_TAIL = '조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.';
  /** 탭 이름(아이콘 대역의 글자는 뺀다). */
  const tabNames = () => screen.getAllByRole('tab').map((tab) => {
    const label = tab.cloneNode(true) as HTMLElement;
    label.querySelectorAll('[data-testid^="icon-"]').forEach((icon) => icon.remove());
    return label.textContent;
  });

  it.each([
    [['CODE_READ'], ['표준 코드']],
    [['CODE_READ', 'ADMCODE_CREATE'], ['표준 코드', '행정 표준']],
    [['CODE_READ', 'INST_CODE_READ'], ['표준 코드', '기관 코드']],
    [ALL_READ, ['표준 코드', '행정 표준', '기관 코드']],
  ])('[C1] 권한 %j 의 탭은 %j 다', (permissions, tabs) => {
    mocks.permissions = permissions;
    renderHub();
    expect(tabNames()).toEqual(tabs);
  });

  it('[C2] 할 수 있는 일이 없는 탭을 주소로 열면 그 탭을 연 채 하위 화면 없이 안내한다', () => {
    mocks.permissions = ['CODE_READ'];
    mocks.activeTab = 'ADMINIST';
    renderHub();

    expect(tabNames()).toEqual(['표준 코드', '행정 표준']);
    expect(screen.getByRole('tab', { name: '행정 표준' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('aria-labelledby', 'code-hub-tab-administ');
    expect(within(panel).getByText(`행정 표준 ${NOTICE_TAIL}`)).toBeInTheDocument();
    expect(within(panel).queryByText('표준 코드 작업')).toBeNull();
    expect(mocks.seeds).toEqual([]);
  });

  it('[C3] 보던 탭의 권한이 모두 회수되면 다른 탭으로 옮기지 않고 그 자리에서 안내한다', () => {
    mocks.permissions = ['CODE_READ', 'ADMCODE_READ'];
    mocks.activeTab = 'ADMINIST';
    const view = renderHub();
    expect(within(screen.getByRole('tabpanel')).getByText('행정 표준 목록')).toBeVisible();

    mocks.permissions = [];
    mocks.version = 'v2';
    view.rerenderHub();

    expect(screen.getByRole('tab', { name: '행정 표준' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText(`행정 표준 ${NOTICE_TAIL}`)).toBeInTheDocument();
    expect(within(panel).queryByText('행정 표준 목록')).toBeNull();
    expect(within(panel).queryByText('표준 코드 작업')).toBeNull();
  });

  // 패널은 활성 탭의 권한만 본다 — 허브 진입 권한(CODE_READ)이 회수돼도 행정 표준 권한이 남으면 그 화면을 내리지 않는다.
  it('[C3b] 행정 표준을 보는 중 표준 코드 조회만 회수되면 표준 탭만 사라지고 행정 표준 화면은 남으며, 마지막 권한까지 회수되면 그 자리에서 안내한다', () => {
    mocks.permissions = ['CODE_READ', 'ADMCODE_READ'];
    mocks.activeTab = 'ADMINIST';
    const view = renderHub();
    expect(screen.getByRole('tab', { name: '표준 코드' })).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByText('행정 표준 목록')).toBeVisible();

    mocks.permissions = ['ADMCODE_READ'];
    mocks.version = 'v2';
    view.rerenderHub();

    expect(tabNames()).toEqual(['행정 표준']);
    expect(screen.getByRole('tab', { name: '행정 표준' })).toHaveAttribute('aria-selected', 'true');
    const partialPanel = screen.getByRole('tabpanel');
    expect(partialPanel).toHaveAttribute('aria-labelledby', 'code-hub-tab-administ');
    expect(within(partialPanel).getByText('행정 표준 목록')).toBeVisible();
    expect(screen.queryByText(new RegExp(NOTICE_TAIL))).toBeNull();

    mocks.permissions = [];
    mocks.version = 'v3';
    view.rerenderHub();

    expect(tabNames()).toEqual(['행정 표준']);
    expect(screen.getByRole('tab', { name: '행정 표준' })).toHaveAttribute('aria-selected', 'true');
    const revokedPanel = screen.getByRole('tabpanel');
    expect(within(revokedPanel).getByText(`행정 표준 ${NOTICE_TAIL}`)).toBeInTheDocument();
    expect(within(revokedPanel).queryByText('행정 표준 목록')).toBeNull();
  });

  it('[C4] 표준 코드 조회 권한이 회수되면 서버가 처음 넘긴 표준 코드 화면도 내린다', () => {
    const view = renderHub();
    expect(within(screen.getByRole('tabpanel')).getByText('표준 코드 작업')).toBeVisible();

    mocks.permissions = ['ADMCODE_READ', 'INST_CODE_READ'];
    mocks.version = 'v2';
    view.rerenderHub();

    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText(`표준 코드 ${NOTICE_TAIL}`)).toBeInTheDocument();
    expect(within(panel).queryByText('표준 코드 작업')).toBeNull();
  });

  // 조회 없이 신규 등록만 가진 사용자의 진입점 — 행정 표준 화면을 올려 등록 단추를 남긴다(목록 403 은 그 화면이 알린다).
  it('[C5] 행정 표준 등록만 가진 사용자에게는 행정 표준 화면을 올린다', () => {
    mocks.permissions = ['CODE_READ', 'ADMCODE_CREATE'];
    mocks.activeTab = 'ADMINIST';
    renderHub();

    expect(mocks.seeds.map(({ tab }) => tab)).toContain('ADMINIST');
    expect(screen.queryByText(new RegExp(NOTICE_TAIL))).toBeNull();
  });

  it('권한을 확인하는 동안에는 권한 안내 대신 빈 자리만 두고 하위 화면을 올리지 않는다', () => {
    mocks.permissions = [];
    mocks.loading = true;
    renderHub();

    const panel = screen.getByRole('tabpanel');
    expect(screen.queryByText(new RegExp(NOTICE_TAIL))).toBeNull();
    expect(panel.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(within(panel).queryByText('표준 코드 작업')).toBeNull();
  });
});
