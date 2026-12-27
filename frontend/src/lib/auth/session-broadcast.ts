/**
 * 같은 브라우저의 다른 탭에 로그인·로그아웃을 알린다(2026-10-01 결정 17).
 *
 * 종전에는 한 탭에서 로그아웃해도 다른 탭은 그대로 화면을 보이다가, 다음 요청이 401 로 끊기며 '세션이
 * 만료되었습니다' 로 튕겼다 — 사용자가 한 일(로그아웃)과 다른 말을 들었다. 다른 탭에서 다시 로그인해도 이
 * 탭은 이전 사람의 권한 상태를 들고 있었다. 쿠키는 탭끼리 공유되므로 알림만 있으면 된다.
 *
 * 메시지에는 사용자 정보를 싣지 않는다 — 받은 탭이 서버에 다시 묻는다. BroadcastChannel 이 없는 환경에서는
 * 아무 일도 하지 않는다(종전 동작).
 *
 * BroadcastChannel 은 보낸 채널 객체만 빼고 같은 이름의 모든 객체에 전한다 — 같은 탭의 다른 객체도 받는다. 알릴 때마다 새 채널을
 * 여므로 이 탭의 수신 채널도 자기 알림을 받는다. 그래서 메시지에 이 문서의 표지를 싣고, 받는 쪽에 이 문서가 보낸 알림인지 함께
 * 넘긴다 — 무엇을 버릴지는 받는 쪽이 정한다. 표지는 문서마다 새로 만드는 임의 값이고 사용자와 무관하다. 표지가 없는 메시지(배포 직후
 * 이전 화면이 보낸 것)는 다른 탭의 것으로 본다.
 */
const CHANNEL = 'egov-auth-session';

export type SessionMessage = { type: 'signed-out'; reason?: 'replaced' } | { type: 'signed-in' };

function sessionSignal(message: SessionMessage): SessionMessage {
  return message.type === 'signed-out' && message.reason === 'replaced'
    ? { type: 'signed-out', reason: 'replaced' }
    : { type: message.type };
}

let documentSender: string | null = null;

/**
 * 이 문서의 발신 표지. 처음 알리거나 들을 때 만든다. 암호 난수를 못 얻는 환경에서는 시각과 일반 난수로 대신한다 — 보안 경계가 아니라
 * 탭을 가르는 값이고, 겹치면 그 두 탭이 서로의 알림을 이 문서의 것으로 볼 뿐이다.
 */
function senderOfThisDocument(): string {
  if (documentSender === null) {
    try {
      const bytes = globalThis.crypto.getRandomValues(new Uint32Array(4));
      documentSender = Array.from(bytes, (value) => value.toString(36)).join('-');
    } catch {
      documentSender = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    }
  }
  return documentSender;
}

function isSessionMessage(value: unknown): value is SessionMessage {
  return typeof value === 'object' && value !== null
    && ((value as { type?: unknown }).type === 'signed-out' || (value as { type?: unknown }).type === 'signed-in');
}

export function announceSession(message: SessionMessage) {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage({ ...sessionSignal(message), sender: senderOfThisDocument() });
    channel.close();
  } catch {
    // 알림 실패는 종전 동작(다음 요청에서 알게 된다)으로 남는다.
  }
}

/** 로그인·로그아웃 알림을 받는다. {@code sentByThisDocument} 는 이 문서가 보낸 알림인가다(위 머리말). */
export function listenSession(handler: (message: SessionMessage, sentByThisDocument: boolean) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(CHANNEL);
  } catch {
    return () => {};
  }
  const self = senderOfThisDocument();
  channel.onmessage = (event: MessageEvent) => {
    const data: unknown = event.data;
    if (!isSessionMessage(data)) return;
    handler(sessionSignal(data), (event.data as { sender?: unknown }).sender === self);
  };
  return () => channel.close();
}
