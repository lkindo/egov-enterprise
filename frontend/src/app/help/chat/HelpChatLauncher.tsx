'use client';

import { useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LazyChunkAlert, LocalChunkErrorBoundary, useLazyComponent } from '@/components/ui/lazy-chunk';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';

export const HELP_CHAT_DIALOG_ID = 'help-chat-dialog';

const subscribeNoop = () => () => {};
const getClientPortalRoot = () => document.body;
const getServerPortalRoot = () => null;

/**
 * 머리글 위젯 슬롯에 배치되는 매뉴얼 도우미 런처와 지연 플로팅 패널.
 *
 * 닫힌 상태에서는 오버레이 DOM을 두지 않아 하단 페이지네이션·온보딩 카드와 겹치지 않으며,
 * 열린 상태에서만 패널을 body 포털의 우측 하단에 띄운다.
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

  if (!userId) return null;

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
  const label = isOpen ? t('helpChatClose') : t('helpChatOpen');

  return (
    <>
      <Button
        ref={launcherRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-expanded={isOpen}
        aria-controls={HELP_CHAT_DIALOG_ID}
        aria-label={label}
        title={label}
        onClick={() => {
          if (isOpen) {
            closePanel(false);
            return;
          }
          setHasOpened(true);
          setOpenUserId(userId);
          if (panelChunk.status === 'error') panelChunk.retry();
        }}
        className={cn(
          'hidden md:inline-flex text-muted-foreground',
          isOpen && 'bg-primary/10 text-primary',
        )}
      >
        <MessageCircle size={20} aria-hidden="true" />
      </Button>
      {isOpen && hasOpened && portalRoot
        ? createPortal(
            <div className="fixed bottom-5 right-5 z-40 flex flex-col items-end gap-3">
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
            </div>,
            portalRoot,
          )
        : null}
    </>
  );
}
