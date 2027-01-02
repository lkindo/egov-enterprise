import { Component, useState, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import BannerAdminClient from '../BannerAdminClient';
import type { fileAdminService } from '@/services/foundation/system/FileAdminService';

/*
  [2026-10-20] 이 시험은 셸(BannerAdminClient)을 그려 셸이 조립하는 배너 패널(BannerAssetsPanel·useBannerAssetsPanel)과
  팝업 패널(PopupAssetsPanel·usePopupAssetsPanel)의 폼·삭제 처리기를 함께 판정한다 — 화면을 자산별 파일로 나눴어도 한 화면이다.
*/

/**
 * 업로드 mock 이 돌려줄 값. **타입이 실제 서비스 선언에 결속돼 있다** —
 * 여기에 envelope 형태(`{ data: { data: n } }`)를 다시 넣으면 컴파일 오류다.
 *
 * `import type` 이라 런타임에는 지워지므로 아래 `vi.mock` 이 대체하는 모듈을 실제로 부르지 않는다.
 */
const UPLOADED_FILE_SN: Awaited<ReturnType<typeof fileAdminService.uploadFiles>> = 999;

const mocks = vi.hoisted(() => ({
  query: '',
  replace: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  getBanners: vi.fn(),
  getPopups: vi.fn(),
  upload: vi.fn(),
  saveBanner: vi.fn(),
  deleteBanner: vi.fn(),
  savePopup: vi.fn(),
  deletePopup: vi.fn(),
  resetBanner: vi.fn(),
  resetPopup: vi.fn(),
}));

const bannerValues = {
  bnrNm: '신규 배너',
  linkUrl: '/new',
  sortOrdr: 1,
  rfltYn: 'Y',
  bnrExpln: '설명',
};
const popupValues = {
  popupTtlNm: '신규 팝업',
  ntceBgnde: '2026-08-15',
  ntceEndde: '2026-08-16',
  popupWdthPstn: 10,
  popupVrtcPstn: 20,
  popupWdthSz: '400',
  popupVrtcSz: '300',
  ntceYn: 'Y',
  stopvewSetupYn: 'N',
};

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 모든 쓰기 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const READ_ONLY_PERMISSIONS = ['BANNER_ADMIN_READ', 'POPUP_ADMIN_READ'];
const FULL_PERMISSIONS = [
  ...READ_ONLY_PERMISSIONS,
  'BANNER_CREATE', 'BANNER_UPDATE', 'BANNER_DELETE',
  'POPUP_CREATE', 'POPUP_UPDATE', 'POPUP_DELETE',
  'FILE_UPLOAD_ALL',
];
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => '/admin/system/banner',
  useSearchParams: () => new URLSearchParams(mocks.query),
}));

vi.mock('next/dynamic', () => ({
  default: () => function Modal({ isOpen, title, footer, children }: any) {
    return isOpen ? <section aria-label={title}>{children}{footer}</section> : null;
  },
}));

vi.mock('@/hooks/useAppForm', () => ({
  useAppForm: (_schema: unknown, options: any) => {
    const [isSubmitting, setSubmitting] = useState(false);
    const isBanner = Object.hasOwn(options.defaultValues, 'bnrNm');
    const values = isBanner ? bannerValues : popupValues;
    return {
      control: { values },
      reset: isBanner ? mocks.resetBanner : mocks.resetPopup,
      handleSubmit: (submit: (value: any) => unknown) => async () => {
        setSubmitting(true);
        try {
          await submit(values);
        } finally {
          setSubmitting(false);
        }
      },
      // 팝업 창의 미리보기가 입력 중인 값을 읽는다.
      watch: () => values,
      applyServerErrors: vi.fn(() => false),
      focusError: vi.fn(),
      formState: { isSubmitting },
    };
  },
}));

