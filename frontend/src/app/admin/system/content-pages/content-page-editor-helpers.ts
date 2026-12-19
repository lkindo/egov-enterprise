import { sameCmsDocument, type CmsDocument } from '@/lib/cms/document';
import type { CmsPageMenuLinks } from '@/lib/cms/page-menu-links';
import type { CmsPageDetail } from '@/services/business/cms/CmsService';

export interface Draft {
  contsPathNm: string;
  contsTtl: string;
  contsExpln: string;
  document: CmsDocument;
}

export type PendingAction = 'save' | 'overwrite' | 'unpublish' | 'archive' | 'unarchive' | 'home' | 'delete';

/** 저장을 부른 곳. 게시 대화상자의 '저장하고 게시' 면 실패했을 때 게시하지 않았다는 것까지 알린다. */
export type SaveContext = 'editor' | 'publish' | 'overwrite';

export const MENUS_ROUTE = '/admin/system/menus';

export const STATE_MESSAGES = {
  unpublish: '게시를 중지했습니다. 사용자에게 더 이상 보이지 않습니다.',
  archive: '페이지를 보관했습니다.',
  unarchive: '보관을 해제했습니다. 다시 게시하기 전까지 사용자에게 보이지 않습니다.',
} as const;

export const draftOf = (detail: CmsPageDetail): Draft => ({
  contsPathNm: detail.contsPathNm ?? '',
  contsTtl: detail.contsTtl ?? '',
  contsExpln: detail.contsExpln ?? '',
  document: detail.document,
});

export const sameDraft = (left: Draft, right: Draft) => left.contsPathNm === right.contsPathNm
  && left.contsTtl.trim() === right.contsTtl.trim() && left.contsExpln.trim() === right.contsExpln.trim()
  && sameCmsDocument(left.document, right.document);

export const fieldValues = (value: Draft) => ({
  contsTtl: value.contsTtl,
  contsPathNm: value.contsPathNm,
  contsExpln: value.contsExpln,
});

/** 다음 그림 뒤에 한다. 대화상자를 닫은 직후면 대화상자가 포커스를 되돌린 다음 차례에 한다(되돌림이 옮긴 포커스를 덮지 않게). */
export function later(run: () => void, afterDialog = false) {
  const step = afterDialog ? () => { window.setTimeout(run, 0); } : run;
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(step);
  else window.setTimeout(step, 0);
}

/**
 * 이 페이지를 가리키는 메뉴 안내 — 게시 중지·보관·파기 확인에 넣는다. 활성 메뉴의 수와 위치를 말하고, 판정할 수 없으면(권한 없음·
 * 조회 실패·확인 중) 메뉴가 남는다는 일반 문구를 쓴다 — 메뉴가 없다고 추정하지 않는다.
 */
export function menuNoteOf(links: CmsPageMenuLinks | null): string {
  if (links?.status !== 'ready') return '이 페이지로 가는 메뉴는 그대로 남으니 메뉴 관리에서 정리해 주세요.';
  const active = links.links.filter((link) => link.exposure.kind !== 'inactive');
  if (active.length === 0) return '이 페이지를 가리키는 활성 메뉴는 없습니다.';
  const shown = active.slice(0, 3).map((link) => link.path.join(' › ')).join(', ');
  const rest = active.length > 3 ? ` 외 ${active.length - 3}개` : '';
  return `이 페이지를 가리키는 메뉴 ${active.length}개(${shown}${rest})는 그대로 남습니다 — 메뉴 관리에서 정리하세요.`;
}

/** 업무 홈 소개로 두면 업무 홈의 카드를 아래로 밀 만한 문서인가 — 영역이 많거나 이미지가 있다. */
export const isLongIntro = (document: CmsDocument) => document.sections.length >= 3
  || document.sections.some((section) => section.cells.some((cell) => cell.kind === 'image' && cell.atchFileSn > 0));
