import type { AnyExtension, Extensions } from '@tiptap/react';

let cachedRichTextTableExtension: AnyExtension | null = null;
let cachedCmsTableExtensions: Extensions | null = null;

export function getRichTextTableExtension(): AnyExtension | null {
  return cachedRichTextTableExtension;
}

export function registerRichTextTableExtension(extension: AnyExtension) {
  cachedRichTextTableExtension = extension;
}

export function getCmsTableExtensions(): Extensions | null {
  return cachedCmsTableExtensions;
}

export function registerCmsTableExtensions(extensions: Extensions) {
  cachedCmsTableExtensions = extensions;
}