vi.mock('@/components/ui/form', () => ({
  Form: ({ children }: any) => children,
  FormControl: ({ children }: any) => children,
  FormDescription: ({ children }: any) => <p>{children}</p>,
  FormErrorSummary: () => null,
  FormField: ({ control, name, render: renderField }: any) => renderField({
    field: {
      name,
      value: control.values[name],
      onChange: vi.fn(),
    },
  }),
  FormItem: ({ children }: any) => <div>{children}</div>,
  FormLabel: ({ children }: any) => <label>{children}</label>,
  FormMessage: () => null,
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: any) => <div>{children}</div>,
  SelectContent: ({ children }: any) => <div>{children}</div>,
  SelectItem: ({ children }: any) => <span>{children}</span>,
  SelectTrigger: ({ children }: any) => <div>{children}</div>,
  SelectValue: () => <span>선택값</span>,
}));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));

vi.mock('@/services/foundation/system/BannerAdminService', () => ({
  bannerAdminService: { getBannerList: mocks.getBanners },
}));
vi.mock('@/services/foundation/system/PopupAdminService', () => ({
  popupAdminService: { getPopupList: mocks.getPopups },
}));
vi.mock('@/services/foundation/system/FileAdminService', () => ({
  fileAdminService: { uploadFiles: mocks.upload },
}));
vi.mock('@/app/actions/promotionActions', () => ({
  saveBannerAction: mocks.saveBanner,
  deleteBannerAction: mocks.deleteBanner,
  savePopupAction: mocks.savePopup,
  deletePopupAction: mocks.deletePopup,
}));

vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title }: any) => <h1>{title}</h1>,
}));
vi.mock('@/components/ui/hub/HubHeader', () => ({
  HubHeader: ({ title, actions }: any) => <header>{title}{actions}</header>,
}));
vi.mock('@/components/ui/hub/HubSectionCard', () => ({
  HubSectionCard: ({ title, children }: any) => <section><h2>{title}</h2>{children}</section>,
}));
vi.mock('@/components/ui/hub/HubStatusBadge', () => ({
  HubStatusBadge: ({ status }: any) => <span>{status}</span>,
}));
vi.mock('@/app/components/ui/attachment-image', () => ({
  AttachmentImage: ({ alt }: any) => <span role="img" aria-label={alt} />,
  // 팝업 창의 미리보기(공지 팝업 패널)가 첨부 주소를 가려낼 때 쓴다 — 이 시험의 판정 대상은 아니다.
  extractAtchFileSn: () => null,
}));
vi.mock('@/app/components/ui/standard-file-uploader', () => ({
  StandardFileUploader: ({ onFilesChange, disabled }: any) => (
    <button type="button" disabled={disabled} onClick={() => onFilesChange([new File(['image'], 'asset.png', { type: 'image/png' })])}>
      테스트 파일 선택
    </button>
  ),
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, onRetry, pagination }: any) => (
    <div>
      {data.map((item: any, rowIndex: number) => (
        <div key={rowIndex}>
          {columns.map((column: any, columnIndex: number) => (
            <div key={columnIndex}>{column.accessor(item)}</div>
          ))}
        </div>
      ))}
      <button type="button" onClick={onRetry}>목록 재시도</button>
      <button type="button" onClick={() => pagination.onPageChange(2)}>다음 페이지</button>
    </div>
  ),
}));

const banner = {
  bnrSn: 101,
  version: 4,
  bnrNm: '메인 배너',
  linkUrl: '/main',
  sortOrdr: 2,
  rfltYn: 'Y' as const,
  bnrExpln: '메인 설명',
  atchFileSn: 77,
  bnrImgNm: 'main.png',
};
const popup = {
  popupSn: 202,
  version: 5,
  popupTtlNm: '긴급 공지',
  ntceBgnde: '2026-08-20',
  ntceEndde: '2026-08-31',
  popupWdthPstn: '10',
  popupVrtcPstn: '20',
  popupWdthSz: '500',
  popupVrtcSz: '400',
  ntceYn: 'N',
  stopvewSetupYn: 'Y',
  fileUrl: '/api/v1/files/88',
};

