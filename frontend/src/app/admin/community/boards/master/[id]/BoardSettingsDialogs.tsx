'use client';

import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StandardModal } from '@/app/components/ui/standard-modal';
import type { BoardMenuLink, BoardMenuLinks } from '@/lib/board/board-menu-links';
import type { BoardMasterDetail } from '@/services/foundation/system/BoardAdminService';
import {
  FIELDS,
  menuExposureText,
  menuLinksUnavailable,
  type Draft,
  type FieldKey,
  type ImpactContext,
} from './board-settings-schema';

/** 연결 메뉴 목록 — 메뉴마다 위치·상태·보이는 그룹과 '메뉴 관리에서 열기'. */
function LinkedMenuList({ links, canOpenMenus, onOpen }: {
  links: readonly BoardMenuLink[];
  canOpenMenus: boolean;
  onOpen: (link: BoardMenuLink) => void;
}) {
  return (
    <div className="mt-2 space-y-2">
      <ul className="space-y-2">
        {links.map((link) => (
          <li key={link.menuNo} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-foreground">{link.path.join(' › ')}</span>
            <span className="text-muted-foreground">{menuExposureText(link.exposure)}</span>
            {canOpenMenus && (
              <Button type="button" variant="outline" size="sm" aria-label={`${link.menuNm} 메뉴를 메뉴 관리에서 열기`} onClick={() => onOpen(link)}>
                메뉴 관리에서 열기
              </Button>
            )}
          </li>
        ))}
      </ul>
      {!canOpenMenus && <p className="text-xs text-muted-foreground">메뉴를 고치려면 메뉴 관리를 열 권한(메뉴 조회)이 필요합니다.</p>}
    </div>
  );
}

