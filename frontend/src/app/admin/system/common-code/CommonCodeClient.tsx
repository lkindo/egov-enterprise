import { fetchAllPages } from '@/lib/api/fetch-all-pages';
import { CodeHierarchyTree } from './CodeHierarchyExplorer';
import { useCommonCodeNavigation } from './use-common-code-navigation';
import { Search, SearchSlash, Settings, Trash2, Save, Loader2, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useRouter } from 'next/navigation';
import React, { useState, useRef } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Column } from '@/app/components/ui/standard-data-table';
import { CodePicker } from '@/app/components/ui/code-picker';
import { codeAdminService } from '@/services/foundation/system/CodeAdminService';
import { commonCodeKeys } from '@/queries/common-code-keys';
import { deleteCodeDetail, saveCmmnCodeHierarchyAction } from '@/app/actions/codeActions';
import { CmmnClCode, CmmnCode, CmmnDetailCode } from '@/types/foundation/system';
import { GroupCode } from '@/types/foundation/code';
import { MasterDetailPage } from '@/app/components/patterns/master-detail-page';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { COMMON_DETAIL_COLUMNS, CommonCodeDetailActions, CommonCodeDetailPanel } from './CodeTreeNode';
import { CommonCodeChangeHistoryDialog, type CodeChangeHistoryTarget } from './CommonCodeChangeHistoryDialog';
import { CODE_USAGE_DETAILS_LABEL, CodeUsageList, codeUsagesOf } from './code-usage';
import {
  CommonCodeStructureModal,
  type CommonCodeStructureModalHandle,
} from './CommonCodeStructureModal';
import { CommonCodeDetailModal } from './CommonCodeDetailModal';

interface CommonCodeClientProps {
  clCodes: CmmnClCode[];
  groups: CmmnCode[];
  details: CmmnDetailCode[];
  selectedGroupId?: string | null;
  notice?: React.ReactNode;
  loadFailed?: boolean;
  embedded?: boolean;
}

