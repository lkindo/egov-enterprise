'use client';

import React from 'react';
import { mergeAttributes, useEditor, useEditorState, EditorContent, type AnyExtension, type Editor, type EditorOptions } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';
import { getRichTextTableExtension, registerRichTextTableExtension } from './tiptap-table-cache';
import { LazyChunkAlert } from './lazy-chunk';
import { 
  List, ListOrdered, 
  Heading1, Heading2, Quote, 
  Link as LinkIcon, Image as ImageIcon, Video,
  Undo, Redo, Bold, Italic, Underline, Strikethrough,
  Type, AlignLeft, AlignCenter, AlignRight, AlignJustify
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { RICH_TEXT_CONTENT_CLASSES, RICH_TEXT_TABLE_CLASSES } from '@/lib/rich-text-styles';
import { RichTextTableTools } from './RichTextTableTools';
import { BoardMediaNode, RichTextMediaContext, type RichTextMediaOptions } from './RichTextMedia';
import DOMPurify from 'isomorphic-dompurify';

const ALLOWED_RICH_TEXT_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);
const PROTOCOL_LESS_HOST_PORT_PATTERN = /^([^:@/?#]+\.[^:@/?#]+):(\d{1,5})$/;

function countEditorWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function isAllowedRichTextHtmlHref(url: string): boolean {
  if (/[\u0000-\u001f\u007f-\u009f\\]/.test(url)) {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  const compact = trimmed.replace(/\s+/g, '');
  if (!compact || compact.startsWith('//')) {
    return false;
  }
  const beforeDelimiter = trimmed.split(/[/?#]/, 1)[0] ?? '';
  if (!beforeDelimiter.includes(':')) {
    return true;
  }
  if (/\s/.test(beforeDelimiter)) {
    return false;
  }
  try {
    const { protocol } = new URL(trimmed);
    return ALLOWED_RICH_TEXT_LINK_PROTOCOLS.has(protocol);
  } catch {
    return false;
  }
}

export function isAllowedRichTextLinkUri(
  url: string,
  ctx?: { defaultProtocol?: string },
): boolean {
  if (isAllowedRichTextHtmlHref(url)) {
    return true;
  }
  if (/[\u0000-\u001f\u007f-\u009f\\]/.test(url)) {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return false;
  }
  const beforeDelimiter = trimmed.split(/[/?#]/, 1)[0] ?? '';
  const hostPortMatch = PROTOCOL_LESS_HOST_PORT_PATTERN.exec(beforeDelimiter);
  if (!hostPortMatch) {
    return false;
  }
  const port = Number(hostPortMatch[2]);
  if (port < 1 || port > 65535) {
    return false;
  }
  const fallbackProtocol = ctx?.defaultProtocol === 'https' ? 'https' : 'http';
  try {
    const parsed = new URL(`${fallbackProtocol}://${trimmed}`);
    return ALLOWED_RICH_TEXT_LINK_PROTOCOLS.has(parsed.protocol) && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function stripDisallowedLinkHrefs(html: string): string {
  if (typeof document === 'undefined') {
    return html;
  }
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('a[href]').forEach((anchor) => {
    const rawHref = anchor.getAttribute('href');
    if (rawHref === null || !isAllowedRichTextHtmlHref(rawHref)) {
      anchor.removeAttribute('href');
    }
  });
  return template.innerHTML;
}

const SafeRichTextLink = Link.extend({
  parseHTML() {
    return [{
      tag: 'a[href]',
      getAttrs: (dom) => {
        const href = typeof dom === 'string' ? null : dom.getAttribute('href');
        if (!href || !isAllowedRichTextHtmlHref(href)) return false;
        return null;
      },
    }];
  },
  renderHTML({ HTMLAttributes }) {
    const href = typeof HTMLAttributes.href === 'string' ? String(HTMLAttributes.href) : '';
    const safeAttrs = isAllowedRichTextHtmlHref(href)
      ? HTMLAttributes
      : Object.fromEntries(Object.entries(HTMLAttributes).filter(([key]) => key !== 'href'));
    return ['a', mergeAttributes(this.options.HTMLAttributes, safeAttrs), 0];
  },
  addCommands() {
    const parent = this.parent?.();
    return {
      ...parent,
      setLink: (attributes) => (props) => {
        if (!isAllowedRichTextHtmlHref(attributes.href)) return false;
        return parent?.setLink?.(attributes)(props) ?? false;
      },
      toggleLink: (attributes) => (props) => {
        if (attributes?.href && !isAllowedRichTextHtmlHref(attributes.href)) return false;
        return parent?.toggleLink?.(attributes)(props) ?? false;
      },
    };
  },
});

export interface RichTextEditorProps extends Pick<
  React.AriaAttributes,
  'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'aria-invalid' | 'aria-required' | 'aria-errormessage'
> {
  id?: string;
  name?: string;
  'data-form-field-name'?: string;
  value: string;
  onChange: (content: string) => void;
  placeholder?: string;
  className?: string;
  enableTables?: boolean;
  tableExtension?: AnyExtension;
  tableLoader?: () => Promise<typeof import('./tiptap-table-extensions')>;
  media?: RichTextMediaOptions;
  readOnly?: boolean;
}

function buildEditableAttributes({
  id,
  placeholder,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  ariaInvalid,
  ariaRequired,
  ariaErrorMessage,
  name,
  formFieldName,
  enableTables,
}: {
  id?: string;
  placeholder?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  ariaInvalid?: React.AriaAttributes['aria-invalid'];
  ariaRequired?: React.AriaAttributes['aria-required'];
  ariaErrorMessage?: React.AriaAttributes['aria-errormessage'];
  name?: string;
  formFieldName?: string;
  enableTables: boolean;
}): Record<string, string> {
  return {
    class: cn(
      RICH_TEXT_CONTENT_CLASSES,
      'min-h-[400px] focus-visible:outline-hidden p-10 font-sans text-lg focus:ring-0',
      enableTables && RICH_TEXT_TABLE_CLASSES,
    ),
    role: 'textbox',
    'aria-multiline': 'true',
    ...(id ? { id } : {}),
    ...(placeholder ? { 'aria-placeholder': placeholder } : {}),
    ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
    ...(ariaLabelledBy ? { 'aria-labelledby': ariaLabelledBy } : {}),
    ...(ariaDescribedBy ? { 'aria-describedby': ariaDescribedBy } : {}),
    ...(ariaInvalid !== undefined ? { 'aria-invalid': String(ariaInvalid) } : {}),
    ...(ariaRequired !== undefined ? { 'aria-required': String(ariaRequired) } : {}),
    ...(ariaErrorMessage ? { 'aria-errormessage': ariaErrorMessage } : {}),
    ...(name ? { name } : {}),
    ...(formFieldName ? { 'data-form-field-name': formFieldName } : {}),
  };
}

function insertMediaFiles(
  editor: Editor | null,
  media: RichTextMediaOptions | undefined,
  readOnly: boolean,
  files: File[],
  position?: number,
) {
  if (!editor || !media || readOnly || media.disabled) return;
  const references = media.onAddFiles(files);
  if (references.length === 0) return;
  const content = [...references.map((attrs) => ({ type: 'boardMedia', attrs })), { type: 'paragraph' }];
  editor.chain().focus().insertContentAt(position ?? editor.state.selection.from, content).run();
}

export default function RichTextEditor({
  enableTables = false,
  tableExtension,
  tableLoader,
  ...rest
}: RichTextEditorProps) {
  const [loadedTableExtension, setLoadedTableExtension] = React.useState<AnyExtension | null>(
    () => tableExtension ?? getRichTextTableExtension(),
  );
  const [tableLoadError, setTableLoadError] = React.useState(false);
  const [tableRetryCount, setTableRetryCount] = React.useState(0);
  const [retryRequested, setRetryRequested] = React.useState(false);
  const resolvedTableExtension = enableTables
    ? (tableExtension ?? loadedTableExtension ?? getRichTextTableExtension())
    : null;

  React.useEffect(() => {
    if (!enableTables || resolvedTableExtension) return;
    let active = true;
    const load = tableLoader ? tableLoader() : import('./tiptap-table-extensions');
    void load
      .then((mod) => {
        const ext = mod.createRichTextTableExtension();
        registerRichTextTableExtension(ext);
        if (active) {
          setTableLoadError(false);
          setLoadedTableExtension(() => ext);
        }
      })
      .catch(() => {
        if (active) setTableLoadError(true);
      });
    return () => { active = false; };
  }, [enableTables, resolvedTableExtension, tableRetryCount, tableLoader]);

  if (enableTables && !resolvedTableExtension) {
    if (tableLoadError) {
      return (
        <LazyChunkAlert
          message="표 편집 기능을 불러오지 못했습니다."
          autoFocusRetry={retryRequested}
          onRetry={() => {
            setRetryRequested(true);
            setTableLoadError(false);
            setTableRetryCount((count) => count + 1);
          }}
        />
      );
    }
    return (
      <div
        role="status"
        className="rounded-md border border-input bg-muted/20 p-4 text-sm text-muted-foreground"
      >
        에디터 표 기능을 불러오는 중입니다…
      </div>
    );
  }

  return (
    <RichTextEditorInstance
      {...rest}
      enableTables={enableTables}
      resolvedTableExtension={resolvedTableExtension}
      autoFocusOnReady={retryRequested}
    />
  );
}

function RichTextEditorInstance({
  value,
  onChange,
  placeholder,
  className,
  id,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  'aria-required': ariaRequired,
  'aria-errormessage': ariaErrorMessage,
  name,
  'data-form-field-name': formFieldName,
  enableTables,
  resolvedTableExtension,
  autoFocusOnReady = false,
  media,
  readOnly = false,
}: Omit<RichTextEditorProps, 'enableTables' | 'tableExtension' | 'tableLoader'> & {
  enableTables: boolean;
  resolvedTableExtension: AnyExtension | null;
  autoFocusOnReady?: boolean;
}) {
  const imageInput = React.useRef<HTMLInputElement>(null);
  const videoInput = React.useRef<HTMLInputElement>(null);
  const mediaContext = React.useMemo(() => media ? { ...media, readOnly } : undefined, [media, readOnly]);
  const hasMedia = Boolean(media);
  const editableAttributes = React.useMemo(() => buildEditableAttributes({
    id,
    placeholder,
    ariaLabel,
    ariaLabelledBy,
    ariaDescribedBy,
    ariaInvalid,
    ariaRequired,
    ariaErrorMessage,
    name,
    formFieldName,
    enableTables,
  }), [
    id,
    placeholder,
    ariaLabel,
    ariaLabelledBy,
    ariaDescribedBy,
    ariaInvalid,
    ariaRequired,
    ariaErrorMessage,
    name,
    formFieldName,
    enableTables,
  ]);
  const mediaInteractionRef = React.useRef<{
    editor: Editor | null;
    media?: RichTextMediaOptions;
    readOnly: boolean;
  }>({ editor: null, media, readOnly });
  const editorProps = React.useMemo<EditorOptions['editorProps']>(() => ({
    attributes: editableAttributes,
    handleDrop: (view, event, _slice, moved) => {
      const current = mediaInteractionRef.current;
      if (!current.media || moved || !event.dataTransfer?.files.length) return false;
      event.preventDefault();
      if (!current.readOnly) {
        insertMediaFiles(
          current.editor,
          current.media,
          current.readOnly,
          Array.from(event.dataTransfer.files),
          view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos,
        );
      }
      return true;
    },
    handlePaste: (_view, event) => {
      const current = mediaInteractionRef.current;
      if (!current.media || !event.clipboardData?.files.length) return false;
      event.preventDefault();
      if (!current.readOnly) {
        insertMediaFiles(
          current.editor,
          current.media,
          current.readOnly,
          Array.from(event.clipboardData.files),
        );
      }
      return true;
    },
    transformPastedHTML: (html: string) => DOMPurify.sanitize(stripDisallowedLinkHrefs(html), {
      FORBID_TAGS: hasMedia
        ? ['img', 'video', 'audio', 'source', 'iframe', 'object', 'embed', 'script', 'style', 'form', 'input', 'textarea', 'select', 'button', 'svg', 'math']
        : ['iframe', 'object', 'embed', 'script', 'style', 'form', 'input', 'textarea', 'select', 'button', 'svg', 'math'],
    }),
  }), [editableAttributes, hasMedia]);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3],
        },
        link: false,
      }),
      SafeRichTextLink.configure({
        openOnClick: false,
        isAllowedUri: isAllowedRichTextLinkUri,
        HTMLAttributes: {
          class: 'text-primary underline decoration-primary/30 underline-offset-4 cursor-pointer',
        },
      }),
      Image.configure({
        inline: true,
        allowBase64: true,
      }),
      TextAlign.configure({
        types: ['heading', 'paragraph'],
      }),
      ...(enableTables && resolvedTableExtension ? [resolvedTableExtension] : []),
      ...(hasMedia ? [BoardMediaNode] : []),
    ],
    content: value,
    immediatelyRender: false,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML());
    },
    editorProps,
  }, [enableTables, Boolean(resolvedTableExtension), hasMedia]);

  const didAutoFocusRef = React.useRef(false);
  React.useEffect(() => {
    if (autoFocusOnReady && editor && !didAutoFocusRef.current) {
      didAutoFocusRef.current = true;
      editor.commands.focus(undefined, { scrollIntoView: false });
    }
  }, [autoFocusOnReady, editor]);

  function addMedia(files: File[], position?: number) {
    insertMediaFiles(editor, media, readOnly, files, position);
  }

  React.useEffect(() => {
    mediaInteractionRef.current = { editor, media, readOnly };
  }, [editor, media, readOnly]);

  React.useEffect(() => {
    // Explicit extension dependencies preserve the editor instance; keep DOM handlers
    // synchronized with stabilized attributes, media presence, and editability.
    editor?.setOptions({ editorProps, editable: !readOnly });
  }, [editor, editorProps, readOnly]);

  // Tiptap 3 does not rerender useEditor on selection changes by default.
  useEditorState({ editor, selector: ({ transactionNumber }) => transactionNumber });

  const lastSyncedValue = React.useRef<string | null>(null);

  // Initial content is already parsed by useEditor. Reapplying normalized HTML
  // (including '' -> <p></p>) would create an undo step before the user edits.
  // useEditor creates the instance in an effect with this render's value, so record that value
  // even while editor is still null: a parent effect may replace it before the instance arrives.
  React.useEffect(() => {
    const previous = lastSyncedValue.current;
    lastSyncedValue.current = value;
    if (editor && previous !== null && previous !== value && value !== editor.getHTML()) {
      editor.commands.setContent(value, { emitUpdate: false });
    }
  }, [value, editor]);

  if (!editor) return null;

  return (
    <div className={cn("relative group border-2 border-border/50 rounded-lg bg-card dark:bg-muted/10 overflow-hidden transition-all focus-within:border-ring focus-within:shadow-2xl focus-within:shadow-primary/5", className)}>
      
      {/* --- Top Persistent Toolbar --- */}
      <div
        role="toolbar"
        aria-label="문서 서식 도구"
        onKeyDown={handleToolbarNavigation}
        className="flex items-center flex-wrap gap-2 p-4 bg-muted dark:bg-muted/20 border-b border-border/50 relative z-20"
      >
        <fieldset disabled={readOnly} className="contents">
        <ToolbarGroup>
          <ToolbarButton label="실행 취소" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()} icon={<Undo size={18} />} />
          <ToolbarButton label="다시 실행" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()} icon={<Redo size={18} />} />
        </ToolbarGroup>

        <ToolbarDivider />

        <ToolbarGroup>
          <ToolbarButton label="굵게" onClick={() => editor.chain().focus().toggleBold().run()} active={editor.isActive('bold')} icon={<Bold size={18} />} />
          <ToolbarButton label="기울임" onClick={() => editor.chain().focus().toggleItalic().run()} active={editor.isActive('italic')} icon={<Italic size={18} />} />
          <ToolbarButton label="밑줄" onClick={() => editor.chain().focus().toggleUnderline().run()} active={editor.isActive('underline')} icon={<Underline size={18} />} />
          <ToolbarButton label="취소선" onClick={() => editor.chain().focus().toggleStrike().run()} active={editor.isActive('strike')} icon={<Strikethrough size={18} />} />
        </ToolbarGroup>

        <ToolbarDivider />

        <ToolbarGroup>
          <ToolbarButton 
            label="제목 1"
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} 
            active={editor.isActive('heading', { level: 1 })} 
            icon={<Heading1 size={18} />} 
          />
          <ToolbarButton 
            label="제목 2"
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} 
            active={editor.isActive('heading', { level: 2 })} 
            icon={<Heading2 size={18} />} 
          />
          <ToolbarButton 
            label="본문"
            onClick={() => editor.chain().focus().setParagraph().run()} 
            active={editor.isActive('paragraph')} 
            icon={<Type size={18} />} 
          />
        </ToolbarGroup>

        <ToolbarDivider />

        <ToolbarGroup>
          <ToolbarButton 
            label="글머리 기호 목록"
            onClick={() => editor.chain().focus().toggleBulletList().run()} 
            active={editor.isActive('bulletList')} 
            icon={<List size={18} />} 
          />
          <ToolbarButton 
            label="번호 목록"
            onClick={() => editor.chain().focus().toggleOrderedList().run()} 
            active={editor.isActive('orderedList')} 
            icon={<ListOrdered size={18} />} 
          />
          <ToolbarButton 
            label="인용문"
            onClick={() => editor.chain().focus().toggleBlockquote().run()} 
            active={editor.isActive('blockquote')} 
            icon={<Quote size={18} />} 
          />
        </ToolbarGroup>

        <ToolbarDivider />
        
        <ToolbarGroup>
          <ToolbarButton 
            label="왼쪽 정렬"
            onClick={() => editor.chain().focus().setTextAlign('left').run()} 
            active={editor.isActive({ textAlign: 'left' })} 
            icon={<AlignLeft size={18} />} 
          />
          <ToolbarButton 
            label="가운데 정렬"
            onClick={() => editor.chain().focus().setTextAlign('center').run()} 
            active={editor.isActive({ textAlign: 'center' })} 
            icon={<AlignCenter size={18} />} 
          />
          <ToolbarButton 
            label="오른쪽 정렬"
            onClick={() => editor.chain().focus().setTextAlign('right').run()} 
            active={editor.isActive({ textAlign: 'right' })} 
            icon={<AlignRight size={18} />} 
          />
          <ToolbarButton 
            label="양쪽 정렬"
            onClick={() => editor.chain().focus().setTextAlign('justify').run()} 
            active={editor.isActive({ textAlign: 'justify' })} 
            icon={<AlignJustify size={18} />} 
          />
        </ToolbarGroup>

        <ToolbarDivider />

        <ToolbarGroup>
          <ToolbarButton label="링크 삽입 (현재 사용할 수 없음)" disabled icon={<LinkIcon size={18} />} />
          {media ? <>
            <ToolbarButton label="이미지 삽입" disabled={media.disabled} onClick={() => imageInput.current?.click()} icon={<ImageIcon size={18} />} />
            <ToolbarButton label="영상 삽입" disabled={media.disabled} onClick={() => videoInput.current?.click()} icon={<Video size={18} />} />
            <input ref={imageInput} type="file" accept=".jpg,.jpeg,.png,.gif,.bmp" multiple hidden aria-label="본문 이미지 파일" onChange={(event) => {
              addMedia(Array.from(event.target.files ?? [])); event.target.value = '';
            }} />
            <input ref={videoInput} type="file" accept=".mp4,.webm" multiple hidden aria-label="본문 영상 파일" onChange={(event) => {
              addMedia(Array.from(event.target.files ?? [])); event.target.value = '';
            }} />
          </> : <ToolbarButton label="이미지 삽입 (현재 사용할 수 없음)" disabled icon={<ImageIcon size={18} />} />}
        </ToolbarGroup>
        {enableTables && (
          <ToolbarGroup>
            <RichTextTableTools editor={editor} readOnly={readOnly} />
          </ToolbarGroup>
        )}
        </fieldset>
      </div>

      {media && <p className="px-4 py-2 text-sm text-muted-foreground">이미지·영상을 본문에 끌어 놓거나 삽입 버튼으로 선택하세요. 게시글을 저장할 때 함께 업로드됩니다.</p>}

      {/* --- Scrollable Content Area --- */}
      <div className="relative overflow-y-auto max-h-[600px] bg-gradient-to-b from-transparent to-muted/30">
        <RichTextMediaContext.Provider value={mediaContext}>
          <EditorContent editor={editor} />
        </RichTextMediaContext.Provider>
      </div>

      {/* --- Footer Status --- */}
      <div className="px-8 py-4 bg-muted/50 dark:bg-muted/30 border-t border-border/50 flex items-center justify-between">
        <span className="text-xs font-bold tracking-widest text-muted-foreground uppercase">서식 있는 텍스트 편집기</span>
        <div className="text-xs font-bold text-muted-foreground uppercase tracking-widest whitespace-nowrap">
          {(editor.storage as { characterCount?: { words?: () => number } } | undefined)?.characterCount?.words?.() ?? countEditorWords(editor.getText?.() ?? '')}단어
        </div>
      </div>
    </div>
  );
}