export function BoardSettingsReviewDialog({
  baseline,
  draft,
  changes,
  changed,
  impactContext,
  policyWarnings,
  usage,
  menuLinks,
  linkedMenus,
  activeLinkedMenus,
  canOpenMenus,
  onOpenMenu,
  reviewOpen,
  onCloseReview,
  saving,
  handleSave,
}: {
  baseline: Record<FieldKey, string | number>;
  draft: Draft;
  changes: typeof FIELDS;
  changed: (key: FieldKey) => boolean;
  impactContext: ImpactContext;
  policyWarnings: readonly string[];
  usage: readonly string[];
  menuLinks: BoardMenuLinks | null;
  linkedMenus: readonly BoardMenuLink[];
  activeLinkedMenus: readonly BoardMenuLink[];
  canOpenMenus: boolean;
  onOpenMenu: (link: BoardMenuLink) => void;
  reviewOpen: boolean;
  onCloseReview: () => void;
  saving: boolean;
  handleSave: () => Promise<void>;
}) {
  const unavailableMenus = menuLinksUnavailable(menuLinks);
  return (
    <StandardModal
      isOpen={reviewOpen}
      onClose={() => { if (!saving) onCloseReview(); }}
      closeDisabled={saving}
      title="변경 내용 확인"
      maxWidth="3xl"
      footer={(
        <>
          <Button type="button" variant="outline" disabled={saving} onClick={onCloseReview}>돌아가기</Button>
          <Button type="button" disabled={saving} aria-busy={saving || undefined} onClick={() => void handleSave()}>
            {saving ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            {saving ? '저장 중…' : '설정 저장'}
          </Button>
        </>
      )}
    >
      <div className="space-y-3 pt-2">
        <div className="relative overflow-auto rounded-lg border border-border">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">바꿀 설정</caption>
            <thead className="bg-muted">
              <tr>{['항목', '현재', '변경 후', '영향'].map((title) => <th key={title} scope="col" className="p-3">{title}</th>)}</tr>
            </thead>
            <tbody>
              {changes.map((field) => (
                <tr key={field.key} className="border-t border-border">
                  <th scope="row" className="p-3 font-medium">{field.label}</th>
                  <td className="p-3">{field.format(baseline[field.key])}</td>
                  <td className="p-3">{field.format(draft[field.key])}</td>
                  <td className="p-3 text-muted-foreground">{field.impact?.(draft[field.key], baseline[field.key], impactContext) ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {draft.rsvtPstgPsbltyYn === 'Y' && baseline.rsvtPstgPsbltyYn !== 'Y' && (
          <p role="note" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-[length:var(--font-size-body)] text-foreground">
            예약 게시를 켜도 이미 있는 글은 바뀌지 않습니다. 예전에 기록용으로 남긴 미래 시작일 글은 그 시작일까지 이미 숨겨져 있습니다
            (전환 진단 대상). 그런 글을 바로 공개하려면 게시물 탭의 일정 바꾸기로 시작일을 당기세요.
          </p>
        )}
        {'prvtPstPlcyCd' in draft && draft.prvtPstPlcyCd !== baseline.prvtPstPlcyCd && policyWarnings.length > 0 && (
          <div role="note" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-[length:var(--font-size-body)]">
            <p className="font-medium text-foreground">바꾸는 비밀글 정책이 이 게시판의 쓰임과 맞지 않을 수 있습니다.</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">{policyWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          </div>
        )}
        {draft.useYn === 'N' && usage.length > 0 && (
          <div role="note" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-[length:var(--font-size-body)]">
            <p className="font-medium text-foreground">이 게시판을 앱이 직접 씁니다. 사용 안 함으로 바꾸면 아래에서 보이지 않습니다.</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">{usage.map((note) => <li key={note}>{note}</li>)}</ul>
          </div>
        )}
        {changed('useYn') && draft.useYn === 'N' && (
          <section aria-labelledby="board-settings-review-menus-closing" className="rounded-md border border-border p-3 text-[length:var(--font-size-body)]">
            <h3 id="board-settings-review-menus-closing" className="font-medium text-foreground">이 게시판을 가리키는 활성 메뉴</h3>
            {unavailableMenus !== null ? (
              <p role={menuLinks === null ? 'status' : undefined} className="mt-1 text-muted-foreground">{unavailableMenus}</p>
            ) : activeLinkedMenus.length === 0 ? (
              <p className="mt-1 text-muted-foreground">이 게시판을 가리키는 활성 메뉴가 없습니다.</p>
            ) : (
              <>
                <p className="mt-1 text-muted-foreground">
                  사용 안 함으로 바꿔도 아래 메뉴는 그대로 보입니다. 메뉴를 누른 이용자는 이 게시판을 열 수 없습니다. 메뉴는 메뉴 관리에서
                  따로 정리합니다 — 설정을 저장한 뒤 메뉴·접근 탭에서 열어도 됩니다.
                </p>
                <LinkedMenuList links={activeLinkedMenus} canOpenMenus={canOpenMenus} onOpen={onOpenMenu} />
              </>
            )}
          </section>
        )}
        {changed('bbsTtl') && linkedMenus.length > 0 && (
          <section aria-labelledby="board-settings-review-menus-renaming" className="rounded-md border border-border p-3 text-[length:var(--font-size-body)]">
            <h3 id="board-settings-review-menus-renaming" className="font-medium text-foreground">이름이 그대로 남는 연결 메뉴</h3>
            <p className="mt-1 text-muted-foreground">메뉴 이름도 바꾸려면 메뉴 관리에서 고칩니다.</p>
            <LinkedMenuList links={linkedMenus} canOpenMenus={canOpenMenus} onOpen={onOpenMenu} />
          </section>
        )}
      </div>
    </StandardModal>
  );
}

export function BoardSettingsPurgeDialog({
  detail,
  menuLinks,
  linkedMenus,
  canOpenMenus,
  onOpenMenu,
  purgeOpen,
  onClosePurge,
  deleting,
  handlePurge,
}: {
  detail: BoardMasterDetail;
  menuLinks: BoardMenuLinks | null;
  linkedMenus: readonly BoardMenuLink[];
  canOpenMenus: boolean;
  onOpenMenu: (link: BoardMenuLink) => void;
  purgeOpen: boolean;
  onClosePurge: () => void;
  deleting: boolean;
  handlePurge: () => Promise<void>;
}) {
  const unavailableMenus = menuLinksUnavailable(menuLinks);
  return (
    <StandardModal
      isOpen={purgeOpen}
      onClose={() => { if (!deleting) onClosePurge(); }}
      closeDisabled={deleting}
      title="게시판 영구 삭제"
      maxWidth="2xl"
      footer={(
        <>
          <Button type="button" variant="outline" disabled={deleting} onClick={onClosePurge}>취소</Button>
          <Button type="button" variant="destructive" disabled={deleting} aria-busy={deleting || undefined} onClick={() => void handlePurge()}>
            {deleting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            {deleting ? '게시판 영구 삭제 중…' : '영구 삭제'}
          </Button>
        </>
      )}
    >
      <div className="space-y-3 pt-2 text-[length:var(--font-size-body)]">
        <p className="text-foreground">[{detail.bbsTtl}] 게시판과 그 설정을 영구 삭제합니다. 되돌릴 수 없습니다.</p>
        <section aria-labelledby="board-settings-purge-menus" className="rounded-md border border-border p-3">
          <h3 id="board-settings-purge-menus" className="font-medium text-foreground">이 게시판을 가리키는 메뉴</h3>
          {unavailableMenus !== null ? (
            <p role={menuLinks === null ? 'status' : undefined} className="mt-1 text-muted-foreground">{unavailableMenus}</p>
          ) : linkedMenus.length === 0 ? (
            <p className="mt-1 text-muted-foreground">이 게시판을 가리키는 메뉴가 없습니다.</p>
          ) : (
            <>
              <p className="mt-1 text-muted-foreground">
                영구 삭제해도 아래 메뉴는 남아 없는 게시판을 가리킵니다. 먼저 메뉴 관리에서 정리하는 것이 좋습니다.
              </p>
              <LinkedMenuList links={linkedMenus} canOpenMenus={canOpenMenus} onOpen={onOpenMenu} />
            </>
          )}
        </section>
      </div>
    </StandardModal>
  );
}
