'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LazyChunkAlert, LocalChunkErrorBoundary, useLazyComponent } from '@/components/ui/lazy-chunk';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { HELP_CHAT_DIALOG_ID, subscribeHelpChatOpen } from './help-chat-channel';

export { HELP_CHAT_DIALOG_ID };

const subscribeNoop = () => () => {};
const getClientPortalRoot = () => document.body;
const getServerPortalRoot = () => null;

/**
 * 머리글 위젯 슬롯에 배치되는 매뉴얼 도우미 런처와 지연 플로팅 패널.
 *
 * 패널은 body 포털의 화면 아래쪽 구석에 고정한다. 가리는 곳이 있으면 왼쪽 아래와 오른쪽 아래를 오갈 수 있다.
 * 처음 연 뒤로는 닫아도 숨기기만 한다 — 떼어 내면 나누던 대화와 기다리던 답변이 사라진다. 계정이나 권한이 바뀌면 떼어 낸다.
 */
export function HelpChatLauncher() {
  const t = useTranslations('shell');
  const { user } = useAuth();
  // 권한이 줄면 앞서 받은 관리자 매뉴얼 발췌도 남기지 않는다.
  const owner = user?.id ? `${user.id}:${user.authorizationVersion}` : '';
  const portalRoot = useSyncExternalStore(subscribeNoop, getClientPortalRoot, getServerPortalRoot);
  /** 패널을 연 계정과 그때의 권한. 이 대화만 남겨 둔다. */
  const [panelOwner, setPanelOwner] = useState<string | null>(null);
  const [isShown, setIsShown] = useState(false);
  const [side, setSide] = useState<'left' | 'right'>('right');
  const launcherRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const hasPanel = owner !== '' && panelOwner === owner;
  const isOpen = hasPanel && isShown;

  const panelChunk = useLazyComponent(
    panelOwner !== null,
    () => import('./HelpChatPanel').then((mod) => mod.HelpChatPanel),
  );
  const chunkStateRef = useRef({ status: panelChunk.status, retry: panelChunk.retry });
  useEffect(() => {
    chunkStateRef.current = { status: panelChunk.status, retry: panelChunk.retry };
  }, [panelChunk.status, panelChunk.retry]);

  useEffect(() => {
    if (!owner) return;
    return subscribeHelpChatOpen((opener) => {
      openerRef.current = opener ?? null;
      setPanelOwner(owner);
      setIsShown(true);
      if (chunkStateRef.current.status === 'error') chunkStateRef.current.retry();
    });
  }, [owner]);

  if (!owner) return null;

  const ChatPanel = panelChunk.Component;
  const closePanel = (restoreFocus = false) => {
    setIsShown(false);
    const opener = openerRef.current;
    openerRef.current = null;
    if (restoreFocus) {
      if (opener && opener.isConnected) {
        opener.focus();
        if (document.activeElement === opener) return;
      }
      launcherRef.current?.focus();
    }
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
          openerRef.current = null;
          setPanelOwner(owner);
          setIsShown(true);
          if (panelChunk.status === 'error') panelChunk.retry();
        }}
        className={cn(
          'hidden md:inline-flex text-muted-foreground',
          isOpen && 'bg-primary/10 text-primary',
        )}
      >
        <MessageCircle size={20} aria-hidden="true" />
      </Button>
      {hasPanel && portalRoot
        ? createPortal(
            <div
              hidden={!isOpen}
              className={cn(
                'fixed bottom-5 z-40',
                side === 'left' ? 'left-5 lg:left-[calc(var(--app-sidebar-inset)+1.25rem)]' : 'right-5',
              )}
            >
              <LocalChunkErrorBoundary
                resetKey={isOpen}
                message={t('helpChatLoadError')}
                onRetry={panelChunk.retry}
                onClose={() => closePanel(true)}
                autoFocusRetry
                className="w-80 rounded-lg border border-destructive/30 bg-background p-4 text-sm text-foreground shadow-lg"
              >
                {ChatPanel ? (
                  <ChatPanel
                    key={owner}
                    isOpen={isOpen}
                    side={side}
                    onSideChange={setSide}
                    onClose={() => closePanel(true)}
                  />
                ) : panelChunk.status === 'error' ? (
                  <LazyChunkAlert
                    message={t('helpChatLoadError')}
                    onRetry={panelChunk.retry}
                    onClose={() => closePanel(true)}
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
