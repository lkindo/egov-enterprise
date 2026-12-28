'use client';

import { useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { MessageCircle, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LazyChunkAlert, LocalChunkErrorBoundary, useLazyComponent } from '@/components/ui/lazy-chunk';
import { useAuth } from '@/contexts/AuthContext';

export const HELP_CHAT_DIALOG_ID = 'help-chat-dialog';

const subscribeNoop = () => () => {};
const getClientPortalRoot = () => document.body;
const getServerPortalRoot = () => null;

/**
 * 전역 우측 하단 매뉴얼 도우미 플로팅 런처.
 *
 * 헤더 위젯 슬롯을 통해 마운트되지만 실제 UI는 body 포털에 고정해
 * 도움말 모듈 제거 시 셸 파일을 수정하지 않고 함께 빠지도록 유지한다.
 */
export function HelpChatLauncher() {
  const t = useTranslations('shell');
  const { user } = useAuth();
  const userId = user?.id ?? '';
  const portalRoot = useSyncExternalStore(subscribeNoop, getClientPortalRoot, getServerPortalRoot);
  const [openUserId, setOpenUserId] = useState<string | null>(null);
  const [hasOpened, setHasOpened] = useState(false);
  const launcherRef = useRef<HTMLButtonElement>(null);

  const isOpen = Boolean(userId) && openUserId === userId;

  const panelChunk = useLazyComponent(
    hasOpened,
    () => import('./HelpChatPanel').then((mod) => mod.HelpChatPanel),
  );

  if (!portalRoot || !userId) return null;

  const ChatPanel = panelChunk.Component;
  const closePanel = (restoreFocus = false) => {
    setOpenUserId(null);
    if (restoreFocus) {
      launcherRef.current?.focus();
    }
  };
  const closeErrorAlert = () => {
    setOpenUserId(null);
    setHasOpened(false);
    launcherRef.current?.focus();
  };

  return createPortal(
    <div className="fixed bottom-5 right-5 z-40 flex flex-col items-end gap-3">
      {isOpen && hasOpened && (
        <LocalChunkErrorBoundary
          resetKey={isOpen}
          message={t('helpChatLoadError')}
          onRetry={panelChunk.retry}
          onClose={closeErrorAlert}
          autoFocusRetry
          className="w-80 rounded-lg border border-destructive/30 bg-background p-4 text-sm text-foreground shadow-lg"
        >
          {ChatPanel ? (
            <ChatPanel key={userId} onClose={() => closePanel(true)} />
          ) : panelChunk.status === 'error' ? (
            <LazyChunkAlert
              message={t('helpChatLoadError')}
              onRetry={panelChunk.retry}
              onClose={closeErrorAlert}
              autoFocusRetry
              className="w-80 rounded-lg border border-destructive/30 bg-background p-4 text-sm text-foreground shadow-lg"
            />
          ) : (
            <div
              id={HELP_CHAT_DIALOG_ID}
              role="status"
              aria-live="polite"
              className="rounded-lg border bg-background px-4 py-3 text-sm text-muted-foreground shadow-lg"
            >
              {t('helpChatLoading')}
            </div>
          )}
        </LocalChunkErrorBoundary>
      )}
      <Button
        ref={launcherRef}
        type="button"
        variant="default"
        size="icon-lg"
        aria-expanded={isOpen}
        aria-controls={HELP_CHAT_DIALOG_ID}
        aria-label={isOpen ? t('helpChatClose') : t('helpChatOpen')}
        onClick={() => {
          if (isOpen) {
            closePanel(false);
            return;
          }
          setHasOpened(true);
          setOpenUserId(userId);
          if (panelChunk.status === 'error') panelChunk.retry();
        }}
        className="rounded-full shadow-lg"
      >
        {isOpen ? <X size={20} aria-hidden="true" /> : <MessageCircle size={20} aria-hidden="true" />}
      </Button>
    </div>,
    portalRoot,
  );
}
