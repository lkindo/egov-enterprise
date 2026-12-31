export const HELP_CHAT_DIALOG_ID = 'help-chat-dialog';

type HelpChatOpenListener = (opener?: HTMLElement | null) => void;

const openListeners = new Set<HelpChatOpenListener>();

export function subscribeHelpChatOpen(listener: HelpChatOpenListener): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}

export function openHelpChat(opener?: HTMLElement | null): void {
  for (const listener of openListeners) {
    listener(opener);
  }
}
