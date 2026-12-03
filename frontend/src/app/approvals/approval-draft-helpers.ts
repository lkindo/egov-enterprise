import { INELIGIBLE_REASONS, REFERENCE_INELIGIBLE_REASONS } from './ApproverInlinePicker';
import {
  UNKNOWN_USER,
  savedAtLabel,
  temporaryDraftLabel,
  type LineSuggestion,
  type StageEditor,
} from './ApprovalSavedLinesPanel';
import type { UserSearchResult } from '@/services/business/user/UserSearchService';
import type {
  ApprovalStageRequest,
  ApprovalTemporaryDraft,
  ApprovalTemporaryDraftReference,
  ApproverProfile,
} from '@/services/business/user/approval/ApprovalUserService';

export function buildBlockedApproverMessage(
  profiles: readonly ApproverProfile[],
  stages: readonly StageEditor[],
): string {
  const blocked = profiles.filter((profile) => !profile.eligible);
  if (blocked.length === 0) return '';
  const names = new Map(
    stages.flatMap((stage) => stage.users).map((person) => [person.esntlId, person.userNm]),
  );
  const formatted = blocked
    .map(
      (profile) =>
        `${profile.userNm || names.get(profile.esntlId) || profile.esntlId}(${INELIGIBLE_REASONS[profile.ineligibleReason ?? ''] ?? '확인 필요'})`,
    )
    .join(', ');
  return `결재자로 지정할 수 없는 사람이 있습니다: ${formatted}. ‘이전’ 으로 돌아가 결재선을 고쳐 주세요.`;
}

export function buildBlockedRefereeMessage(
  profiles: readonly ApproverProfile[],
  referees: readonly UserSearchResult[],
): string {
  const blocked = profiles.filter((profile) => !profile.referenceEligible);
  if (blocked.length === 0) return '';
  const names = new Map(referees.map((person) => [person.esntlId, person.userNm]));
  const formatted = blocked
    .map(
      (profile) =>
        `${profile.userNm || names.get(profile.esntlId) || UNKNOWN_USER}(${REFERENCE_INELIGIBLE_REASONS[profile.referenceIneligibleReason ?? ''] ?? '확인 필요'})`,
    )
    .join(', ');
  return `참조자로 지정할 수 없는 사람이 있습니다: ${formatted}. ‘이전’ 으로 돌아가 참조자에서 빼 주세요.`;
}

export function mapLineStagesForEditor(
  line: Pick<LineSuggestion, 'stages'>,
  ownEsntlId: string | undefined,
  allocateKey: () => number,
): StageEditor[] {
  return (line.stages ?? []).map((stage) => ({
    key: allocateKey(),
    kind: (stage.kind === 'AGREEMENT' ? 'AGREEMENT' : 'APPROVAL') as ApprovalStageRequest['kind'],
    users: (stage.approvers ?? [])
      .filter((person) => person.esntlId && person.esntlId !== ownEsntlId)
      .map((person) => ({
        esntlId: person.esntlId,
        userNm: person.userNm,
        deptNm: person.deptNm,
      })),
  }));
}

export function parseTemporaryDraftForEditor(
  draft: ApprovalTemporaryDraft & ApprovalTemporaryDraftReference,
  allocateKey: () => number,
): {
  stages: StageEditor[];
  referees: UserSearchResult[];
  notice: string;
} {
  const nextStages: StageEditor[] = (draft.stages ?? []).map((stage) => {
    const kind = stage.kind;
    if (kind !== 'APPROVAL' && kind !== 'AGREEMENT') {
      throw new Error('임시저장의 결재 단계 유형을 확인할 수 없습니다. 다시 불러와 주세요.');
    }
    return {
      key: allocateKey(),
      kind,
      users: (stage.approvers ?? []).map((person) => ({
        esntlId: person.esntlId,
        userNm: person.userNm || UNKNOWN_USER,
        deptNm: person.deptNm ?? undefined,
        absent: person.absent ?? undefined,
      })),
    };
  });
  const blocked = (draft.stages ?? [])
    .flatMap((stage) => stage.approvers ?? [])
    .filter((person) => person.eligible === false);
  // 참조자도 지금 자격(사용 중·결재 조회 권한)과 함께 온다(D4). 지정할 수 없는 사람은 이름 대신 사유를 밝힌다.
  const nextReferees: UserSearchResult[] = (draft.references ?? [])
    .filter((person) => person.esntlId)
    .map((person) => ({
      esntlId: person.esntlId,
      userNm: person.userNm || UNKNOWN_USER,
      deptNm: person.deptNm ?? undefined,
      absent: person.absent ?? undefined,
    }));
  const blockedReferees = (draft.references ?? []).filter(
    (person) => person.referenceEligible === false,
  );
  const blockedRefereeNotice =
    blockedReferees.length > 0
      ? ` 참조자로 지정할 수 없는 사람이 있습니다: ${blockedReferees
          .map(
            (person) =>
              `${person.userNm || UNKNOWN_USER}(${REFERENCE_INELIGIBLE_REASONS[person.referenceIneligibleReason ?? ''] ?? '확인 필요'})`,
          )
          .join(', ')}. 참조자에서 빼 주세요.`
      : '';
  const notice =
    blocked.length > 0
      ? `‘${temporaryDraftLabel(draft)}’ 임시저장을 불러왔습니다. 결재자로 지정할 수 없는 사람이 있습니다: ${blocked
          .map(
            (person) =>
              `${person.userNm || UNKNOWN_USER}(${INELIGIBLE_REASONS[person.ineligibleReason ?? ''] ?? '확인 필요'})`,
          )
          .join(', ')}. 결재선에서 빼고 다른 사람을 지정해 주세요.${blockedRefereeNotice}`
      : blockedReferees.length > 0
        ? `‘${temporaryDraftLabel(draft)}’ 임시저장을 불러왔습니다.${blockedRefereeNotice}`
        : `‘${temporaryDraftLabel(draft)}’ 임시저장을 불러왔습니다. 마지막 저장 ${savedAtLabel(draft.mdfcnDt) || '시각 미확인'}. 신청일은 저장하지 않아 오늘로 시작합니다.`;

  return {
    stages: nextStages.length > 0 ? nextStages : [{ key: allocateKey(), kind: 'APPROVAL', users: [] }],
    referees: nextReferees,
    notice,
  };
}

export function formatReqYmdForInput(reqYmd: string): string {
  return reqYmd.length === 8
    ? `${reqYmd.slice(0, 4)}-${reqYmd.slice(4, 6)}-${reqYmd.slice(6, 8)}`
    : '';
}
