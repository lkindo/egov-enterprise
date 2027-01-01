import { Suspense } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TemplateAdminClient, { templateFormSchema } from '../TemplateAdminClient';

const mocks = vi.hoisted(() => ({
  createTemplate: vi.fn(),
  updateTemplate: vi.fn(),
  deleteTemplate: vi.fn(),
  getTemplateList: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 모든 쓰기 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const READ_ONLY_PERMISSIONS = ['TEMPLATE_READ'];
const FULL_PERMISSIONS = [...READ_ONLY_PERMISSIONS, 'TEMPLATE_CREATE', 'TEMPLATE_UPDATE', 'TEMPLATE_DELETE'];
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/community/templates',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/services/business/user/MenuService', () => ({
  menuService: { getHeadMenus: vi.fn().mockResolvedValue([]) },
}));

vi.mock('@/services/foundation/system/TemplateAdminService', () => ({
  templateAdminService: {
    createTemplate: mocks.createTemplate,
    updateTemplate: mocks.updateTemplate,
    deleteTemplate: mocks.deleteTemplate,
    getTemplateList: mocks.getTemplateList,
  },
}));

vi.mock('@/app/components/ui/confirm-modal', () => ({
  useConfirm: () => mocks.confirm,
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

type TemplateRow = { tmpltId: string; tmpltNm: string; tmpltSeCd: string; tmpltPath: string; useYn: 'Y' | 'N'; version?: number };

function renderClient(templates: TemplateRow[] = []) {
  const templatesPromise = Object.assign(Promise.resolve(templates), {
    status: 'fulfilled' as const,
    value: templates,
  });

  return render(
    <Suspense fallback={<span>템플릿 로딩</span>}>
      <TemplateAdminClient templatesPromise={templatesPromise} />
    </Suspense>,
  );
}

async function openCreateDialog(user: ReturnType<typeof userEvent.setup>) {
  renderClient();
  await user.click(screen.getByRole('button', { name: '신규 템플릿 등록' }));
  const dialog = await screen.findByRole('dialog');
  const scope = within(dialog);
  return {
    dialog,
    // [2026-08-29] 신설 필수 입력. 종전에는 폼이 이 값을 묻지 않아 등록이 언제나 실패했다.
    id: scope.getByRole('textbox', { name: '템플릿 ID' }),
    name: scope.getByRole('textbox', { name: '템플릿 명칭' }),
    path: scope.getByRole('textbox', { name: '소스 경로' }),
    cancel: scope.getByRole('button', { name: '취소' }),
    submit: scope.getByRole('button', { name: '템플릿 등록' }),
  };
}

/* reusable-base:board:start */
describe('게시판 미리보기 안내', () => {
  it('원장 읽기 권한만 있으면 위치를 안내하되 생성 화면 링크는 숨긴다', () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    renderClient();
    expect(screen.getByText(/게시판 화면 유형은 게시판 만들기의 2단계/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '게시판 만들기에서 화면 유형 확인' })).not.toBeInTheDocument();
  });

  it('게시판 생성 화면에 접근할 권한이 있으면 안내 링크를 제공한다', () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'BBS_MST_CREATE'];
    renderClient();
    expect(screen.getByRole('link', { name: '게시판 만들기에서 화면 유형 확인' }))
      .toHaveAttribute('href', '/admin/community/boards/maker');
  });

  it('수정 권한만 있으면 경로 진입이 가능해도 생성 마법사 안내 링크는 숨긴다', () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'BBS_MST_UPDATE'];
    renderClient();
    expect(screen.queryByRole('link', { name: '게시판 만들기에서 화면 유형 확인' })).not.toBeInTheDocument();
  });
});
/* reusable-base:board:end */

