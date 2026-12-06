import type * as React from 'react';
import {
  CMS_LAYOUT_LABELS,
  changeSectionLayout,
  createSection,
  newSectionId,
  withoutAttachments,
  type CmsDocument,
  type CmsLayout,
  type CmsSection,
} from '@/lib/cms/document';
import { focusDocumentLocation } from './content-page-issues';
import { later, type Draft } from './content-page-editor-helpers';

interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  variant?: 'destructive';
}

interface UseContentPageSectionsOptions {
  sections: CmsSection[];
  document: CmsDocument | null;
  rootRef: React.RefObject<HTMLDivElement | null>;
  updateDraft: (updater: (current: Draft) => Draft) => void;
  announce: (message: string) => void;
  toast: (message: string, type?: 'success' | 'error' | 'info' | 'loading') => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

export function useContentPageSections({
  sections,
  document,
  rootRef,
  updateDraft,
  announce,
  toast,
  confirm,
}: UseContentPageSectionsOptions) {
  const setDocument = (nextDocument: CmsDocument) => {
    updateDraft((current) => ({ ...current, document: nextDocument }));
  };

  /**
   * 영역 하나를 바꾼다 — 지금의 초안에서 영역 식별자로 찾아 바꾼다(함수형). 늦게 끝난 올리기처럼 렌더 뒤에 오는 변경이 그사이의 다른
   * 편집을 덮지 않고, 그사이 지운 영역을 되살리지 않는다.
   */
  const updateSection = (next: CmsSection) => {
    updateDraft((current) => ({
      ...current,
      document: {
        ...current.document,
        sections: current.document.sections.map((item) => (item.id === next.id ? next : item)),
      },
    }));
  };

  // 옮긴 영역의 같은 방향 이동 단추로 포커스를 둔다 — 끝에 닿아 비활성이면 반대 방향, 둘 다 없으면 그 영역의 첫 입력.
  //   선택자는 옮긴 영역 안에서만 찾는다(문서 전체의 첫 입력으로 튀지 않게).
  const focusMovedSection = (position: number, direction: -1 | 1) => later(() => {
    const root = rootRef.current?.querySelector<HTMLElement>(`[data-section-index="${position}"]`);
    if (!root) return;
    const same = direction < 0 ? 'up' : 'down';
    const other = direction < 0 ? 'down' : 'up';
    (root.querySelector<HTMLElement>(`button[data-move="${same}"]:not(:disabled)`)
      ?? root.querySelector<HTMLElement>(`button[data-move="${other}"]:not(:disabled)`)
      ?? root.querySelector<HTMLElement>('input:not(:disabled)'))?.focus();
  });

  const focusSectionStart = (position: number) => later(() => {
    focusDocumentLocation(rootRef.current, { section: position });
  });

  const moveSection = (index: number, direction: -1 | 1) => {
    if (!document) return;
    const next = [...sections];
    const [moved] = next.splice(index, 1);
    // 없는 위치면 아무것도 바꾸지 않는다 — 빈 칸을 문서에 끼워 넣지 않는다.
    if (moved === undefined) return;
    next.splice(index + direction, 0, moved);
    setDocument({ ...document, sections: next });
    const position = index + direction;
    announce(`${moved.label || '영역'}을(를) ${position + 1}번째로 옮겼습니다.`);
    focusMovedSection(position, direction);
  };

  const removeSection = async (index: number) => {
    const target = sections[index];
    if (target === undefined) return;
    const ok = await confirm({
      title: '영역 삭제',
      message: `${target.label || `${index + 1}번 영역`}과(와) 그 안의 내용 ${target.cells.length}칸을 초안에서 지웁니다. 저장하기 전에는 되돌릴 수 있습니다(변경 버리기).`,
      confirmText: '영역 삭제',
      variant: 'destructive',
    });
    if (!ok) return;
    // 확인을 기다리는 동안 다른 변경(늦게 끝난 올리기 등)이 왔을 수 있다 — 지금의 초안에서 이 영역만 뺀다.
    updateDraft((current) => ({
      ...current,
      document: {
        ...current.document,
        sections: current.document.sections.filter((item) => item.id !== target.id),
      },
    }));
    announce('영역을 지웠습니다.');
    focusSectionStart(Math.min(index, sections.length - 2));
  };

  const changeLayout = (index: number, layout: CmsLayout) => {
    if (!document) return;
    const result = changeSectionLayout(sections, index, layout);
    setDocument({ ...document, sections: result.sections });
    const message = result.moved > 0
      ? `${CMS_LAYOUT_LABELS[layout]}(으)로 바꾸고 넘친 내용 ${result.moved}칸을 아래 새 영역으로 옮겼습니다.`
      : `${CMS_LAYOUT_LABELS[layout]}(으)로 바꿨습니다.`;
    announce(message);
    if (result.moved > 0) toast(message, 'info');
  };

  const addSection = (layout: CmsLayout) => {
    if (!document) return;
    setDocument({ ...document, sections: [...sections, createSection(sections, layout)] });
    announce(`${CMS_LAYOUT_LABELS[layout]} 영역을 더했습니다.`);
    focusSectionStart(sections.length);
  };

  const insertBelow = (index: number, layout: CmsLayout) => {
    if (!document) return;
    const next = [...sections];
    next.splice(index + 1, 0, createSection(sections, layout));
    setDocument({ ...document, sections: next });
    announce(`${index + 2}번째에 ${CMS_LAYOUT_LABELS[layout]} 영역을 더했습니다.`);
    focusSectionStart(index + 1);
  };

  // 복제는 첨부를 뗀다 — 한 첨부는 한 곳에만 쓴다(같은 파일을 두 칸에 두면 저장이 거부된다). 새 식별자로 만들어 원본과 섞이지 않게 한다.
  const duplicateSection = (index: number) => {
    if (!document) return;
    const source = sections[index];
    if (source === undefined) return;
    const [stripped] = withoutAttachments({ schemaVersion: 1, sections: [source] }).sections;
    const copy: CmsSection = {
      ...(JSON.parse(JSON.stringify(stripped)) as CmsSection),
      id: newSectionId(sections),
      label: source.label ? `${source.label} (복제)`.slice(0, 80) : '',
    };
    const droppedFiles = source.cells.some((cell) => (cell.kind === 'image' && cell.atchFileSn > 0)
      || (cell.kind === 'files' && cell.items.length > 0));
    const next = [...sections];
    next.splice(index + 1, 0, copy);
    setDocument({ ...document, sections: next });
    const name = source.label || `${index + 1}번 영역`;
    announce(`${name}을(를) 바로 아래에 복제했습니다.`);
    if (droppedFiles) {
      toast(`${name}을(를) 복제했습니다. 이미지와 내려받기 파일은 한 곳에만 쓸 수 있어 복제하지 않았습니다. 복제한 영역에 다시 올려 주세요.`, 'info');
    }
    focusSectionStart(index + 1);
  };

  return {
    updateSection,
    moveSection,
    removeSection,
    changeLayout,
    addSection,
    insertBelow,
    duplicateSection,
  };
}
