'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { addressbookUserService, type AddressBook } from '@/services/business/user/addressbook/AddressbookUserService';
import { addressBookKeys } from '@/queries/address-book-keys';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { Card, CardContent, CardHeader, CardTitle, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableScrollRegion } from "@/components/ui/table";
import { Label } from "@/components/ui/label";
import { Users, Save, Trash2, AlertTriangle, Loader2, Phone } from "lucide-react";
import { BackToListButton } from '@/app/components/navigation/BackToListButton';
import { failureMessage } from '@/lib/safe-error-log';
import { PageHeader } from '@/app/components/layout/page-header';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import type { NameCard } from '@/types/business/addressbook';
import { AddressBookMemberDialog } from '../../AddressBookMemberDialog';
import { AddressBookConflictNotice, isAddressBookConflict, isStaleAddressBook } from '../../AddressBookConflictNotice';
import {
    addressBookEditFormSchema,
    addressBookEditValidationLabels,
    toMemberRequest,
} from '../../address-book-form-validation';

const LIST_PATH = '/admin/collaboration/address-book/select-address-book-list';
/** 주소록 상세로 들어오는 목록 화면. 여기서 왔으면 '목록으로' 가 뒤로 가서 목록을 되살린다(2026-10-01). */
const LIST_ORIGINS = [LIST_PATH, '/admin/collaboration'] as const;

/**
 * 주소록 상세/수정 화면.
 *
 * 과거 이 화면은 상세 라우트(`/select-address-book-detail/[id]`)에 있으면서도
 * 빈 "신규 등록" 폼을 렌더하고 POST 를 보내 **목록에서 항목을 열 때마다 중복 주소록이 생성**됐다
 * (게다가 `rlsScopeCd` 미전송으로 400 이 되던 상태). 이제 실제 상세를 조회해 수정/삭제한다.
 *
 * 상세 조회 API 에는 소유자 가드(`AddressBookService.getAddressBook` 의 `assertOwnerOrPermission`
 * — 소유자 또는 조회 대행 권한 ADBK_READ_ALL)가 적용되어 있으므로 타인의 주소록은 서버에서
 * 차단된다(감사 F-3 선행 조치 완료 상태).
 */