describe('TemplateAdminClient validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    auth.permissions = FULL_PERMISSIONS;
    mocks.createTemplate.mockResolvedValue(undefined);
    mocks.getTemplateList.mockResolvedValue([]);
  });

  it('100자를 넘는 템플릿 명칭을 write sink로 보내지 않고 해당 입력으로 이동한다', async () => {
    const user = userEvent.setup();
    const fields = await openCreateDialog(user);
    await user.type(fields.id, 'TMPLT_T1');
    fireEvent.change(fields.name, { target: { value: '가'.repeat(101) } });
    await user.type(fields.path, '/templates/default');

    await user.click(fields.submit);

    expect(mocks.createTemplate).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/최대 100자/)).not.toHaveLength(0);
    await waitFor(() => expect(fields.name).toHaveFocus());
  });

  it('등록 pending 중 닫기를 막고 서버 필드 오류 뒤 modal·입력·summary를 보존한다', async () => {
    let rejectCreate!: (reason?: unknown) => void;
    mocks.createTemplate.mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectCreate = reject;
    }));
    const user = userEvent.setup();
    const fields = await openCreateDialog(user);
    await user.type(fields.id, 'TMPLT_T1');
    await user.type(fields.name, '기본 템플릿');
    await user.type(fields.path, '/templates/default');

    fireEvent.click(fields.submit);

    await waitFor(() => expect(mocks.createTemplate).toHaveBeenCalledTimes(1));
    expect(fields.submit).toBeDisabled();
    expect(fields.submit).toHaveAttribute('aria-busy', 'true');
    expect(fields.submit).toHaveAccessibleName('템플릿 등록 중');
    expect(fields.cancel).toBeDisabled();
    fireEvent.click(fields.cancel);
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    expect(screen.getByRole('dialog')).toBeVisible();

    await act(async () => rejectCreate({
      response: {
        data: { errors: [{ field: 'tmpltNm', message: '이미 등록된 템플릿 명칭입니다.' }] },
      },
    }));

    expect(await screen.findAllByText('이미 등록된 템플릿 명칭입니다.')).not.toHaveLength(0);
    expect(fields.name).toHaveValue('기본 템플릿');
    expect(fields.path).toHaveValue('/templates/default');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent('이미 등록된 템플릿 명칭입니다.');
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(fields.cancel).toBeEnabled();
    await waitFor(() => expect(fields.name).toHaveFocus());
  });

  it('일반 서버 오류는 토스트로 안내하고 입력값을 보존한다', async () => {
    mocks.createTemplate.mockRejectedValueOnce(new Error('네트워크 연결을 확인해 주세요.'));
    const user = userEvent.setup();
    const fields = await openCreateDialog(user);
    await user.type(fields.id, 'TMPLT_T1');
    await user.type(fields.name, '보존할 템플릿');
    await user.type(fields.path, '/templates/preserved');

    await user.click(fields.submit);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('네트워크 연결을 확인해 주세요.', 'error'));
    expect(fields.name).toHaveValue('보존할 템플릿');
    expect(fields.path).toHaveValue('/templates/preserved');
  });

  it('등록 pending 중 연속 클릭해도 create를 한 번만 호출한다', async () => {
    let resolveCreate!: () => void;
    mocks.createTemplate.mockReturnValueOnce(new Promise<void>((resolve) => {
      resolveCreate = resolve;
    }));
    const user = userEvent.setup();
    const fields = await openCreateDialog(user);
    await user.type(fields.id, 'TMPLT_T1');
    await user.type(fields.name, '중복 방지 템플릿');
    await user.type(fields.path, '/templates/pending');

    await user.dblClick(fields.submit);

    await waitFor(() => expect(mocks.createTemplate).toHaveBeenCalledTimes(1));
    expect(fields.submit).toBeDisabled();
    resolveCreate();
    await waitFor(() => expect(mocks.getTemplateList).toHaveBeenCalled());
  });

  it('템플릿 DTO/DB 문자열 경계와 Y/N 형식을 보존한다', () => {
    const valid = {
      tmpltId: 'T'.repeat(20),
      tmpltNm: '가'.repeat(100),
      tmpltSeCd: 'A'.repeat(12),
      tmpltPath: '/'.repeat(1000),
      useYn: 'Y',
    };

    expect(templateFormSchema.safeParse(valid).success).toBe(true);
    expect(templateFormSchema.safeParse({ ...valid, tmpltNm: '   ' }).success).toBe(false);
    expect(templateFormSchema.safeParse({ ...valid, tmpltSeCd: '   ' }).success).toBe(false);
    expect(templateFormSchema.safeParse({ ...valid, tmpltPath: '   ' }).success).toBe(false);
    expect(templateFormSchema.safeParse({ ...valid, tmpltNm: '가'.repeat(101) }).success).toBe(false);
    expect(templateFormSchema.safeParse({ ...valid, tmpltSeCd: 'A'.repeat(13) }).success).toBe(false);
    expect(templateFormSchema.safeParse({ ...valid, tmpltPath: '/'.repeat(1001) }).success).toBe(false);
    expect(templateFormSchema.safeParse({ ...valid, useYn: 'X' }).success).toBe(false);
    expect(templateFormSchema.safeParse({ ...valid, tmpltNm: 123 }).success).toBe(false);
    // [2026-08-29] tmpltId 는 PK 이자 NOT NULL 이다 — 비었거나 길면 등록이 DB 에서 죽는다.
    expect(templateFormSchema.safeParse({ ...valid, tmpltId: '   ' }).success).toBe(false);
    expect(templateFormSchema.safeParse({ ...valid, tmpltId: 'T'.repeat(21) }).success).toBe(false);
  });
});