// --- Internal Helper Components ---

interface ToolbarButtonProps {
  label: string;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  icon: React.ReactNode;
  className?: string;
}

function ToolbarButton({ label, onClick, active, disabled = false, icon, className }: ToolbarButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      title={label}
      size="icon"
      className={cn(
        "rounded-lg transition-all duration-300",
        active 
          ? "bg-primary text-primary-foreground shadow-lg shadow-primary/20 scale-110"
          : "hover:bg-primary/10 hover:text-primary text-muted-foreground",
        className
      )}
    >
      {icon}
    </Button>
  );
}

function ToolbarGroup({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center gap-1.5 p-1 bg-card dark:bg-muted/40 rounded-lg border border-border/40 shadow-sm">{children}</div>;
}

function ToolbarDivider() {
  return <div className="w-[1px] h-6 bg-border/60 mx-1 hidden sm:block" />;
}

function handleToolbarNavigation(event: React.KeyboardEvent<HTMLDivElement>) {
  // Popover content is a portal: its form controls keep their own keyboard behavior.
  if (!(event.target instanceof HTMLButtonElement) || !event.currentTarget.contains(event.target)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  const index = buttons.indexOf(event.target);
  if (index < 0) return;
  let next: number;
  switch (event.key) {
    case 'ArrowRight': next = (index + 1) % buttons.length; break;
    case 'ArrowLeft': next = (index - 1 + buttons.length) % buttons.length; break;
    case 'Home': next = 0; break;
    case 'End': next = buttons.length - 1; break;
    default: return;
  }
  // 현재 단추가 목록에 있으므로 목록은 비지 않았고 next 는 [0, 길이 - 1] 안이다 — 검사는 타입만 좁힌다.
  const nextButton = buttons[next];
  if (!nextButton) return;
  event.preventDefault();
  nextButton.focus();
}
