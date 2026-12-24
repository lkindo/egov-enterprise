'use client';

import type { ReactNode, RefObject } from 'react';
import { ArrowDown, ArrowUp, Plus, UserPlus, UserRound, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { AbsenceBadge } from '@/app/components/ui/absence-badge';
import { ApproverInlinePicker } from './ApproverInlinePicker';
import {
  ApprovalLineSuggestionsSection,
  ApprovalSavedLinesPanel,
  REFERENCE_LIMIT,
  UNKNOWN_USER,
  type LineSuggestion,
  type StageEditor,
} from './ApprovalSavedLinesPanel';
import type { useManualFormValidation } from '@/hooks/useManualFormValidation';
import type { UserSearchResult } from '@/services/business/user/UserSearchService';
import type {
  ApprovalReferee,
  ApprovalSavedLine,
  ApprovalStageRequest,
  ApprovalSuggestions,
  ApproverProfile,
} from '@/services/business/user/approval/ApprovalUserService';

type ValidationFieldProps = ReturnType<ReturnType<typeof useManualFormValidation>['fieldProps']>;

interface ApprovalDraftLineStepProps {
  isResubmission: boolean;
  isCopiedTemplate: boolean;
  canUseSavedLines: boolean;
  actionsDisabled: boolean;
  suggestionsData: ApprovalSuggestions | undefined;
  stages: readonly StageEditor[];
  serializedStages: readonly ApprovalStageRequest[];
  totalApprovers: number;
  pickerStage: number | null;
  ownUserId: string | undefined;
  referees: readonly UserSearchResult[];
  earlierReferees: readonly ApprovalReferee[];
  refereeIds: readonly string[];
  lineIds: readonly string[];
  existingRefereeIds: readonly string[];
  refereeTotal: number;
  carriedRefereeCount: number;
  refereePickerOpen: boolean;
  notifies: boolean;
  notice: string;
  refereePickerButton: RefObject<HTMLButtonElement | null>;
  setStageHeadingRef: (key: number, node: HTMLHeadingElement | null) => void;
  setPickerButtonRef: (key: number, node: HTMLButtonElement | null) => void;
  fieldProps: (name: string) => ValidationFieldProps;
  renderFieldError: (name: string) => ReactNode;
  onApplySavedLine: (line: ApprovalSavedLine) => void;
  onApplyLineSuggestion: (line: LineSuggestion) => void;
  onAddRecentApprover: (person: ApproverProfile) => void;
  onNotice: (message: string) => void;
  onEmptyStages: (indexes: readonly number[]) => void;
  onMoveStage: (index: number, direction: -1 | 1) => void;
  onRemoveStage: (index: number) => void;
  onChangeStageKind: (key: number, kind: ApprovalStageRequest['kind']) => void;
  onRemoveStageApprover: (key: number, esntlId: string | undefined) => void;
  onToggleStagePicker: (key: number) => void;
  onCloseStagePicker: (key: number) => void;
  onTogglePerson: (key: number, index: number, person: UserSearchResult, selected: boolean) => void;
  onAddStage: () => void;
  onToggleReferee: (person: UserSearchResult, selected: boolean) => void;
  onToggleRefereePicker: () => void;
  onCloseRefereePicker: () => void;
}

export function ApprovalDraftLineStep({
  isResubmission,
  isCopiedTemplate,
  canUseSavedLines,
  actionsDisabled,
  suggestionsData,
  stages,
  serializedStages,
  totalApprovers,
  pickerStage,
  ownUserId,
  referees,
  earlierReferees,
  refereeIds,
  lineIds,
  existingRefereeIds,
  refereeTotal,
  carriedRefereeCount,
  refereePickerOpen,
  notifies,
  notice,
  refereePickerButton,
  setStageHeadingRef,
  setPickerButtonRef,
  fieldProps,
  renderFieldError,
  onApplySavedLine,
  onApplyLineSuggestion,
  onAddRecentApprover,
  onNotice,
  onEmptyStages,
  onMoveStage,
  onRemoveStage,
  onChangeStageKind,
  onRemoveStageApprover,
  onToggleStagePicker,
  onCloseStagePicker,
  onTogglePerson,
  onAddStage,
  onToggleReferee,
  onToggleRefereePicker,
  onCloseRefereePicker,
}: ApprovalDraftLineStepProps) {
  return (
    <>
      {isResubmission && (
        <p className="rounded-md bg-muted p-3 text-sm">
          이전 결재선을 가져왔습니다. 결재자와 순서를 다시 확인해 주세요. 이전 차수는 이력에 보존됩니다.
        </p>
      )}
      {isCopiedTemplate && (
        <p className="rounded-md bg-muted p-3 text-sm">
          복제한 문서의 결재선입니다. 결재자와 순서를 다시 확인해 주세요.
        </p>
      )}
      {canUseSavedLines && (
        <ApprovalSavedLinesPanel
          stages={serializedStages}
          disabled={actionsDisabled}
          onApply={onApplySavedLine}
          onNotice={onNotice}
          onEmptyStages={onEmptyStages}
        />
      )}
      {!isResubmission && suggestionsData && (
        <ApprovalLineSuggestionsSection
          lines={[...(suggestionsData.lines ?? []), ...(suggestionsData.otherLines ?? [])]}
          recentApprovers={suggestionsData.recentApprovers ?? []}
          onApplyLine={onApplyLineSuggestion}
          onAddRecent={onAddRecentApprover}
        />
      )}
      <p id="approval-stage-help" className="text-sm text-muted-foreground">
        앞 단계의 모든 사람이 승인해야 다음 단계로 넘어갑니다. 합의 단계도 전원 동의가 필요합니다. 최대 10단계, 단계별 10명, 전체 50명이며 자기 결재와 중복 지정은 할 수 없습니다.
      </p>
      <ol aria-label="결재선 단계" className="space-y-3">
        {stages.map((stage, index) => (
          <li key={stage.key} className="space-y-3 rounded-md border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3
                ref={(node) => setStageHeadingRef(stage.key, node)}
                tabIndex={-1}
                className="font-semibold focus-visible:outline-2 focus-visible:outline-ring"
              >
                {index + 1}단계 · {stage.kind === 'AGREEMENT' ? '합의' : '결재'}
              </h3>
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`${index + 1}단계 위로 이동`}
                  disabled={index === 0}
                  onClick={() => onMoveStage(index, -1)}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`${index + 1}단계 아래로 이동`}
                  disabled={index === stages.length - 1}
                  onClick={() => onMoveStage(index, 1)}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`${index + 1}단계 삭제`}
                  disabled={stages.length === 1}
                  onClick={() => onRemoveStage(index)}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor={`approval-stage-kind-${stage.key}`} className="text-sm">단계 유형</label>
              <NativeSelect
                id={`approval-stage-kind-${stage.key}`}
                value={stage.kind}
                onChange={(event) => onChangeStageKind(stage.key, event.target.value as ApprovalStageRequest['kind'])}
                className="block h-auto w-full p-2 text-sm"
              >
                <option value="APPROVAL">결재 · 전원 승인</option>
                <option value="AGREEMENT">합의 · 전원 동의</option>
              </NativeSelect>
            </div>
            {stage.users.length > 0 ? (
              <ul aria-label={`${index + 1}단계 결재자`} className="space-y-1">
                {stage.users.map((person) => (
                  <li key={person.esntlId} className="flex items-center justify-between gap-2 text-sm">
                    <span>
                      {person.userNm || person.esntlId}
                      {person.deptNm ? ` · ${person.deptNm}` : ''}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`${person.userNm || person.esntlId} 결재선에서 제외`}
                      onClick={() => onRemoveStageApprover(stage.key, person.esntlId)}
                    >
                      제외
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">아직 결재자를 선택하지 않았습니다.</p>
            )}
            <Button
              ref={(node) => setPickerButtonRef(stage.key, node)}
              type="button"
              variant="outline"
              {...fieldProps(`stages.${index}.approverIds`)}
              aria-describedby={[
                fieldProps(`stages.${index}.approverIds`)['aria-describedby'],
                'approval-stage-help',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-expanded={pickerStage === stage.key}
              disabled={pickerStage !== stage.key && (stage.users.length >= 10 || totalApprovers >= 50)}
              onClick={() => onToggleStagePicker(stage.key)}
            >
              <UserRound aria-hidden="true" />
              {stage.users.length ? `${index + 1}단계 결재자 추가` : `${index + 1}단계 결재자 선택`}
            </Button>
            {pickerStage === stage.key && (
              <ApproverInlinePicker
                stageLabel={`${index + 1}단계`}
                selectedIds={stage.users.map((person) => person.esntlId ?? '')}
                otherStageIds={stages
                  .filter((other) => other.key !== stage.key)
                  .flatMap((other) => other.users.map((person) => person.esntlId ?? ''))}
                blockedReasons={new Map(refereeIds.map((id) => [id, '참조자로 지정되어 있습니다']))}
                selfId={ownUserId}
                remaining={Math.min(10 - stage.users.length, 50 - totalApprovers)}
                onToggle={(person, selected) => onTogglePerson(stage.key, index, person, selected)}
                onClose={() => onCloseStagePicker(stage.key)}
              />
            )}
            {renderFieldError(`stages.${index}.approverIds`)}
          </li>
        ))}
      </ol>
      {renderFieldError('stages')}
      <Button
        type="button"
        variant="outline"
        disabled={stages.length >= 10 || totalApprovers >= 50}
        onClick={onAddStage}
      >
        <Plus aria-hidden="true" /> 다음 단계 추가
      </Button>
      <p className="text-sm text-muted-foreground">{stages.length}/10단계 · {totalApprovers}/50명</p>
      {/* 참조자 — 결재하지 않고 읽기만 하는 사람. 결재 권한이 아니라 결재 조회 권한·사용 중 여부로 고르고 결재선과 겹칠 수 없다(D4). */}
      <section aria-labelledby="approval-referees-heading" className="space-y-3 rounded-md border border-border p-4">
        <h3 id="approval-referees-heading" className="font-semibold">참조자 (선택)</h3>
        <p id="approval-referee-help" className="text-sm text-muted-foreground">
          {notifies
            ? '참조자는 결재하지 않고 문서를 읽기만 합니다. 지정하면 참조 알림을 끄지 않은 사람에게 알림이 가고, 문서가 승인·반려·회수되어도 계속 읽을 수 있으며 지정은 되돌릴 수 없습니다. 결재 조회 권한이 있는 사용 중인 사람을 결재선과 겹치지 않게 한 문서에 '
            : '참조자는 결재하지 않고 문서를 읽기만 합니다. 지정하면 문서가 승인·반려·회수되어도 계속 읽을 수 있으며 지정은 되돌릴 수 없습니다. 결재 조회 권한이 있는 사용 중인 사람을 결재선과 겹치지 않게 한 문서에 '}
          {REFERENCE_LIMIT}명까지 지정할 수 있습니다.
        </p>
        <p className="text-sm text-muted-foreground">
          이번 차수에 참조자를 한 명이라도 지정하면 이 차수에는 결재자가 참조자를 더할 수 없습니다. 지정하지 않으면 지금 차례인 결재자가 더할 수 있습니다.
        </p>
        {isCopiedTemplate && carriedRefereeCount > 0 && (
          <p className="text-sm">복제한 문서의 참조자 {carriedRefereeCount}명을 가져왔습니다. 참조자는 상신할 때 다시 확인합니다.</p>
        )}
        {referees.length > 0 ? (
          <ul aria-label="참조자" className="space-y-1">
            {referees.map((person) => (
              <li key={person.esntlId} className="flex items-center justify-between gap-2 text-sm">
                <span className="inline-flex flex-wrap items-center gap-1">
                  {person.userNm || UNKNOWN_USER}
                  {person.deptNm ? ` · ${person.deptNm}` : ''}
                  <AbsenceBadge absent={person.absent} />
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`${person.userNm || UNKNOWN_USER} 참조자에서 제외`}
                  onClick={() => onToggleReferee(person, false)}
                >
                  제외
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            {isResubmission ? '이번 차수에 지정할 참조자가 없습니다.' : '참조자를 지정하지 않았습니다.'}
          </p>
        )}
        {earlierReferees.length > 0 && (
          <div className="space-y-1 rounded-md border border-dashed border-border p-3 text-sm">
            <p>
              {notifies
                ? '이번 차수에 지정하지 않았지만 이 문서를 계속 읽는 참조자입니다. 다시 지정하면 이번 차수의 최종 결과 알림도 갑니다(참조 알림을 끈 사람 제외).'
                : '이번 차수에 지정하지 않았지만 이 문서를 계속 읽는 참조자입니다.'}
            </p>
            <ul aria-label="계속 읽는 이전 참조자" className="space-y-1">
              {earlierReferees.map((person) => (
                <li key={person.userId} className="flex items-center justify-between gap-2">
                  <span>
                    {person.userNm || UNKNOWN_USER}
                    {person.deptNm ? ` · ${person.deptNm}` : ''}
                    {person.atrzCycl ? ` · ${person.atrzCycl}차 지정` : ''}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`${person.userNm || UNKNOWN_USER} 이번 차수 참조자로 다시 지정`}
                    disabled={lineIds.includes(person.userId ?? '')}
                    onClick={() =>
                      onToggleReferee(
                        {
                          esntlId: person.userId,
                          userNm: person.userNm || UNKNOWN_USER,
                          deptNm: person.deptNm ?? undefined,
                        },
                        true,
                      )
                    }
                  >
                    다시 지정
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Button
          ref={refereePickerButton}
          type="button"
          variant="outline"
          {...fieldProps('references')}
          aria-describedby={[
            fieldProps('references')['aria-describedby'],
            'approval-referee-help',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-expanded={refereePickerOpen}
          disabled={!refereePickerOpen && refereeTotal >= REFERENCE_LIMIT}
          onClick={onToggleRefereePicker}
        >
          <UserPlus aria-hidden="true" />
          {referees.length ? '참조자 추가' : '참조자 선택'}
        </Button>
        {refereePickerOpen && (
          <ApproverInlinePicker
            variant="reference"
            stageLabel="참조자"
            selectedIds={refereeIds}
            blockedReasons={new Map(lineIds.map((id) => [id, '결재선에 있습니다'] as const))}
            selfId={ownUserId}
            remaining={REFERENCE_LIMIT - refereeTotal}
            uncountedIds={existingRefereeIds}
            onToggle={onToggleReferee}
            onClose={onCloseRefereePicker}
          />
        )}
        <p className="text-sm text-muted-foreground">
          참조자 {refereeTotal}/{REFERENCE_LIMIT}명{earlierReferees.length > 0 ? ` · 이번 차수 ${referees.length}명` : ''}
        </p>
        {renderFieldError('references')}
      </section>
      <p role="status" aria-live="polite" className="text-sm text-foreground">{notice}</p>
    </>
  );
}