export default function CommonCodeClient({
  clCodes,
  groups,
  details,
  selectedGroupId,
  notice,
  loadFailed = false,
  embedded = false,
}: CommonCodeClientProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 조회 권한(CODE_READ)만으로 들어와 폼을 채운 뒤에야 403 을 만나지 않게 한다.
  const { user } = useAuth();
  const canCreateCode = canPermission(user, 'CODE_CREATE');
  const canUpdateCode = canPermission(user, 'CODE_UPDATE');
  const canDeleteCode = canPermission(user, 'CODE_DELETE');

  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [isModalOpen, setIsOpen] = useState(false);
  const hierarchySaveFlight = useSingleFlight();
  const detailDeletePendingRef = useRef(false);
  const [isDetailFormPending, setIsDetailFormPending] = useState(false);
  const [deletingDetailKey, setDeletingDetailKey] = useState<string | null>(null);
  const [editingDetail, setEditingDetail] = useState<CmmnDetailCode | null>(null);
  const [modalTargetGroup, setModalTargetGroup] = useState<Pick<GroupCode, 'cdId' | 'cdIdNm'> | null>(null);
  const structureModalRef = useRef<CommonCodeStructureModalHandle>(null);
  const masterSearchInputRef = useRef<HTMLInputElement>(null);
  const [isStructureFormPending, setIsStructureFormPending] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<CodeChangeHistoryTarget | null>(null);

  const isDetailWritePending = isDetailFormPending || deletingDetailKey !== null;

  // 분류·그룹 선택·검색·탐색기 — 쓰기가 없는 선택 상태는 use-common-code-navigation 이 맡는다(2026-11-27 분해).
  const {
    explorer,
    searchQuery,
    selectedGroup,
    selectedNode,
    visibleNodes,
    selectNode,
    groupCountOf,
    handlePickCode,
    handleSearchChange,
  } = useCommonCodeNavigation({ clCodes, groups, selectedGroupId, toast, isSavingHierarchy: hierarchySaveFlight.pending });
  const { flattenedNodes, hasExplorerChanges, setHasExplorerChanges, hierarchyRevisionRef } = explorer;

  const selectedCdId = selectedGroup?.cdId ?? null;
  const {
    data: detailRows,
    isFetching: detailsLoading,
    error: detailsError,
    refetch: refetchDetails,
  } = useQuery({
    queryKey: commonCodeKeys.detailCodes(selectedCdId),
    enabled: !!selectedCdId,
    queryFn: async () => {
      const rows = await fetchAllPages((page, size) =>
        codeAdminService.getDetailCodeList({
          searchKeyword: selectedCdId as string,
          searchCondition: '1',
          page,
          size,
        }));
      return rows.filter(item => item && item.cdId === selectedCdId);
    },
    placeholderData: selectedCdId && selectedCdId === selectedGroupId
      ? details.filter((item): item is CmmnDetailCode => Boolean(item) && item.cdId === selectedCdId)
      : undefined,
  });

  const detailList: CmmnDetailCode[] = detailRows ?? [];

  const openCreateCluster = () => {
    structureModalRef.current?.openCreateCluster();
  };

  const openEditCluster = () => {
    if (selectedNode?.type !== 'cluster') return;
    const source = clCodes.find((cl) => cl.clsfCd === selectedNode.id);
    structureModalRef.current?.openEditCluster({
      clsfCd: selectedNode.id,
      clsfCdNm: source?.clsfCdNm ?? selectedNode.name,
      clsfCdExpln: source?.clsfCdExpln ?? '',
      useYn: (source?.useYn as 'Y' | 'N') ?? 'Y',
    }, source?.version);
  };

  /** 새 그룹은 반드시 분류에 속한다 — 서버가 clsfCd 를 필수로 요구한다. */
  const openCreateGroup = () => {
    const defaultCluster = selectedNode?.type === 'cluster'
      ? selectedNode.id
      : selectedNode?.type === 'group'
        ? selectedNode.parentId ?? ''
        : clCodes[0]?.clsfCd ?? '';
    structureModalRef.current?.openCreateGroup(defaultCluster);
  };

  const openEditGroup = () => {
    if (selectedNode?.type !== 'group') return;
    const source = groups.find((g) => g.cdId === selectedNode.id);
    structureModalRef.current?.openEditGroup({
      cdId: selectedNode.id,
      cdIdNm: source?.cdIdNm ?? selectedNode.name,
      cdIdExpln: source?.cdIdExpln ?? '',
      clsfCd: selectedNode.parentId ?? source?.clsfCd ?? '',
      useYn: (source?.useYn as 'Y' | 'N') ?? 'Y',
    }, source?.version);
  };

  const handleSaveExplorerChanges = async () => {
    if (!hasExplorerChanges || !selectedNode || hierarchySaveFlight.pending || isModalOpen || isPickerOpen) return;
    const savingRevision = hierarchyRevisionRef.current;
    await hierarchySaveFlight.run(async () => {
      try {
        const res = await saveCmmnCodeHierarchyAction(flattenedNodes);
        if (res.success) {
          toast(res.message, 'success');
          if (hierarchyRevisionRef.current === savingRevision) {
            setHasExplorerChanges(false);
            router.refresh();
          } else {
            toast('저장 중 추가된 소속 분류 변경이 남아 있습니다. 다시 저장해 주세요.', 'info');
          }
        } else {
          toast(res.message, 'error');
          if (res.conflict) router.refresh();
        }
      } catch {
        toast('그룹 소속 저장 중 오류 발생', 'error');
      }
    });
  };

  const handleEditDetail = (detail: CmmnDetailCode) => {
    if (!selectedGroup || isModalOpen || isDetailFormPending || detailDeletePendingRef.current) return;
    setModalTargetGroup({ cdId: selectedGroup.cdId, cdIdNm: selectedGroup.cdIdNm });
    setEditingDetail(detail);
    setIsOpen(true);
  };

  /** [P1-9] 확인 본문에 대상 식별자(코드·명칭)를 노출해 오삭제를 막는다. */
  const handleDeleteDetail = async (detail: CmmnDetailCode) => {
    if (!selectedGroup || isModalOpen || isDetailFormPending || detailDeletePendingRef.current) return;
    const { version } = detail;
    if (version == null) {
      toast('상세 코드 정보를 다시 불러옵니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.', 'error');
      await queryClient.invalidateQueries({ queryKey: commonCodeKeys.detailCodes(selectedGroup.cdId) });
      return;
    }
    detailDeletePendingRef.current = true;
    const targetGroup = selectedGroup;
    const targetGroupId = targetGroup.cdId;
    setDeletingDetailKey(`${targetGroupId}:${detail.dtlCd}`);

    try {
      const usages = codeUsagesOf(targetGroup);
      const ok = await confirm({
        title: '상세 코드 삭제',
        message: `‘${detail.dtlCdNm}’(코드 ${detail.dtlCd}) 를 ${targetGroup.cdIdNm} 그룹에서 삭제합니다. 행은 남고 사용 안 함으로 바뀌며, 수정에서 다시 사용으로 되돌릴 수 있습니다.`
          + (usages.length > 0 ? ' 이 제품이 읽는 그룹이라 아래 사용처에 영향이 있습니다.' : ''),
        variant: 'destructive',
        confirmText: '삭제',
        ...(usages.length > 0 ? { details: <CodeUsageList usages={usages} />, detailsLabel: CODE_USAGE_DETAILS_LABEL } : {}),
      });

      if (!ok) return;

      const res = await deleteCodeDetail(null, { cdId: targetGroupId, dtlCd: detail.dtlCd, version });
      if (res.success) {
        toast(res.message, 'success');
        await queryClient.invalidateQueries({ queryKey: commonCodeKeys.detailCodes(targetGroupId) });
      } else {
        toast(res.message, 'error');
        if (res.conflict) {
          await queryClient.invalidateQueries({ queryKey: commonCodeKeys.detailCodes(targetGroupId) });
        }
      }
    } catch {
      toast('네트워크 오류가 발생했습니다.', 'error');
    } finally {
      detailDeletePendingRef.current = false;
      setDeletingDetailKey(null);
    }
  };

  const handleCreateDetail = () => {
    if (isModalOpen || isDetailFormPending || detailDeletePendingRef.current) return;
    if (!selectedGroup) {
      toast('상세 코드를 등록할 코드 그룹을 먼저 선택해 주세요.', 'info');
      return;
    }
    setModalTargetGroup({ cdId: selectedGroup.cdId, cdIdNm: selectedGroup.cdIdNm });
    setEditingDetail(null);
    setIsOpen(true);
  };

  const closeDetailModal = () => {
    setIsOpen(false);
    setEditingDetail(null);
    setModalTargetGroup(null);
  };

  const columns: Column<CmmnDetailCode>[] = [
    ...COMMON_DETAIL_COLUMNS,
    ...(canUpdateCode || canDeleteCode ? [{
      header: '관리',
      className: 'text-right w-24',
      accessor: (item: CmmnDetailCode) => {
        const isDeleting = deletingDetailKey === `${selectedGroup?.cdId}:${item.dtlCd}`;
        return (
          <div className="flex justify-end gap-1.5">
            {canUpdateCode && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${item.dtlCdNm} 코드 수정`}
                disabled={isDetailWritePending || isModalOpen}
                className="hover:bg-muted rounded-lg transition-colors"
                onClick={(e) => { e.preventDefault(); handleEditDetail(item); }}
              >
                <Settings size={14} className="text-muted-foreground" aria-hidden="true" />
              </Button>
            )}
            {canDeleteCode && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${item.dtlCdNm} 코드 ${isDeleting ? '삭제 중…' : '삭제'}`}
                aria-busy={isDeleting || undefined}
                disabled={isDetailWritePending || isModalOpen}
                className="text-destructive-emphasis hover:bg-destructive/10 rounded-lg transition-colors"
                onClick={(e) => { e.preventDefault(); handleDeleteDetail(item); }}
              >
                {isDeleting
                  ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  : <Trash2 size={14} aria-hidden="true" />}
              </Button>
            )}
          </div>
        );
      },
    }] : []),
  ];

  const saveDisabled = !hasExplorerChanges || !selectedNode || hierarchySaveFlight.pending || isModalOpen || isPickerOpen;

  return (
    <div>
      <MasterDetailPage
        title="공통 코드 관리"
        headingLevel={embedded ? 2 : 1}
        description="코드 분류와 그룹을 선택해 상세 코드를 조회하고 관리합니다."
        breadcrumbItems={[{ label: '시스템 관리' }, { label: '코드 관리' }, { label: '공통 코드' }]}
        notice={notice}
        showBreadcrumb={!embedded}
        actions={canUpdateCode ? (
          <Button
            type="button"
            onClick={handleSaveExplorerChanges}
            disabled={saveDisabled}
            aria-busy={hierarchySaveFlight.pending || undefined}
            className="gap-2"
          >
            <Save size={16} aria-hidden="true" />
            {hierarchySaveFlight.pending ? '그룹 소속 저장 중…' : '그룹 소속 저장'}
          </Button>
        ) : undefined}
        masterTitle="코드 분류 및 그룹"
        masterDescription={<span className="tabular-nums">분류 {clCodes.length}개 · 그룹 {groups.length}개</span>}
        masterTools={(
          <div className="flex flex-wrap items-center gap-2">
            {canCreateCode && (
              <Button type="button" variant="outline" size="sm" onClick={openCreateCluster}>
                분류 등록
              </Button>
            )}
            {canCreateCode && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openCreateGroup}
                disabled={clCodes.length === 0}
                title={clCodes.length === 0 ? '코드 그룹은 분류에 속해야 합니다. 분류를 먼저 등록하세요.' : undefined}
              >
                그룹 등록
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" onClick={() => setIsPickerOpen(true)}>
              코드 검색
            </Button>
          </div>
        )}
        master={(
          <div className="space-y-3">
            <div className="relative">
              <Search size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={masterSearchInputRef}
                placeholder="분류·그룹명 또는 코드로 검색"
                aria-label="분류·그룹명 또는 코드로 검색"
                value={searchQuery}
                onChange={(event) => handleSearchChange(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Escape'
                    && !event.defaultPrevented
                    && !event.nativeEvent.isComposing
                    && event.nativeEvent.keyCode !== 229
                    && searchQuery
                  ) {
                    event.preventDefault();
                    handleSearchChange('');
                  }
                }}
                className={cn('pl-10', searchQuery && 'pr-9')}
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="검색어 지우기"
                  onClick={() => {
                    handleSearchChange('');
                    masterSearchInputRef.current?.focus();
                  }}
                  className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
            {searchQuery && canUpdateCode && (
              <p className="text-xs text-muted-foreground">검색 중에는 코드 그룹의 소속 분류를 변경할 수 없습니다.</p>
            )}

            {visibleNodes.length === 0 ? (
              <div role="status" className="flex min-h-40 flex-col items-center justify-center gap-3 text-center text-muted-foreground">
                <SearchSlash size={28} aria-hidden="true" />
                <p className="text-sm font-semibold">
                  {loadFailed
                    ? '코드 분류·그룹을 불러오지 못했습니다.'
                    : searchQuery
                      ? '검색 결과가 없습니다'
                      : '등록된 코드 분류·그룹이 없습니다.'}
                </p>
                {!loadFailed && searchQuery && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      handleSearchChange('');
                      requestAnimationFrame(() => masterSearchInputRef.current?.focus());
                    }}
                  >
                    검색어 지우기
                  </Button>
                )}
              </div>
            ) : (
              <CodeHierarchyTree
                explorer={explorer}
                visibleNodes={visibleNodes}
                selectedNode={selectedNode}
                dragDisabled={Boolean(searchQuery) || hierarchySaveFlight.pending}
                reorderable={canUpdateCode}
                onSelectNode={selectNode}
              />
            )}
          </div>
        )}
        selectedItemLabel={selectedNode?.name}
        detailTitle="코드 상세"
        detailDescription={selectedNode?.type === 'group'
          ? (selectedNode.data.cdIdExpln || `그룹 코드 ${selectedNode.id}`)
          : selectedNode?.type === 'cluster'
            ? `분류 코드 ${selectedNode.id}`
            : undefined}
        detailActions={
          selectedGroup || selectedNode?.type === 'cluster' ? (
            <CommonCodeDetailActions
              selectedGroup={selectedGroup}
              selectedNode={selectedNode}
              canCreateCode={canCreateCode}
              canUpdateCode={canUpdateCode}
              isDetailWritePending={isDetailWritePending}
              isModalOpen={isModalOpen}
              isStructureFormPending={isStructureFormPending}
              onCreateDetail={handleCreateDetail}
              onEditGroup={openEditGroup}
              onEditCluster={openEditCluster}
              onOpenHistory={setHistoryTarget}
            />
          ) : undefined
        }
        detail={
          selectedNode?.type === 'group' || selectedNode?.type === 'cluster' ? (
            <CommonCodeDetailPanel
              selectedNode={selectedNode}
              embedded={embedded}
              detailsLoading={detailsLoading}
              detailList={detailList}
              detailsError={detailsError as Error | null}
              columns={columns}
              groupCount={selectedNode.type === 'cluster' ? groupCountOf(selectedNode.id) : 0}
              onRetryDetails={() => { void refetchDetails(); }}
            />
          ) : undefined
        }
        emptyDetailTitle="선택된 코드 없음"
        emptyDetailDescription="목록에서 코드 분류 또는 그룹을 선택하세요."
        onSaveShortcut={canUpdateCode ? handleSaveExplorerChanges : undefined}
        saveShortcutDisabled={saveDisabled}
      />

      <CommonCodeStructureModal
        ref={structureModalRef}
        clCodes={clCodes}
        groups={groups}
        flattenedNodes={flattenedNodes}
        groupCountOf={groupCountOf}
        onRefresh={() => router.refresh()}
        onPendingChange={setIsStructureFormPending}
      />

      {historyTarget && (
        <CommonCodeChangeHistoryDialog target={historyTarget} onClose={() => setHistoryTarget(null)} />
      )}

      {/* CodePicker — 그룹→코드 2단 검색 팝업 (1호 소비처) */}
      <CodePicker
        isOpen={isPickerOpen}
        onClose={() => setIsPickerOpen(false)}
        onSelect={handlePickCode}
      />

      <CommonCodeDetailModal
        isOpen={isModalOpen}
        editingDetail={editingDetail}
        modalTargetGroup={modalTargetGroup}
        groups={groups}
        isDeletingDetail={deletingDetailKey !== null}
        onClose={closeDetailModal}
        onPendingChange={setIsDetailFormPending}
      />
    </div>
  );
}
