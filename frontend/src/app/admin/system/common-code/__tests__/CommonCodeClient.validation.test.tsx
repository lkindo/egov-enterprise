import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommonCodeClient from '../CommonCodeClient';
import { CommonCodeDetailModal } from '../CommonCodeDetailModal';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  getDetails: vi.fn(),
  saveDetail: vi.fn(),
  saveCluster: vi.fn(),
  saveGroup: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 이 파일은 모든 쓰기 권한을 가진 관리자로 렌더한다(표시 판정은 CommonCodeClient.test 가 본다).
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['CODE_READ', 'CODE_CREATE', 'CODE_UPDATE', 'CODE_DELETE'], authorizationVersion: 'v1' } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/foundation/system/CodeAdminService', () => ({
  codeAdminService: { getDetailCodeList: (...args: unknown[]) => mocks.getDetails(...args) },
}));
vi.mock('@/app/actions/codeActions', () => ({
  saveCodeDetail: (...args: unknown[]) => mocks.saveDetail(...args),
  deleteCodeDetail: vi.fn(),
  saveCmmnCodeHierarchyAction: vi.fn(),
  saveClCodeAction: (...args: unknown[]) => mocks.saveCluster(...args),
  saveCmmnCodeAction: (...args: unknown[]) => mocks.saveGroup(...args),
}));
vi.mock('@/app/components/patterns/master-detail-page', () => ({
  MasterDetailPage: ({ title, actions, masterTools, master, detailActions, detail }: {
    title: string;
    actions?: ReactNode;
    masterTools?: ReactNode;
    master?: ReactNode;
    detailActions?: ReactNode;
    detail?: ReactNode;
  }) => <main><h1>{title}</h1>{actions}{masterTools}{master}{detailActions}{detail}</main>,
}));
vi.mock('@/app/components/ui/standard-modal', () => ({
  StandardModal: ({ isOpen, title, closeDisabled, children, footer }: {
    isOpen: boolean;
    title: string;
    closeDisabled?: boolean;
    children: ReactNode;
    footer?: ReactNode;
  }) => isOpen ? <section aria-label={title} data-close-disabled={String(Boolean(closeDisabled))}>{children}{footer}</section> : null,
}));
vi.mock('@/app/components/ui/code-picker', () => ({ CodePicker: () => null }));
vi.mock('@/app/components/ui/standard-data-table', () => ({ StandardDataTable: () => <div /> }));
vi.mock('@/components/ui/hub/HubStatusBadge', () => ({ HubStatusBadge: () => <span /> }));
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: ReactNode }) => <>{children}</>,
  closestCenter: vi.fn(),
  KeyboardSensor: function KeyboardSensor() {},
  PointerSensor: function PointerSensor() {},
  useSensor: vi.fn(() => ({})),
  useSensors: vi.fn(() => []),
  DragOverlay: ({ children }: { children: ReactNode }) => <>{children}</>,
  defaultDropAnimationSideEffects: vi.fn(() => vi.fn()),
  MeasuringStrategy: { Always: 'always' },
}));
vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: ReactNode }) => <>{children}</>,
  sortableKeyboardCoordinates: vi.fn(),
  verticalListSortingStrategy: {},
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));
vi.mock('@dnd-kit/utilities', () => ({ CSS: { Translate: { toString: () => '' } } }));

const clCodes = [{ clsfCd: 'DOMAIN', clsfCdNm: '업무 도메인' }];
const groups = [{ clsfCd: 'DOMAIN', cdId: 'GRP1', cdIdNm: '사용자 상태', cdIdExpln: '사용자 상태 그룹' }];

function renderClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CommonCodeClient
        clCodes={clCodes as never[]}
        groups={groups as never[]}
        details={[]}
        selectedGroupId="GRP1"
      />
    </QueryClientProvider>,
  );
}

function openCreateModal() {
  renderClient();
  fireEvent.click(screen.getByRole('button', { name: /신규 상세 코드 등록/ }));
}

describe('CommonCodeClient real form validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.getDetails.mockResolvedValue({ list: [] });
    mocks.saveDetail.mockResolvedValue({ success: true, message: '저장 완료' });
    mocks.saveCluster.mockResolvedValue({ success: true, message: '저장 완료' });
    mocks.saveGroup.mockResolvedValue({ success: true, message: '저장 완료' });
  });

  it('invalid submit을 write하지 않고 summary와 첫 필드로 연결한다', async () => {
    openCreateModal();
    const code = screen.getByRole('textbox', { name: /^코드 식별자/ });

    fireEvent.click(screen.getByRole('button', { name: /^저장$/ }));

    expect(await screen.findByText('코드 식별자를 입력해 주세요.')).toBeVisible();
    expect(mocks.saveDetail).not.toHaveBeenCalled();
    expect(code).toHaveAttribute('aria-required', 'true');
    expect(code).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/);
    await waitFor(() => expect(code).toHaveFocus());
  });

  it('Server Action fieldErrors를 inline으로 표시하고 입력값과 모달을 보존한다', async () => {
    const message = '코드 명칭은 이미 사용 중입니다.';
    mocks.saveDetail.mockResolvedValueOnce({
      success: false,
      message: '입력값을 확인해 주세요.',
      fieldErrors: { dtlCdNm: message },
    });
    openCreateModal();
    fireEvent.change(screen.getByRole('textbox', { name: /^코드 식별자/ }), { target: { value: 'NEW' } });
    const name = screen.getByRole('textbox', { name: /^표기 레이블/ });
    fireEvent.change(name, { target: { value: '사용자가 입력한 코드명' } });

    fireEvent.click(screen.getByRole('button', { name: /^저장$/ }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(name).toHaveValue('사용자가 입력한 코드명');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(name).toHaveFocus());
    expect(screen.getByRole('region', { name: '상세 코드 등록' })).toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalledWith('입력값을 확인해 주세요.', 'error');
  });
});