const SelectAddressBookDetailClient = () => {
    const router = useRouter();
    const params = useParams();
    const rawAdbkSn = typeof params.id === 'string' ? params.id : Array.isArray(params.id) ? params.id[0] : '';
    const adbkSn = Number(rawAdbkSn);
    const hasValidAdbkSn = Number.isSafeInteger(adbkSn) && adbkSn > 0;
    const { toast } = useToast();
    const confirm = useConfirm();
    const { user } = useAuth();
    const canUpdateAddressBook = canPermission(user, 'ADBK_UPDATE');
    const canDeleteAddressBook = canPermission(user, 'ADBK_DELETE');
    const canUpdateAllAddressBooks = canPermission(user, 'ADBK_UPDATE_ALL');
    const canDeleteAllAddressBooks = canPermission(user, 'ADBK_DELETE_ALL');
    const queryClient = useQueryClient();
    const updatePendingRef = useRef(false);
    const deletePendingRef = useRef(false);
    const confirmAbortRef = useRef<AbortController | null>(null);
    const leftAfterWriteRef = useRef(false);
    const [isDeletePending, setIsDeletePending] = useState(false);
    const [hasLeftAfterWrite, setHasLeftAfterWrite] = useState(false);
    const validation = useManualFormValidation(addressBookEditFormSchema, {
        labels: addressBookEditValidationLabels,
    });

    useLayoutEffect(() => {
        return () => {
            if (leftAfterWriteRef.current) {
                queryClient.removeQueries({ queryKey: addressBookKeys.detail(adbkSn) });
            }
        };
    }, [adbkSn, queryClient]);

    const { data, isLoading, isError, error, refetch } = useQuery({
        queryKey: addressBookKeys.detail(adbkSn),
        queryFn: () => addressbookUserService.getAddressBook(adbkSn),
        enabled: hasValidAdbkSn && !hasLeftAfterWrite,
    });
    // 백엔드 수정·삭제 판정은 frstRgtrId(loginId) 축을 쓴다 — 값이 없거나 다르면 대행 권한(*_ALL)만 허용한다.
    const isOwner = Boolean(data?.frstRgtrId && user?.id && data.frstRgtrId === user.id);
    const canEditCurrentBook = canUpdateAddressBook && (canUpdateAllAddressBooks || isOwner);
    const canDeleteCurrentBook = canDeleteAddressBook && (canDeleteAllAddressBooks || isOwner);
    const permissionRef = useRef({
        update: canEditCurrentBook,
        delete: canDeleteCurrentBook,
        userId: user?.id,
        authVersion: user?.authorizationVersion,
    });
    useLayoutEffect(() => {
        permissionRef.current = {
            update: canEditCurrentBook,
            delete: canDeleteCurrentBook,
            userId: user?.id,
            authVersion: user?.authorizationVersion,
        };
    }, [canEditCurrentBook, canDeleteCurrentBook, user?.id, user?.authorizationVersion]);
    useEffect(() => {
        return () => {
            confirmAbortRef.current?.abort();
            confirmAbortRef.current = null;
        };
    }, [canEditCurrentBook, canDeleteCurrentBook, user?.id, user?.authorizationVersion]);

    const [adbkNm, setAdbkNm] = useState('');
    const [editBase, setEditBase] = useState<AddressBook | null>(null);
    const [conflict, setConflict] = useState<{ kind: 'name' } | { kind: 'remove'; member: NameCard } | null>(null);
    const [latest, setLatest] = useState<AddressBook | null>(null);
    const [isReloading, setIsReloading] = useState(false);
    const reloadPendingRef = useRef(false);
    const [reloadError, setReloadError] = useState<string | null>(null);
    // 백그라운드 재조회로 입력이나 편집 기준을 교체하지 않는다. 새 기준은 사용자가 선택한 뒤 쓴다.
    if (data && data.adbkSn === adbkSn && (!editBase || editBase.adbkSn !== adbkSn)) {
        setEditBase(data);
        setAdbkNm(data.adbkNm);
        setConflict(null);
        setLatest(null);
        setReloadError(null);
    }

    const updateMutation = useMutation({
        mutationFn: (payload: { adbkNm: string; rlsScopeCd: string; editToken: string }) =>
            // adbkMan 은 전송하지 않는다 — 서버는 adbkMan 이 null 이면 구성원을 건드리지 않고,
            // 빈 배열을 보내면 구성원 전원이 삭제된다.
            addressbookUserService.updateAddressBook(adbkSn, {
                adbkNm: payload.adbkNm,
                rlsScopeCd: payload.rlsScopeCd,
                editToken: payload.editToken,
            }),
        onSuccess: () => {
            toast('주소록이 수정되었습니다.', 'success');
            leftAfterWriteRef.current = true;
            setHasLeftAfterWrite(true);
            router.push(LIST_PATH);
        },
        onError: (mutationError: unknown) => {
            if (isAddressBookConflict(mutationError)) {
                setConflict({ kind: 'name' });
                setLatest(null);
                setReloadError(null);
                return;
            }
            const fieldErrors = extractFieldErrors(mutationError);
            if (fieldErrors) validation.setFormErrors(fieldErrors);
            else toast(extractErrorMessage(mutationError, '수정에 실패했습니다.'), 'error');
        },
        onSettled: () => {
            if (!leftAfterWriteRef.current) {
                updatePendingRef.current = false;
            }
        },
    });

    const deleteMutation = useMutation({
        mutationFn: (editToken: string) => addressbookUserService.deleteAddressBook(adbkSn, editToken),
        onSuccess: () => {
            toast('주소록이 삭제되었습니다.', 'success');
            leftAfterWriteRef.current = true;
            setHasLeftAfterWrite(true);
            router.push(LIST_PATH);
        },
    });

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!canEditCurrentBook || updatePendingRef.current || deletePendingRef.current || memberRemovePendingRef.current || memberRefreshPendingRef.current || conflict) return;
        const validated = validation.validate({
            adbkNm,
            rlsScopeCd: editBase?.rlsScopeCd ?? '',
        });
        if (!validated) return;
        if (!editBase?.editToken) {
            toast('주소록의 최신 내용을 다시 불러온 뒤 저장해 주세요.', 'error');
            return;
        }
        updatePendingRef.current = true;
        updateMutation.mutate({ ...validated, editToken: editBase.editToken });
    };

    const handleDelete = async () => {
        if (!canDeleteCurrentBook || deletePendingRef.current || updatePendingRef.current || memberRemovePendingRef.current || memberRefreshPendingRef.current || conflict) return;
        // 확인 창이 말한 내용의 토큰이다 — 확인하는 동안 바뀌면 서버가 409 로 거절한다.
        const editToken = data?.editToken;
        if (!editToken) {
            toast('주소록의 최신 내용을 다시 불러온 뒤 삭제해 주세요.', 'error');
            return;
        }
        const originUserId = user?.id;
        const originAuthVersion = user?.authorizationVersion;
        deletePendingRef.current = true;
        setIsDeletePending(true);
        const controller = new AbortController();
        confirmAbortRef.current?.abort();
        confirmAbortRef.current = controller;
        try {
            const deleteMessage = !isOwner && data?.frstRgtrId
                ? `소유자 '${data.frstRgtrId}'의 '${data?.adbkNm ?? adbkNm}' 주소록을 삭제합니다. 삭제 후에는 목록에서 조회할 수 없습니다.`
                : `'${data?.adbkNm ?? adbkNm}' 주소록을 삭제합니다. 삭제 후에는 목록에서 조회할 수 없습니다.`;
            const ok = await confirm({
                title: '주소록 삭제',
                message: deleteMessage,
                confirmText: '삭제',
                variant: 'destructive',
                signal: controller.signal,
            });
            if (
                !ok
                || !permissionRef.current.delete
                || permissionRef.current.userId !== originUserId
                || permissionRef.current.authVersion !== originAuthVersion
            ) return;
            await deleteMutation.mutateAsync(editToken);
        } catch (deleteError: unknown) {
            if (isStaleAddressBook(deleteError)) void refetch();
            toast(extractErrorMessage(deleteError, '삭제에 실패했습니다.'), 'error');
        } finally {
            if (confirmAbortRef.current === controller) {
                confirmAbortRef.current = null;
            }
            if (!leftAfterWriteRef.current) {
                deletePendingRef.current = false;
                setIsDeletePending(false);
            }
        }
    };

    const members = data?.adbkMan ?? [];

    /*
     * [2026-09-26 DIP B5 F8] 구성원 추가·수정·삭제. 저장은 주소록 전체의 구성원 목록 PUT 이고 서버가 구성원을 번호로 가린다.
     * 삭제는 그 구성원만 뺀 목록을 보낸다. 다른 쓰기(이름 저장·주소록 삭제)와 서로를 잠근다.
     */
    const [memberDialog, setMemberDialog] = useState<{ member: NameCard | null } | null>(null);
    const memberRemovePendingRef = useRef(false);
    const memberRefreshPendingRef = useRef(false);
    const adbkNmRef = useRef(adbkNm);
    useLayoutEffect(() => {
        adbkNmRef.current = adbkNm;
    }, [adbkNm]);
    const [isMemberRefreshing, setIsMemberRefreshing] = useState(false);
    const [removePendingMemberSn, setRemovePendingMemberSn] = useState<number | null>(null);
    const refreshDetail = async () => {
        memberRefreshPendingRef.current = true;
        setIsMemberRefreshing(true);
        const previousBase = editBase;
        try {
            const updated = await addressbookUserService.getAddressBook(adbkSn);
            queryClient.setQueryData(addressBookKeys.detail(adbkSn), updated);
            const currentDraft = adbkNmRef.current;
            const draftDirty = previousBase != null && currentDraft !== previousBase.adbkNm;
            if (draftDirty && updated.adbkNm !== previousBase.adbkNm && updated.adbkNm !== currentDraft) {
                setLatest(updated);
                setReloadError(null);
                setConflict({ kind: 'name' });
                return;
            }
            setEditBase(updated);
            if (!draftDirty) {
                setAdbkNm(updated.adbkNm);
            }
        } catch (refreshFailure: unknown) {
            toast(extractErrorMessage(refreshFailure, '구성원 변경 후 최신 정보를 다시 불러오지 못했습니다. 새로고침 후 다시 확인해 주세요.'), 'error');
            void queryClient.invalidateQueries({ queryKey: addressBookKeys.detail(adbkSn) });
        } finally {
            memberRefreshPendingRef.current = false;
            setIsMemberRefreshing(false);
        }
    };
    const handleRemoveMember = async (member: NameCard, reapplyBase?: AddressBook) => {
        const snapshot = reapplyBase ?? data;
        if (!canEditCurrentBook || !snapshot || memberRemovePendingRef.current || memberRefreshPendingRef.current || updatePendingRef.current || deletePendingRef.current || (conflict && !reapplyBase)) return;
        if (!snapshot.editToken) {
            toast('주소록의 최신 내용을 다시 불러온 뒤 저장해 주세요.', 'error');
            return;
        }
        const originUserId = user?.id;
        const originAuthVersion = user?.authorizationVersion;
        memberRemovePendingRef.current = true;
        setRemovePendingMemberSn(member.adbkMbrSn ?? null);
        const controller = new AbortController();
        confirmAbortRef.current?.abort();
        confirmAbortRef.current = controller;
        try {
            const ok = await confirm({
                title: '구성원 삭제',
                message: `'${member.nm || '이름 없는 구성원'}' 구성원을 이 주소록에서 뺍니다.`,
                confirmText: '삭제',
                variant: 'destructive',
                signal: controller.signal,
            });
            if (
                !ok
                || !permissionRef.current.update
                || permissionRef.current.userId !== originUserId
                || permissionRef.current.authVersion !== originAuthVersion
            ) return;
            await addressbookUserService.updateAddressBook(adbkSn, {
                adbkNm: snapshot.adbkNm,
                rlsScopeCd: snapshot.rlsScopeCd,
                editToken: snapshot.editToken,
                adbkMan: (snapshot.adbkMan ?? [])
                    .filter((current) => current.adbkMbrSn !== member.adbkMbrSn)
                    .map(toMemberRequest),
            });
            toast('구성원을 뺐습니다.', 'success');
            setConflict(null);
            setLatest(null);
            await refreshDetail();
        } catch (removeError: unknown) {
            if (isAddressBookConflict(removeError)) {
                setConflict({ kind: 'remove', member });
                setLatest(null);
                setReloadError(null);
            } else {
                toast(extractErrorMessage(removeError, '구성원을 빼지 못했습니다.'), 'error');
            }
        } finally {
            if (confirmAbortRef.current === controller) {
                confirmAbortRef.current = null;
            }
            memberRemovePendingRef.current = false;
            setRemovePendingMemberSn(null);
        }
    };

    const reloadLatest = async () => {
        if (reloadPendingRef.current) return;
        reloadPendingRef.current = true;
        setIsReloading(true);
        setLatest(null);
        setReloadError(null);
        try {
            setLatest(await addressbookUserService.getAddressBook(adbkSn));
        } catch (reloadFailure: unknown) {
            setReloadError(extractErrorMessage(reloadFailure, '최신 내용을 불러오지 못했습니다. 다시 확인해 주세요.'));
        } finally {
            reloadPendingRef.current = false;
            setIsReloading(false);
        }
    };
    const latestRemoveMember = conflict?.kind === 'remove'
        ? latest?.adbkMan?.find((member) => member.adbkMbrSn === conflict.member.adbkMbrSn)
        : undefined;
    const discardChanges = () => {
        if (!latest) return;
        const draftDirty = editBase != null && adbkNm !== editBase.adbkNm;
        queryClient.setQueryData(addressBookKeys.detail(adbkSn), latest);
        if (conflict?.kind === 'remove' && draftDirty) {
            if (latest.adbkNm !== editBase.adbkNm && latest.adbkNm !== adbkNm) {
                setConflict({ kind: 'name' });
                return;
            }
            setEditBase(latest);
            setConflict(null);
            setLatest(null);
            return;
        }
        setAdbkNm(latest.adbkNm);
        setEditBase(latest);
        setConflict(null);
        setLatest(null);
    };
    const reapplyChanges = () => {
        if (!latest?.editToken) return;
        if (conflict?.kind === 'remove') {
            if (latestRemoveMember) void handleRemoveMember(latestRemoveMember, latest);
        } else {
            setEditBase(latest);
            queryClient.setQueryData(addressBookKeys.detail(adbkSn), latest);
            setConflict(null);
            setLatest(null);
            toast('내 변경을 최신 내용에 반영했습니다. 확인 후 저장해 주세요.', 'info');
        }
    };

    return (
        <div className="flex flex-col gap-6 max-w-4xl mx-auto w-full">
            <PageHeader
                title="주소록 상세"
                breadcrumbs={[{ label: '소통·지식' }, { label: '메시지·연락처' }, { label: '주소록', href: LIST_PATH }, { label: '상세' }]}
            />

            {isLoading ? (
                <div className="flex items-center justify-center min-h-[400px] gap-3 text-muted-foreground">
                    <Loader2 className="w-6 h-6 animate-spin text-primary" />
                    <span className="text-sm font-bold">주소록 정보를 불러오는 중...</span>
                </div>
            ) : isError ? (
                /* [P1-1] 조회 실패를 빈 폼으로 위장하지 않는다. */
                <div className="flex flex-col items-center justify-center min-h-[400px] gap-4 text-center">
                    {/* palette-frozen: text-rose-500 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
                    <AlertTriangle className="w-10 h-10 text-rose-500" />
                    <p className="text-sm font-bold text-foreground">주소록 정보를 불러오지 못했습니다.</p>
                    <p className="text-xs text-muted-foreground">{failureMessage(error, '잠시 뒤 다시 시도해 주세요.')}</p>
                    <div className="flex gap-3">
                        <Button variant="outline" onClick={() => { void refetch(); }}>다시 시도</Button>
                        <BackToListButton variant="ghost" fallback={LIST_PATH} origins={LIST_ORIGINS} />
                    </div>
                </div>
            ) : (
                <Card className="shadow-2xl border-none overflow-hidden rounded-lg bg-card ring-1 ring-border">
                    <CardHeader className="border-b bg-muted/50 pb-10 pt-10 px-12">
                        <div className="flex items-start justify-between gap-4">
                            <div>
                                <CardTitle className="text-xl font-bold tracking-tight flex items-center gap-4">
                                    <div className="p-3 bg-primary/10 rounded-lg text-primary">
                                        <Users className="w-8 h-8" />
                                    </div>
                                    주소록 상세
                                </CardTitle>
                                <p className="text-muted-foreground font-medium mt-2">주소록 명칭과 구성원 정보를 확인합니다.</p>
                            </div>
                            {canDeleteCurrentBook && <Button
                                type="button"
                                variant="destructive"
                                aria-label={isDeletePending
                                    ? `${data?.adbkNm ?? ''} 주소록 삭제 중`
                                    : `${data?.adbkNm ?? ''} 주소록 삭제`}
                                aria-busy={isDeletePending}
                                onClick={() => { void handleDelete(); }}
                                disabled={isDeletePending || updateMutation.isPending || removePendingMemberSn !== null || isMemberRefreshing || !!conflict}
                                className="rounded-lg gap-2 shrink-0"
                            >
                                {isDeletePending
                                    ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                                    : <Trash2 size={16} aria-hidden="true" />}
                                {isDeletePending ? '삭제 중...' : '삭제'}
                            </Button>}
                        </div>
                    </CardHeader>

                    <form onSubmit={handleSubmit} noValidate>
                        <CardContent className="pt-12 px-12 space-y-10">
                            {!canEditCurrentBook && <p role="status">주소록 수정 권한이 없습니다.</p>}
                            <FormErrorSummary
                                errors={validation.errors}
                                labels={addressBookEditValidationLabels}
                                onNavigate={validation.focusError}
                            />
                            {conflict ? (
                                <AddressBookConflictNotice
                                    isReloading={isReloading}
                                    isApplying={removePendingMemberSn !== null}
                                    hasLatest={latest !== null}
                                    reloadError={reloadError}
                                    canReapply={!!latest?.editToken && (conflict.kind === 'name' || !!latestRemoveMember) && removePendingMemberSn === null}
                                    onReload={() => { void reloadLatest(); }}
                                    onDiscard={discardChanges}
                                    onReapply={reapplyChanges}
                                >
                                    <div className="space-y-2 text-sm text-foreground">
                                        <p>서버 주소록 명칭: {latest?.adbkNm}</p>
                                        {conflict.kind === 'name' ? <p>내 입력 명칭: {adbkNm}</p> : (
                                            <>
                                                <p>삭제하려던 구성원: {conflict.member.nm}</p>
                                                {latestRemoveMember ? (
                                                    <p>서버 구성원: {latestRemoveMember.nm} / {latestRemoveMember.emlAddr || '-'} / {latestRemoveMember.mblTelno || '-'}</p>
                                                ) : <p>이 구성원은 이미 삭제되었습니다. 최신 내용 보기를 선택해 주세요.</p>}
                                            </>
                                        )}
                                        <p>최신 구성원 {latest?.adbkMan?.length ?? 0}명은 함께 보존합니다.</p>
                                        <p>최신 구성원: {(latest?.adbkMan ?? []).map((member) => member.nm || '이름 없음').join(', ') || '없음'}</p>
                                    </div>
                                </AddressBookConflictNotice>
                            ) : null}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
                                <div className="space-y-3">
                                    <Label htmlFor="adbkNm" className="text-sm font-bold flex items-center gap-2 text-muted-foreground">
                                        <span className="text-destructive-emphasis">*</span> 주소록 명칭
                                    </Label>
                                    <Input
                                        id="adbkNm"
                                        {...validation.fieldProps('adbkNm')}
                                        placeholder="주소록 명칭을 입력하세요"
                                        className="text-base border-2 border-input focus:border-ring bg-muted/50 rounded-lg transition-all"
                                        value={adbkNm}
                                        readOnly={!canEditCurrentBook}
                                        onChange={(e) => {
                                            validation.clearError('adbkNm');
                                            setAdbkNm(e.target.value);
                                        }}
                                        maxLength={200}
                                        required
                                    />
                                    {validation.errors.adbkNm ? (
                                        <p {...validation.messageProps('adbkNm')} className="text-xs font-bold text-destructive-emphasis" />
                                    ) : null}
                                </div>
                                {/* 공개 범위는 서버가 저장만 하고 열람 판정에 쓰지 않아 보이지 않는다 — 저장할 때 조회한 값을 그대로 되돌려 보낸다. */}
                            </div>

                            <div className="space-y-4">
                                <div className="flex items-center justify-between gap-3">
                                    <h2 className="text-sm font-bold text-muted-foreground">구성원 ({members.length}명)</h2>
                                    {canEditCurrentBook && <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={!data || removePendingMemberSn !== null || isMemberRefreshing || updateMutation.isPending || isDeletePending || !!conflict}
                                        onClick={() => setMemberDialog({ member: null })}
                                    >
                                        구성원 추가
                                    </Button>}
                                </div>
                                {members.length === 0 ? (
                                    <p className="text-sm text-muted-foreground bg-muted/50 border border-border rounded-lg p-6">
                                        등록된 구성원이 없습니다.
                                    </p>
                                ) : (
                                    <div className="overflow-hidden rounded-lg border border-border">
                                        <TableScrollRegion scrollRegionLabel="주소록 구성원 표 스크롤 영역" scrollHint="표를 좌우로 움직여 연락처와 관리 항목을 확인하세요.">
                                            <table data-slot="table" className="w-full caption-bottom text-sm">
                                                <thead className="bg-muted/50">
                                                    <tr>
                                                        <th scope="col" className="min-w-32 whitespace-nowrap text-left font-bold px-6 py-3">성명</th>
                                                        <th scope="col" className="text-left font-bold px-6 py-3">이메일</th>
                                                        <th scope="col" className="whitespace-nowrap text-left font-bold px-6 py-3">연락처</th>
                                                        {/* [ADR-0009 / PD-UX-002] 메일 퀵액션은 두지 않는다 — 수신자를 미리 채우려면
                                                            임직원 이메일을 주소창(그리고 same-origin Referer)에 실어야 하는데, 그 신규
                                                            query producer 는 URL-state census 의 승인 경계 밖이다. 메일 작성 화면의
                                                            '수신자 찾기 → 주소록' 탭이 같은 선택을 URL 없이 수행한다. */}
                                                        <th scope="col" className="text-center font-bold px-6 py-3 w-24">전화</th>
                                                        {canEditCurrentBook && <th scope="col" className="text-center font-bold px-6 py-3 w-40">관리</th>}
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-border">
                                                    {members.map((member, idx) => (
                                                        <tr key={member.adbkMbrSn || member.userId || `member-${idx}`}>
                                                            <td className="px-6 py-3 wrap-anywhere font-bold text-foreground">{member.nm || '-'}</td>
                                                            <td className="px-6 py-3 text-muted-foreground">{member.emlAddr || '-'}</td>
                                                            <td className="px-6 py-3 text-muted-foreground tabular-nums">{member.mblTelno || '-'}</td>
                                                            <td className="px-6 py-3 text-center">
                                                                <div className="flex items-center justify-center gap-2">
                                                                    {member.mblTelno ? (
                                                                        <a
                                                                            href={`tel:${member.mblTelno.replace(/[^0-9+]/g, '')}`}
                                                                            aria-label={`${member.nm || '구성원'}에게 전화 연결 (${member.mblTelno})`}
                                                                            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
                                                                        >
                                                                            <Phone size={14} />
                                                                        </a>
                                                                    ) : null}
                                                                </div>
                                                            </td>
                                                            {canEditCurrentBook && <td className="px-6 py-3 text-center">
                                                                <div className="flex items-center justify-center gap-2">
                                                                    <Button
                                                                        type="button"
                                                                        variant="outline"
                                                                        size="sm"
                                                                        aria-label={`${member.nm || '구성원'} 수정`}
                                                                        disabled={removePendingMemberSn !== null || isMemberRefreshing || updateMutation.isPending || isDeletePending || !!conflict}
                                                                        onClick={() => setMemberDialog({ member })}
                                                                    >
                                                                        수정
                                                                    </Button>
                                                                    <Button
                                                                        type="button"
                                                                        variant="outline"
                                                                        size="sm"
                                                                        aria-label={`${member.nm || '구성원'} ${removePendingMemberSn === member.adbkMbrSn ? '삭제 중' : '삭제'}`}
                                                                        aria-busy={removePendingMemberSn === member.adbkMbrSn || undefined}
                                                                        disabled={removePendingMemberSn !== null || isMemberRefreshing || isDeletePending || updateMutation.isPending || !!conflict}
                                                                        onClick={() => { void handleRemoveMember(member); }}
                                                                    >
                                                                        삭제
                                                                    </Button>
                                                                </div>
                                                            </td>}
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </TableScrollRegion>
                                    </div>
                                )}
                                {/*
                                  [2026-08-28] 문구 정정. 종전에는 '구성원 변경이 필요하면 새 주소록을
                                  등록하세요' 라고 안내했는데, 그건 사용자에게 불필요한 중복 생성을
                                  시키는 안내였다. 서버 PUT /address-books/{adbkSn} 는 adbkMan 으로
                                  구성원 추가·제거·연락 정보 갱신을 모두 지원한다(이번 변경에서 기존
                                  구성원 갱신이 조용한 no-op 이던 것도 함께 고쳤다).
                                  다만 그 편집을 여는 화면은 아직 없으므로, 없는 것은 없다고만 말한다.
                                */}
                                <p className="text-xs text-muted-foreground">
                                    {canEditCurrentBook ? '구성원 추가·수정·삭제는 바로 저장됩니다. 주소록 명칭은 아래 저장 버튼으로 저장합니다.' : '주소록과 구성원 정보를 조회하고 있습니다.'}
                                </p>
                            </div>
                        </CardContent>

                        <CardFooter className="flex flex-col md:flex-row justify-center gap-6 py-12 border-t bg-muted/30 mt-10">
                            <BackToListButton
                                variant="ghost"
                                className="px-10 font-bold text-muted-foreground hover:bg-card transition-all rounded-lg"
                                fallback={LIST_PATH}
                                origins={LIST_ORIGINS}
                            />
                            {canEditCurrentBook && <Button
                                type="submit"
                                className="px-16 gap-3 font-bold bg-surface-inverse text-surface-inverse-foreground dark:bg-primary dark:text-primary-foreground shadow-2xl hover:bg-primary hover:text-primary-foreground transition-colors rounded-lg"
                                disabled={updateMutation.isPending || isDeletePending || removePendingMemberSn !== null || isMemberRefreshing || !!conflict}
                                aria-busy={updateMutation.isPending || undefined}
                            >
                                {updateMutation.isPending ? (
                                    <span className="flex items-center gap-2">저장 중...</span>
                                ) : (
                                    <>
                                        <Save className="w-5 h-5" /> 저장
                                    </>
                                )}
                            </Button>}
                        </CardFooter>
                    </form>
                </Card>
            )}
            {canEditCurrentBook && memberDialog && data ? (
                <AddressBookMemberDialog
                    book={data}
                    member={memberDialog.member}
                    onClose={() => setMemberDialog(null)}
                    onSaved={() => { void refreshDetail(); }}
                />
            ) : null}
        </div>
    );
};

export default SelectAddressBookDetailClient;
