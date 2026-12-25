'use client';

import type { ReactNode } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import type { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { SERVER_MAX_FILE_SIZE_MB, SERVER_MAX_FILES_PER_REQUEST } from '@/lib/attachments/server-upload-limits';
import { BOARD_TYPE_PAIR_MISMATCH, boardTypeDisplay } from '@/lib/board/board-types';
import type { BoardMasterDetail } from '@/services/foundation/system/BoardAdminService';
import { BYTES_PER_MB, PRIVATE_POST_POLICY_OPTIONS } from './board-setting-values';
import {
  PIN_DAYS_RANGE,
  PIN_LIMIT_RANGE,
  PRIVATE_POST_POLICIES,
  settingsSchema,
  toPrivatePostPolicy,
  type FieldKey,
} from './board-settings-schema';

type SettingsValidation = ReturnType<typeof useManualFormValidation<typeof settingsSchema>>;
type SwitchKey = 'useYn' | 'ansYn' | 'stsfdgYn' | 'fileAtchPsbltyYn' | 'rsvtPstgPsbltyYn' | 'upendFixPsbltyYn' | 'rcmdtnUseYn' | 'hstryMngYn';

export function BoardSettingsFormSections({
  detail,
  validation,
  value,
  edit,
  canUpdate,
  saving,
  policyWarnings,
  nameField,
}: {
  detail: BoardMasterDetail;
  validation: SettingsValidation;
  value: (key: FieldKey) => string | number;
  edit: (key: FieldKey, next: string | number) => void;
  canUpdate: boolean;
  saving: boolean;
  policyWarnings: readonly string[];
  nameField: ReactNode;
}) {
  const boardType = boardTypeDisplay(detail.bbsTypeCd, detail.tmpltId);
  const community = detail.cmntySn != null ? detail.community : undefined;
  const communityName = community?.cmntyNm ?? null;
  const communityInUse = community?.inUse ?? null;

  const switchRow = (key: SwitchKey, label: string, hint?: string) => (
    <div className="flex items-center justify-between gap-3">
      <div className="space-y-0.5">
        <label htmlFor={`board-settings-${key}`} className="cursor-pointer text-[length:var(--font-size-body)] text-foreground">{label}</label>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch
        id={`board-settings-${key}`}
        checked={value(key) !== 'N'}
        disabled={!canUpdate || saving}
        onCheckedChange={(checked) => edit(key, checked ? 'Y' : 'N')}
      />
    </div>
  );

  return (
    <>
      <fieldset className="space-y-[var(--form-gap)] rounded-md border border-border p-4">
        <legend id="board-settings-basic" className="px-1 text-[length:var(--font-size-body)] font-semibold text-foreground">기본</legend>
        {nameField}
        <div className="space-y-1.5">
        <Label htmlFor="board-settings-description">게시판 소개</Label>
        <Input
          id="board-settings-description"
          {...validation.fieldProps('bbsExpln')}
          value={String(value('bbsExpln') ?? '')}
          maxLength={4000}
          disabled={!canUpdate || saving}
          onChange={(event) => { validation.clearError('bbsExpln'); edit('bbsExpln', event.target.value); }}
        />
        {validation.errors.bbsExpln ? <p {...validation.messageProps('bbsExpln')} className="text-xs font-bold text-destructive-emphasis" /> : null}
      </div>
      {switchRow('useYn', '게시판 사용', '사용 안 함이면 이용자에게 읽기·쓰기 모두 닫힙니다.')}
      <dl className="grid grid-cols-1 gap-3 text-[length:var(--font-size-body)] sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">화면 유형(만든 뒤 바꿀 수 없음)</dt>
          <dd className="text-foreground">
            {boardType.name}
            {boardType.pairMismatch && (
              <span className="text-muted-foreground"> · {BOARD_TYPE_PAIR_MISMATCH}{boardType.storedCode ? `(저장된 코드 ${boardType.storedCode})` : ''}</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">커뮤니티 귀속(만든 뒤 바꿀 수 없음)</dt>
          {detail.cmntySn == null ? (
            <dd className="text-foreground">없음</dd>
          ) : (
            <dd className="space-y-1 text-foreground">
              <p>
                {communityName ?? `커뮤니티 번호 ${detail.cmntySn}(이름 확인 불가)`} — 승인 회원만 이용
              </p>
              <p className="text-muted-foreground">
                커뮤니티 상태: {communityInUse === true ? '사용 중' : communityInUse === false ? '사용 중지' : '확인 불가'}
              </p>
              {communityInUse === false && (
                <p role="note" className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-foreground">
                  사용 중지된 커뮤니티라 이용자가 커뮤니티 화면을 열 수 없습니다. 관리자 외에는 아무도 이 게시판을 쓸 수 없습니다.
                </p>
              )}
              {communityInUse === null && (
                <p className="text-xs text-muted-foreground">커뮤니티 기능이 없거나 커뮤니티를 찾지 못해 이름·상태를 확인할 수 없습니다.</p>
              )}
            </dd>
          )}
        </div>
      </dl>
    </fieldset>

      <fieldset className="space-y-[var(--form-gap)] rounded-md border border-border p-4">
        <legend className="px-1 text-[length:var(--font-size-body)] font-semibold text-foreground">게시·고정</legend>
        {switchRow('rsvtPstgPsbltyYn', '예약 게시',
          '켜면 새 글에 오늘보다 뒤의 시작일을 받습니다. 그 글은 시작일까지 작성자와 게시판 관리자에게만 보입니다. 기존 게시판 기본값: 받지 않음.')}
        {switchRow('upendFixPsbltyYn', '상단 고정 허용',
          '켜면 운영 화면에서 글을 게시판 목록 맨 위에 고정할 수 있습니다. 끄면 새 고정만 막습니다. 기존 게시판 기본값: 허용 안 함.')}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="board-settings-pin-limit">상단 고정 상한(건)</Label>
            <Input
              id="board-settings-pin-limit"
              type="number"
              min={PIN_LIMIT_RANGE.min ?? undefined}
              max={PIN_LIMIT_RANGE.max ?? undefined}
              {...validation.fieldProps('upendFixUplmtNocs')}
              aria-describedby={[validation.fieldProps('upendFixUplmtNocs')['aria-describedby'], 'board-settings-pin-limit-hint'].filter(Boolean).join(' ')}
              value={Number.isNaN(Number(value('upendFixUplmtNocs'))) ? '' : String(value('upendFixUplmtNocs') ?? '')}
              readOnly={value('upendFixPsbltyYn') !== 'Y'}
              disabled={!canUpdate || saving}
              onChange={(event) => { validation.clearError('upendFixUplmtNocs'); edit('upendFixUplmtNocs', event.target.value === '' ? Number.NaN : Number(event.target.value)); }}
            />
            <p id="board-settings-pin-limit-hint" className="text-xs text-muted-foreground">
              고정 중인 글을 이 수까지 둡니다(게시 기간 밖의 글도 셉니다). 기존 게시판 기본값: 5건.
            </p>
            {validation.errors.upendFixUplmtNocs ? <p {...validation.messageProps('upendFixUplmtNocs')} className="text-xs font-bold text-destructive-emphasis" /> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="board-settings-pin-days">상단 고정 기본 일수(일)</Label>
            <Input
              id="board-settings-pin-days"
              type="number"
              min={PIN_DAYS_RANGE.min ?? undefined}
              max={PIN_DAYS_RANGE.max ?? undefined}
              {...validation.fieldProps('upendFixBscDayCnt')}
              aria-describedby={[validation.fieldProps('upendFixBscDayCnt')['aria-describedby'], 'board-settings-pin-days-hint'].filter(Boolean).join(' ')}
              value={Number.isNaN(Number(value('upendFixBscDayCnt'))) ? '' : String(value('upendFixBscDayCnt') ?? '')}
              readOnly={value('upendFixPsbltyYn') !== 'Y'}
              disabled={!canUpdate || saving}
              onChange={(event) => { validation.clearError('upendFixBscDayCnt'); edit('upendFixBscDayCnt', event.target.value === '' ? Number.NaN : Number(event.target.value)); }}
            />
            <p id="board-settings-pin-days-hint" className="text-xs text-muted-foreground">
              고정 종료일을 비우고 고정하면 오늘부터 이 일수 뒤까지 고정합니다. 기존 게시판 기본값: 30일.
            </p>
            {validation.errors.upendFixBscDayCnt ? <p {...validation.messageProps('upendFixBscDayCnt')} className="text-xs font-bold text-destructive-emphasis" /> : null}
          </div>
        </div>
      </fieldset>

      <fieldset className="space-y-[var(--form-gap)] rounded-md border border-border p-4">
        <legend className="px-1 text-[length:var(--font-size-body)] font-semibold text-foreground">작성·참여·첨부</legend>
        <p className="text-xs text-muted-foreground">끄면 새 입력만 막고 이미 있는 댓글·평가·첨부·추천은 그대로 둡니다.</p>
        <div className="space-y-1.5">
          <Label htmlFor="board-settings-private-policy">비밀글 정책</Label>
          <NativeSelect
            id="board-settings-private-policy"
            value={toPrivatePostPolicy(value('prvtPstPlcyCd'))}
            disabled={!canUpdate || saving}
            aria-describedby={['board-settings-private-policy-hint', policyWarnings.length > 0 ? 'board-settings-private-policy-warning' : null]
              .filter(Boolean).join(' ')}
            onChange={(event) => edit('prvtPstPlcyCd', toPrivatePostPolicy(event.target.value))}
            className="block w-full bg-card sm:w-60"
          >
            {PRIVATE_POST_POLICIES.map((policy) => <option key={policy} value={policy}>{PRIVATE_POST_POLICY_OPTIONS[policy]}</option>)}
          </NativeSelect>
          <p id="board-settings-private-policy-hint" className="text-xs text-muted-foreground">
            정책은 앞으로 저장하는 글에 적용되고, 이미 있는 비밀글은 정책을 바꿔도 계속 보호됩니다. 기존 게시판 기본값: 없음.
          </p>
          {policyWarnings.length > 0 && (
            <div id="board-settings-private-policy-warning" role="note" className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-foreground">
              <ul className="list-disc space-y-1 pl-5">{policyWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            </div>
          )}
        </div>
        {switchRow('rcmdtnUseYn', '추천 받기',
          '끄면 새 추천만 막습니다. 쌓인 추천 수는 그대로이고 각자 자기 추천은 거둘 수 있습니다. 기존 게시판 기본값: 받음.')}
        {switchRow('hstryMngYn', '수정 이력 남기기',
          '켜면 글을 고칠 때 고치기 전 제목과 본문이 글마다 최근 30개까지 남습니다. 글의 작성자와 그 내용을 고친 사람만 봅니다. 비밀글은 남기지 않습니다. 기본값: 남기지 않음.')}
        {switchRow('ansYn', '댓글 받기')}
        {switchRow('stsfdgYn', '만족도 평가 받기')}
        {switchRow('fileAtchPsbltyYn', '파일 첨부 허용')}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="board-settings-file-qty">첨부 파일 수(0 은 상한 없음)</Label>
            <Input
              id="board-settings-file-qty"
              type="number"
              min={0}
              max={SERVER_MAX_FILES_PER_REQUEST}
              {...validation.fieldProps('atchPsbltyFileQty')}
              value={String(value('atchPsbltyFileQty') ?? '')}
              disabled={!canUpdate || saving}
              onChange={(event) => { validation.clearError('atchPsbltyFileQty'); edit('atchPsbltyFileQty', event.target.value === '' ? Number.NaN : Number(event.target.value)); }}
            />
            {validation.errors.atchPsbltyFileQty ? <p {...validation.messageProps('atchPsbltyFileQty')} className="text-xs font-bold text-destructive-emphasis" /> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="board-settings-file-size">파일당 크기(MB, 0 은 전역 상한)</Label>
            <Input
              id="board-settings-file-size"
              type="number"
              min={0}
              max={SERVER_MAX_FILE_SIZE_MB}
              step="0.5"
              {...validation.fieldProps('atchPsbltyFileSzMb')}
              value={String(Number(value('atchPsbltyFileSz')) / BYTES_PER_MB)}
              disabled={!canUpdate || saving}
              onChange={(event) => { validation.clearError('atchPsbltyFileSzMb'); edit('atchPsbltyFileSz', event.target.value === '' ? Number.NaN : Math.round(Number(event.target.value) * BYTES_PER_MB)); }}
            />
            {validation.errors.atchPsbltyFileSzMb ? <p {...validation.messageProps('atchPsbltyFileSzMb')} className="text-xs font-bold text-destructive-emphasis" /> : null}
          </div>
        </div>
      </fieldset>
    </>
  );
}