/**
 * 분류·그룹(구조) 폼도 같은 폼 계약을 지키는지 **실제 useAppForm 으로** 검증한다.
 *
 * 폼 validation census 에 두 폼을 'compliant' 로 등록하면서 근거로 이 파일을 댔다.
 * 목으로 대체한 폼은 검증·오류 이동·서버 오류 매핑 중 무엇도 증명하지 못하므로,
 * 여기서는 상세 코드 폼과 동일하게 실제 구현을 통과시킨다.
 */
describe('CommonCodeClient structure form validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.getDetails.mockResolvedValue({ list: [] });
    mocks.saveCluster.mockResolvedValue({ success: true, message: '저장 완료' });
    mocks.saveGroup.mockResolvedValue({ success: true, message: '저장 완료' });
  });

  it('분류 폼: 필수값이 비면 write 하지 않고 summary·첫 필드로 연결한다', async () => {
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: '분류 등록' }));

    const code = screen.getByRole('textbox', { name: /^분류 코드/ });
    fireEvent.click(screen.getByRole('button', { name: /^저장$/ }));

    expect(await screen.findByText('분류 코드를 입력해 주세요.')).toBeVisible();
    expect(mocks.saveCluster).not.toHaveBeenCalled();
    expect(code).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/);
    await waitFor(() => expect(code).toHaveFocus());
  });

  it('분류 폼: 서버 필드 오류를 inline 으로 연결하고 입력값과 창을 보존한다', async () => {
    const message = '이미 사용 중인 분류 코드입니다.';
    mocks.saveCluster.mockResolvedValueOnce({
      success: false,
      message: '입력값을 확인해 주세요.',
      fieldErrors: { clsfCd: message },
    });
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: '분류 등록' }));

    const code = screen.getByRole('textbox', { name: /^분류 코드/ });
    fireEvent.change(code, { target: { value: 'SYS' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^분류명/ }), { target: { value: '시스템' } });
    fireEvent.click(screen.getByRole('button', { name: /^저장$/ }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(code).toHaveValue('SYS');
    await waitFor(() => expect(code).toHaveFocus());
    expect(screen.getByRole('region', { name: '코드 분류 등록' })).toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalledWith('입력값을 확인해 주세요.', 'error');
  });

  it('그룹 폼: 필수값이 비면 write 하지 않는다', async () => {
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: '그룹 등록' }));

    fireEvent.click(screen.getByRole('button', { name: /^저장$/ }));

    expect(await screen.findByText('그룹 코드를 입력해 주세요.')).toBeVisible();
    expect(mocks.saveGroup).not.toHaveBeenCalled();
  });

  // 공용 Textarea 는 md 이상에서 14px(md:text-sm)로 키운다 — 설명칸은 모든 폭에서 12px 를 유지해야 둘이 함께 남지 않는다.
  it.each([
    { label: '상세 코드', opener: /신규 상세 코드 등록/, placeholder: /코드 사용처 및 시스템 제약 조건 설명/ },
    { label: '분류', opener: '분류 등록', placeholder: /이 분류가 무엇을 묶는지 설명/ },
    { label: '그룹', opener: '그룹 등록', placeholder: /이 그룹의 용도와 제약 설명/ },
  ])('$label 등록 창의 설명칸은 넓은 화면에서도 작은 글자 크기를 유지한다', ({ opener, placeholder }) => {
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: opener }));
    const description = screen.getByPlaceholderText(placeholder);
    expect(description).toHaveClass('text-xs', 'md:text-xs');
    expect(description).not.toHaveClass('md:text-sm');
  });

  it('CommonCodeDetailModal 을 단독 렌더해 필수 코드 식별자가 비면 write 하지 않는다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <CommonCodeDetailModal
          isOpen
          editingDetail={null}
          modalTargetGroup={{ cdId: 'GRP1', cdIdNm: '사용자 상태' }}
          groups={groups as never[]}
          isDeletingDetail={false}
          onClose={vi.fn()}
          onPendingChange={vi.fn()}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /^저장$/ }));

    expect(await screen.findByText('코드 식별자를 입력해 주세요.')).toBeVisible();
    expect(mocks.saveDetail).not.toHaveBeenCalled();
  });

  it('상세 코드 저장 중에는 StandardModal 닫기를 잠근다', async () => {
    let resolveSave!: (value: { success: boolean; message: string }) => void;
    mocks.saveDetail.mockReturnValueOnce(new Promise((resolve) => { resolveSave = resolve; }));
    openCreateModal();
    const modal = screen.getByRole('region', { name: '상세 코드 등록' });
    expect(modal).toHaveAttribute('data-close-disabled', 'false');

    fireEvent.change(screen.getByRole('textbox', { name: /^코드 식별자/ }), { target: { value: 'NEW' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^표기 레이블/ }), { target: { value: '신규 코드' } });
    fireEvent.click(screen.getByRole('button', { name: /^저장$/ }));

    await waitFor(() => expect(modal).toHaveAttribute('data-close-disabled', 'true'));
    resolveSave({ success: true, message: '저장 완료' });
    await waitFor(() => expect(screen.queryByRole('region', { name: '상세 코드 등록' })).not.toBeInTheDocument());
  });
});
