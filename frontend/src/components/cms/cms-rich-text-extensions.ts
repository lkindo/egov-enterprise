import { cmsRichTextCoreExtensions } from './CmsRichTextEditor';
import { createCmsTableExtensions } from '../ui/tiptap-table-extensions';

/** 콘텐츠 페이지 서식 본문의 전체 확장 목록(표 포함). 스키마 시험이 편집기와 같은 규칙을 검증한다. */
export function cmsRichTextExtensions() {
  return [
    ...cmsRichTextCoreExtensions(),
    ...createCmsTableExtensions(),
  ];
}
