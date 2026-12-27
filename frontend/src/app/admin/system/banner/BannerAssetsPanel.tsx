'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { FilterSelect } from '@/app/components/patterns/filter-select';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { HubStatusBadge } from '@/components/ui/hub/HubStatusBadge';
import dynamic from 'next/dynamic';
const StandardModal = dynamic(() => import('@/app/components/ui/standard-modal').then(mod => mod.StandardModal), { ssr: false });
import { AttachmentImage } from '@/app/components/ui/attachment-image';
import { Banner } from '@/types/foundation/banner';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { bannerAdminService } from '@/services/foundation/system/BannerAdminService';
import {
  Plus,
  Image as ImageIcon,
  ExternalLink,
  Trash2,
  Loader2,
  Settings,
  SearchCode,
  Link as LinkIcon
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { saveBannerAction, deleteBannerAction } from '@/app/actions/promotionActions';
import { z } from 'zod';
import { useAppForm } from '@/hooks/useAppForm';
import {
  Form,
  FormControl,
  FormDescription,
  FormErrorSummary,
  FormField as ShadcnFormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { BannerDtoSchema } from '@/types/generated-zod';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import {
  AssetUploadField,
  useAssetUpload,
  numberInputProps,
  type PromotionActiveFilterChip,
  type PromotionAssetPanel,
  type PromotionAssetPanelProps,
} from './promotion-asset-form';

/*
  [2026-10-20] 배너 관리 패널 — 종전 BannerAdminClient(1,140줄)에서 배너의 조회·표·등록/수정 창·삭제를 그대로 옮겼다(동작 변경 없음).
  URL(탭·페이지)·페이지 크기·업무 목록 셸은 셸(BannerAdminClient)이 소유하고, 이 패널은 그 셸에 조립할 조각을 돌려준다.
  쓰기 처리기와 그 권한 판정은 같은 파일에 둔다 — 쓰기 권한 표시 census 가 파일 단위로 읽는다.
*/

export const bannerSchema = BannerDtoSchema.extend({
  bnrNm: BannerDtoSchema.shape.bnrNm.min(1),
  sortOrdr: z.coerce.number().min(0, '정렬 순서는 0 이상의 숫자여야 합니다.'),
  rfltYn: BannerDtoSchema.shape.rfltYn.unwrap(),
});

type BannerFormValues = z.infer<typeof bannerSchema>;

/** 배너 폼 기본값 — 첫 렌더의 defaultValues 와 모달을 열 때의 reset 이 같은 값을 쓴다. */
const BANNER_FORM_DEFAULTS: BannerFormValues = {
  bnrNm: '',
  linkUrl: '',
  sortOrdr: 0,
  rfltYn: 'Y',
  bnrExpln: ''
};

export function useBannerAssetsPanel({
  active,
  page,
  pageSize,
  onPageChange,
  changePageSize,
  initialItems: initialBanners,
  initialTotal: initialBannerTotal,
  coordination,
}: PromotionAssetPanelProps<Banner>): PromotionAssetPanel {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다. 이 화면은 조회 권한(BANNER_ADMIN_READ)만으로 들어올 수 있어,
  //   종전에는 배너·팝업의 등록·수정·삭제가 모두 보였고 폼을 다 채운 뒤에야 403 을 만났다.
  //   파일 첨부는 업로드 권한(FILE_UPLOAD_ALL)이 따로 있어, 없으면 첨부 컨트롤만 두지 않는다 — 기존 파일은 그대로 유지된다.
  //   표시 판정일 뿐이며 서버 인가는 그대로 집행된다(H3).
  const { user } = useAuth();
  const canReadBanners = canPermission(user, 'BANNER_ADMIN_READ');
  const canReadBannersRef = useRef(canReadBanners);
  useLayoutEffect(() => {
    canReadBannersRef.current = canReadBanners;
  }, [canReadBanners]);
  const canCreateBanner = canPermission(user, 'BANNER_CREATE');
  const canUpdateBanner = canPermission(user, 'BANNER_UPDATE');
  const canDeleteBanner = canPermission(user, 'BANNER_DELETE');

  const [isModalOpen, setIsOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [filterState, updateFilterState] = useSessionListState('system-banner-list', {
    keyword: '',
    rfltYn: '',
  });
  const keyword = filterState.keyword;
  const rfltYn = filterState.rfltYn === 'Y' || filterState.rfltYn === 'N' ? filterState.rfltYn : '';
  const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
  if (page === 1 && pendingResetFilterKey !== null) setPendingResetFilterKey(null);
  const filterKey = `${keyword}|${rfltYn}|${pageSize}`;
  // URL ?page=1 반영 전 낡은 쪽 번호로 새 필터를 조회하거나 보정이 page=1 을 덮지 않게 막는다.
  const awaitingPageReset = active && page !== 1 && pendingResetFilterKey === filterKey;
  const resetToFirstPage = (nextKey: string) => {
    if (page > 1) setPendingResetFilterKey(nextKey);
    onPageChange(1);
  };
  const [editingItem, setEditingItem] = useState<Banner | null>(null);
  const { canUploadFile, formFiles, setFormFiles, uploadSelection } = useAssetUpload();

  const { deletingAssetKey, setDeletingAssetKey, register, otherBusy } = coordination;
  const bannerValidationLock = useRef(false);
  const bannerSubmitLock = useRef(false);
  const deletePendingRef = useRef(false);
  /** 이 패널이나 다른 패널의 쓰기(검증·저장·삭제)가 진행 중인가 — 종전 한 컴포넌트의 공유 잠금과 같은 범위다. */
  const writeLocked = () => bannerValidationLock.current || bannerSubmitLock.current || deletePendingRef.current
    || otherBusy('banner');
  useEffect(() => {
    register('banner', () => bannerValidationLock.current || bannerSubmitLock.current || deletePendingRef.current);
  }, [register]);

  const bannerForm = useAppForm<typeof bannerSchema, BannerFormValues>(bannerSchema, {
    defaultValues: BANNER_FORM_DEFAULTS
  });
  const isAssetSubmitting = bannerForm.formState.isSubmitting;
  const isAssetWritePending = isAssetSubmitting || deletingAssetKey !== null;

  const resetBannerForm = bannerForm.reset;

  React.useEffect(() => {
    if (isModalOpen) {
      const item = editingItem;
      const fallback = BANNER_FORM_DEFAULTS;
      resetBannerForm({
        bnrNm: item?.bnrNm || fallback.bnrNm,
        linkUrl: item?.linkUrl || fallback.linkUrl,
        sortOrdr: item?.sortOrdr || fallback.sortOrdr,
        rfltYn: (item?.rfltYn as 'Y' | 'N') || fallback.rfltYn,
        bnrExpln: item?.bnrExpln || fallback.bnrExpln
      });
    }
    // useAppForm 은 최신 formState 를 노출하기 위해 wrapper 를 새로 만든다. form 객체 자체를
    // 의존성에 두면 입력 렌더마다 effect 가 재실행되어 방금 입력한 값을 빈 값으로 reset 한다.
  }, [isModalOpen, editingItem, resetBannerForm]);

  /** 비활성 탭은 지표(전체 건수)만 필요하므로 항상 1페이지를 조회한다. */
  const bannerPage = active ? page : 1;

  /*
   * 배너/팝업 컨트롤러는 모두 page(1부터)·size 만 읽는다(ADR-0036).
   * 종전의 pageUnit:999 는 바인딩 대상이 아니라 그대로 무시됐고, 실제로는 서버 기본값(size=10)만
   * 내려와 11번째 자산부터는 수정·게시중단이 UI 상 불가능했다. 정상 페이징 + 페이저 연결로 정정한다.
   */
  const bannerQuery = useQuery({
    queryKey: ['admin-banners', bannerPage, pageSize, keyword, rfltYn],
    enabled: canReadBanners && !awaitingPageReset,
    queryFn: () => bannerAdminService.getBannerList({
      page: bannerPage,
      size: pageSize,
      keyword,
      ...(rfltYn ? { rfltYn } : {}),
    }),
    /*
     * 활성 탭의 조회는 이 화면의 주 목록이라 최초 5xx 를 전역 규칙대로 오류 경계로 올린다. 비활성 탭의 조회는 툴바 요약의
     * 건수만 채우고 실패는 그 요약이 '조회 실패'로 알리므로 올리지 않는다. undefined 를 넘기면 전역 기본값을 덮어 조건부로만 지정한다.
     */
    ...(active ? {} : { throwOnError: false }),
  });
  const {
    data: bannerPageData,
    isPending: isBannersLoading,
    error: bannerError,
    refetch: refetchBanners,
    isPlaceholderData,
    isFetching,
  } = bannerQuery;

  const isClamping = useQueryPageClamp({
    query: bannerQuery,
    page: bannerPage,
    size: pageSize,
    keyForPage: (p) => ['admin-banners', p, pageSize, keyword, rfltYn],
    onPageChange: (next) => {
      if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
      onPageChange(next);
    },
    enabled: active && canReadBanners && !awaitingPageReset,
  });

  /*
   * 조회 실패 시에는 SSR 초기값으로 되돌아가 "데이터가 있는 척" 하지 않는다.
   */
  const banners: Banner[] = bannerPageData?.list ?? (bannerError || bannerPage !== 1 || keyword !== '' || rfltYn !== '' ? [] : initialBanners);
  /** 지표는 현재 페이지 길이가 아니라 서버가 내려준 전체 건수(total)를 쓴다. 첫 응답 전에는 서버 렌더의 총계이고, 그것도 없으면 모른다. */
  const bannerTotal = bannerPageData?.total ?? (bannerError || keyword !== '' || rfltYn !== '' ? undefined : initialBannerTotal ?? undefined);

  const handleResetAll = () => {
    updateFilterState({ keyword: '', rfltYn: '' });
    setResetToken((token) => token + 1);
    resetToFirstPage(`||${pageSize}`);
  };

  const hasActiveFilter = Boolean(keyword.trim() || rfltYn);
  const activeFilters: PromotionActiveFilterChip[] = [
    ...(keyword.trim() ? [{ id: 'search', label: `검색어: ${keyword.trim()}`, onClear: () => { updateFilterState({ keyword: '' }); setResetToken((t) => t + 1); resetToFirstPage(`|${rfltYn}|${pageSize}`); } }] : []),
    ...(rfltYn ? [{ id: 'rfltYn', label: `게시 상태: ${rfltYn === 'Y' ? '게시 중' : '대기 중'}`, onClear: () => { updateFilterState({ rfltYn: '' }); resetToFirstPage(`${keyword}||${pageSize}`); } }] : []),
  ];
  const recoveryActions: EmptyRecoveryAction[] = [
    ...(rfltYn ? [{ id: 'clear-rfltYn', label: '전체 상태로 보기', onClick: () => { updateFilterState({ rfltYn: '' }); resetToFirstPage(`${keyword}||${pageSize}`); } }] : []),
  ];
  const emptyMessage = keyword.trim()
    ? emptyResultMessage(keyword, '등록된 배너가 없습니다.')
    : hasActiveFilter
      ? '조건에 맞는 배너가 없습니다.'
      : '등록된 배너가 없습니다.';

  const handleCreate = () => {
    if (writeLocked() || isModalOpen) return;
    setEditingItem(null);
    setFormFiles([]);
    setIsOpen(true);
  };

  const handleEdit = (item: Banner) => {
    if (writeLocked() || isModalOpen) return;
    setEditingItem(item);
    setFormFiles([]);
    setIsOpen(true);
  };

  /** [P1-9] 확인 본문에 대상 식별자(명칭)를 노출해 오삭제를 막는다. */
  const handleDelete = async (id: string | number, name: string) => {
    if (writeLocked() || isModalOpen) return;
    deletePendingRef.current = true;
    const assetKey = `banner:${id}`;
    setDeletingAssetKey(assetKey);

    try {
      const ok = await confirm({
        title: '배너 삭제 확인',
        message: `‘${name}’ 배너를 시스템에서 영구적으로 삭제합니다. 게시 중인 경우 즉시 중단되며 되돌릴 수 없습니다.`,
        variant: 'destructive',
        confirmText: '삭제'
      });

      if (!ok) return;

      const res = await deleteBannerAction(null, Number(id));

      if (res.success) {
        toast(res.message, 'success');
        if (canReadBannersRef.current) void queryClient.invalidateQueries({ queryKey: ['admin-banners'] });
      } else {
        toast(res.message, 'error');
      }
    } catch {
      toast('자산 삭제 처리 중 예외가 발생했습니다.', 'error');
    } finally {
      deletePendingRef.current = false;
      setDeletingAssetKey(null);
    }
  };

  const onBannerSubmit = async (values: z.infer<typeof bannerSchema>) => {
    if (bannerSubmitLock.current || deletePendingRef.current || otherBusy('banner')) return;
    bannerSubmitLock.current = true;
    try {
      const data: Partial<Banner> = {
        ...values,
        rfltYn: values.rfltYn as "Y" | "N"
      };
      if (canUploadFile && formFiles.length > 0) {
        data.atchFileSn = await uploadSelection();
        data.bnrImgNm = formFiles[0]?.name;
      } else if (editingItem) {
        data.atchFileSn = editingItem.atchFileSn;
        data.bnrImgNm = editingItem.bnrImgNm;
      }
      // [2026-10-18] 창을 열 때 읽은 버전을 함께 보낸다 — 다른 사람이 먼저 고쳤으면 서버가 409 로 거부해 덮어쓰지 않는다.
      if (editingItem) data.version = editingItem.version;

      const res = await saveBannerAction(null, {
        mode: editingItem ? 'edit' : 'create',
        data: data as Banner,
        id: editingItem?.bnrSn
      });

      if (res.success) {
        toast(res.message, 'success');
        setIsOpen(false);
        if (canReadBannersRef.current) void queryClient.invalidateQueries({ queryKey: ['admin-banners'] });
      } else {
        // 다른 사람이 먼저 고쳤다(409) — 서버 사유를 보이고 목록을 다시 읽는다. 입력한 내용은 창에 남긴다.
        if (res.conflict && canReadBannersRef.current) void queryClient.invalidateQueries({ queryKey: ['admin-banners'] });
        if (!bannerForm.applyServerErrors(res)) toast(res.message, 'error');
      }
    } catch (error) {
      if (!bannerForm.applyServerErrors(error)) {
        toast('데이터 처리 중 오류가 발생했습니다.', 'error');
      }
    } finally {
      bannerSubmitLock.current = false;
      bannerValidationLock.current = false;
    }
  };

  const closeAssetModal = () => {
    if (writeLocked()) return;
    setIsOpen(false);
  };

  const submitBannerForm = (event?: React.BaseSyntheticEvent) => {
    if (writeLocked()) {
      event?.preventDefault();
      return;
    }
    bannerValidationLock.current = true;
    const submit = bannerForm.handleSubmit(onBannerSubmit, () => {
      bannerValidationLock.current = false;
    });
    void submit(event).catch(() => {
      bannerValidationLock.current = false;
      bannerSubmitLock.current = false;
    });
  };

  const bannerColumns: Column<Banner>[] = [
    {
      header: '비주얼 자산 스냅샷',
      accessor: (item: Banner) => (
        <div className="relative h-14 w-28 overflow-hidden rounded-md border border-border bg-surface-inverse">
          <ImageIcon size={16} className="absolute inset-0 m-auto text-surface-inverse-foreground/40" aria-hidden="true" />
          {item.atchFileSn && (
            // blob 렌더 — `<img src="/api/v1/files/…">` 는 Authorization 헤더를 실을 수 없어 401 이다.
            <div className="absolute inset-0 z-10">
              <AttachmentImage
                atchFileSn={item.atchFileSn}
                alt={`${item.bnrNm} 배너 이미지`}
                className="h-full w-full object-cover"
              />
            </div>
          )}
        </div>
      ),
      className: 'py-2 px-2'
    },
    {
      header: '배너 자산 명칭',
      accessor: (item: Banner) => (
        <div className="flex flex-col gap-0.5 py-1">
          <span className="text-[length:var(--font-size-body)] font-medium leading-tight text-foreground">{item.bnrNm}</span>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-muted-foreground">SN: {item.bnrSn}</span>
            {item.linkUrl && (
              <span className="flex items-center gap-1.5 text-xs text-primary">
                <ExternalLink size={10} /> {item.linkUrl}
              </span>
            )}
          </div>
        </div>
      )
    },
    {
      header: '우선순위',
      accessor: (item: Banner) => (
        <span className="inline-flex min-w-8 items-center justify-center rounded border border-border bg-muted px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
          {item.sortOrdr}
        </span>
      ),
      className: 'w-24 text-center'
    },
    {
      header: '게시 상태',
      accessor: (item: Banner) => {
        // 팝업은 자기 열(게시 여부)을 쓴다 — 이 열은 배너의 반영 여부만 본다.
        const isLive = item.rfltYn === 'Y';
        return <HubStatusBadge status={isLive ? '게시 중' : '대기 중'} variant={isLive ? 'success' : 'secondary'} />;
      },
      className: 'w-32'
    },
    // 수정·삭제 권한이 하나도 없으면 관리 열을 두지 않는다.
    ...(canUpdateBanner || canDeleteBanner ? [{
      header: '관리',
      className: 'text-right',
      accessor: (item: Banner) => (
        <div className="flex justify-end gap-2 pr-4">
          {canUpdateBanner && (
            <Button variant="ghost" size="icon" aria-label={`${item.bnrNm} 배너 수정`} disabled={isAssetWritePending || isModalOpen} className="size-8 rounded-md border border-border bg-muted hover:bg-accent" onClick={() => handleEdit(item)}>
              <Settings size={16} aria-hidden="true" />
            </Button>
          )}
          {canDeleteBanner && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`${item.bnrNm} 배너 ${deletingAssetKey === `banner:${item.bnrSn}` ? '삭제 중…' : '삭제'}`}
              aria-busy={deletingAssetKey === `banner:${item.bnrSn}` || undefined}
              disabled={isAssetWritePending || isModalOpen}
              className="size-8 rounded-md border border-destructive/30 text-destructive-emphasis hover:bg-destructive/10"
              onClick={() => handleDelete(item.bnrSn, item.bnrNm)}
            >
              {deletingAssetKey === `banner:${item.bnrSn}`
                ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                : <Trash2 size={16} aria-hidden="true" />}
            </Button>
          )}
        </div>
      )
    }] : []),
  ];

  const createButton = canCreateBanner ? (
    <Button size="sm" onClick={handleCreate} disabled={isAssetWritePending || isModalOpen}>
      <Plus size={16} aria-hidden="true" /> 신규 배너 등록
    </Button>
  ) : null;

  const table = canReadBanners ? (
    <>
      <StandardDataTable<Banner>
        accessibleLabel="배너 목록"
        columns={bannerColumns}
        data={banners}
        loading={isBannersLoading}
        refreshing={(isPlaceholderData && isFetching) || awaitingPageReset}
        error={bannerError}
        onRetry={() => { if (canReadBanners) void refetchBanners(); }}
        keyField="bnrSn"
        emptyMessage={emptyMessage}
        pagination={{
          currentPage: page,
          totalPages: bannerPageData?.totalPage || 1,
          // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
          pageSize,
          onPageSizeChange: (size) => { changePageSize(size); resetToFirstPage(`${keyword}|${rfltYn}|${size}`); },
          onPageChange: (next) => {
            if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
            onPageChange(next);
          }
        }}
      />
      {!isBannersLoading && !bannerError && !isClamping && banners.length === 0 && hasActiveFilter && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleResetAll}
          focusTargetRef={searchInputRef}
          className="mt-3"
        />
      )}
    </>
  ) : (
    <p role="status" className="rounded-md border border-border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
      배너 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
    </p>
  );

  const modal = (
    <StandardModal
      isOpen={isModalOpen}
      onClose={closeAssetModal}
      closeDisabled={isAssetWritePending}
      title={editingItem ? '배너 정보 수정' : '신규 비주얼 자산 등록'}
      maxWidth="3xl"
      footer={
        <div className="flex w-full gap-2">
          <Button variant="outline" onClick={closeAssetModal} disabled={isAssetWritePending} className="flex-1">취소</Button>
          <Button
            onClick={() => submitBannerForm()}
            disabled={isAssetWritePending}
            aria-busy={isAssetSubmitting || undefined}
            className="flex-[2]"
          >
            {isAssetSubmitting ? (editingItem ? '수정 중…' : '등록 중…') : editingItem ? '자산 수정' : '배너 등록'}
          </Button>
        </div>
      }
    >
      <div className="pt-2">
        <Form {...bannerForm}>
          <form noValidate onSubmit={submitBannerForm} className="space-y-[var(--form-gap)]">
            <FormErrorSummary
              labels={{
                bnrNm: '배너 명칭',
                linkUrl: '랜딩 페이지',
                sortOrdr: '노출 순서',
                rfltYn: '자산 로드 상태',
                bnrExpln: '자산 설명',
              }}
              onNavigate={bannerForm.focusError}
            />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <ShadcnFormField
                  control={bannerForm.control}
                  name="bnrNm"
                  required
                  render={({ field }) => (
                    <FormItem className="space-y-1.5">
                      <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">배너 명칭</FormLabel>
                      <FormControl>
                        <Input {...field} maxLength={100} className="h-[var(--control-h)]" placeholder="배너 이름 입력" />
                      </FormControl>
                      <p className="text-xs text-muted-foreground">관리용 명칭입니다</p>
                      <FormMessage className="text-xs text-destructive-emphasis" />
                    </FormItem>
                  )}
                />
                <ShadcnFormField
                  control={bannerForm.control}
                  name="linkUrl"
                  render={({ field }) => (
                    <FormItem className="space-y-1.5">
                      <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">랜딩 페이지</FormLabel>
                      <div className="relative">
                        <LinkIcon size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <FormControl>
                          <Input {...field} maxLength={512} className="h-[var(--control-h)] pl-9 font-mono text-xs" placeholder="/..." />
                        </FormControl>
                      </div>
                      <FormDescription className="text-xs text-muted-foreground leading-relaxed">
                        사이트 안 주소(/ 로 시작) 또는 http://, https:// 주소를 넣습니다. 사이트 안 주소는 같은 창, 외부 주소는 새 창으로 열립니다.
                      </FormDescription>
                      <FormMessage className="text-xs text-destructive-emphasis" />
                    </FormItem>
                  )}
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <ShadcnFormField
                    control={bannerForm.control}
                    name="sortOrdr"
                    required
                    render={({ field }) => (
                      <FormItem className="space-y-1.5">
                        <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">노출 순서</FormLabel>
                        <FormControl>
                          <Input {...field} {...numberInputProps(field, 0)} />
                        </FormControl>
                        <FormMessage className="text-xs text-destructive-emphasis" />
                      </FormItem>
                    )}
                  />
                  <ShadcnFormField
                    control={bannerForm.control}
                    name="rfltYn"
                    required
                    render={({ field }) => (
                      <FormItem className="space-y-1.5">
                        <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">자산 로드 상태</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger className="h-[var(--control-h)] rounded-md border border-input bg-background text-[length:var(--font-size-body)]">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="Y" className="text-[length:var(--font-size-body)]">게시 중</SelectItem>
                            <SelectItem value="N" className="text-[length:var(--font-size-body)]">대기</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage className="text-xs text-destructive-emphasis" />
                      </FormItem>
                    )}
                  />
                </div>
                <ShadcnFormField
                  control={bannerForm.control}
                  name="bnrExpln"
                  render={({ field }) => (
                    <FormItem className="space-y-1.5">
                      <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">설명</FormLabel>
                      <FormControl>
                        <textarea {...field} maxLength={4000} className="w-full min-h-[120px] p-3 rounded-md border border-input bg-background text-[length:var(--font-size-body)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden resize-y" placeholder="배너 자산 용도 및 노출 조건 설명" />
                      </FormControl>
                      <FormMessage className="text-xs text-destructive-emphasis" />
                    </FormItem>
                  )}
                />
              </div>
              <div className="space-y-4">
                {canUploadFile && <AssetUploadField disabled={isAssetWritePending} onFilesChange={(f) => setFormFiles(f)} />}
                {editingItem?.atchFileSn && (
                  <div className="space-y-2 rounded-md border border-surface-inverse-border bg-surface-inverse p-3 text-surface-inverse-foreground">
                    <span className="text-xs text-surface-inverse-foreground/70">기존 파일 식별자</span>
                    <div className="flex items-center gap-2">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-inverse-foreground/10">
                        <SearchCode size={16} className="text-primary" aria-hidden="true" />
                      </div>
                      <span className="truncate font-mono text-xs text-surface-inverse-foreground">{editingItem.bnrImgNm}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </form>
        </Form>
      </div>
    </StandardModal>
  );

  const filter = canReadBanners ? (
    <KeywordFilter
      label="배너 명칭"
      placeholder="배너 명칭을 입력하세요"
      value={keyword}
      resetToken={resetToken}
      inputRef={searchInputRef}
      clearable
      resetOnEscape
      showDraftNotice
      onSearch={(next) => { updateFilterState({ keyword: next }); resetToFirstPage(`${next}|${rfltYn}|${pageSize}`); }}
      onReset={hasActiveFilter ? handleResetAll : undefined}
    >
      <FilterSelect
        label="게시 상태"
        id="banner-rflt-filter"
        value={rfltYn}
        onChange={(event) => {
          const next = event.target.value;
          updateFilterState({ rfltYn: next });
          resetToFirstPage(`${keyword}|${next}|${pageSize}`);
        }}
        className="w-full sm:w-40"
      >
        <option value="">전체 상태</option>
        <option value="Y">게시 중</option>
        <option value="N">대기 중</option>
      </FilterSelect>
    </KeywordFilter>
  ) : undefined;

  return {
    canRead: canReadBanners,
    total: canReadBanners ? bannerTotal : undefined,
    error: canReadBanners ? bannerError : null,
    createButton,
    filter,
    activeFilters: canReadBanners ? activeFilters : undefined,
    hasActiveFilter: canReadBanners && hasActiveFilter,
    table,
    modal,
  };
}
