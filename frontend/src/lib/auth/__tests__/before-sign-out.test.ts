import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearSignOutNotices,
  registerBeforeSignOut,
  registerOnSessionLost,
  rememberSignOutNotice,
  runBeforeSignOut,
  runOnSessionLost,
  signOutNoticesSnapshot,
  subscribeSignOutNotices,
} from '../before-sign-out';

/** 로그아웃 직전·세션 상실 때 끝낼 일 — 로그아웃은 표지를 세우기 전에 등록된 일을 상한 시간까지 기다린다(2026-11-25). */
describe('before-sign-out', () => {
  const unregister: Array<() => void> = [];
  afterEach(() => {
    unregister.splice(0).forEach((release) => release());
    clearSignOutNotices();
    vi.useRealTimers();
  });

  it('등록된 일을 모두 끝날 때까지 기다리고, 하나의 실패가 로그아웃을 막지 않는다', async () => {
    const order: string[] = [];
    unregister.push(registerBeforeSignOut('slow', async () => {
      await Promise.resolve();
      order.push('slow');
    }));
    unregister.push(registerBeforeSignOut('boom', () => { throw new Error('boom'); }));
    unregister.push(registerBeforeSignOut('sync', () => { order.push('sync'); }));

    await expect(runBeforeSignOut()).resolves.toEqual({ timedOut: false });
    expect(order.sort()).toEqual(['slow', 'sync']);
  });

  it('끝나지 않는 일은 상한 시간까지만 기다리고 상한을 넘겼다고 알린다', async () => {
    vi.useFakeTimers();
    unregister.push(registerBeforeSignOut('never', () => new Promise(() => {})));
    let result: { timedOut: boolean } | undefined;
    const running = runBeforeSignOut(1_000).then((value) => { result = value; });

    await vi.advanceTimersByTimeAsync(999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await running;
    expect(result).toEqual({ timedOut: true });
  });

  it('같은 키로 다시 등록하면 하나만 남는다 — 모듈이 다시 평가돼도(HMR) 두 번 부르지 않는다', async () => {
    const first = vi.fn();
    const second = vi.fn();
    unregister.push(registerBeforeSignOut('feature', first));
    unregister.push(registerBeforeSignOut('feature', second));

    await runBeforeSignOut();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('등록을 풀면 더는 부르지 않는다', async () => {
    const task = vi.fn();
    const release = registerBeforeSignOut('released', task);
    release();
    await runBeforeSignOut();
    expect(task).not.toHaveBeenCalled();
  });

  it('세션 상실 정리는 하나의 실패가 나머지를 막지 않고, 같은 키로 다시 남긴 안내는 새 값 하나만 남는다', () => {
    const later = vi.fn();
    unregister.push(registerOnSessionLost('broken', () => { throw new Error('broken'); }));
    unregister.push(registerOnSessionLost('later', () => {
      later();
      rememberSignOutNotice('signOut.unsentApprovals', { count: 1 });
      rememberSignOutNotice('signOut.unsentApprovals', { count: 2 });
    }));

    runOnSessionLost();

    expect(later).toHaveBeenCalledTimes(1);
    expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.unsentApprovals', values: { count: 2 } }]);
  });

  it('안내는 읽어도 남는다 — 같은 내용이면 같은 목록 객체이고, 페이지를 새로 읽은 화면도 같은 안내를 본다', async () => {
    rememberSignOutNotice('signOut.unsentApprovals', { count: 2 });

    const shown = signOutNoticesSnapshot();
    expect(shown).toEqual([{ key: 'signOut.unsentApprovals', values: { count: 2 } }]);
    expect(signOutNoticesSnapshot()).toBe(shown);

    // 새로 읽은 페이지는 모듈 상태가 비어 있다 — 세션 저장소에 남은 것만 이어받는다.
    vi.resetModules();
    const reloaded = await import('../before-sign-out');
    expect(reloaded.signOutNoticesSnapshot()).toEqual([{ key: 'signOut.unsentApprovals', values: { count: 2 } }]);
  });

  it('늦게 남은 안내는 이미 읽힌 안내를 밀어내지 않는다 — 로그아웃 응답은 로그인 화면이 뜬 뒤에 오기도 한다', () => {
    rememberSignOutNotice('signOut.unsentApprovals', { count: 2 });
    rememberSignOutNotice('signOut.unconfirmedApprovals', { count: 1 });
    expect(signOutNoticesSnapshot()).toHaveLength(2);

    rememberSignOutNotice('signOut.serverLogoutUnconfirmed');

    expect(signOutNoticesSnapshot()).toEqual([
      { key: 'signOut.unsentApprovals', values: { count: 2 } },
      { key: 'signOut.unconfirmedApprovals', values: { count: 1 } },
      { key: 'signOut.serverLogoutUnconfirmed' },
    ]);
  });

  it('세션 상실 정리와 로그아웃 직전 정리는 읽힌 안내를 지우지 않는다 — 로그아웃한 탭은 자기가 보낸 알림도 받는다', async () => {
    rememberSignOutNotice('signOut.serverLogoutUnconfirmed');
    expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.serverLogoutUnconfirmed' }]);

    runOnSessionLost();
    await runBeforeSignOut();

    expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.serverLogoutUnconfirmed' }]);
  });

  it('안내를 남기거나 지우면 떠 있는 로그인 화면에 알린다 — 지울 것이 없으면 알리지 않는다', () => {
    const listener = vi.fn();
    const stop = subscribeSignOutNotices(listener);
    try {
      clearSignOutNotices();
      expect(listener).not.toHaveBeenCalled();

      rememberSignOutNotice('signOut.serverLogoutUnconfirmed');
      expect(listener).toHaveBeenCalledTimes(1);

      clearSignOutNotices();
      expect(listener).toHaveBeenCalledTimes(2);
      expect(signOutNoticesSnapshot()).toEqual([]);
    } finally {
      stop();
    }
    rememberSignOutNotice('signOut.serverLogoutUnconfirmed');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('종전 형식(v1)이 남긴 한국어 안내는 건수와 함께 키로 옮겨 적고, 같은 키는 새 형식의 것이 남는다', () => {
    window.sessionStorage.setItem('egov.sign-out-notices.v1', JSON.stringify([
      '세션이 끝나 보내지 못한 승인이 3건 있습니다. 결재함에서 다시 처리해 주세요.',
      '결과를 확인하지 못한 승인이 1건 있습니다. 결재함에서 처리 결과를 확인해 주세요.',
      '이 형식이 남긴 적 없는 문장',
    ]));
    rememberSignOutNotice('signOut.unconfirmedApprovals', { count: 4 });

    const migrated = [
      { key: 'signOut.unsentApprovals', values: { count: 3 } },
      { key: 'signOut.unconfirmedApprovals', values: { count: 4 } },
    ];
    expect(signOutNoticesSnapshot()).toEqual(migrated);
    expect(window.sessionStorage.getItem('egov.sign-out-notices.v1')).toBeNull();
    // 옮긴 안내는 새 형식 키에 남아 다음에 읽어도 같다.
    expect(JSON.parse(window.sessionStorage.getItem('egov.sign-out-notices.v2') ?? '[]')).toEqual(migrated);
  });

  it('종전 형식에 같은 종류가 건수만 달리 여럿 쌓였으면 나중 것 하나만 옮기고, 지울 때는 종전 형식도 함께 지운다', () => {
    const legacy = JSON.stringify([
      '세션이 끝나 보내지 못한 승인이 1건 있습니다. 결재함에서 다시 처리해 주세요.',
      '세션이 끝나 보내지 못한 승인이 2건 있습니다. 결재함에서 다시 처리해 주세요.',
    ]);
    window.sessionStorage.setItem('egov.sign-out-notices.v1', legacy);
    expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.unsentApprovals', values: { count: 2 } }]);

    window.sessionStorage.setItem('egov.sign-out-notices.v1', legacy);
    clearSignOutNotices();
    expect(window.sessionStorage.getItem('egov.sign-out-notices.v1')).toBeNull();
    expect(signOutNoticesSnapshot()).toEqual([]);
  });

  it('값을 받지 않는 안내는 값 없이 남고, 값이 붙은 저장 값은 안내로 읽지 않는다', () => {
    rememberSignOutNotice('signOut.serverLogoutUnconfirmed');
    rememberSignOutNotice('signOut.serverLogoutUnconfirmed');
    expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.serverLogoutUnconfirmed' }]);

    window.sessionStorage.setItem('egov.sign-out-notices.v2', JSON.stringify([
      { key: 'signOut.serverLogoutUnconfirmed', values: { count: 1 } },
    ]));
    expect(signOutNoticesSnapshot()).toEqual([]);
  });

  it('저장소에 남은 모르는 키는 안내로 읽지 않는다(다른 기능·조작된 값)', () => {
    window.sessionStorage.setItem('egov.sign-out-notices.v2', JSON.stringify([
      { key: 'login.submit', values: { count: 1 } },
      // 건수가 없거나 숫자가 아닌 값은 로그인 화면의 번역에서 깨지므로 버린다.
      { key: 'signOut.unconfirmedApprovals' },
      { key: 'signOut.unconfirmedApprovals', values: { count: 'two' } },
      { key: 'signOut.unconfirmedApprovals', values: { count: -1 } },
      { key: 'signOut.unconfirmedApprovals', values: { count: 1.5 } },
      { key: 'signOut.unsentApprovals', values: { count: 1 } },
    ]));
    expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.unsentApprovals', values: { count: 1 } }]);
  });
});