function renderClient(query = '') {
  mocks.query = query;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BannerAdminClient initialBanners={[]} initialPopups={[]} />
    </QueryClientProvider>,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

describe('BannerAdminClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    auth.permissions = FULL_PERMISSIONS;
    mocks.query = '';
    mocks.confirm.mockResolvedValue(true);
    mocks.getBanners.mockResolvedValue({ list: [banner], total: 21, totalPage: 2 });
    mocks.getPopups.mockResolvedValue({ list: [popup], total: 12, totalPage: 1 });
    // [2026-09-03] 종전 mock 은 `{ data: { data: 999 } }` 를 돌려줬다 — **서비스가 만들 수 없는
    //   형태**다. `fileAdminService.uploadFiles` 는 `Promise<number>` 로 선언돼 있고
    //   생성 클라이언트(`parseGeneratedOperationResponse`)가 envelope 을 언랩·검증한 뒤 값만
    //   돌려주기 때문이다. 그 mock 때문에 화면의 `?.data?.data || ?.data || uploadRes` 3중 짐작이
    //   **필요한 것처럼 보였고**, 짐작을 지우면 테스트가 깨지는 구조였다(false-green).
    //   계약대로 number 를 돌려주고, 단언(atchFileSn 999 · fileUrl /api/v1/files/999)은 그대로 둔다.
    mocks.upload.mockResolvedValue(UPLOADED_FILE_SN);
    mocks.saveBanner.mockResolvedValue({ success: true, message: '배너 저장 완료' });
    mocks.deleteBanner.mockResolvedValue({ success: true, message: '배너 삭제 완료' });
    mocks.savePopup.mockResolvedValue({ success: true, message: '팝업 저장 완료' });
    mocks.deletePopup.mockResolvedValue({ success: true, message: '팝업 삭제 완료' });
  });

  it('loads banner assets, edits, deletes and preserves one-based URL paging', async () => {
    renderClient();

    expect(await screen.findByText('메인 배너')).toBeInTheDocument();
    // [2026-08-25 A1 이행] 지표 카드 4장이 셸 총계 + 툴바 한 줄 요약으로 수렴했다.
    const toolbar = screen.getByTestId('work-list-toolbar');
    expect(toolbar).toHaveTextContent('총 21건');
    expect(toolbar).toHaveTextContent('배너 21');
    expect(toolbar).toHaveTextContent('팝업 12');
    expect(screen.getByRole('img', { name: '메인 배너 배너 이미지' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '메인 배너 배너 수정' }));
    expect(screen.getByRole('region', { name: '배너 정보 수정' })).toHaveTextContent('기존 파일 식별자');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    fireEvent.click(screen.getByRole('button', { name: '메인 배너 배너 삭제' }));
    await waitFor(() => expect(mocks.deleteBanner).toHaveBeenCalledWith(null, { id: 101, version: 4 }));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('메인 배너') }));

    fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/banner?tab=banner&page=2', { scroll: false });
    fireEvent.click(screen.getByRole('button', { name: /팝업 설정/ }));
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/banner?tab=popup&page=1', { scroll: false });
  });

  it.each(['2.5', 'Infinity', '-3'])('주소의 쪽 번호가 %s 처럼 1 이상의 정수가 아니면 1쪽을 조회한다', async (raw) => {
    mocks.query = new URLSearchParams({ tab: 'banner', page: raw }).toString();
    renderClient();
    expect(await screen.findByText('메인 배너')).toBeInTheDocument();
    expect(new Set(mocks.getBanners.mock.calls.map(([params]) => params.page))).toEqual(new Set([1]));
  });

  it('uploads and creates a banner through the validated form action', async () => {
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: /신규 배너 등록/ }));
    fireEvent.click(screen.getByRole('button', { name: '테스트 파일 선택' }));
    fireEvent.click(screen.getByRole('button', { name: '배너 등록' }));

    await waitFor(() => expect(mocks.saveBanner).toHaveBeenCalledWith(null, expect.objectContaining({
      mode: 'create',
      data: expect.objectContaining({ atchFileSn: 999, bnrImgNm: 'asset.png' }),
    })));
    expect(mocks.toast).toHaveBeenCalledWith('배너 저장 완료', 'success');
  });

  it.each([
    { label: '배너', tab: '', save: mocks.saveBanner },
    { label: '팝업', tab: 'tab=popup&page=1', save: mocks.savePopup },
  ])('$label 저장 재시도는 같은 업로드를 쓰고 파일을 다시 선택하면 새로 올린다', async ({ label, tab, save }) => {
    renderClient(tab);
    save.mockResolvedValueOnce({ success: false, message: '첫 저장 실패' })
      .mockResolvedValueOnce({ success: false, message: '두 번째 저장 실패' });
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`신규 ${label} 등록`) }));
    const choose = () => fireEvent.click(screen.getByRole('button', { name: '테스트 파일 선택' }));
    const submit = () => fireEvent.click(screen.getByRole('button', { name: `${label} 등록` }));
    choose();
    submit();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    submit();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[1]![1].data).toEqual(save.mock.calls[0]![1].data);
    mocks.upload.mockResolvedValueOnce(1001);
    choose();
    submit();
    await waitFor(() => expect(save).toHaveBeenCalledTimes(3));
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[2]![1].data).toMatchObject(label === '배너'
      ? { atchFileSn: 1001 } : { fileUrl: '/api/v1/files/1001' });
  });

  it('업로드 중에는 선택을 잠그고 업로드 자체가 실패하면 같은 파일로 다시 시도한다', async () => {
    renderClient();
    const pending = deferred<number>();
    mocks.upload.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: /신규 배너 등록/ }));
    const choose = screen.getByRole('button', { name: '테스트 파일 선택' });
    fireEvent.click(choose);
    const submit = screen.getByRole('button', { name: '배너 등록' });
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
    expect(choose).toBeDisabled();
    pending.reject(new Error('upload failed'));
    await waitFor(() => expect(choose).toBeEnabled());
    expect(mocks.saveBanner).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.saveBanner).toHaveBeenCalledTimes(1));
    expect(mocks.upload).toHaveBeenCalledTimes(2);
  });

  it('loads popup metadata and covers edit, delete and uploaded file save', async () => {
    renderClient('tab=popup&page=1');

    expect(await screen.findByText('긴급 공지')).toBeInTheDocument();
    expect(screen.getByText(/500px x 400px/)).toBeInTheDocument();
    expect(screen.getByText('대기 중', { ignore: 'option, script, style' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '긴급 공지 팝업 수정' }));
    expect(screen.getByRole('region', { name: '팝업 설정 수정' })).toHaveTextContent('/api/v1/files/88');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    fireEvent.click(screen.getByRole('button', { name: '긴급 공지 팝업 삭제' }));
    await waitFor(() => expect(mocks.deletePopup).toHaveBeenCalledWith(null, { id: 202, version: 5 }));

    fireEvent.click(screen.getByRole('button', { name: /신규 팝업 등록/ }));
    fireEvent.click(screen.getByRole('button', { name: '테스트 파일 선택' }));
    fireEvent.click(screen.getByRole('button', { name: '팝업 등록' }));
    await waitFor(() => expect(mocks.savePopup).toHaveBeenCalledWith(null, expect.objectContaining({
      mode: 'create',
      data: expect.objectContaining({ fileUrl: '/api/v1/files/999' }),
    })));
  });

  it('does not delete when confirmation is declined', async () => {
    mocks.confirm.mockResolvedValue(false);
    renderClient();
    expect(await screen.findByText('메인 배너')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '메인 배너 배너 삭제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalled());
    expect(mocks.deleteBanner).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: '배너',
      query: '',
      buttonName: '메인 배너 배너 삭제',
      pendingName: '메인 배너 배너 삭제 중…',
      editName: '메인 배너 배너 수정',
      createName: /신규 배너 등록/,
      deleteMock: mocks.deleteBanner,
      expected: { id: 101, version: 4 },
    },
    {
      label: '팝업',
      query: 'tab=popup&page=1',
      buttonName: '긴급 공지 팝업 삭제',
      pendingName: '긴급 공지 팝업 삭제 중…',
      editName: '긴급 공지 팝업 수정',
      createName: /신규 팝업 등록/,
      deleteMock: mocks.deletePopup,
      expected: { id: 202, version: 5 },
    },
  ])('$label 삭제는 같은 tick 중복 실행을 막고 pending·실패를 안내한다', async ({
    query,
    buttonName,
    pendingName,
    editName,
    createName,
    deleteMock,
    expected,
  }) => {
    const pending = deferred<{ success: boolean; message: string }>();
    deleteMock.mockReturnValueOnce(pending.promise);
    renderClient(query);
    const deleteButton = await screen.findByRole('button', { name: buttonName });

    act(() => {
      deleteButton.click();
      deleteButton.click();
    });

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledTimes(1));
    expect(deleteMock).toHaveBeenCalledWith(null, expected);
    const pendingButton = screen.getByRole('button', { name: pendingName });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute('aria-busy', 'true');
    const editButton = screen.getByRole('button', { name: editName });
    const createButton = screen.getByRole('button', { name: createName });
    expect(editButton).toBeDisabled();
    expect(createButton).toBeDisabled();
    fireEvent.click(editButton);
    fireEvent.click(createButton);
    expect(screen.queryByRole('region', { name: /수정|등록|설계/ })).not.toBeInTheDocument();

    await act(async () => pending.reject(new Error('delete failed')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('자산 삭제 처리 중 예외가 발생했습니다.', 'error'));
    expect(editButton).toBeEnabled();
    expect(createButton).toBeEnabled();
  });

  /*
   * [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
   * 이 화면은 BANNER_ADMIN_READ 만으로 들어올 수 있어, 종전에는 조회만 맡은 담당자에게도 배너·팝업의
   * 등록·수정·삭제가 모두 보였고 폼을 다 채운 뒤에야 403 을 만났다.
   */
  it.each([
    { label: '배너', query: '', row: '메인 배너', names: [/신규 배너 등록/, '메인 배너 배너 수정', '메인 배너 배너 삭제'] },
    { label: '팝업', query: 'tab=popup&page=1', row: '긴급 공지', names: [/신규 팝업 등록/, '긴급 공지 팝업 수정', '긴급 공지 팝업 삭제'] },
  ])('조회 권한만 있으면 $label 등록·수정·삭제 버튼을 보이지 않는다 — 목록은 그대로 읽힌다', async ({ query, row, names }) => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    renderClient(query);

    expect(await screen.findByText(row)).toBeInTheDocument();
    for (const name of names) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    // 탭 전환은 쓰기가 아니다 — 그대로 남는다.
    expect(screen.getByRole('button', { name: /팝업 설정/ })).toBeInTheDocument();
  });

  it('권한은 자산·동작마다 따로 본다 — 배너 권한은 팝업 탭의 버튼을 열지 않는다', async () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'BANNER_CREATE', 'BANNER_UPDATE', 'BANNER_DELETE', 'POPUP_UPDATE'];
    renderClient('tab=popup&page=1');

    expect(await screen.findByRole('button', { name: '긴급 공지 팝업 수정' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /신규 팝업 등록/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '긴급 공지 팝업 삭제' })).toBeNull();
  });

  it('선택 뒤 업로드 권한을 잃으면 재시도에 남은 첨부를 싣지 않는다', async () => {
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '메인 배너 배너 수정' }));
    auth.permissions = FULL_PERMISSIONS.filter(permission => permission !== 'FILE_UPLOAD_ALL');
    fireEvent.click(screen.getByRole('button', { name: '테스트 파일 선택' }));
    expect(screen.queryByRole('button', { name: '테스트 파일 선택' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /자산 수정/ }));
    await waitFor(() => expect(mocks.saveBanner).toHaveBeenCalledWith(null, expect.objectContaining({
      data: expect.objectContaining({ atchFileSn: 77 }),
    })));
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('업로드 권한이 없으면 파일 첨부 컨트롤만 두지 않는다 — 수정은 기존 파일을 그대로 실어 보낸다', async () => {
    auth.permissions = FULL_PERMISSIONS.filter((permission) => permission !== 'FILE_UPLOAD_ALL');
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '메인 배너 배너 수정' }));
    const modal = screen.getByRole('region', { name: '배너 정보 수정' });
    expect(modal).toHaveTextContent('기존 파일 식별자');
    expect(screen.queryByRole('button', { name: '테스트 파일 선택' })).toBeNull();
    expect(modal).not.toHaveTextContent('미디어 자산 업로드');

    fireEvent.click(screen.getByRole('button', { name: /자산 수정/ }));
    await waitFor(() => expect(mocks.saveBanner).toHaveBeenCalledWith(null, expect.objectContaining({
      mode: 'edit',
      data: expect.objectContaining({ atchFileSn: 77, bnrImgNm: 'main.png' }),
    })));
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  // 앱 전역 QueryClient 는 첫 조회의 5xx 를 오류 경계로 올린다. 비활성 탭의 조회는 툴바 요약의 건수만 채우므로 요약이 실패를 알린다.
  it('비활성 탭의 건수 조회가 5xx 로 실패해도 화면을 오류 경계로 바꾸지 않고 요약에 조회 실패를 보인다', async () => {
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      render() { return this.state.failed ? <p>오류 경계</p> : this.props.children; }
    }
    mocks.getPopups.mockRejectedValue(Object.assign(new Error('HTTP 503'), { response: { status: 503 } }));
    mocks.query = '';
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <Boundary><BannerAdminClient initialBanners={[]} initialPopups={[]} /></Boundary>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('팝업 조회 실패'), { timeout: 5000 });
    expect(screen.queryByText('오류 경계')).toBeNull();
    expect(screen.getByText('메인 배너')).toBeInTheDocument();
  });

  // SSR 초기값은 1쪽 목록이다 — 다른 쪽으로 바로 들어오면 첫 응답 전에 1쪽 행을 그 쪽의 행처럼 보이지 않는다.
  it.each([
    { query: 'tab=banner&page=1', shown: true },
    { query: 'tab=banner&page=2', shown: false },
  ])('첫 응답 전 SSR 목록은 1쪽에서만 쓴다 ($query)', ({ query, shown }) => {
    mocks.getBanners.mockReturnValue(new Promise(() => undefined));
    mocks.query = query;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BannerAdminClient initialBanners={[banner]} initialPopups={[]} />
      </QueryClientProvider>,
    );

    if (shown) expect(screen.getByText('메인 배너')).toBeInTheDocument();
    else expect(screen.queryByText('메인 배너')).toBeNull();
  });

  // 총계는 쪽과 무관하다 — SSR 총계는 어느 쪽으로 들어와도 첫 응답 전의 총계다(1쪽 목록의 길이가 아니다).
  it.each([
    { query: 'tab=banner&page=1', shellTotal: '총 45건' },
    { query: 'tab=banner&page=2', shellTotal: '총 45건' },
    { query: 'tab=popup&page=2', shellTotal: '총 12건' },
  ])('SSR 이 성공하면 첫 응답 전부터 서버 총계를 보인다 ($query)', ({ query, shellTotal }) => {
    mocks.getBanners.mockReturnValue(new Promise(() => undefined));
    mocks.getPopups.mockReturnValue(new Promise(() => undefined));
    mocks.query = query;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BannerAdminClient initialBanners={[banner]} initialPopups={[]} initialBannerTotal={45} initialPopupTotal={12} />
      </QueryClientProvider>,
    );

    const toolbar = screen.getByTestId('work-list-toolbar');
    expect(toolbar).toHaveTextContent(shellTotal);
    expect(toolbar).toHaveTextContent('배너 45');
    expect(toolbar).toHaveTextContent('팝업 12');
  });

  // 모르는 총계를 0 이나 1쪽 목록의 길이로 채우면 응답 전에 '총 0건'·'총 1건'을 보이고 aria-live 로 읽는다.
  // 요약은 두 건수를 함께 말하므로 한쪽이라도 모르면 두지 않는다 — 활성 탭 응답만 온 순간에는 그 탭의 총계만 보인다.
  it.each([
    { label: 'SSR 실패', props: { initialBanners: [], initialPopups: [], initialBannerTotal: null, initialPopupTotal: null } },
    { label: '총계 속성 없음', props: { initialBanners: [banner], initialPopups: [] } },
  ].flatMap((unknownCase) => [
    { ...unknownCase, query: 'tab=banner&page=1', activeFirst: 'banner' as const, shellTotal: '총 21건' },
    { ...unknownCase, query: 'tab=popup&page=1', activeFirst: 'popup' as const, shellTotal: '총 12건' },
  ]))('$label: 첫 응답 전에는 총계와 건수 요약을 두지 않고, 활성 탭 응답 뒤 그 총계만, 두 응답 뒤 요약까지 보인다 ($query)', async ({ props, query, activeFirst, shellTotal }) => {
    const banners = deferred<{ list: typeof banner[]; total: number; totalPage: number }>();
    const popups = deferred<{ list: typeof popup[]; total: number; totalPage: number }>();
    mocks.getBanners.mockReturnValue(banners.promise);
    mocks.getPopups.mockReturnValue(popups.promise);
    mocks.query = query;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BannerAdminClient {...props} />
      </QueryClientProvider>,
    );

    const toolbar = screen.getByTestId('work-list-toolbar');
    expect(toolbar.textContent?.trim()).toBe('');

    const resolveBanners = () => banners.resolve({ list: [banner], total: 21, totalPage: 2 });
    const resolvePopups = () => popups.resolve({ list: [popup], total: 12, totalPage: 1 });
    const resolveActive = activeFirst === 'banner' ? resolveBanners : resolvePopups;
    const resolveOther = activeFirst === 'banner' ? resolvePopups : resolveBanners;

    await act(async () => resolveActive());
    await waitFor(() => expect(toolbar).toHaveTextContent(shellTotal));
    expect(toolbar).not.toHaveTextContent(/배너|팝업/);

    await act(async () => resolveOther());
    await waitFor(() => expect(toolbar).toHaveTextContent('배너 21'));
    expect(toolbar).toHaveTextContent('팝업 12');
    expect(toolbar).toHaveTextContent(shellTotal);
  });

  // 비활성 탭의 응답이 먼저 와도 요약은 두 건수를 함께 말한다 — 활성 탭의 건수를 아직 모르면 총계도 요약도 두지 않는다.
  it.each([
    { query: 'tab=banner&page=1', inactive: 'popup' as const, shellTotal: '총 21건' },
    { query: 'tab=popup&page=1', inactive: 'banner' as const, shellTotal: '총 12건' },
  ])('비활성 탭 응답이 먼저 오면 활성 탭 응답 전까지 총계와 건수 요약을 두지 않는다 ($query)', async ({ query, inactive, shellTotal }) => {
    const banners = deferred<{ list: typeof banner[]; total: number; totalPage: number }>();
    const popups = deferred<{ list: typeof popup[]; total: number; totalPage: number }>();
    mocks.getBanners.mockReturnValue(banners.promise);
    mocks.getPopups.mockReturnValue(popups.promise);
    mocks.query = query;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <BannerAdminClient initialBanners={[]} initialPopups={[]} initialBannerTotal={null} initialPopupTotal={null} />
      </QueryClientProvider>,
    );

    const toolbar = screen.getByTestId('work-list-toolbar');
    await waitFor(() => {
      expect(mocks.getBanners).toHaveBeenCalled();
      expect(mocks.getPopups).toHaveBeenCalled();
    });
    const pending = client.isFetching();
    const resolveBanners = () => banners.resolve({ list: [banner], total: 21, totalPage: 2 });
    const resolvePopups = () => popups.resolve({ list: [popup], total: 12, totalPage: 1 });

    await act(async () => (inactive === 'popup' ? resolvePopups() : resolveBanners()));
    // 비활성 탭의 응답이 조회 캐시에 반영된 뒤다.
    await waitFor(() => expect(client.isFetching()).toBe(pending - 1));
    expect(toolbar.textContent?.trim()).toBe('');

    await act(async () => (inactive === 'popup' ? resolveBanners() : resolvePopups()));
    await waitFor(() => expect(toolbar).toHaveTextContent('배너 21'));
    expect(toolbar).toHaveTextContent('팝업 12');
    expect(toolbar).toHaveTextContent(shellTotal);
  });

  it('부분 권한(BANNER_ADMIN_READ 단독)은 팝업 API 를 호출하지 않고 팝업 탭 전환 시 권한 안내를 보인다', async () => {
    auth.permissions = ['BANNER_ADMIN_READ'];
    mocks.getBanners.mockResolvedValue({ list: [banner], total: 1, totalPage: 1 });
    mocks.query = 'tab=banner&page=1';
    const view = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BannerAdminClient initialBanners={[banner]} initialPopups={[]} initialBannerTotal={1} initialPopupTotal={null} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('메인 배너')).toBeInTheDocument();
    expect(mocks.getPopups).not.toHaveBeenCalled();
    const toolbar = screen.getByTestId('work-list-toolbar');
    expect(toolbar).toHaveTextContent('배너 1');
    expect(toolbar).not.toHaveTextContent('팝업');
    expect(toolbar).not.toHaveTextContent('조회 실패');

    mocks.query = 'tab=popup&page=1';
    view.rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BannerAdminClient initialBanners={[banner]} initialPopups={[]} initialBannerTotal={1} initialPopupTotal={null} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('팝업 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(mocks.getPopups).not.toHaveBeenCalled();
  });

  it('부분 권한(POPUP_ADMIN_READ 단독)은 배너 API 를 호출하지 않고 배너 탭 전환 시 권한 안내를 보인다', async () => {
    auth.permissions = ['POPUP_ADMIN_READ'];
    const typedPopup = { ...popup, ntceYn: popup.ntceYn as 'Y' | 'N', stopvewSetupYn: popup.stopvewSetupYn as 'Y' | 'N' };
    mocks.getPopups.mockResolvedValue({ list: [typedPopup], total: 1, totalPage: 1 });
    mocks.query = 'tab=popup&page=1';
    const view = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BannerAdminClient initialBanners={[]} initialPopups={[typedPopup]} initialBannerTotal={null} initialPopupTotal={1} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('긴급 공지')).toBeInTheDocument();
    expect(mocks.getBanners).not.toHaveBeenCalled();
    const toolbar = screen.getByTestId('work-list-toolbar');
    expect(toolbar).toHaveTextContent('팝업 1');
    expect(toolbar).not.toHaveTextContent('배너');
    expect(toolbar).not.toHaveTextContent('조회 실패');

    mocks.query = 'tab=banner&page=1';
    view.rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BannerAdminClient initialBanners={[]} initialPopups={[typedPopup]} initialBannerTotal={null} initialPopupTotal={1} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('배너 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(mocks.getBanners).not.toHaveBeenCalled();
  });

  it('tab 쿼리가 없고 POPUP_ADMIN_READ 만 있으면 팝업 탭을 기본으로 연다', async () => {
    auth.permissions = ['POPUP_ADMIN_READ'];
    const typedPopup = { ...popup, ntceYn: popup.ntceYn as 'Y' | 'N', stopvewSetupYn: popup.stopvewSetupYn as 'Y' | 'N' };
    mocks.getPopups.mockResolvedValue({ list: [typedPopup], total: 1, totalPage: 1 });
    mocks.query = '';
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BannerAdminClient initialBanners={[]} initialPopups={[typedPopup]} initialBannerTotal={null} initialPopupTotal={1} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('긴급 공지')).toBeInTheDocument();
    expect(mocks.getBanners).not.toHaveBeenCalled();
    expect(screen.queryByText('배너 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).not.toBeInTheDocument();
  });
});
