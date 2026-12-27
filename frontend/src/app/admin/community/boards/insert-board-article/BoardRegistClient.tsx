'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useRouter } from 'next/navigation';
/* reusable-base:help:start */
import Link from 'next/link';
/* reusable-base:help:end */
import { List, Save, Loader2, Calendar } from 'lucide-react';
import { useReturnToList } from '@/lib/navigation/use-return-to-list';
import { BOARD_LIST_ORIGINS, useBoardMenu } from '../use-board-menu';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/app/components/ui/toast';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { saveBoardArticle } from '@/app/actions/boardActions';
import { saveBoardArticleWithFiles } from '@/lib/board/save-board-article-client';
import { useAppForm } from '@/hooks/useAppForm';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { canEditConfiguredBoard } from '@/lib/auth/board-edit-permissions';
import { boardMasterQueryOptions } from '@/queries/board-master-query-options';
import { boardPostKeys } from '@/queries/board-post-keys';
import { invalidateBoardPostLists } from '@/queries/board-post-list-invalidation';
import { boardUploadLimits } from '@/lib/attachments/server-upload-limits';
import { fileService } from '@/services/foundation/file/FileService';
import { knowledgeService } from '@/services/business/knowledge/knowledgeService';
import { useAuthorizedConfirm } from '@/hooks/use-authorized-confirm';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { getBoardMediaReferences, type BoardMediaReference } from '@/lib/attachments/board-media';
import { useWatch } from 'react-hook-form';
import { getBoardDraftEpoch } from '@/lib/drafts/board-draft-storage';
import { fromDateInputValue } from '@/lib/format-date';
import {
  articleAudience,
  boardSchema,
  CALENDAR_TEMPLATE_ID,
  CONTENT_MAX,
  PERIOD_FIELD_NAMES,
  PERIOD_FIELDS,
  postingPeriodSummary,
  SAVE_TOTAL_MAX_MB,
  toDateInputValue,
  toPostingYmd,
  validateBoardMediaSelection,
  type AttachmentItem,
  type BoardFormValues,
  type BoardRegistClientProps,
} from './board-regist-form';
import { BoardRegistAttachmentsSection } from './BoardRegistAttachmentsSection';
import { BoardRegistEventField, BoardRegistMainFields } from './BoardRegistMainFields';
import { useBoardRegistDraft } from './useBoardRegistDraft';

const EMPTY_MEDIA_FILES: File[] = [];

function selectReferencedMediaFiles(pendingFiles: File[], html: string): File[] {
  if (pendingFiles.length === 0 || !html.includes('data-board-file')) return EMPTY_MEDIA_FILES;
  const referencedNames = new Set(getBoardMediaReferences(html).map((reference) => reference.name));
  return pendingFiles.filter((file) => referencedNames.has(file.name));
}

