/**
 * 알림 훅 테스트.
 *
 * [2026-08-09 신설] 커버리지 0% 였다(65줄 전량 미커버).
 *
 * 이 훅의 소스에는 **과거 사고 기록**이 그대로 남아 있다(2026-08-04):
 *
 * > 내부 `.catch` 가 오류를 먹어 버려서 바깥 try/catch 가 애초에 발화하지 못했다.
 * > 500 이든 네트워크 단절이든 화면에는 빈 목록 + 미읽음 0 이 표시됐다.
 * > 드로어는 그 상태를 '활성화된 알림이 없습니다' 로 렌더한다 —
 * > **보안 알림이 오고 있는데 사용자는 조용하다고 믿는** 상황이 만들어진다.
 *
 * 그 수정은 적용됐는데 **회귀 탐지기가 없었다.** 이 파일이 그것이다.
 *
 * 핵심은 셋 다 "조용한 거짓말" 을 막는 것이다:
 *   ① 조회 실패를 '알림 없음' 으로 번역하지 않는다 — 기존 목록도 지우지 않는다(지우는 것도 거짓말이다)
 *   ② 카운트만 실패하면 배지를 0 으로 덮지 않는다 — '미읽음 없음' 과 조회 실패는 다르다
 *   ③ 60초 폴링이라 매 실패마다 토스트를 띄우면 화면이 잠긴다 — 오류 '전이' 에서만 알린다
 */

vi.mock('next/config', () => ({
  default: () => ({ publicRuntimeConfig: {}, serverRuntimeConfig: {} }),
}));

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { normalizeNotification, useNotifications } from '../use-notifications';
import { announceNotificationsChanged, subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import client from '@/lib/api/client';

const toast = vi.fn();
let wsState: { client: unknown; isConnected: boolean } = { client: null, isConnected: false };
const authorizedUser = (id: string) => ({ id, permissions: ['NOTI_READ'], authorizationVersion: 'v1' });
let authUser: ReturnType<typeof authorizedUser> | null = authorizedUser('U1');

vi.mock('@/lib/api/client', () => ({ default: { getRaw: vi.fn(), requestRaw: vi.fn() } }));
vi.mock('@/contexts/websocket-context', () => ({ useWebSocket: () => wsState }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: authUser }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast }) }));

