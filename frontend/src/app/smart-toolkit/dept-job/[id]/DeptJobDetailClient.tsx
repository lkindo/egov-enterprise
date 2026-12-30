'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { useReturnToList } from '@/lib/navigation/use-return-to-list';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { deptJobKeys } from '@/queries/dept-job-keys';
import { useToast } from '@/app/components/ui/toast';
import { ArrowLeft, Pencil, Trash2, User, Flag, Inbox } from 'lucide-react';

import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';
import { DeptJobForm, DeptJobFormValues, PRIORITY_LABEL } from '@/components/business/deptJob/DeptJobForm';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { DEPT_JOB_STATUS_OPTIONS, DeptJobDeadline, DeptJobStatusBadge } from '@/components/business/deptJob/dept-job-status';
import { DeptJobCommentSection } from '@/components/business/deptJob/DeptJobCommentSection';
import type { DeptJobStatusCode } from '@/types/business/deptJob';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { UserPicker } from '@/app/components/ui/user-picker';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { canPermission } from '@/lib/auth/permissions';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { getHttpStatus, isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';

/**
 * 부서 업무 상세·수정 화면.
 *
 * [종전 상태] 이 파일은 경로가 `[id]` 인데도 params 를 아예 받지 않고, 존재하지 않는
 * `/deptjob` 를 호출하는 **목록 화면의 복제본**이었다. 형제 경로인 `selectDeptJobDetail/[id]`
 * 는 이름과 달리 등록 폼의 복제본이었다(파일 주석이 스스로 인정하고 있었다).
 * 그래서 목록에서 행을 눌러도 상세가 아니라 빈 등록 폼이 떴고, 부서 업무의 상세·수정 화면은
 * 사실상 존재하지 않았다. 이 파일을 진짜 상세·수정 화면으로 대체한다.
 *
 * 조회·변경은 TanStack Query 로 다루고, 폼은 등록 화면과 공용인 DeptJobForm
 * (useAppForm + generated-zod 확장, FE 헌법 제7조·제13조 2항)을 쓴다.
 */
export default function DeptJobDetailClient({ deptTaskSn }: { deptTaskSn: number }) {
    const toast = useToast();
    const router = useRouter();
    // [2026-10-01] 업무 목록·워크허브에서 왔으면 뒤로 가 목록 조건을 살리고, 아니면 업무 목록으로 간다.
    const returnToList = useReturnToList({
        fallback: '/smart-toolkit/dept-job',
        origins: ['/smart-toolkit/dept-job', '/admin/work-hub'],
    });
    const queryClient = useQueryClient();
    const confirm = useConfirm();
    const { user } = useAuth();
    // 수정·상태 변경·댓글이 함께 쓰는 기능 권한. 어느 업무에 쓸 수 있는지는 서버 힌트(editable·commentable)가 정한다.
    const canUpdate = canPermission(user, 'DEPT_JOB_UPDATE');
    const [isEditing, setEditing] = React.useState(false);
    /*
      [2026-10-18] 수정을 시작할 때 읽은 버전. 저장은 이 값을 보내 서버가 그 사이 다른 사람의 수정(담당자 재지정 포함)을
      409 로 알린다. 조회 쿼리가 다시 읽혀도 바꾸지 않는다 — 바꾸면 편집 중인 옛 내용이 새 내용을 덮는다.
      최신 내용으로 고치려면 수정을 닫고 다시 연다.
    */
    const [editVersion, setEditVersion] = React.useState<number | undefined>(undefined);
    const actionPendingRef = React.useRef(false);
    const [activeAction, setActiveAction] = React.useState<'update' | 'delete' | 'reassign' | 'status' | null>(null);
    const [isReassignOpen, setReassignOpen] = React.useState(false);
    // 선택창을 열 때 본 버전으로 재지정한다. 선택 중 백그라운드 조회가 갱신되어도 바꾸지 않는다.
    const [reassignVersion, setReassignVersion] = React.useState<number | undefined>(undefined);

    /*
      [미저장 보호] 종전에는 이 화면에 가드가 없었다. 같은 DeptJobForm 을 쓰는 등록 화면
      (DeptJobCreateClient)은 useUnsavedChanges 를 등록하는데 수정 경로만 비어 있어서,
      수정 토글을 켜고 입력하다 '목록으로'·브레드크럼을 누르면 경고 없이 사라졌다.
      보호는 화면 형태가 아니라 '편집 중인가'에 걸려야 한다.
    */
    const [editState, setEditState] = React.useState({ dirty: false, pending: false });
    const exitEdit = React.useCallback(() => {
        setEditing(false);
        setEditState({ dirty: false, pending: false });
    }, []);
    /*
      ⚠ 작업이 **성공으로 끝난 뒤의 이동**은 가드가 막으면 안 된다.

      UnsavedChangesProvider 의 navigate() 는 pending 인 guard 가 하나라도 있으면
      '저장 중입니다…' 토스트만 띄우고 이동을 **취소**한다. 그런데 삭제 성공 콜백이
      router.push 를 부르는 시점에는 activeAction 이 아직 'delete' 다(해제는 handleDelete
      의 finally 에서 일어난다). 그래서 가드를 처음 달았을 때 삭제 후 목록 복귀가
      조용히 막혔다 — e2e 25 'UI 삭제가 실제 삭제로 이어져야 한다' 가 이것을 잡았다.

      등록 화면(DeptJobCreateClient)이 쓰는 completedRef 패턴을 그대로 따른다.
    */
    const completedRef = React.useRef(false);
    // 라우터 이탈용 가드(다른 화면으로 나갈 때).
    useUnsavedChanges(() => ({
        dirty: isEditing && editState.dirty && !completedRef.current,
        pending: (activeAction !== null || (isEditing && editState.pending)) && !completedRef.current,
    }));
    // 같은 화면에 머문 채 편집만 끄는 '취소'는 라우터 전이가 아니라 가드가 보지 못한다 —
    // 같은 문구의 확인을 직접 건다.
    const confirmExitEdit = useDirtyCloseGuard(isEditing && editState.dirty, exitEdit);
    const requestExitEdit = React.useCallback(() => {
        if (isEditing && editState.pending) return;
        confirmExitEdit();
    }, [isEditing, editState.pending, confirmExitEdit]);

    const { data: job, isLoading, isError, error: loadError, refetch, isFetching } = useQuery({
        queryKey: deptJobKeys.detail(deptTaskSn),
        queryFn: () => deptJobUserService.getDeptJob(deptTaskSn),
        enabled: Number.isSafeInteger(deptTaskSn) && deptTaskSn > 0,
    });

    const updateMutation = useMutation({
        mutationFn: (values: DeptJobFormValues & { version?: number }) => deptJobUserService.updateDeptJob(deptTaskSn, values),
        onSuccess: () => {
            toast.success('업무가 수정되었습니다.');
            // 저장했으므로 확인 없이 편집을 끄고 dirty 를 함께 내린다.
            exitEdit();
            queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
            // 업무 워크플로우 탭의 목록도 갱신 대상이다.
            queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
        },
        onError: (error) => {
            if (isConflictError(error)) {
                // 다른 사람이 먼저 고쳤다(409). 입력은 그대로 두고 서버 사유를 보인다 — 상세는 다시 읽어 닫은 뒤 최신을 보인다.
                toast.error(failureMessage(error, '다른 사용자가 먼저 수정했습니다. 수정을 닫고 최신 내용을 확인한 뒤 다시 고쳐 주세요.'));
                void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
            } else if (!extractFieldErrors(error)) {
                toast.error(failureMessage(error, '수정에 실패했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.'));
            }
        },
    });

    const deleteMutation = useMutation({
        mutationFn: (version: number) => deptJobUserService.deleteDeptJob(deptTaskSn, version),
        onSuccess: () => {
            toast.success('업무가 삭제되었습니다.');
            queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
            // 이 이동은 '작업 완료 후 복귀'다 — 미저장 가드가 막으면 화면이 삭제된 업무에 머문다.
            completedRef.current = true;
            router.push('/smart-toolkit/dept-job');
        },
        onError: (error) => {
            if (isConflictError(error)) {
                // 서버의 409 문장은 저장할 때의 안내라 삭제에 맞게 말한다.
                toast.error('다른 사용자가 먼저 바꿔 삭제하지 않았습니다. 최신 내용을 확인한 뒤 다시 삭제해 주세요.');
                void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
            } else {
                toast.error(failureMessage(error, '삭제에 실패했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.'));
            }
        },
    });

    /*
      [2026-10-01 결정 22] 등록자는 맡긴 업무의 담당자만 바꾼다(서버 힌트 reassignable). 내용 수정·삭제는 담당자·관리자에게
      남는다. 담당자 본인·관리자는 수정 폼에서 담당자를 바꾸므로 이 버튼을 따로 두지 않는다.
    */
    const handleReassign = async (picId: string, picNm: string) => {
        if (actionPendingRef.current) return;
        if (reassignVersion === undefined) {
            setReassignOpen(false);
            toast.error('업무 정보를 다시 불러옵니다. 최신 내용을 확인한 뒤 담당자를 다시 골라 주세요.');
            void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
            return;
        }
        actionPendingRef.current = true;
        setActiveAction('reassign');
        setReassignOpen(false);
        try {
            await deptJobUserService.reassignDeptJob(deptTaskSn, picId, reassignVersion);
            toast.success(`담당자를 ${picNm}님으로 바꿨습니다.`);
            await queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
            queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
        } catch (error) {
            if (isConflictError(error)) {
                toast.error(extractErrorMessage(error, '다른 사용자가 먼저 수정했습니다. 최신 내용을 확인한 뒤 담당자를 다시 골라 주세요.'));
                void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
            } else {
                toast.error(extractErrorMessage(error, '담당자를 바꾸지 못했습니다. 권한이 없거나 사용 중이 아닌 사용자일 수 있습니다.'));
            }
        } finally {
            actionPendingRef.current = false;
            setActiveAction(null);
        }
    };

    const handleChangeStatus = async (next: DeptJobStatusCode) => {
        if (actionPendingRef.current || !job || job.deptTaskSttsCd === next) return;
        actionPendingRef.current = true;
        setActiveAction('status');
        try {
            if (job.version == null) throw new Error('업무 정보를 다시 불러옵니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.');
            await deptJobUserService.changeDeptJobStatus(deptTaskSn, next, job.version);
            const label = DEPT_JOB_STATUS_OPTIONS.find((option) => option.value === next)?.label;
            toast.success(`업무를 '${label}' 상태로 바꿨습니다.`);
            void queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
        } catch (error) {
            toast.error(extractErrorMessage(error, '상태를 바꾸지 못했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.'));
        } finally {
            // 실패해도 다시 읽는다 — 다른 사람이 먼저 고쳤으면(409) 화면에 있는 버전으로는 다시 눌러도 거부된다.
            await queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
            actionPendingRef.current = false;
            setActiveAction(null);
        }
    };

    const handleDelete = async () => {
        if (actionPendingRef.current) return;
        // 확인창을 띄운 때의 버전으로 지운다. 확인하는 사이 상세가 다시 읽혀도 바꾸지 않는다.
        const version = job?.version;
        if (version == null) {
            toast.error('업무 정보를 다시 불러옵니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.');
            void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(deptTaskSn) });
            return;
        }
        actionPendingRef.current = true;
        setActiveAction('delete');
        try {
            const ok = await confirm({
                title: '업무 삭제',
                message: `'${job?.deptTaskNm || '제목 없음'}' 업무를 삭제하시겠습니까? 댓글도 함께 지워지며, 삭제한 업무는 되돌릴 수 없습니다.`,
                variant: 'destructive',
                confirmText: '삭제',
            });
            if (!ok) return;
            try {
                await deleteMutation.mutateAsync(version);
            } catch {
                // mutation onError가 사용자 안내를 소유하며 상세 화면은 그대로 유지한다.
            }
        } finally {
            actionPendingRef.current = false;
            setActiveAction(null);
        }
    };

    const handleUpdate = async (values: DeptJobFormValues) => {
        if (actionPendingRef.current) return;
        actionPendingRef.current = true;
        setActiveAction('update');
        try {
            await updateMutation.mutateAsync({ ...values, version: editVersion });
        } catch (error) {
            // 필드 오류만 공용 폼이 귀속·focus하도록 되돌린다.
            // 일반 오류는 mutation onError가 이미 안내했으므로 submit을 예외로 끝내지 않는다.
            if (extractFieldErrors(error)) throw error;
        } finally {
            actionPendingRef.current = false;
            setActiveAction(null);
        }
    };

    if (isLoading) {
        return (
            <div className="p-10 space-y-6">
                <h1 className="sr-only">부서 업무 상세를 불러오는 중</h1>
                <div className="h-8 w-64 bg-muted rounded animate-pulse" />
                <div className="h-64 bg-muted rounded animate-pulse" />
            </div>
        );
    }

    if (isError || !job) {
        // 없음(404·잘못된 번호)·권한 없음(403)·그 밖의 실패(연결 끊김·5xx)를 나눠 말한다 — 일시적 실패를 '삭제됨'으로 보이면
        // 사용자가 다시 시도하지 않고 떠난다.
        const status = isError ? getHttpStatus(loadError) : 404;
        const message = status === 404
            ? '업무를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'
            : status === 403
                ? '이 업무를 볼 권한이 없습니다.'
                : '업무를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.';
        const retryable = status !== 404 && status !== 403;
        return (
            <div className="p-10 text-center space-y-4">
                <h1 className="text-sm font-bold text-muted-foreground">{message}</h1>
                <div className="flex justify-center gap-2">
                    {retryable && (
                        <Button variant="outline" onClick={() => { void refetch(); }} disabled={isFetching} className="font-bold">
                            다시 불러오기
                        </Button>
                    )}
                    <Button variant="outline" onClick={returnToList} className="font-bold">
                        목록으로
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className="mx-auto max-w-4xl space-y-4 pb-6">
            <PageBreadcrumbSlot
                items={[{ label: '업무 관리', href: '/smart-toolkit/dept-job' }, { label: isEditing ? '업무 수정' : '업무 상세' }]}
                currentLabel={isEditing ? '업무 수정' : '업무 상세'}
            />

            <Card className="border-border shadow-sm">
                <CardHeader className="flex flex-row items-start justify-between gap-4 border-b border-border pb-6">
                    <div className="space-y-2 min-w-0">
                        <h1 className="text-xl font-bold tracking-tight break-words">
                            {job.deptTaskNm}
                        </h1>
                        <div className="flex flex-wrap items-center gap-2">
                            <DeptJobStatusBadge code={job.deptTaskSttsCd} />
                            <Badge variant="secondary" className="font-bold gap-1">
                                <Flag size={12} />
                                {PRIORITY_LABEL[job.prrtyRnk ?? ''] ?? '우선순위 미지정'}
                            </Badge>
                            <Badge variant="outline" className="font-bold gap-1">
                                <User size={12} />
                                {job.picNm ?? '담당자 미지정'}
                            </Badge>
                            <Badge variant="outline" className="font-bold gap-1">
                                <Inbox size={12} />
                                {job.deptTaskBoxNm ?? '업무함 미지정'}
                            </Badge>
                        </div>
                    </div>

                    {/* [2026-09-26 DIP B4 P5] 같은 부서 사람은 업무를 보지만 고칠 수 있는 사람은 담당자·관리자뿐이다.
                        서버 힌트(editable·deletable)로만 버튼을 그린다 — 누를 때마다 403 이 나는 버튼을 보이지 않는다. */}
                    {!isEditing && (job.editable || job.deletable || job.reassignable) && (
                        <div className="flex gap-2 shrink-0">
                            {job.reassignable && !job.editable && (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => { setReassignVersion(job.version ?? undefined); setReassignOpen(true); }}
                                disabled={activeAction !== null}
                                aria-busy={activeAction === 'reassign' || undefined}
                                className="font-bold gap-1"
                            >
                                <User size={14} />
                                담당자 바꾸기
                            </Button>
                            )}
                            {canUpdate && job.editable && (
                            <Button variant="outline" size="sm" onClick={() => { setEditVersion(job.version ?? undefined); setEditing(true); }} disabled={activeAction !== null} className="font-bold gap-1">
                                <Pencil size={14} />
                                수정
                            </Button>
                            )}
                            {job.deletable && (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={handleDelete}
                                disabled={activeAction !== null}
                                aria-busy={activeAction === 'delete' || undefined}
                                aria-label={activeAction === 'delete' ? '업무 삭제 중' : '업무 삭제'}
                                className="font-bold gap-1 text-destructive-emphasis hover:bg-destructive/10 hover:text-destructive-emphasis"
                            >
                                <Trash2 size={14} />
                                삭제
                            </Button>
                            )}
                        </div>
                    )}
                </CardHeader>

                <CardContent className="pt-6">
                    {isEditing ? (
                        <DeptJobForm
                            mode="edit"
                            initialData={job}
                            onSubmit={handleUpdate}
                            onCancel={requestExitEdit}
                            onEditStateChange={setEditState}
                            isPending={activeAction === 'update'}
                        />
                    ) : (
                        <div className="space-y-6">
                            <section className="flex flex-wrap gap-x-10 gap-y-4">
                                {/* 상태는 담당자(공석이면 등록자)와 전체 수정 권한자만 바꾼다 — 맡긴 등록자에게는 위 표지만 보인다. */}
                                {canUpdate && job.editable && (
                                    <div className="space-y-1.5">
                                        <p id="dept-job-status-label" className="text-xs font-bold tracking-tight text-muted-foreground">상태 바꾸기</p>
                                        <div
                                            role="group"
                                            aria-labelledby="dept-job-status-label"
                                            aria-busy={activeAction === 'status' || undefined}
                                            className={SEGMENT_LIST_CLASS}
                                        >
                                            {DEPT_JOB_STATUS_OPTIONS.map((option) => (
                                                <button
                                                    key={option.value}
                                                    type="button"
                                                    aria-pressed={job.deptTaskSttsCd === option.value}
                                                    disabled={activeAction !== null}
                                                    onClick={() => { void handleChangeStatus(option.value); }}
                                                    className={segmentItemClass(job.deptTaskSttsCd === option.value)}
                                                >
                                                    {option.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                <div className="space-y-1.5">
                                    <p className="text-xs font-bold tracking-tight text-muted-foreground">마감일</p>
                                    <DeptJobDeadline job={job} />
                                </div>
                                {job.deptTaskSttsCd === 'DONE' && (
                                    <div className="space-y-1.5">
                                        <p className="text-xs font-bold tracking-tight text-muted-foreground">완료일시</p>
                                        <p className="text-xs font-bold tracking-tight">{toSeoulDisplayDateTime(job.cmptnDt).slice(0, 16)}</p>
                                    </div>
                                )}
                            </section>

                            <section className="space-y-2">
                                <h2 className="text-xs font-bold uppercase tracking-tight text-muted-foreground">업무 내용</h2>
                                <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground">
                                    {job.deptTaskCn?.trim() ? job.deptTaskCn : '작성된 내용이 없습니다.'}
                                </p>
                            </section>

                            <AttachmentFileList atchFileSn={job.atchFileSn} />

                            <section className="grid gap-4 sm:grid-cols-2 border-t border-border pt-6">
                                <div className="space-y-1">
                                    <p className="text-xs font-bold uppercase tracking-tight text-muted-foreground">등록자</p>
                                    <p className="text-sm font-bold">{job.frstRgtrId ?? '-'}</p>
                                </div>
                                <div className="space-y-1">
                                    <p className="text-xs font-bold uppercase tracking-tight text-muted-foreground">식별자</p>
                                    <p className="text-sm font-mono break-all">{job.deptTaskSn}</p>
                                </div>
                            </section>
                        </div>
                    )}
                </CardContent>
            </Card>

            <DeptJobCommentSection deptTaskSn={deptTaskSn} commentable={canUpdate && job.commentable === true} />

            <Button variant="ghost" onClick={returnToList} className="font-bold gap-2">
                <ArrowLeft size={16} />
                목록으로
            </Button>
            {job.reassignable && (
                <UserPicker
                    isOpen={isReassignOpen}
                    onClose={() => setReassignOpen(false)}
                    title="새 담당자 선택"
                    onSelect={(picked) => { if (picked.esntlId) void handleReassign(picked.esntlId, picked.userNm ?? ''); }}
                />
            )}
        </div>
    );
}
