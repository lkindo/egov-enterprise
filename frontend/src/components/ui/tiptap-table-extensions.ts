import type { Extensions } from '@tiptap/react';
import { TableCell, TableHeader, TableKit } from '@tiptap/extension-table';

/** 서버 검증기(CmsDocumentValidator)의 표 칸 중첩 규칙. */
export const CMS_CELL_CONTENT = '(paragraph | bulletList | orderedList)+';

export function createRichTextTableExtension() {
  return TableKit;
}

export function createCmsTableExtensions(): Extensions {
  return [
    TableKit.configure({ table: { resizable: true, cellMinWidth: 72 }, tableCell: false, tableHeader: false }),
    TableCell.extend({ content: CMS_CELL_CONTENT }),
    TableHeader.extend({ content: CMS_CELL_CONTENT }),
  ];
}