export function BoardRegistClient({ initialData, bbsId, pstSn, opening }: BoardRegistClientProps) {
  const router = useRouter();
  const menu = useBoardMenu(bbsId);
  const returnToList = useReturnToList({ fallback: menu.list, origins: BOARD_LIST_ORIGINS });
  const cancelEdit = useReturnToList({
    fallback: menu.list,
    origins: pstSn ? [...BOARD_LIST_ORIGINS, '/admin/community/boards/detail'] : BOARD_LIST_ORIGINS,
  });
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const activeRecordId = pstSn ?? initialData?.pstSn;

  const [newFiles, setNewFiles] = useState<File[]>([]);
  const mediaScope = `${user?.esntlId ?? user?.id ?? ''}:${bbsId}:${activeRecordId ?? 'new'}:${getBoardDraftEpoch()}`;
  const [mediaCache, setMediaCache] = useState<{ scope: string; files: File[] }>({ scope: mediaScope, files: [] });
  const pendingMediaFiles = mediaCache.scope === mediaScope ? mediaCache.files : EMPTY_MEDIA_FILES;
  const pendingMediaFilesRef = useRef<File[]>(pendingMediaFiles);
  useEffect(() => {
    pendingMediaFilesRef.current = pendingMediaFiles;
  }, [pendingMediaFiles]);
  const deleteFileFlight = useSingleFlight<string>();
  const existingAtchFileSn = initialData?.atchFileSn ?? undefined;
  const {
    data: attachments = [],
    isError: isAttachmentError,
    refetch: refetchAttachments,
  } = useQuery({
    queryKey: boardPostKeys.files(existingAtchFileSn),
    queryFn: () => fileService.getFileList(existingAtchFileSn!),
    enabled: !!existingAtchFileSn,
  });

  const { data: boardMeta, isError: isBoardMetaError, refetch: refetchBoardMeta } = useQuery(boardMasterQueryOptions.meta(bbsId ?? ''));
  // 지운 글은 조회 대행 권한자가 주소로 열 수는 있지만 서버가 저장을 '없는 글'로 거부한다 — 입력을 잠그고 그 이유를 말한다.
  const deletedPost = Boolean(activeRecordId) && initialData?.useYn === 'N';
  const canWrite = !deletedPost && canEditConfiguredBoard(user, boardMeta) && (activeRecordId
    ? canPermission(user, 'BOARD_UPDATE') && (canPermission(user, 'BOARD_UPDATE_ALL')
      || Boolean(user?.esntlId && initialData?.userId === user.esntlId))
    : canPermission(user, 'BOARD_CREATE'));
  const canDeleteAttachment = canWrite && canPermission(user, 'FILE_DELETE');
  const confirm = useAuthorizedConfirm(user, canDeleteAttachment, `${mediaScope}:${existingAtchFileSn}`);
  const uploadLimits = boardUploadLimits(boardMeta, attachments.length);
  const startDateLocked = Boolean(activeRecordId) && initialData?.postingStatus !== 'SCHEDULED'
    && !canPermission(user, 'BOARD_UPDATE_ALL');
  const reservationClosed = boardMeta?.rsvtPstgPsbltyYn === 'N';
  const privatePostPolicy = boardMeta?.prvtPstPlcyCd;
  const editingPublicPost = Boolean(activeRecordId) && initialData?.scrtYn !== 'Y';

  const handleDeleteAttachment = async (file: AttachmentItem) => {
    if (!canDeleteAttachment || deleteFileFlight.isRunning()) return;
    if ([...getBoardMediaReferences(form.getValues('pstCn')), ...getBoardMediaReferences(initialData?.pstCn ?? '')]
      .some((reference) => reference.name === file.orignlFileNm)) {
      toast('본문에서 사용하는 파일입니다. 본문에서 먼저 제거하고 게시글을 저장한 뒤 첨부파일을 삭제해 주세요.', 'error');
      return;
    }
    const key = `${file.atchFileSn}-${file.fileSn}`;
    await deleteFileFlight.runFor(key, async () => {
      try {
        const confirmed = await confirm({
          title: '첨부파일 삭제',
          message: `'${file.orignlFileNm}' 파일을 삭제합니다. 삭제한 파일은 복구할 수 없습니다.`,
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (!confirmed) return;

        await fileService.deleteFile(file.atchFileSn, file.fileSn);
        toast('첨부파일을 삭제했습니다.', 'success');
        await queryClient.invalidateQueries({ queryKey: boardPostKeys.files(file.atchFileSn) });
      } catch (error) {
        toast(extractErrorMessage(error, '첨부파일을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.'), 'error');
      }
    });
  };

  const [periodOpen, setPeriodOpen] = useState(() => Boolean(toPostingYmd(initialData?.pstBgngYmd) || toPostingYmd(initialData?.pstEndYmd)));
  const form = useAppForm(boardSchema, {
    defaultValues: {
      bbsId: bbsId,
      pstSn: pstSn || initialData?.pstSn,
      pstTtl: initialData?.pstTtl || '',
      pstCn: initialData?.pstCn || '',
      userNm: initialData?.userNm || '관리자',
      atchFileSn: initialData?.atchFileSn ?? undefined,
      scrtYn: initialData?.scrtYn || 'N',
      useYn: initialData?.useYn || 'Y',
      pstBgngYmd: toPostingYmd(initialData?.pstBgngYmd),
      pstEndYmd: toPostingYmd(initialData?.pstEndYmd),
      evntDt: toDateInputValue(initialData?.evntDt),
      version: initialData?.version ?? undefined,
    } as BoardFormValues,
  }, {
    revealField: (fieldName) => {
      if (PERIOD_FIELD_NAMES.includes(fieldName)) setPeriodOpen(true);
    },
  });

  const { isDirty } = form.formState;
  const savedRef = useRef(false);
  const hasNewFiles = newFiles.length > 0;
  useUnsavedChanges(() => ({
    dirty: !savedRef.current && (isDirty || hasNewFiles || pendingMediaFiles.length > 0),
    pending: submittingRef.current && !savedRef.current,
  }));

  const currentContent = useWatch({ control: form.control, name: 'pstCn' }) ?? '';
  const contentLength = currentContent.length;
  const contentTooLong = contentLength > CONTENT_MAX;
  const contentTooLongRef = useRef(false);
  useEffect(() => {
    if (contentTooLong === contentTooLongRef.current) return;
    contentTooLongRef.current = contentTooLong;
    void form.trigger('pstCn');
  }, [contentTooLong, form]);

  const secretSelected = useWatch({ control: form.control, name: 'scrtYn' }) === 'Y';
  const postingStart = useWatch({ control: form.control, name: 'pstBgngYmd' }) ?? '';
  const postingEnd = useWatch({ control: form.control, name: 'pstEndYmd' }) ?? '';
  const periodHasError = Boolean(form.formState.errors.pstBgngYmd || form.formState.errors.pstEndYmd);
  const hasPendingMediaMarker = pendingMediaFiles.length > 0 && currentContent.includes('data-board-file');
  const [mediaParseContent, setMediaParseContent] = useState(currentContent);
  useEffect(() => {
    if (!hasPendingMediaMarker) return;
    const timer = window.setTimeout(() => setMediaParseContent(currentContent), 150);
    return () => window.clearTimeout(timer);
  }, [currentContent, hasPendingMediaMarker]);
  const selectedMediaFiles = useMemo(() => {
    if (!hasPendingMediaMarker) return EMPTY_MEDIA_FILES;
    return selectReferencedMediaFiles(pendingMediaFiles, mediaParseContent);
  }, [pendingMediaFiles, hasPendingMediaMarker, mediaParseContent]);

  const addMediaFiles = (files: File[]): BoardMediaReference[] => {
    if (!canWrite || isSubmitting || !uploadLimits.allowed || files.length === 0) return [];
    const currentSelectedMedia = selectReferencedMediaFiles(pendingMediaFiles, form.getValues('pstCn') ?? '');
    const { error, additions } = validateBoardMediaSelection({
      files, maxSizeMB: uploadLimits.maxSizeMB, remaining: uploadLimits.remaining, newFiles, selectedMediaFiles: currentSelectedMedia,
    });
    if (error) {
      toast(error, 'error');
      return [];
    }
    const nextFiles = [...pendingMediaFiles, ...additions.map((item) => item.file)];
    pendingMediaFilesRef.current = nextFiles;
    setMediaCache({ scope: mediaScope, files: nextFiles });
    return additions.map((item) => item.reference);
  };

  const { clearDraft, lastSavedAt } = useBoardRegistDraft({
    userKey: user?.esntlId ?? user?.id,
    bbsId,
    activeRecordId,
    initialData,
    form,
    secretRequired: privatePostPolicy === 'REQUIRED',
    selectedMediaFiles,
    getSelectedMediaFiles: () => selectReferencedMediaFiles(pendingMediaFilesRef.current, form.getValues('pstCn') ?? ''),
    onRestoreFiles: (files) => {
      pendingMediaFilesRef.current = files;
      setMediaCache({ scope: mediaScope, files });
    },
    opening,
  });

  const onSubmit = async (values: BoardFormValues) => {
    if (!canWrite || submittingRef.current) return;
    const references = getBoardMediaReferences(values.pstCn);
    const pending = pendingMediaFiles.filter((file) => references.some((reference) => reference.name === file.name));
    if (references.some((reference) => {
      const matches = pending.filter((file) => file.name === reference.name).length
        + attachments.filter((file) => file.orignlFileNm === reference.name).length;
      return matches !== 1;
    })) {
      form.setError('pstCn', { message: '본문의 이미지·영상 파일을 확인할 수 없습니다. 해당 항목을 본문에서 제거한 뒤 파일을 다시 첨부해 주세요.' });
      form.focusError('pstCn');
      return;
    }
    const submittedFiles = uploadLimits.allowed ? [...newFiles, ...pending] : [];
    if ((!uploadLimits.allowed && pending.length > 0) || submittedFiles.length > uploadLimits.remaining
      || submittedFiles.some((file) => file.size === 0 || file.size > uploadLimits.maxSizeMB * 1024 * 1024)
      || submittedFiles.reduce((sum, file) => sum + file.size, 0) > SAVE_TOTAL_MAX_MB * 1024 * 1024) {
      toast('첨부 가능한 파일 수와 크기를 확인해 주세요. 본문 미디어도 첨부 제한에 포함됩니다.', 'error');
      return;
    }
    submittingRef.current = true;
    setIsSubmitting(true);

    try {
      const formData = new FormData();
      Object.entries(values).forEach(([key, value]) => {
        if (value !== undefined && value !== null) formData.append(key, value.toString());
      });
      submittedFiles.forEach((file) => formData.append('files', file));

      const activePstSn = activeRecordId;
      if (activePstSn) formData.append('pstSn', activePstSn.toString());

      const result = submittedFiles.length > 0
        ? await saveBoardArticleWithFiles(formData)
        : await saveBoardArticle(null, formData);
      if (result.success) {
        // 이 글을 그리는 목록 모두 — 이용 목록만 무효화하면 운영 게시물 탭·지식 허브·커뮤니티 모아보기에 옛 제목이나 빠진 글이 남는다.
        invalidateBoardPostLists(queryClient, bbsId);
        const refreshes: Promise<unknown>[] = [];
        if (activePstSn) {
          const detailKey = boardPostKeys.detail(bbsId, activePstSn);
          if (queryClient.getQueryState(detailKey)) {
            // 저장 전에 시작한 상세 읽기(추천 뒤의 다시 읽기 등)가 아직 끝나지 않았으면 fetchQuery 는 그 읽기를 그대로 돌려줘 저장 전
            //   내용이 상세 캐시에 남는다 — 그 읽기를 먼저 거두고 저장 뒤에 새로 읽는다. 거둔 읽기를 기다리던 곳(추천 뒤 다시 읽기·해결
            //   표시·운영 화면의 무효화)은 끝났는지만 보고 그 값을 쓰지 않는다.
            refreshes.push(queryClient.cancelQueries({ queryKey: detailKey, exact: true }).then(() => queryClient.fetchQuery({
              queryKey: detailKey,
              queryFn: () => knowledgeService.getArticle(bbsId, activePstSn, { countView: false }),
              staleTime: 0,
            })).catch(() => {
              queryClient.removeQueries({ queryKey: detailKey, exact: true });
            }));
          }
          refreshes.push(queryClient.invalidateQueries({ queryKey: boardPostKeys.article(bbsId, activePstSn), refetchType: 'all' }));
          void queryClient.invalidateQueries({ queryKey: boardPostKeys.revisions(bbsId, activePstSn) });
        }
        if (existingAtchFileSn) {
          refreshes.push(queryClient.invalidateQueries({ queryKey: boardPostKeys.files(existingAtchFileSn), refetchType: 'all' }));
        }
        await Promise.all(refreshes);
        clearDraft();
        savedRef.current = true;
        toast(pstSn ? '게시글을 수정했습니다.' : '게시글을 등록했습니다.', 'success');
        router.replace(result.redirect || menu.list);
      } else if (!form.applyServerErrors(result)) {
        toast(result.message
          ? `${result.message} 입력 내용은 유지됩니다.`
          : '게시글을 저장하지 못했습니다. 입력 내용은 유지됩니다. 잠시 후 다시 시도해 주세요.', 'error');
      }
    } catch (error) {
      if (!form.applyServerErrors(error)) {
        toast('게시글을 저장하지 못했습니다. 입력 내용은 유지됩니다. 잠시 후 다시 시도해 주세요.', 'error');
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const boardName = boardMeta?.bbsTtl?.trim() || null;
  const audience = articleAudience(boardMeta, privatePostPolicy === 'REQUIRED' || secretSelected);
  const isCalendarBoard = boardMeta?.tmpltId === CALENDAR_TEMPLATE_ID;

  return (
    <div className="mx-auto max-w-[var(--page-max-w)] space-y-4 pb-6">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1">
        <h1 className="break-keep [overflow-wrap:anywhere] text-balance text-xl font-bold tracking-tight text-foreground">
          {menu.name ? `${menu.name} ${pstSn ? '글 수정' : '글쓰기'}` : pstSn ? '게시글 수정' : '새 게시글 작성'}
        </h1>
        <Button type="button" variant="outline" size="sm" onClick={returnToList} disabled={isSubmitting} className="shrink-0">
          <List aria-hidden="true" /> 목록으로
        </Button>
        {boardName && menu.name && boardName !== menu.name && (
          <details className="col-span-2 text-sm text-muted-foreground">
            <summary className="w-fit cursor-pointer hover:text-foreground">게시 위치 확인</summary>
            <p className="mt-1 break-words text-foreground">{boardName}</p>
          </details>
        )}
        {boardName && !menu.name && (
          <p className="col-span-2 text-xs text-muted-foreground">게시 위치 <span>{boardName}</span></p>
        )}
        {audience && (
          <p className="col-span-2 break-keep [overflow-wrap:anywhere] text-[length:var(--font-size-body)] text-muted-foreground" data-testid="article-audience">
            이 글은 {audience} 봅니다.
            {/* reusable-base:help:start */}
            {/* Q&A 화면 유형(TMPLT_QNA)의 공개 글에만 둔다 — 도움말이 빠진 구성에서 block 단위로 제거한다. */}
            {boardMeta?.tmpltId === 'TMPLT_QNA' && privatePostPolicy !== 'REQUIRED' && !secretSelected && (
              <>
                {' '}나만 볼 문의는{' '}
                <Link href="/help" className="font-medium text-primary underline underline-offset-2 hover:text-primary/80">
                  도움말 1:1 문의
                </Link>
                를 쓰세요.
              </>
            )}
            {/* reusable-base:help:end */}
          </p>
        )}
      </div>

      <Form {...form}>
        {isBoardMetaError ? <div role="alert" className="space-y-2">
          <p>게시글 작성 권한을 확인하지 못했습니다. 입력 내용은 유지됩니다.</p>
          <Button type="button" variant="outline" onClick={() => { void refetchBoardMeta(); }}>권한 다시 확인</Button>
        </div> : !canWrite && <p role="status" className="text-sm text-muted-foreground">
          {deletedPost ? '삭제된 게시글은 고칠 수 없습니다.'
            : boardMeta ? '이 게시판에 글을 쓰거나 수정할 권한이 없습니다. 필요한 권한은 관리자에게 문의해 주세요.' : '게시글 작성 권한을 확인하고 있습니다.'}
        </p>}
        <form noValidate onSubmit={(event) => { void form.handleSubmit(onSubmit)(event); }} className="space-y-4">
          {/* fieldset 은 disabled 잠금을 안쪽 칸에 물려주려고 둔다. 자식 사이 간격은 여기서 준다(contents 면 form 의 space-y 가 닿지 않는다).
              min-w-0 은 fieldset 기본 min-inline-size:min-content 가 넓은 자식으로 폼을 밀어내지 않게 한다. */}
          <fieldset disabled={!canWrite || isSubmitting} className="min-w-0 space-y-4">
            <p className="text-sm text-muted-foreground">
              초안 임시 보관은 현재 탭에서만 유효합니다. 새로고침하거나 탭을 닫으면 사라지므로 게시글을 등록해 주세요.
            </p>
            {opening?.kind === 'revision' && (
              <p role="status" className="rounded-md border border-border bg-muted/40 p-3 text-[length:var(--font-size-body)] text-foreground">{opening.notice}</p>
            )}
            {activeRecordId !== undefined && boardMeta?.hstryMngYn === 'Y' && !deletedPost && initialData?.scrtYn !== 'Y'
              && privatePostPolicy !== 'REQUIRED' && !secretSelected && (
              <p role="note" className="text-sm text-muted-foreground">
                이 게시판은 글을 고치면 고치기 전 제목과 본문을 남깁니다. 글의 작성자와 그 내용을 고친 사람만 보고, 작성자가 지울 수 있습니다.
              </p>
            )}
            <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
              {lastSavedAt ? '현재 탭에 초안을 임시 보관했습니다.' : ''}
            </p>
            <FormErrorSummary
              labels={{ pstTtl: '제목', pstCn: '본문 내용', pstBgngYmd: '게시 시작일', pstEndYmd: '게시 종료일', evntDt: '행사 일자' }}
              onNavigate={form.focusError}
              className="scroll-mt-6"
            />
            <BoardRegistMainFields
              control={form.control} readOnly={!canWrite || isSubmitting}
              existingAtchFileSn={existingAtchFileSn} attachments={attachments} pendingMediaFiles={pendingMediaFiles}
              onAddFiles={addMediaFiles} mediaDisabled={!canWrite || isSubmitting || !uploadLimits.allowed}
              contentTooLong={contentTooLong} contentLength={contentLength}
            />

            {privatePostPolicy === 'OPTIONAL' && (
              <FormField
                control={form.control}
                name="scrtYn"
                render={({ field }) => (
                  <FormItem className="flex items-start gap-2 space-y-0 rounded-md border border-border bg-card p-3">
                    <FormControl>
                      <Checkbox
                        checked={field.value === 'Y'}
                        onCheckedChange={(checked) => field.onChange(checked === true ? 'Y' : 'N')}
                        className="mt-0.5"
                      />
                    </FormControl>
                    <div className="space-y-1">
                      <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">비밀글로 쓰기</FormLabel>
                      <FormDescription className="text-xs">작성자와 게시판 관리자만 봅니다.</FormDescription>
                    </div>
                  </FormItem>
                )}
              />
            )}
            {privatePostPolicy === 'REQUIRED' && (
              <p role="note" className="rounded-md border border-border bg-card p-3 text-[length:var(--font-size-body)] text-muted-foreground">
                이 게시판의 글은 비밀글로 저장됩니다. 작성자와 게시판 관리자만 봅니다.
                {editingPublicPost ? ' 지금 공개된 글이라 저장하면 비밀글로 바뀝니다.' : ''}
              </p>
            )}

            <BoardRegistAttachmentsSection
              existingAtchFileSn={existingAtchFileSn} isAttachmentError={isAttachmentError}
              attachments={attachments} onRetryAttachments={() => void refetchAttachments()}
              pendingDeleteKey={deleteFileFlight.pendingKey}
              canDeleteAttachment={canDeleteAttachment}
              handleDeleteAttachment={handleDeleteAttachment}
              uploadLimits={uploadLimits} selectedMediaCount={selectedMediaFiles.length}
              getMaxFiles={() => Math.max(0, uploadLimits.remaining - selectReferencedMediaFiles(pendingMediaFilesRef.current, form.getValues('pstCn') ?? '').length)}
              onNewFilesChange={setNewFiles}
            />

            <details
              className="rounded-md border border-border bg-card"
              open={periodOpen || periodHasError}
              onToggle={(event) => setPeriodOpen(event.currentTarget.open)}
              data-testid="posting-period"
            >
              {/* summary 는 목록 표시(펼침 표지)를 지키도록 flex 로 바꾸지 않는다. */}
              <summary className="cursor-pointer px-3 py-2 text-[length:var(--font-size-body)] font-semibold text-foreground">
                <Calendar size={16} className="mr-1 inline-block align-text-bottom text-muted-foreground" aria-hidden="true" />
                게시 기간 설정
                <span className="ml-1 font-normal text-muted-foreground">({postingPeriodSummary(postingStart, postingEnd)})</span>
              </summary>
              <div className="space-y-2 border-t border-border p-3">
                <p className="text-xs leading-relaxed text-muted-foreground">
                  시작일이 오늘보다 뒤면 그날까지 작성자와 게시판 관리자에게만 보입니다. 종료일이 지나면 일반 사용자의 목록·상세·검색에서
                  보이지 않습니다. 작성자와 게시판 관리자에게는 &lsquo;게시 종료&rsquo;로 표시됩니다.
                  {pstSn ? ' 비워 두면 기존 값은 그대로 둡니다.' : ''}
                </p>
                {reservationClosed && (
                  <p role="note" className="text-xs leading-relaxed text-muted-foreground">
                    이 게시판은 예약 게시를 받지 않아 시작일을 오늘보다 뒤로 정할 수 없습니다.
                  </p>
                )}
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {PERIOD_FIELDS.map((dateField) => (
                    <FormField
                      key={dateField.name}
                      control={form.control}
                      name={dateField.name}
                      render={({ field }) => (
                        <FormItem className="space-y-2">
                          <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">{dateField.label}</FormLabel>
                          <FormControl>
                            <Input
                              type="date"
                              {...field}
                              value={toDateInputValue(field.value)}
                              onChange={(event) => field.onChange(fromDateInputValue(event.target.value))}
                              readOnly={dateField.name === 'pstBgngYmd' && startDateLocked}
                              className="h-[var(--control-h)] rounded-md border-input read-only:bg-muted"
                            />
                          </FormControl>
                          {dateField.name === 'pstBgngYmd' && startDateLocked && (
                            <FormDescription className="text-xs">
                              게시가 시작된 글의 시작일은 게시글 전체 수정 권한이 있어야 바꿀 수 있습니다.
                            </FormDescription>
                          )}
                          <FormMessage className="text-xs text-destructive-emphasis" />
                        </FormItem>
                      )}
                    />
                  ))}
                </div>
              </div>
            </details>

            {isCalendarBoard && <BoardRegistEventField control={form.control} isEdit={Boolean(pstSn)} />}

            <div className="flex flex-col items-center justify-end gap-3 border-t border-border pt-4 sm:flex-row">
              <div className="flex w-full items-center gap-2 sm:w-auto">
                <Button type="button" variant="outline" onClick={cancelEdit} className="flex-1 sm:flex-none" aria-label="취소">
                  취소
                </Button>
                <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting} className="flex-1 gap-2 sm:flex-none">
                  {isSubmitting ? (
                    <>
                      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                      <span>게시글 저장 중…</span>
                    </>
                  ) : (
                    <>
                      <Save size={16} aria-hidden="true" />
                      {pstSn ? '게시글 수정' : '게시글 등록'}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </fieldset>
        </form>
      </Form>
    </div>
  );
}