/**
 * 정정 경로 — 종전에는 등록·조회만 가능했다(감사 D11-02).
 * 수정은 같은 다이얼로그를 재사용하되 템플릿 ID(PK)를 잠그고 update 를 경로 ID 로 부른다.
 * 삭제는 확인 후 한 번만 부르고 pending 동안 disabled·aria-busy, 실패는 토스트다.
 */
describe('TemplateAdminClient 수정·삭제', () => {
  const ROW: TemplateRow = { tmpltId: 'TMPLT_1', tmpltNm: '공지 템플릿', tmpltSeCd: 'TMPT01', tmpltPath: '/t/notice.html', useYn: 'Y', version: 0 };

  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    auth.permissions = FULL_PERMISSIONS;
    mocks.getTemplateList.mockResolvedValue([ROW]);
    mocks.updateTemplate.mockResolvedValue({ ...ROW, tmpltNm: '새 이름' });
    mocks.deleteTemplate.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it("🚨 목록 밖 분류 코드는 '일반' 이 아니라 원문 그대로 보인다 (DIP V9)", async () => {
    const rows = [ROW, { ...ROW, tmpltId: 'TMPLT_2', tmpltNm: '레거시', tmpltSeCd: 'LEGACY9' }];
    mocks.getTemplateList.mockResolvedValue(rows);
    renderClient(rows);

    const table = await screen.findByRole('table', { name: '템플릿 목록' });
    expect(within(table).getByText('LEGACY9')).toBeInTheDocument();
    expect(within(table).getByText('게시판')).toBeInTheDocument();
  });

  it('수정을 누르면 값이 채워진 다이얼로그가 열리고 템플릿 ID 는 잠기며, 저장은 update 를 경로 ID 로 부른다', async () => {
    const user = userEvent.setup();
    renderClient([ROW]);

    await user.click(await screen.findByRole('button', { name: '공지 템플릿 수정' }));
    const dialog = await screen.findByRole('dialog');
    const scope = within(dialog);
    expect(scope.getByRole('textbox', { name: '템플릿 ID' })).toHaveValue('TMPLT_1');
    expect(scope.getByRole('textbox', { name: '템플릿 ID' })).toBeDisabled();
    expect(scope.getByRole('textbox', { name: '템플릿 명칭' })).toHaveValue('공지 템플릿');

    fireEvent.change(scope.getByRole('textbox', { name: '템플릿 명칭' }), { target: { value: '새 이름' } });
    await user.click(scope.getByRole('button', { name: '템플릿 저장' }));

    await waitFor(() => expect(mocks.updateTemplate).toHaveBeenCalledTimes(1));
    expect(mocks.updateTemplate).toHaveBeenCalledWith('TMPLT_1', expect.objectContaining({ tmpltNm: '새 이름', tmpltPath: '/t/notice.html', version: 0 }));
    expect(mocks.createTemplate).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('템플릿을 수정했습니다.', 'success');
    // 저장 뒤 목록을 서버에서 다시 읽는다.
    await waitFor(() => expect(mocks.getTemplateList).toHaveBeenCalledTimes(1));
  });

  it('다른 관리자가 먼저 고쳐 거절되면(409) 목록을 다시 읽고 입력은 창에 둔다', async () => {
    const user = userEvent.setup();
    mocks.updateTemplate.mockRejectedValueOnce({ response: { status: 409, data: { success: false, message: '다른 사용자가 먼저 수정했습니다.' } } });
    renderClient([ROW]);

    await user.click(await screen.findByRole('button', { name: '공지 템플릿 수정' }));
    const scope = within(await screen.findByRole('dialog'));
    fireEvent.change(scope.getByRole('textbox', { name: '템플릿 명칭' }), { target: { value: '새 이름' } });
    await user.click(scope.getByRole('button', { name: '템플릿 저장' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    // 목록을 다시 읽는다 — 창을 닫고 다시 열면 지금 버전으로 고칠 수 있다.
    await waitFor(() => expect(mocks.getTemplateList).toHaveBeenCalledTimes(1));
    expect(scope.getByRole('textbox', { name: '템플릿 명칭' })).toHaveValue('새 이름');
  });

  it('삭제는 확인 후 delete 를 한 번만 부르고, pending 동안 disabled·aria-busy 이며, 실패는 토스트로 드러낸다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    mocks.deleteTemplate.mockReturnValue(new Promise<void>((_, reject) => { rejectDelete = reject; }));
    renderClient([ROW]);
    const remove = await screen.findByRole('button', { name: '공지 템플릿 삭제' });

    fireEvent.click(remove);
    fireEvent.click(remove);

    await waitFor(() => expect(mocks.deleteTemplate).toHaveBeenCalledTimes(1));
    expect(mocks.deleteTemplate).toHaveBeenCalledWith('TMPLT_1', 0);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    const busy = screen.getByRole('button', { name: '공지 템플릿 삭제 중' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');

    // act() 로 감싸 거부하면 이 화면에서는 뒤따르는 waitFor 가 돌아오지 않는다(실측) — 거부 후 DOM 복귀를 findBy 로 기다린다.
    rejectDelete(new Error('템플릿 삭제 권한이 없습니다.'));

    expect(await screen.findByRole('button', { name: '공지 템플릿 삭제' })).not.toBeDisabled();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('템플릿 삭제 권한이 없습니다.', 'error'));
    // 실패한 삭제는 목록에서 사라지지 않는다.
    expect(screen.getByText('공지 템플릿')).toBeInTheDocument();
  });

  it('읽은 뒤 다른 사람이 고쳐 삭제가 거절되면(409) 목록을 다시 읽는다', async () => {
    mocks.deleteTemplate.mockRejectedValueOnce({ response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });
    renderClient([ROW]);
    fireEvent.click(await screen.findByRole('button', { name: '공지 템플릿 삭제' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    await waitFor(() => expect(mocks.getTemplateList).toHaveBeenCalledTimes(1));
  });

  it('확인을 취소하면 delete 를 부르지 않는다', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    renderClient([ROW]);
    fireEvent.click(await screen.findByRole('button', { name: '공지 템플릿 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.deleteTemplate).not.toHaveBeenCalled();
  });

  /*
   * [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
   * 이 화면은 TEMPLATE_READ 만으로 들어올 수 있어, 종전에는 조회만 맡은 담당자에게도 등록·수정·삭제가 모두 보였고
   * 폼을 다 채운 뒤에야 403 을 만났다.
   */
  it('조회 권한만 있으면 등록·수정·삭제 버튼을 보이지 않는다 — 목록은 그대로 읽힌다', async () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    renderClient([ROW]);

    expect(await screen.findByText('공지 템플릿')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '신규 템플릿 등록' })).toBeNull();
    expect(screen.queryByRole('button', { name: '공지 템플릿 수정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '공지 템플릿 삭제' })).toBeNull();
  });

  it('권한은 동작마다 따로 본다 — 수정 권한만 있으면 수정 버튼만 보인다', async () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'TEMPLATE_UPDATE'];
    renderClient([ROW]);

    expect(await screen.findByRole('button', { name: '공지 템플릿 수정' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '신규 템플릿 등록' })).toBeNull();
    expect(screen.queryByRole('button', { name: '공지 템플릿 삭제' })).toBeNull();
  });

  it('사용 여부 즉시 필터, 구분 제출 필터·초안 배너, ID·명칭·경로 검색, Esc, 접힘 칩, 0건 복구 막대를 제공한다', async () => {
    const user = userEvent.setup();
    const rows: TemplateRow[] = [
      ROW,
      { tmpltId: 'TMPLT_2', tmpltNm: '커뮤니티 카드', tmpltSeCd: 'TMPT02', tmpltPath: '/t/comm.html', useYn: 'N', version: 1 },
      { tmpltId: 'TMPLT_3', tmpltNm: '레거시 스킨', tmpltSeCd: 'LEGACY9', tmpltPath: '/t/legacy.html', useYn: 'Y', version: 0 },
    ];
    renderClient(rows);
    expect(await screen.findByText('공지 템플릿')).toBeInTheDocument();

    // 레거시 구분 코드가 필터 옵션에 원문으로 노출된다(DIP V9).
    const categorySelect = screen.getByRole('combobox', { name: '구분' });
    expect(within(categorySelect).getByRole('option', { name: 'LEGACY9' })).toBeInTheDocument();

    // 사용 여부 세그먼트 즉시 적용
    const useGroup = screen.getByRole('group', { name: '사용 여부' });
    expect(within(screen.getByRole('search')).queryByText('사용 여부')).not.toBeInTheDocument();
    await user.click(within(useGroup).getByRole('button', { name: '비활성' }));
    expect(screen.getByText('커뮤니티 카드')).toBeInTheDocument();
    expect(screen.queryByText('공지 템플릿')).toBeNull();

    // 구분 선택만으로 적용되지 않고 초안 배너가 노출된다.
    await user.selectOptions(categorySelect, 'TMPT01');
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeInTheDocument();
    expect(screen.getByText('커뮤니티 카드')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '조회' }));
    expect(screen.getByText('조건에 맞는 템플릿이 없습니다.')).toBeInTheDocument();
    expect(screen.getByTestId('empty-recovery-bar')).toBeInTheDocument();

    // 접힘 칩 확인 및 복구 액션
    const filterDetails = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
    filterDetails.open = false;
    fireEvent(filterDetails, new Event('toggle'));
    expect(window.localStorage.getItem('work-list-filter-open:community-templates')).toBe('false');
    expect(within(screen.getByTestId('work-list-active-filters')).getByText('구분: 게시판')).toBeInTheDocument();
    await user.click(within(screen.getByTestId('empty-recovery-bar')).getByRole('button', { name: '전체 구분으로 보기' }));
    expect(screen.getByText('커뮤니티 카드')).toBeInTheDocument();

    // 경로 키워드 검색 + IME 보호 Esc 초기화
    filterDetails.open = true;
    const input = screen.getByRole('textbox', { name: '템플릿 검색' });
    await user.type(input, 'legacy.html{Enter}');
    expect(screen.getByText('"legacy.html"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    await user.click(within(useGroup).getByRole('button', { name: '전체' }));
    expect(screen.getByText('레거시 스킨')).toBeInTheDocument();
    expect(screen.queryByText('공지 템플릿')).toBeNull();
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(screen.queryByText('공지 템플릿')).toBeNull();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByText('공지 템플릿')).toBeInTheDocument();
    expect(screen.getByText('커뮤니티 카드')).toBeInTheDocument();

    // 새로고침 실패 시 0건 복구 막대를 숨긴다.
    await user.type(input, '없음{Enter}');
    expect(screen.getByTestId('empty-recovery-bar')).toBeInTheDocument();
    mocks.getTemplateList.mockRejectedValueOnce(new Error('조회 실패'));
    await user.click(screen.getByRole('button', { name: '템플릿 목록 새로고침' }));
    expect(await screen.findByRole('button', { name: /^다시 시도/ })).toBeInTheDocument();
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    // 적용 중인 레거시 구분 코드가 목록에서 사라져도 선택 상자에 남아 있어야 한다.
    fireEvent.keyDown(input, { key: 'Escape' });
    await user.selectOptions(screen.getByRole('combobox', { name: '구분' }), 'LEGACY9');
    await user.click(screen.getByRole('button', { name: '조회' }));
    mocks.getTemplateList.mockResolvedValueOnce([ROW]);
    await user.click(screen.getByRole('button', { name: '템플릿 목록 새로고침' }));
    await screen.findByText('조건에 맞는 템플릿이 없습니다.');
    const refreshedCategory = screen.getByRole('combobox', { name: '구분' });
    expect(refreshedCategory).toHaveValue('LEGACY9');
    expect(within(refreshedCategory).getByRole('option', { name: 'LEGACY9' })).toBeInTheDocument();
  });
});