const NOTIF = {
  notiSn: 1, notiTtlNm: '보안 경고', notiCn: '내용', notiDt: '2026-08-09T00:00:00Z', readYn: 'N',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function listResponse(list: unknown[]) {
  return {
    success: true,
    code: 'S000',
    message: 'success',
    data: { list, total: list.length, page: 1, size: 10, totalPage: list.length ? 1 : 0 },
  } as never;
}

function countResponse(count: number) {
  return { success: true, code: 'S000', message: 'success', data: count } as never;
}

/** 목록·카운트 응답을 지정한다. Error 를 주면 그 호출만 실패한다. */
function mockFetch(list: unknown, count: unknown) {
  vi.mocked(client.getRaw).mockImplementation((url: string) => {
    const value = url.includes('unread-count') ? count : list;
    const data = !url.includes('unread-count') && Array.isArray(value)
      ? { list: value, total: value.length, page: 1, size: 10, totalPage: value.length ? 1 : 0 }
      : value;
    return value instanceof Error
      ? Promise.reject(value)
      : Promise.resolve({ success: true, code: 'S000', message: 'success', data } as never);
  });
}

describe('useNotifications', () => {
  // ⚠ 전역 가짜 타이머를 쓰지 않는다. RTL 의 waitFor 는 내부적으로 타이머로 폴링하는데,
  //   vitest 가짜 타이머가 그것까지 멈춰 세워 **모든 waitFor 가 타임아웃**한다(실측 15s × 전건).
  //   시간을 앞당겨야 하는 폴링 테스트에서만 국소적으로 켠다.
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    wsState = { client: null, isConnected: false };
    authUser = authorizedUser('U1');
    mockFetch([NOTIF], 3);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('알림 시각이 없으면 현재 시각을 만들지 않고 생성 시각만 폴백한다', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
    const dated = { ...NOTIF, crtDt: '2026-09-27T09:10:11.123456' };
    expect(normalizeNotification(dated)?.notiDt).toBe(NOTIF.notiDt);
    expect(normalizeNotification({ ...dated, notiDt: null })?.notiDt).toBe(dated.crtDt);
    expect(normalizeNotification({ ...dated, notiDt: '' })?.notiDt).toBe(dated.crtDt);
    expect(normalizeNotification({ ...NOTIF, notiDt: null })?.notiDt).toBe('');
    expect(normalizeNotification({ ...NOTIF, notiDt: 'broken' })?.notiDt).toBe('broken');
  });

  describe('조회 중과 알림 없음을 구분한다', () => {
    it.each([
      { permissions: [], authorizationVersion: 'v1' },
      { permissions: ['NOTI_READ'], authorizationVersion: '' },
    ])('현재 알림 권한이 검증되지 않으면 조회·구독·수동 변경을 보내지 않는다: %o', async (scope) => {
      authUser = { id: 'U1', ...scope };
      const subscribe = vi.fn(() => ({ unsubscribe: vi.fn() }));
      wsState = { client: { subscribe }, isConnected: true };
      const { result } = renderHook(() => useNotifications());
      vi.useFakeTimers();
      await act(async () => {
        vi.advanceTimersByTime(120000);
        announceNotificationsChanged('center');
        await result.current.refresh();
        await result.current.markAsRead(1);
        await result.current.markAllAsRead();
        await result.current.removeNotification(1);
      });
      expect(client.getRaw).not.toHaveBeenCalled();
      expect(client.requestRaw).not.toHaveBeenCalled();
      expect(subscribe).not.toHaveBeenCalled();
      expect(result.current.isLoading).toBe(false);
    });

    it('같은 계정의 권한 철회는 지연 응답·WS·폴링을 폐기하고 재허용 시 새로 조회한다', async () => {
      let handler: ((message: { body: string }) => void) | undefined;
      const unsubscribe = vi.fn();
      const subscribe = vi.fn((_destination: string, callback: (message: { body: string }) => void) => {
        handler = callback;
        return { unsubscribe };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { result, rerender } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      const oldHandler = handler!;
      const delayedList = deferred<never>();
      const delayedCount = deferred<never>();
      vi.mocked(client.getRaw).mockImplementation((url: string) => (
        url.includes('unread-count') ? delayedCount.promise : delayedList.promise
      ));
      let refresh!: Promise<void>;
      act(() => { refresh = result.current.refresh(); });

      authUser = { ...authorizedUser('U1'), permissions: [], authorizationVersion: 'v2' };
      rerender();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(result.current.notifications).toEqual([]);
      expect(result.current.unreadCount).toBe(0);
      toast.mockClear();
      vi.mocked(client.getRaw).mockClear();
      vi.useFakeTimers();
      await act(async () => {
        delayedList.resolve(listResponse([NOTIF]));
        delayedCount.resolve(countResponse(99));
        await refresh;
        oldHandler({ body: JSON.stringify({ ...NOTIF, notiSn: 99 }) });
        vi.advanceTimersByTime(120000);
        announceNotificationsChanged('center');
        await result.current.refresh();
      });
      expect(client.getRaw).not.toHaveBeenCalled();
      expect(result.current.notifications).toEqual([]);
      expect(result.current.unreadCount).toBe(0);
      expect(result.current.error).toBeNull();
      expect(toast).not.toHaveBeenCalled();

      vi.useRealTimers();
      mockFetch([{ ...NOTIF, notiSn: 2 }], 1);
      authUser = { ...authorizedUser('U1'), authorizationVersion: 'v3' };
      rerender();
      expect(result.current.isLoading).toBe(true);
      await waitFor(() => expect(result.current.notifications.map(item => item.notiSn)).toEqual([2]));
      expect(result.current.unreadCount).toBe(1);
      expect(subscribe).toHaveBeenCalledTimes(2);
    });

    it('WS 재연결 시 폴링 주기를 초기화하지 않고 놓친 알림 보충 조회를 1회 수행한다', async () => {
      const unsubscribe = vi.fn();
      const subscribe = vi.fn(() => ({ unsubscribe }));
      wsState = { client: { subscribe }, isConnected: true };
      const { rerender } = renderHook(() => useNotifications());
      await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(client.getRaw).toHaveBeenCalledTimes(2));

      wsState = { client: { subscribe }, isConnected: false };
      rerender();
      wsState = { client: { subscribe }, isConnected: true };
      rerender();
      await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(client.getRaw).toHaveBeenCalledTimes(4));
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it('미연결로 시작해 뒤늦게 첫 WS 연결이 열리면 놓친 알림 보충 조회를 1회 수행한다', async () => {
      const subscribe = vi.fn(() => ({ unsubscribe: vi.fn() }));
      wsState = { client: null, isConnected: false };
      const { rerender } = renderHook(() => useNotifications());
      await waitFor(() => expect(client.getRaw).toHaveBeenCalledTimes(2));

      wsState = { client: { subscribe }, isConnected: true };
      rerender();
      await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(client.getRaw).toHaveBeenCalledTimes(4));
    });

    it('첫 조회가 끝나기 전에는 isLoading 이고, 끝나면 내린다', async () => {
      const list = deferred<unknown>();
      vi.mocked(client.getRaw).mockImplementation((url: string) =>
        url.includes('unread-count') ? Promise.resolve(countResponse(0)) : (list.promise as never));
      const { result } = renderHook(() => useNotifications());

      // 빈 배열인데 isLoading 이 false 면 알림 센터가 조회 중에 "표시할 알림이 없습니다" 를 말한다.
      expect(result.current.notifications).toEqual([]);
      expect(result.current.isLoading).toBe(true);

      await act(async () => { list.resolve(listResponse([NOTIF])); });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.notifications).toHaveLength(1);
    });

    it('첫 조회가 실패해도 isLoading 을 내린다 — 오류 상태가 대신 말한다', async () => {
      mockFetch(new Error('500'), 3);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.error).toBe('알림을 불러오지 못했습니다.'));
      expect(result.current.isLoading).toBe(false);
    });

    it('로그인하지 않았으면 isLoading 이 아니다', () => {
      authUser = null as never;
      const { result } = renderHook(() => useNotifications());
      expect(result.current.isLoading).toBe(false);
    });
  });

  describe('조회 실패를 "알림 없음" 으로 번역하지 않는다', () => {
    it('목록 조회가 실패하면 오류 상태를 올린다', async () => {
      mockFetch(new Error('500'), 3);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.error).toBe('알림을 불러오지 못했습니다.'));
      // 오류인데 error 가 null 이면 UI 가 '알림 없음' 으로 렌더한다 — 그것이 이 훅이 고친 사고다.
      expect(result.current.notifications).toEqual([]);
    });

    it('목록 조회 실패 시 기존 목록을 지우지 않는다 — 지우는 것도 거짓말이다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));

      mockFetch(new Error('네트워크 단절'), 3);
      await act(async () => { await result.current.refresh(); });

      expect(result.current.error).not.toBeNull();
      // 실패했다고 목록을 비우면 "알림이 사라졌다" 는 또 다른 거짓 신호가 된다.
      expect(result.current.notifications).toHaveLength(1);
    });

    it('카운트만 실패하면 배지를 0 으로 덮지 않는다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));

      mockFetch([NOTIF], new Error('count 실패'));
      await act(async () => { await result.current.refresh(); });

      // 0 으로 떨어뜨리면 '미읽음 없음' 과 구분되지 않아 사용자가 알림을 놓친다.
      expect(result.current.unreadCount).toBe(3);
      expect(result.current.error).toBeNull();
      expect(result.current.notifications).toHaveLength(1);
    });

    it('오류 토스트는 전이에서만 한 번 뜬다 — 60초 폴링이 화면을 잠그면 안 된다', async () => {
      mockFetch(new Error('500'), 3);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.error).not.toBeNull());

      const afterFirst = toast.mock.calls.length;
      await act(async () => { await result.current.refresh(); });
      await act(async () => { await result.current.refresh(); });

      // 억제가 없으면 폴링마다 토스트가 쌓여 화면이 잠긴다.
      expect(toast.mock.calls.length).toBe(afterFirst);
      expect(afterFirst).toBe(1);
    });

    it('복구되면 오류가 걷히고 다음 실패에서 다시 알린다', async () => {
      mockFetch(new Error('500'), 3);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.error).not.toBeNull());

      mockFetch([NOTIF], 3);
      await act(async () => { await result.current.refresh(); });
      expect(result.current.error).toBeNull();

      mockFetch(new Error('다시 실패'), 3);
      await act(async () => { await result.current.refresh(); });

      // 억제 플래그가 리셋되지 않으면 두 번째 장애를 사용자가 영영 모른다.
      expect(toast.mock.calls.length).toBe(2);
    });
  });

  describe('응답 정규화', () => {
    it('배열과 { list } 두 형태를 모두 받는다', async () => {
      // [ADR-0036] 페이지 응답의 다섯 필드는 필수다 — 객체 형태도 온전한 PageResponse 로 준다.
      mockFetch({ list: [NOTIF, { ...NOTIF, notiSn: 2 }], total: 2, page: 1, size: 10, totalPage: 1 }, 0);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.notifications).toHaveLength(2));
    });

    it('제목으로 종류를 추론한다 — 보안/시스템/그 외', async () => {
      mockFetch([
        { ...NOTIF, notiSn: 1, notiTtlNm: '보안 경고' },
        { ...NOTIF, notiSn: 2, notiTtlNm: '시스템 점검' },
        { ...NOTIF, notiSn: 3, notiTtlNm: '댓글이 달렸습니다' },
      ], 0);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.notifications).toHaveLength(3));
      // 종류가 어긋나면 보안 알림이 일반 알림 색으로 표시돼 눈에 띄지 않는다.
      expect(result.current.notifications.map(n => n.type))
        .toEqual(['SECURITY', 'SYSTEM', 'ACTIVITY']);
    });

    it('서버가 명시한 종류가 추론보다 우선한다', async () => {
      mockFetch([{ ...NOTIF, notiTtlNm: '보안 경고', type: 'INFO' }], 0);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.notifications[0]?.type).toBe('INFO'));
    });

    it('readYn 이 없으면 미읽음으로 본다', async () => {
      mockFetch([{ notiSn: 1, notiTtlNm: 'T', notiCn: 'C' }], 0);

      const { result } = renderHook(() => useNotifications());

      // 기본값을 'Y' 로 두면 새 알림이 이미 읽은 것으로 표시돼 사용자가 놓친다.
      await waitFor(() => expect(result.current.notifications[0]?.readYn).toBe('N'));
    });

    it('카운트는 generated numeric 응답을 그대로 읽는다', async () => {
      mockFetch([NOTIF], 7);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.unreadCount).toBe(7));
    });

    it('OpenAPI에 없는 { count } wrapper는 직전 배지를 덮어쓰지 않는다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));

      mockFetch([NOTIF], { count: 7 });
      await act(async () => { await result.current.refresh(); });

      expect(result.current.unreadCount).toBe(3);
    });
  });

  /*
   * [2026-09-02] 목적지 링크.
   *
   * 서버의 알림 producer 3종(결재 승인·반려 / 쪽지 수신 / 내 글 댓글)이 갈 곳을 계산해
   * 저장하고 API 도 내려주는데, 정규화가 그 필드를 복사하지 않아 **어떤 화면도 쓸 수 없었다**.
   * 그래서 드로어의 이동 버튼도 "갈 곳이 없다"는 이유로 걷혀 있었다.
   *
   * 동시에 이 필드는 관리자용 알림 생성 API 로 임의 문자열이 들어올 수 있는 자리다.
   * 살리되 **내부 경로로만** 살린다.
   */
  describe('목적지 링크', () => {
    it('서버가 준 내부 경로를 화면까지 나른다', async () => {
      mockFetch([{ ...NOTIF, linkUrl: '/approvals' }], 0);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.notifications[0]?.linkUrl).toBe('/approvals'));
    });

    it('질의 문자열이 붙은 경로도 보존한다 — 게시글 알림이 이 형태다', async () => {
      mockFetch([{ ...NOTIF, linkUrl: '/admin/community/boards/detail?bbsId=BBS_01&pstSn=7' }], 0);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.notifications[0]?.linkUrl)
        .toBe('/admin/community/boards/detail?bbsId=BBS_01&pstSn=7'));
    });

    it('목적지가 없는 알림은 null 이다 — 누를 수 없는 버튼을 만들지 않는다', async () => {
      mockFetch([NOTIF], 0);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      expect(result.current.notifications[0]?.linkUrl).toBeNull();
    });

    /**
     * linkUrl 은 varchar(2000) 이고 관리자 알림 생성 API 로 임의 값이 들어온다.
     * 검증 없이 링크에 쓰면 열린 리다이렉트가 되고, javascript 스킴이면 그보다 나쁘다.
     */
    it.each([
      ['외부 origin', 'https://evil.example.com/steal'],
      ['프로토콜 상대 경로', '//evil.example.com/steal'],
      ['javascript 스킴', 'javascript:alert(1)'],
      ['자격 포함 URL', 'https://user:pw@evil.example.com/'],
      ['백슬래시 우회', '/\\evil.example.com'],
      ['상위 경로 이탈', '/admin/../../etc/passwd'],
    ])('%s 목적지는 버린다', async (_label, hostile) => {
      mockFetch([{ ...NOTIF, linkUrl: hostile }], 0);

      const { result } = renderHook(() => useNotifications());

      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      // 그대로 통과하면 알림 한 건으로 임의 목적지에 사용자를 보낼 수 있다.
      expect(result.current.notifications[0]?.linkUrl).toBeNull();
    });

    /**
     * 문자열이 아닌 목적지는 생성 응답 계약(zod)이 먼저 거절한다 — 훅까지 오지 않는다.
     * 즉 방어가 두 겹이다. 여기서 고정하는 불변식은 "어떤 경로로도 문자열 아닌 값이
     * linkUrl 에 앉지 않는다" 이며, 목록이 비는 것도 그 불변식을 지키는 결과다.
     */
    it('문자열이 아닌 목적지는 어떤 경우에도 linkUrl 에 앉지 않는다', async () => {
      mockFetch([{ ...NOTIF, linkUrl: { href: '/approvals' } }], 0);

      const { result } = renderHook(() => useNotifications());

      // 계약이 응답을 거절하므로 오류 상태가 올라온다 — '알림 없음' 으로 위장하지 않는다.
      await waitFor(() => expect(result.current.error).toBeTruthy());
      for (const n of result.current.notifications) {
        expect(n.linkUrl === null || (typeof n.linkUrl === 'string' && n.linkUrl.startsWith('/'))).toBe(true);
      }
    });
  });

  /*
    [2026-09-08] 단건 삭제.

    서버(DELETE /notifications/{notiSn})는 findOwnedNotification 으로 본인 알림만 지우는데
    호출부가 0 이었다 — 읽은 알림이 계속 쌓여도 정리할 방법이 없었다(보존 스케줄러는 기본
    비활성이고 보존 개월도 미정). 일괄 삭제는 서버 경로가 없어 범위가 제품 결정이다.
  */
  describe('단건 삭제', () => {
    it('삭제하면 목록에서 빠지고 미읽음이었으면 배지도 줄어든다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));
      vi.mocked(client.requestRaw).mockResolvedValue(
        { success: true, code: 'S000', message: 'success', data: null } as never,
      );

      await act(async () => { await result.current.removeNotification(1); });

      expect(client.requestRaw).toHaveBeenCalledWith({
        url: 'notifications/1',
        method: 'delete',
      });
      expect(result.current.notifications).toHaveLength(0);
      // 지운 알림이 배지에 남으면 열어도 찾을 수 없다.
      expect(result.current.unreadCount).toBe(2);
    });

    it('이미 읽은 알림을 지워도 배지는 그대로다', async () => {
      mockFetch([{ ...NOTIF, readYn: 'Y' }], 3);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      vi.mocked(client.requestRaw).mockResolvedValue(
        { success: true, code: 'S000', message: 'success', data: null } as never,
      );

      await act(async () => { await result.current.removeNotification(1); });

      expect(result.current.notifications).toHaveLength(0);
      expect(result.current.unreadCount).toBe(3);
    });

    it('삭제 실패는 알리고 목록을 건드리지 않는다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));
      vi.mocked(client.requestRaw).mockRejectedValue(new Error('500'));

      await act(async () => { await result.current.removeNotification(1); });

      // 실패했는데 목록에서 빼면 새로고침 전까지 없는 것처럼 보인다.
      expect(result.current.notifications).toHaveLength(1);
      expect(result.current.unreadCount).toBe(3);
      expect(toast).toHaveBeenCalledWith('알림을 삭제하지 못했습니다.', 'error');
    });
  });

  describe('읽음 처리', () => {
    it('단건 읽음은 즉시 반영하고 배지를 하나 줄인다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));
      vi.mocked(client.requestRaw).mockResolvedValue(
        { success: true, code: 'S000', message: 'success', data: null } as never,
      );

      await act(async () => { await result.current.markAsRead(1); });

      expect(client.requestRaw).toHaveBeenCalledWith({
        url: 'notifications/1/read',
        method: 'post',
      });
      expect(result.current.notifications[0]?.readYn).toBe('Y');
      expect(result.current.unreadCount).toBe(2);
    });

    it('배지는 0 아래로 내려가지 않는다', async () => {
      mockFetch([NOTIF], 0);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      vi.mocked(client.requestRaw).mockResolvedValue(
        { success: true, code: 'S000', message: 'success', data: null } as never,
      );

      await act(async () => { await result.current.markAsRead(1); });

      // 음수 배지는 화면에 '-1' 로 뜬다.
      expect(result.current.unreadCount).toBe(0);
    });

    it('읽음 처리 실패는 알리고 상태를 바꾸지 않는다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));
      vi.mocked(client.requestRaw).mockRejectedValue(new Error('500'));

      await act(async () => { await result.current.markAsRead(1); });

      // 실패했는데 읽음으로 바꾸면 서버와 화면이 어긋난 채 남는다.
      expect(result.current.notifications[0]?.readYn).toBe('N');
      expect(result.current.unreadCount).toBe(3);
      expect(toast).toHaveBeenCalledWith('알림 읽음 처리에 실패했습니다.', 'error');
    });

    it('단건 읽음 요청 중 섞인 REST count를 적용해 배지를 두 번 줄이지 않는다', async () => {
      mockFetch([NOTIF], 2);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(2));
      const readRequest = deferred<never>();
      vi.mocked(client.requestRaw).mockReturnValue(readRequest.promise);
      mockFetch([NOTIF], 1);

      let mark!: Promise<void>;
      act(() => { mark = result.current.markAsRead(1); });
      await act(async () => { await result.current.refresh(); });
      expect(result.current.unreadCount, 'pending POST의 결과를 REST count와 중복 반영하면 안 된다').toBe(2);

      await act(async () => {
        readRequest.resolve({ success: true, code: 'S000', message: 'success', data: null } as never);
        await mark;
      });

      expect(result.current.notifications[0]?.readYn).toBe('Y');
      expect(result.current.unreadCount).toBe(1);
    });

    it('U1→U2→U1 전환 뒤 옛 단건 요청 cleanup이 새 pending barrier를 지우지 않는다', async () => {
      mockFetch([NOTIF], 2);
      const { result, rerender } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(2));
      const oldRequest = deferred<never>();
      const newRequest = deferred<never>();
      vi.mocked(client.requestRaw)
        .mockReturnValueOnce(oldRequest.promise)
        .mockReturnValueOnce(newRequest.promise);

      let oldMark!: Promise<void>;
      act(() => { oldMark = result.current.markAsRead(1); });
      authUser = authorizedUser('U2');
      mockFetch([], 0);
      rerender();
      expect(result.current.notifications).toEqual([]);

      authUser = authorizedUser('U1');
      mockFetch([NOTIF], 2);
      rerender();
      await waitFor(() => expect(result.current.unreadCount).toBe(2));
      let newMark!: Promise<void>;
      act(() => { newMark = result.current.markAsRead(1); });

      await act(async () => {
        oldRequest.resolve({ success: true, code: 'S000', message: 'success', data: null } as never);
        await oldMark;
      });
      mockFetch([NOTIF], 1);
      await act(async () => { await result.current.refresh(); });
      expect(result.current.unreadCount, '옛 cleanup이 새 pending entry를 삭제하면 REST 1로 내려간다').toBe(2);

      await act(async () => {
        newRequest.resolve({ success: true, code: 'S000', message: 'success', data: null } as never);
        await newMark;
      });
      expect(result.current.unreadCount).toBe(1);
    });

    it('모두 읽음: 서버 미읽음도 불러온 미읽음도 없으면 요청하지 않는다', async () => {
      mockFetch([{ ...NOTIF, readYn: 'Y' }], 0);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      vi.mocked(client.requestRaw).mockClear();

      await act(async () => { await result.current.markAllAsRead(); });

      expect(client.requestRaw).not.toHaveBeenCalled();
    });

    /**
     * [2026-09-26 DIP B4 P2] 서버 일괄 읽음을 한 번 부른다. 종전에는 드로어에 불러온 알림만 한 건씩 읽음 처리해
     * 서버 미읽음 3건 중 2건이 남았다(2026-08-29 이 테스트가 그 범위를 고정했다). 이제 서버 전체를 옮기고,
     * 옮긴 건수를 말하고, 배지는 서버 수치로 되맞춘다.
     */
    it('모두 읽음은 서버 일괄 읽음을 한 번 부르고 옮긴 건수를 말하며 배지를 서버 수치로 되맞춘다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));
      vi.mocked(client.requestRaw).mockResolvedValue(
        { success: true, code: 'S000', message: 'success', data: 3 } as never,
      );
      mockFetch([{ ...NOTIF, readYn: 'Y' }], 0);

      await act(async () => { await result.current.markAllAsRead(); });

      expect(client.requestRaw).toHaveBeenCalledTimes(1);
      expect(vi.mocked(client.requestRaw).mock.calls[0]?.[0]).toEqual(expect.objectContaining({
        method: 'post', url: expect.stringContaining('notifications/read-all'),
      }));
      expect(result.current.notifications.every(n => n.readYn === 'Y')).toBe(true);
      expect(toast).toHaveBeenCalledWith('알림 3건을 읽음 처리했습니다.', 'success');
      await waitFor(() => expect(result.current.unreadCount).toBe(0));
    });

    it('불러온 미읽음이 없어도 서버 미읽음이 있으면 서버 일괄 읽음을 부른다', async () => {
      mockFetch([{ ...NOTIF, readYn: 'Y' }], 4);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(4));
      vi.mocked(client.requestRaw).mockResolvedValue(
        { success: true, code: 'S000', message: 'success', data: 4 } as never,
      );

      await act(async () => { await result.current.markAllAsRead(); });

      expect(client.requestRaw).toHaveBeenCalledTimes(1);
    });

    it('U1 재로그인 뒤 옛 일괄 요청의 완료는 새 사용자 상태를 건드리지 않는다', async () => {
      mockFetch([NOTIF], 2);
      const { result, rerender } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(2));
      const oldRequest = deferred<never>();
      vi.mocked(client.requestRaw).mockReturnValueOnce(oldRequest.promise);

      let oldMark!: Promise<void>;
      act(() => { oldMark = result.current.markAllAsRead(); });
      authUser = authorizedUser('U2');
      mockFetch([], 0);
      rerender();
      authUser = authorizedUser('U1');
      mockFetch([NOTIF], 2);
      rerender();
      await waitFor(() => expect(result.current.unreadCount).toBe(2));
      toast.mockClear();

      await act(async () => {
        oldRequest.resolve({ success: true, code: 'S000', message: 'success', data: 2 } as never);
        await oldMark;
      });

      expect(result.current.notifications[0]?.readYn).toBe('N');
      expect(result.current.unreadCount).toBe(2);
      expect(toast).not.toHaveBeenCalled();
    });

    it('모두 읽음 실패는 알리고 서버 상태로 되맞춘다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      vi.mocked(client.requestRaw).mockRejectedValue(new Error('500'));
      const getCallsBefore = vi.mocked(client.getRaw).mock.calls.length;

      await act(async () => { await result.current.markAllAsRead(); });

      expect(toast).toHaveBeenCalledWith('알림을 모두 읽음 처리하지 못했습니다.', 'error');
      expect(vi.mocked(client.getRaw).mock.calls.length).toBeGreaterThan(getCallsBefore);
      expect(result.current.notifications[0]?.readYn).toBe('N');
    });
  });

  describe('[DIP B4 P2] 폴링과 알림 센터 연동', () => {
    afterEach(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    });

    it('탭이 숨어 있으면 60초 되맞춤을 건너뛰고, 다시 보이면 곧바로 되맞춘다', async () => {
      vi.useFakeTimers();
      const { unmount } = renderHook(() => useNotifications());
      await act(async () => { await Promise.resolve(); });
      const before = vi.mocked(client.getRaw).mock.calls.length;
      expect(before).toBeGreaterThan(0);

      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      await act(async () => { vi.advanceTimersByTime(60000); });
      expect(vi.mocked(client.getRaw).mock.calls.length, '숨은 탭이 60초마다 요청을 보낸다').toBe(before);

      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(vi.mocked(client.getRaw).mock.calls.length).toBeGreaterThan(before);
      unmount();
      vi.clearAllTimers();
    });

    it('알림 센터가 알린 변경은 배지·드로어를 다시 읽고, 자기 신호로는 다시 읽지 않는다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      const before = vi.mocked(client.getRaw).mock.calls.length;

      await act(async () => { announceNotificationsChanged('header'); });
      expect(vi.mocked(client.getRaw).mock.calls.length).toBe(before);

      mockFetch([{ ...NOTIF, readYn: 'Y' }], 0);
      await act(async () => { announceNotificationsChanged('center'); });
      await waitFor(() => expect(result.current.unreadCount).toBe(0));
    });

    it('실시간 알림이 오면 알림 센터에 변경을 알린다', async () => {
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_dest: string, cb: (m: { body: string }) => void) => {
        handler = cb;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const centerListener = vi.fn();
      const unsubscribe = subscribeNotificationsChanged('center', centerListener);
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));

      await act(async () => {
        handler!({ body: JSON.stringify({ ...NOTIF, notiSn: 77, notiTtlNm: '새 알림' }) });
      });

      expect(centerListener).toHaveBeenCalledTimes(1);
      unsubscribe();
    });
  });

  describe('구독과 정리', () => {
    it('Principal 큐 구독을 REST snapshot보다 먼저 시작한다', async () => {
      const subscribe = vi.fn(() => ({ unsubscribe: vi.fn() }));
      wsState = { client: { subscribe }, isConnected: true };

      renderHook(() => useNotifications());

      await waitFor(() => expect(client.getRaw).toHaveBeenCalled());
      expect(subscribe.mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(client.getRaw).mock.invocationCallOrder[0]!);
    });

    it('SUBSCRIBE가 동기 실패해도 REST 초기 조회와 주기 reconcile을 유지한다', async () => {
      vi.useFakeTimers();
      const subscribe = vi.fn(() => { throw new Error('broker disconnected'); });
      wsState = { client: { subscribe }, isConnected: true };
      const { result, unmount } = renderHook(() => useNotifications());

      await act(async () => { await Promise.resolve(); });
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(result.current.notifications).toHaveLength(1);
      const before = vi.mocked(client.getRaw).mock.calls.length;

      await act(async () => { await vi.advanceTimersByTimeAsync(60000); });

      expect(vi.mocked(client.getRaw).mock.calls.length).toBeGreaterThan(before);
      unmount();
      vi.clearAllTimers();
    });

    it('WebSocket 이 없으면 60초 폴링으로 대체한다', async () => {
      // ⚠ 렌더 **전에** 가짜 타이머를 켜야 한다 — 훅이 붙이는 setInterval 이 가짜여야
      //   advanceTimersByTime 으로 앞당길 수 있다. 렌더 뒤에 켜면 이미 실제 타이머라 안 움직인다.
      vi.useFakeTimers();
      renderHook(() => useNotifications());

      // 초기 로드(마이크로태스크)를 흘려보낸다. waitFor 는 가짜 타이머와 충돌하므로 쓰지 않는다.
      await act(async () => { await Promise.resolve(); });
      const before = vi.mocked(client.getRaw).mock.calls.length;
      expect(before).toBeGreaterThan(0);

      await act(async () => { vi.advanceTimersByTime(60000); });

      // 폴백 폴링이 없으면 WebSocket 이 안 붙는 환경에서 알림이 영원히 갱신되지 않는다.
      expect(vi.mocked(client.getRaw).mock.calls.length).toBeGreaterThan(before);
    });

    it('언마운트하면 폴링을 멈춘다', async () => {
      const { result, unmount } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));

      unmount();
      const after = vi.mocked(client.getRaw).mock.calls.length;

      // 언마운트 뒤라 새 타이머는 붙지 않는다 — 실제 타이머로 충분히 기다려 확인한다.
      await new Promise(r => setTimeout(r, 50));

      // clearInterval 이 빠지면 화면을 떠난 뒤에도 60초마다 서버를 두들긴다.
      expect(vi.mocked(client.getRaw).mock.calls.length).toBe(after);
    });

    it('WebSocket 이 연결되면 Principal 전용 큐만 구독하고 언마운트 시 해제한다', async () => {
      const userSub = { unsubscribe: vi.fn() };
      const subscribe = vi.fn((_destination: string, _handler: (message: { body: string }) => void) => userSub);
      wsState = { client: { subscribe }, isConnected: true };

      const { unmount } = renderHook(() => useNotifications());

      await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
      expect(subscribe.mock.calls.map(c => c[0]))
        .toEqual(['/user/queue/notifications']);

      unmount();
      // 해제하지 않으면 화면을 떠난 뒤에도 메시지가 도착해 사라진 상태를 갱신한다.
      expect(userSub.unsubscribe).toHaveBeenCalled();
    });

    it('unsubscribe가 실패해도 lifecycle을 폐기해 늦은 메시지를 무시한다', async () => {
      let handler: ((m: { body: string }) => void) | undefined;
      const unsubscribe = vi.fn(() => { throw new Error('already disconnected'); });
      const subscribe = vi.fn((_destination: string, callback: (m: { body: string }) => void) => {
        handler = callback;
        return { unsubscribe };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { unmount } = renderHook(() => useNotifications());
      await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));

      expect(() => unmount()).not.toThrow();
      await act(async () => {
        handler!({ body: JSON.stringify({ ...NOTIF, notiSn: 99, notiTtlNm: '늦은 알림' }) });
      });

      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(toast).not.toHaveBeenCalled();
    });

    it('실시간 알림이 오면 맨 앞에 붙이고 배지를 늘린다', async () => {
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_dest: string, cb: (m: { body: string }) => void) => {
        handler = cb;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };

      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));

      await act(async () => {
        handler!({ body: JSON.stringify({ notiSn: 99, notiTtlNm: '보안 경고', notiCn: 'C' }) });
      });

      // 뒤에 붙이면 새 알림이 스크롤 아래로 밀려 보이지 않는다.
      expect(result.current.notifications[0]?.notiSn).toBe(99);
      expect(result.current.notifications).toHaveLength(2);
      expect(result.current.unreadCount).toBe(4);
      expect(toast).toHaveBeenCalledWith('보안 경고', 'success');
    });

    it('느린 REST snapshot이 그 뒤 도착한 실시간 알림을 지우거나 배지를 낮추지 않는다', async () => {
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_dest: string, cb: (m: { body: string }) => void) => {
        handler = cb;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));

      const staleList = deferred<ReturnType<typeof listResponse>>();
      const staleCount = deferred<ReturnType<typeof countResponse>>();
      let listCalls = 0;
      let countCalls = 0;
      const live = { ...NOTIF, notiSn: 99, notiTtlNm: '새 알림' };
      vi.mocked(client.getRaw).mockImplementation((url: string) => {
        if (url.includes('unread-count')) {
          countCalls += 1;
          return countCalls === 1 ? staleCount.promise : Promise.resolve(countResponse(4));
        }
        listCalls += 1;
        return listCalls === 1 ? staleList.promise : Promise.resolve(listResponse([NOTIF]));
      });

      let refresh!: Promise<void>;
      act(() => { refresh = result.current.refresh(); });
      await act(async () => {
        handler!({ body: JSON.stringify(live) });
      });
      expect(result.current.unreadCount).toBe(4);

      await act(async () => {
        staleList.resolve(listResponse([NOTIF]));
        staleCount.resolve(countResponse(3));
        await refresh;
      });

      expect(result.current.notifications.map(item => item.notiSn)).toEqual([99, 1]);
      expect(result.current.unreadCount).toBe(4);
      expect(listCalls).toBe(2);
    });

    it('REST와 STOMP가 같은 notiSn을 전달해도 한 건·한 번만 반영한다', async () => {
      mockFetch([], 0);
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_dest: string, cb: (m: { body: string }) => void) => {
        handler = cb;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(0));
      const live = { ...NOTIF, notiSn: 99, notiTtlNm: '중복 방지' };

      await act(async () => { handler!({ body: JSON.stringify(live) }); });
      mockFetch([live], 1);
      await act(async () => { await result.current.refresh(); });
      await act(async () => { handler!({ body: JSON.stringify(live) }); });

      expect(result.current.notifications.filter(item => item.notiSn === 99)).toHaveLength(1);
      expect(result.current.unreadCount).toBe(1);
      expect(toast).toHaveBeenCalledTimes(1);
    });

    it('페이지보다 많은 WS 알림도 서버 visible window로 수렴하고 오래된 replay를 되살리지 않는다', async () => {
      mockFetch([], 0);
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_dest: string, cb: (m: { body: string }) => void) => {
        handler = cb;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(0));

      const burst = Array.from({ length: 11 }, (_, index) => ({
        ...NOTIF,
        notiSn: 100 + index,
        notiTtlNm: `burst-${index}`,
      }));
      await act(async () => {
        for (const notification of burst) handler!({ body: JSON.stringify(notification) });
      });
      expect(result.current.notifications).toHaveLength(10);
      expect(result.current.unreadCount).toBe(11);

      const serverWindow = [...burst].reverse().slice(0, 10);
      mockFetch(serverWindow, 11);
      await act(async () => { await result.current.refresh(); });

      expect(result.current.notifications.map(item => item.notiSn))
        .toEqual(serverWindow.map(item => item.notiSn));
      expect(result.current.unreadCount).toBe(11);

      toast.mockClear();
      await act(async () => { handler!({ body: JSON.stringify(burst[0]) }); });
      expect(result.current.notifications.map(item => item.notiSn))
        .toEqual(serverWindow.map(item => item.notiSn));
      expect(result.current.unreadCount).toBe(11);
      expect(toast).not.toHaveBeenCalled();
    });

    it('놓친 최신 WS가 한 페이지를 채우면 전달받은 오래된 event를 window 밖으로 retire한다', async () => {
      mockFetch([], 0);
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_dest: string, cb: (m: { body: string }) => void) => {
        handler = cb;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(0));

      const deliveredOld = {
        ...NOTIF,
        notiSn: 101,
        notiTtlNm: '먼저 전달된 오래된 알림',
        crtDt: '2026-09-03T00:01:00',
      };
      await act(async () => { handler!({ body: JSON.stringify(deliveredOld) }); });

      const missedNewer = Array.from({ length: 10 }, (_, index) => ({
        ...NOTIF,
        notiSn: 102 + index,
        notiTtlNm: `놓친 최신 알림-${index}`,
        crtDt: `2026-09-03T00:${String(index + 2).padStart(2, '0')}:00`,
      })).reverse();
      mockFetch(missedNewer, 11);
      await act(async () => { await result.current.refresh(); });

      expect(result.current.notifications.map(item => item.notiSn))
        .toEqual(missedNewer.map(item => item.notiSn));
      expect(result.current.notifications.some(item => item.notiSn === deliveredOld.notiSn)).toBe(false);
      expect(result.current.unreadCount).toBe(11);

      await act(async () => { await result.current.refresh(); });
      expect(result.current.notifications.map(item => item.notiSn))
        .toEqual(missedNewer.map(item => item.notiSn));
    });

    it('PostgreSQL microsecond 정렬을 JS millisecond로 절단하지 않는다', async () => {
      mockFetch([], 0);
      let handler: ((m: { body: string }) => void) | undefined;
      wsState = {
        client: {
          subscribe: (_dest: string, cb: (m: { body: string }) => void) => {
            handler = cb;
            return { unsubscribe: vi.fn() };
          },
        },
        isConnected: true,
      };
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(0));

      const olderHigherId = {
        ...NOTIF,
        notiSn: 102,
        crtDt: '2026-09-03T00:00:00.000001',
      };
      const newerLowerId = {
        ...NOTIF,
        notiSn: 101,
        crtDt: '2026-09-03T00:00:00.000002',
      };
      await act(async () => { handler!({ body: JSON.stringify(olderHigherId) }); });
      mockFetch([newerLowerId], 2);
      await act(async () => { await result.current.refresh(); });

      expect(result.current.notifications.map(item => item.notiSn)).toEqual([101, 102]);
    });

    it('WebSocket 연결 중에도 60초마다 REST 정본과 재조정한다', async () => {
      vi.useFakeTimers();
      const subscribe = vi.fn(() => ({ unsubscribe: vi.fn() }));
      wsState = { client: { subscribe }, isConnected: true };
      const { unmount } = renderHook(() => useNotifications());
      await act(async () => { await Promise.resolve(); });
      const before = vi.mocked(client.getRaw).mock.calls.length;

      await act(async () => { await vi.advanceTimersByTimeAsync(60000); });

      expect(vi.mocked(client.getRaw).mock.calls.length).toBeGreaterThan(before);
      unmount();
      vi.clearAllTimers();
    });

    it('느린 REST snapshot은 그 뒤 성공한 단건 읽음을 미읽음으로 되돌리지 않는다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.unreadCount).toBe(3));
      vi.mocked(client.requestRaw).mockResolvedValue(
        { success: true, code: 'S000', message: 'success', data: null } as never,
      );

      const staleList = deferred<ReturnType<typeof listResponse>>();
      const staleCount = deferred<ReturnType<typeof countResponse>>();
      let listCalls = 0;
      let countCalls = 0;
      vi.mocked(client.getRaw).mockImplementation((url: string) => {
        if (url.includes('unread-count')) {
          countCalls += 1;
          return countCalls === 1 ? staleCount.promise : Promise.resolve(countResponse(2));
        }
        listCalls += 1;
        return listCalls === 1
          ? staleList.promise
          : Promise.resolve(listResponse([{ ...NOTIF, readYn: 'Y' }]));
      });

      let refresh!: Promise<void>;
      act(() => { refresh = result.current.refresh(); });
      await act(async () => { await result.current.markAsRead(1); });
      await act(async () => {
        staleList.resolve(listResponse([NOTIF]));
        staleCount.resolve(countResponse(3));
        await refresh;
      });

      expect(result.current.notifications[0]?.readYn).toBe('Y');
      expect(result.current.unreadCount).toBe(2);
    });

    it('모두 읽음 처리 중 새로 온 알림은 미읽음으로 남긴다', async () => {
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_dest: string, cb: (m: { body: string }) => void) => {
        handler = cb;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      const readRequest = deferred<never>();
      vi.mocked(client.requestRaw).mockReturnValue(readRequest.promise);

      let markAll!: Promise<void>;
      act(() => { markAll = result.current.markAllAsRead(); });
      await act(async () => {
        handler!({ body: JSON.stringify({ ...NOTIF, notiSn: 99, notiTtlNm: '처리 중 도착' }) });
      });
      // 서버는 요청 시점의 미읽음만 옮겼고, 처리 중 도착한 알림은 여전히 미읽음이다.
      mockFetch([{ ...NOTIF, notiSn: 99, notiTtlNm: '처리 중 도착' }, { ...NOTIF, readYn: 'Y' }], 1);
      await act(async () => {
        readRequest.resolve({ success: true, code: 'S000', message: 'success', data: 3 } as never);
        await markAll;
      });

      expect(result.current.notifications.find(item => item.notiSn === 1)?.readYn).toBe('Y');
      expect(result.current.notifications.find(item => item.notiSn === 99)?.readYn).toBe('N');
      await waitFor(() => expect(result.current.unreadCount).toBe(1));
    });

    it('겹친 두 refresh가 역순 완료돼도 최신 요청만 반영한다', async () => {
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      const listA = deferred<ReturnType<typeof listResponse>>();
      const countA = deferred<ReturnType<typeof countResponse>>();
      const listB = deferred<ReturnType<typeof listResponse>>();
      const countB = deferred<ReturnType<typeof countResponse>>();
      let listCalls = 0;
      let countCalls = 0;
      vi.mocked(client.getRaw).mockImplementation((url: string) => {
        if (url.includes('unread-count')) {
          countCalls += 1;
          return countCalls === 1 ? countA.promise : countB.promise;
        }
        listCalls += 1;
        return listCalls === 1 ? listA.promise : listB.promise;
      });

      let refreshA!: Promise<void>;
      let refreshB!: Promise<void>;
      act(() => {
        refreshA = result.current.refresh();
        refreshB = result.current.refresh();
      });
      await act(async () => {
        listB.resolve(listResponse([{ ...NOTIF, notiSn: 22 }]));
        countB.resolve(countResponse(2));
        await refreshB;
      });
      await act(async () => {
        listA.resolve(listResponse([{ ...NOTIF, notiSn: 11 }]));
        countA.resolve(countResponse(11));
        await refreshA;
      });

      expect(result.current.notifications.map(item => item.notiSn)).toEqual([22]);
      expect(result.current.unreadCount).toBe(2);
    });

    it('로그아웃 뒤 완료된 이전 사용자 요청은 상태·오류·토스트를 바꾸지 않는다', async () => {
      const { result, rerender } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      const delayedList = deferred<never>();
      const delayedCount = deferred<never>();
      vi.mocked(client.getRaw).mockImplementation((url: string) => (
        url.includes('unread-count') ? delayedCount.promise : delayedList.promise
      ));

      let refresh!: Promise<void>;
      act(() => { refresh = result.current.refresh(); });
      authUser = null;
      rerender();
      await waitFor(() => expect(result.current.notifications).toEqual([]));
      toast.mockClear();

      await act(async () => {
        delayedList.reject(new Error('old user failure'));
        delayedCount.resolve(countResponse(99));
        await refresh;
      });

      expect(result.current.notifications).toEqual([]);
      expect(result.current.unreadCount).toBe(0);
      expect(result.current.error).toBeNull();
      expect(toast).not.toHaveBeenCalled();
    });

    it('사용자 전환 commit에서 이전 상태와 늦은 STOMP 메시지를 함께 폐기한다', async () => {
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_destination: string, callback: (m: { body: string }) => void) => {
        handler = callback;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { result, rerender } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      const u1Handler = handler!;
      toast.mockClear();
      mockFetch([], 0);

      authUser = authorizedUser('U2');
      rerender();
      await act(async () => {
        u1Handler({ body: JSON.stringify({ ...NOTIF, notiSn: 99, notiTtlNm: 'U1 전용 알림' }) });
      });

      expect(result.current.notifications).toEqual([]);
      expect(result.current.unreadCount).toBe(0);
      expect(result.current.notifications.some(item => item.notiSn === 99)).toBe(false);
      expect(toast).not.toHaveBeenCalled();
    });

    it('형식이 깨진 WebSocket 프레임은 상태·배지를 오염시키지 않는다', async () => {
      let handler: ((m: { body: string }) => void) | undefined;
      const subscribe = vi.fn((_dest: string, cb: (m: { body: string }) => void) => {
        handler = cb;
        return { unsubscribe: vi.fn() };
      });
      wsState = { client: { subscribe }, isConnected: true };
      const { result } = renderHook(() => useNotifications());
      await waitFor(() => expect(result.current.notifications).toHaveLength(1));
      const beforeCount = result.current.unreadCount;

      await act(async () => {
        handler!({ body: '{invalid-json' });
        handler!({ body: JSON.stringify({ notiTtlNm: 'ID 없는 알림' }) });
      });

      expect(result.current.notifications).toEqual([expect.objectContaining({ notiSn: 1 })]);
      expect(result.current.unreadCount).toBe(beforeCount);
      expect(toast).not.toHaveBeenCalledWith('ID 없는 알림', 'success');
    });

    it('로그인 사용자가 없으면 조회하지 않는다', async () => {
      authUser = null;

      renderHook(() => useNotifications());
      vi.useFakeTimers();
      await act(async () => { vi.advanceTimersByTime(60000); });
      vi.useRealTimers();

      // 비로그인 상태에서 알림 API 를 두들기면 401 이 쌓인다.
      expect(client.getRaw).not.toHaveBeenCalled();
    });
  });
});
