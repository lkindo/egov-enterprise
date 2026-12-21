import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * 탭 사이 로그인·로그아웃 알림. BroadcastChannel 은 보낸 채널 객체만 빼고 같은 이름의 모든 객체에 전한다 — 알릴 때마다 새 채널을 열면
 * 같은 탭의 수신 채널도 자기 알림을 받는다. 각 탭은 모듈을 따로 평가하므로 시험도 탭마다 모듈을 새로 읽는다.
 */
type SessionModule = typeof import('../session-broadcast');
type Received = { type: 'signed-in' | 'signed-out'; sentByThisDocument: boolean };

async function openTab(): Promise<SessionModule> {
  vi.resetModules();
  return import('../session-broadcast');
}

const cleanups: (() => void)[] = [];

function listen(tab: SessionModule) {
  const received: Received[] = [];
  cleanups.push(tab.listenSession((message, sentByThisDocument) => { received.push({ type: message.type, sentByThisDocument }); }));
  return received;
}

describe('session-broadcast — 탭 사이 로그인·로그아웃 알림', () => {
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('이 탭의 수신기에는 이 문서가 보낸 알림이라고, 다른 탭에는 다른 탭의 알림이라고 전한다', async () => {
    const tabA = await openTab();
    const tabB = await openTab();
    const receivedByA = listen(tabA);
    const receivedByB = listen(tabB);

    tabA.announceSession({ type: 'signed-in' });
    tabB.announceSession({ type: 'signed-out' });

    await vi.waitFor(() => expect(receivedByA).toHaveLength(2));
    await vi.waitFor(() => expect(receivedByB).toHaveLength(2));
    // 서로 다른 채널이 보낸 알림의 도착 순서는 정해지지 않는다 — 종류로 고른다.
    const byType = (received: Received[]) => [...received].sort((left, right) => left.type.localeCompare(right.type));
    expect(byType(receivedByA)).toEqual([
      { type: 'signed-in', sentByThisDocument: true },
      { type: 'signed-out', sentByThisDocument: false },
    ]);
    expect(byType(receivedByB)).toEqual([
      { type: 'signed-in', sentByThisDocument: false },
      { type: 'signed-out', sentByThisDocument: true },
    ]);
  });

  it('표지 없는 알림(배포 직후 이전 화면이 보낸 것)은 다른 탭의 것으로 전하고, 모르는 알림은 버린다', async () => {
    const tab = await openTab();
    const received = listen(tab);
    const previousBundle = new BroadcastChannel('egov-auth-session');
    try {
      previousBundle.postMessage({ type: 'unknown' });
      previousBundle.postMessage({ type: 'signed-out' });
      await vi.waitFor(() => expect(received).toEqual([{ type: 'signed-out', sentByThisDocument: false }]));
    } finally {
      previousBundle.close();
    }
  });

  it('알림에는 종류와 문서 표지만 싣는다 — 사용자 정보는 받은 탭이 서버에 다시 묻는다', async () => {
    const tab = await openTab();
    const observer = new BroadcastChannel('egov-auth-session');
    const raw: unknown[] = [];
    observer.onmessage = (event: MessageEvent) => { raw.push(event.data); };
    try {
      tab.announceSession({ type: 'signed-in' });
      await vi.waitFor(() => expect(raw).toHaveLength(1));
      expect(Object.keys(raw[0] as object).sort()).toEqual(['sender', 'type']);
      expect(raw[0]).toMatchObject({ type: 'signed-in' });
    } finally {
      observer.close();
    }
  });

  it('암호 난수를 쓸 수 없어도 탭마다 다른 표지를 만든다', async () => {
    const getRandomValues = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(() => { throw new Error('unavailable'); });
    vi.spyOn(Date, 'now').mockReturnValue(1_766_000_000_000);
    try {
      const tabA = await openTab();
      const tabB = await openTab();
      const receivedByB = listen(tabB);
      tabA.announceSession({ type: 'signed-in' });
      await vi.waitFor(() => expect(receivedByB).toEqual([{ type: 'signed-in', sentByThisDocument: false }]));
      expect(getRandomValues).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});
