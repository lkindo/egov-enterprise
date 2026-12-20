import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APPROVAL_UNDO_MS,
  cancelApprovalCommit,
  commitApprovalNow,
  discardApprovalCommits,
  flushApprovalCommits,
  pendingApprovalCommits,
  queuedApprovalLabel,
  scheduleApprovalCommit,
  subscribeApprovalCommits,
} from '../approval-undo-queue';
import { runBeforeSignOut, runOnSessionLost, takeSignOutNotices } from '@/lib/auth/before-sign-out';
import { advanceAuthorizationRequestEpoch, markSignedIn, markSignedOut } from '@/lib/auth/authorization-state';

/** 승인 되돌리기 대기열 — 언제 보내는지만 정하고, 누른 승인이 조용히 사라지지 않게 한다. */
describe('approval-undo-queue', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(async () => {
    await flushApprovalCommits();
    vi.useRealTimers();
  });

  it('정해진 시간이 지나야 보내고, 그 전에는 대기 목록에 남는다', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    expect(scheduleApprovalCommit(1, run)).toBe(true);
    expect(pendingApprovalCommits()).toEqual([1]);

    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(pendingApprovalCommits()).toEqual([]);
  });

  it('[2026-11-25] 로그아웃 직전에 대기 중인 승인을 보낸다 — 로그아웃이 요청을 막기 전에 끝난다', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(7, run);

    await runBeforeSignOut();

    expect(run).toHaveBeenCalledTimes(1);
    expect(pendingApprovalCommits()).toEqual([]);
  });

  it('[Codex 검토] 로그아웃은 이미 보낸 승인의 응답까지 기다리고, 그동안 새 승인을 받지 않는다', async () => {
    let answer: () => void = () => {};
    const slow = vi.fn(() => new Promise<void>((resolve) => { answer = resolve; }));
    scheduleApprovalCommit(8, slow);
    void commitApprovalNow(8); // '지금 처리' — 대기 목록에서는 빠졌지만 응답 전이다.

    let settled = false;
    const signingOut = runBeforeSignOut().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduleApprovalCommit(9, vi.fn())).toBe(false);
    expect(settled).toBe(false);

    answer();
    await signingOut;
    expect(settled).toBe(true);
    expect(scheduleApprovalCommit(10, vi.fn().mockResolvedValue(undefined))).toBe(true);
  });

  it('[Codex 2차 검토] 로그아웃 정리가 늦게 끝나도, 그 사이 다시 로그인한 세션(인증 epoch 가 바뀐다)의 승인은 막지 않는다', async () => {
    let answer: () => void = () => {};
    scheduleApprovalCommit(20, () => new Promise<void>((resolve) => { answer = resolve; }));
    void commitApprovalNow(20);
    const signingOut = runBeforeSignOut();
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduleApprovalCommit(21, vi.fn())).toBe(false);

    advanceAuthorizationRequestEpoch();
    expect(scheduleApprovalCommit(22, vi.fn().mockResolvedValue(undefined))).toBe(true);

    answer();
    await signingOut;
  });

  it('[Codex 검토] 로그아웃한 뒤에는 승인을 대기시키지 않는다', () => {
    markSignedOut();
    try {
      expect(scheduleApprovalCommit(11, vi.fn())).toBe(false);
    } finally {
      markSignedIn();
    }
  });

  it('[Codex 검토] 세션을 이미 잃었으면 대기 승인을 보내지 않고 거두며, 다시 로그인할 때 볼 안내를 남긴다', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(12, run);
    scheduleApprovalCommit(13, run);

    runOnSessionLost();

    expect(pendingApprovalCommits()).toEqual([]);
    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS);
    expect(run).not.toHaveBeenCalled();
    expect(takeSignOutNotices()).toEqual([{ key: 'signOut.unsentApprovals', values: { count: 2 } }]);
  });

  it('같은 문서를 다시 잡지 않는다 — 연타가 두 번 보내지 않는다', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    expect(scheduleApprovalCommit(2, run)).toBe(true);
    expect(scheduleApprovalCommit(2, run)).toBe(false);
    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('지금 처리로 행이 사라지는 순간부터 실패 응답까지 같은 문서만 막고 재시도를 허용한다', async () => {
    let fail!: (reason: Error) => void;
    const run = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    const retry = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(31, run);
    const accepted: boolean[] = [];
    const unsubscribe = subscribeApprovalCommits(() => {
      if (!pendingApprovalCommits().includes(31)) accepted.push(scheduleApprovalCommit(31, retry));
    });
    const first = commitApprovalNow(31);
    unsubscribe();
    const duplicate = scheduleApprovalCommit(31, retry);
    await commitApprovalNow(31);
    const other = scheduleApprovalCommit(32, retry);
    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS);
    fail(new Error('처리 실패'));
    await expect(first).rejects.toThrow('처리 실패');
    expect(accepted).toEqual([false]);
    expect(duplicate).toBe(false);
    expect(other).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(scheduleApprovalCommit(31, retry)).toBe(true);
  });

  it('이전 세션의 늦은 응답은 같은 번호의 새 세션 승인을 막거나 잠금을 풀지 않는다', async () => {
    let finishOld!: () => void;
    let finishNew!: () => void;
    scheduleApprovalCommit(33, () => new Promise<void>(resolve => { finishOld = resolve; }));
    const old = commitApprovalNow(33);
    advanceAuthorizationRequestEpoch();
    expect(scheduleApprovalCommit(33, () => new Promise<void>(resolve => { finishNew = resolve; }))).toBe(true);
    const current = commitApprovalNow(33);
    finishOld();
    await old;
    const accepted = scheduleApprovalCommit(33, vi.fn().mockResolvedValue(undefined));
    finishNew();
    await current;
    expect(accepted).toBe(false);
    expect(scheduleApprovalCommit(33, vi.fn().mockResolvedValue(undefined))).toBe(true);
  });

  it('되돌리면 보내지 않고, 이미 보낸 뒤에는 되돌릴 수 없다', async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(3, run);
    expect(cancelApprovalCommit(3)).toBe(true);
    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS);
    expect(run).not.toHaveBeenCalled();

    scheduleApprovalCommit(4, run);
    await commitApprovalNow(4);
    expect(run).toHaveBeenCalledTimes(1);
    expect(cancelApprovalCommit(4)).toBe(false);
  });

  it('화면을 떠날 때는 기다리지 않고 남은 것을 모두 보낸다', async () => {
    const first = vi.fn().mockResolvedValue(undefined);
    const second = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(5, first);
    scheduleApprovalCommit(6, second);
    await flushApprovalCommits();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(pendingApprovalCommits()).toEqual([]);
  });

  it('바뀔 때만 알리고 같은 상태에서는 같은 목록 참조를 준다', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeApprovalCommits(listener);
    const before = pendingApprovalCommits();
    expect(pendingApprovalCommits()).toBe(before);
    scheduleApprovalCommit(7, vi.fn().mockResolvedValue(undefined));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(pendingApprovalCommits()).not.toBe(before);
    unsubscribe();
    cancelApprovalCommit(7);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('누가 취소하든 올린 쪽의 onCancel 을 한 번 부르고, 보냈으면 부르지 않는다 — 결재함과 알림 카드가 같은 대기열을 나눠 쓴다', async () => {
    const onCancel = vi.fn();
    const run = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(8, run, { onCancel, label: { title: '출장', actionNm: '동의' } });
    expect(queuedApprovalLabel(8)).toEqual({ title: '출장', actionNm: '동의' });
    // 다른 화면(결재함의 '처리 예정')이 같은 번호로 되돌린다.
    expect(cancelApprovalCommit(8)).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(cancelApprovalCommit(8)).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(queuedApprovalLabel(8)).toBeUndefined();

    const sentCancel = vi.fn();
    scheduleApprovalCommit(9, run, { onCancel: sentCancel });
    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(cancelApprovalCommit(9)).toBe(false);
    expect(sentCancel).not.toHaveBeenCalled();
  });

  it('discardApprovalCommits 는 대기 승인을 폐기하고 onCancel 을 호출하며 이후 flush·타이머에도 보내지 않는다', async () => {
    const onCancel = vi.fn();
    const run = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(41, run, { onCancel });

    expect(discardApprovalCommits()).toBe(1);
    expect(pendingApprovalCommits()).toEqual([]);
    expect(onCancel).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS);
    await flushApprovalCommits();
    expect(run).not.toHaveBeenCalled();
  });

  it('인증 epoch 가 바뀐 뒤에는 이전 대기 승인을 지금 처리하거나 타이머 만료돼도 보내지 않는다', async () => {
    const onCancel = vi.fn();
    const run = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(42, run, { onCancel });

    advanceAuthorizationRequestEpoch();
    await commitApprovalNow(42);
    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS);

    expect(run).not.toHaveBeenCalled();
    expect(pendingApprovalCommits()).toEqual([]);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('인증 epoch 가 바뀌는 즉시 대기 스냅샷과 제목 조회가 비워지고 onCancel 이 한 번 호출된다', async () => {
    const onCancel = vi.fn();
    const run = vi.fn().mockResolvedValue(undefined);
    scheduleApprovalCommit(43, run, { onCancel, label: { title: '이전 계정 문서', actionNm: '승인' } });
    expect(pendingApprovalCommits()).toEqual([43]);
    expect(queuedApprovalLabel(43)).toEqual({ title: '이전 계정 문서', actionNm: '승인' });

    advanceAuthorizationRequestEpoch();
    expect(pendingApprovalCommits()).toEqual([]);
    expect(queuedApprovalLabel(43)).toBeUndefined();
    expect(onCancel).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS);
    expect(run).not.toHaveBeenCalled();
  });
});
