import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { SessionExpiryWarning } from '../session-expiry-warning';

/**
 * 회귀 방어: "세션 연장을 눌러도 팝업이 30초마다 다시 뜬다".
 *
 * 원인은 연장 호출이 client.post('/auth/reissue') 였던 것이다. axios baseURL 이 브라우저에서
 * '/api/v1' 이라 '/api/v1/auth/reissue' 로 나갔고, 이 경로는 next.config rewrite 로 백엔드에
 * 그대로 전달되므로 **200 으로 성공**했다(그래서 catch 도, 에러 로그도 없었다).
 * 그러나 accessToken·session_exp 쿠키를 심는 주체는 Next Route Handler('/api/auth/reissue') 뿐이라
 * 만료시각은 옛 값 그대로 남았고, 팝업만 닫힌 뒤 다음 체크에서 다시 떴다.
 *
 * 따라서 이 테스트는 "reissue 가 호출됐는가"만 보지 않는다 — 그건 버그 시절에도 참이었다.
 * **만료시각이 실제로 갱신됐을 때만 경고가 닫히는가**를 본다.
 */

const logoutMock = vi.fn();
vi.mock('@/contexts/AuthContext', () => ({
    useAuth: () => ({ user: { userId: 'webmaster' }, logout: logoutMock }),
}));

// vitest.setup.ts 의 글로벌 Dialog 모킹은 open 을 무시하고 children 을 항상 렌더한다.
// 그러면 "경고가 닫혔는가"를 DOM 으로 관측할 수 없어 이 테스트의 핵심 명제가 증명되지 않는다.
// 파일 로컬 모킹으로 덮어써 open 을 존중하게 한다(실제 Radix 동작과 동일한 관측 가능성 확보).
vi.mock('@/components/ui/dialog', () => ({
    Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
        open ? <div role="dialog">{children}</div> : null,
    DialogContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    DialogTitle: ({ children, className }: { children: React.ReactNode; className?: string }) => (
        <h2 className={className}>{children}</h2>
    ),
    DialogDescription: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const reissueMock = vi.fn();
vi.mock('@/services/foundation/auth/authService', () => ({
    authService: { reissue: (...args: unknown[]) => reissueMock(...args) },
}));

/** session_exp 쿠키를 지금으로부터 offsetMs 뒤로 설정한다. */
function setSessionExp(offsetMs: number) {
    document.cookie = `session_exp=${Date.now() + offsetMs}; path=/`;
}

describe('SessionExpiryWarning', () => {
    beforeEach(() => {
        reissueMock.mockReset();
        logoutMock.mockReset();
    });

    afterEach(() => {
        document.cookie = 'session_exp=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    });

    it('만료 5분 이내면 경고를 띄운다', async () => {
        setSessionExp(2 * 60 * 1000); // 2분 남음
        render(<SessionExpiryWarning />);
        expect(await screen.findByText('세션이 곧 만료됩니다')).toBeInTheDocument();
    });

    it('연장이 만료시각을 실제로 갱신하면 경고를 닫는다', async () => {
        setSessionExp(2 * 60 * 1000);
        // Route Handler 가 하는 일을 흉내낸다: 성공 시 서버가 session_exp 쿠키를 미래로 재설정.
        reissueMock.mockImplementation(async () => {
            setSessionExp(30 * 60 * 1000);
        });

        render(<SessionExpiryWarning />);
        await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));

        await waitFor(() => expect(reissueMock).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('[회귀] 200 을 받아도 만료시각이 그대로면 경고를 닫지 않고 실패를 알린다', async () => {
        setSessionExp(2 * 60 * 1000);
        // 버그 재현: 호출은 성공(resolve)하지만 쿠키는 갱신되지 않는다.
        // 종전 구현은 여기서 팝업을 닫았고, 그래서 30초 뒤 다시 떴다.
        reissueMock.mockResolvedValue({ accessToken: 'new-token' });

        render(<SessionExpiryWarning />);
        await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('세션 연장에 실패했습니다');
        // 경고가 그대로 열려 있어야 사용자가 재시도/로그아웃을 선택할 수 있다.
        expect(screen.getByText('세션이 곧 만료됩니다')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('연장 호출이 예외로 실패하고 세션도 그대로면 경고를 유지한다', async () => {
        setSessionExp(2 * 60 * 1000);
        reissueMock.mockRejectedValue(new Error('401 Unauthorized'));

        render(<SessionExpiryWarning />);
        await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('세션 연장에 실패했습니다');
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('[회귀] 자동 재발급과 경합해 내 요청이 401 이어도 세션이 연장됐으면 경고를 닫는다', async () => {
        // 백엔드는 재발급 때 리프레시 토큰을 **회전**한다(같은 토큰 재사용은 401 — 2026-08-27 실측).
        // axios 인터셉터의 자동 재발급과 이 버튼이 겹치면 늦게 도착한 쪽만 401 이 되는데,
        // 그때 세션은 이미 연장돼 있다. 요청 성공 여부로 판정하면 멀쩡한 세션을 두고
        // "다시 시도"만 반복하게 된다 — 사용자가 팝업을 벗어나지 못한 실제 증상이다.
        setSessionExp(2 * 60 * 1000);
        reissueMock.mockImplementation(async () => {
            setSessionExp(55 * 60 * 1000); // 동시에 진행된 자동 재발급이 세션을 연장했다
            throw new Error('401 Unauthorized');
        });

        render(<SessionExpiryWarning />);
        await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('세션이 실제로 만료돼 재시도가 무의미하면 모달 상·하단을 종료 안내로 전환한다', async () => {
        // Route Handler 는 401/403 을 SESSION_EXPIRED 로 구분해 내려준다.
        // 이때 '다시 시도'는 눌러도 절대 성공할 수 없는 죽은 어포던스이고, 연장 권유 문구도 함께 거둔다.
        setSessionExp(2 * 60 * 1000);
        reissueMock.mockRejectedValue({
            response: { status: 401, data: { code: 'SESSION_EXPIRED' } },
        });

        render(<SessionExpiryWarning />);
        await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('세션이 만료되었거나 종료되어 연장할 수 없습니다');
        expect(screen.getByText('세션 종료')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: '세션을 연장할 수 없습니다' })).toBeInTheDocument();
        expect(screen.queryByText('세션 만료 예정')).not.toBeInTheDocument();
        expect(screen.queryByText('세션이 곧 만료됩니다')).not.toBeInTheDocument();
        expect(screen.queryByText(/작업을 계속하시려면 세션을 연장해 주세요/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '다시 로그인' })).toBeInTheDocument();
    });

    it('일시 장애 응답은 세션 대체로 안내하지 않고 다시 시도할 수 있다', async () => {
        setSessionExp(3 * 60 * 1000);
        reissueMock.mockRejectedValue({ response: { status: 503, data: { code: 'SESSION_REPLACED' } } });
        render(<SessionExpiryWarning />);
        await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));
        expect(screen.queryByText('다른 곳에서 로그인됨')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    });

    it('다른 곳에서 로그인해 연장할 수 없으면 모달 제목·배지·본문을 교체 사유로 전환하고 연장 권유 문구를 감춘다', async () => {
        setSessionExp(3 * 60 * 1000);
        reissueMock.mockRejectedValue({
            response: { status: 401, data: { code: 'SESSION_REPLACED' } },
        });

        render(<SessionExpiryWarning />);
        await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));

        expect(await screen.findByRole('alert')).toHaveTextContent(
            '다른 곳에서 같은 계정으로 로그인하여 현재 세션을 연장할 수 없습니다',
        );
        expect(screen.getByText('다른 곳에서 로그인됨')).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { name: '세션을 연장할 수 없습니다' })).toHaveLength(1);
        expect(screen.getByText(/자동 로그아웃까지/)).toBeInTheDocument();
        expect(screen.queryByText('세션 만료 예정')).not.toBeInTheDocument();
        expect(screen.queryByText('세션이 곧 만료됩니다')).not.toBeInTheDocument();
        expect(screen.queryByText(/작업을 계속하시려면 세션을 연장해 주세요/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '세션 연장' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '다시 로그인' })).toBeInTheDocument();
    });

    it('다른 탭이 먼저 세션을 연장해 session_exp 가 연장됐다면 내 요청이 SESSION_EXPIRED 여도 모달을 닫는다', async () => {
        setSessionExp(2 * 60 * 1000);
        reissueMock.mockImplementation(async () => {
            setSessionExp(55 * 60 * 1000);
            throw { response: { status: 401, data: { code: 'SESSION_EXPIRED' } } };
        });

        render(<SessionExpiryWarning />);
        await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('대체 안내 상태에서 다시 로그인을 누르면 expired=replaced 사유를 실어 로그인으로 이동한다', async () => {
        setSessionExp(3 * 60 * 1000);
        reissueMock.mockRejectedValue({
            response: { status: 401, data: { code: 'SESSION_REPLACED' } },
        });
        logoutMock.mockResolvedValueOnce(undefined);
        const originalLocation = window.location;
        const fakeLocation = { pathname: '/admin/survey/hub', search: '?tab=manage', href: '' };
        Object.defineProperty(window, 'location', { value: fakeLocation, configurable: true, writable: true });
        try {
            render(<SessionExpiryWarning />);
            await userEvent.click(await screen.findByRole('button', { name: '세션 연장' }));
            await userEvent.click(await screen.findByRole('button', { name: '다시 로그인' }));

            await waitFor(() => expect(logoutMock).toHaveBeenCalledTimes(1));
            expect(logoutMock).toHaveBeenCalledWith({ localOnly: true, reason: 'replaced' });
            expect(fakeLocation.href).toContain('/login?expired=replaced&redirect=');
        } finally {
            Object.defineProperty(window, 'location', { value: originalLocation, configurable: true, writable: true });
        }
    });

    /**
     * 만료 힌트 쿠키는 같은 브라우저의 탭이 함께 쓴다. 한 탭에서 연장하면 다른 탭의 경고는 화면의 숫자가 아니라
     * 그 쿠키를 따라야 한다 — 숫자만 세다 0 에서 로그아웃하면 방금 연장한 세션을 다른 탭이 끊는다. 같은 이유로
     * 쿠키가 만료와 함께 사라진 뒤와 연장 응답을 기다리는 동안에도 화면의 숫자가 아니라 만료 시각으로 판단한다.
     */
    describe('카운트다운은 화면의 숫자가 아니라 만료 시각을 따른다', () => {
        beforeEach(() => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            // 로그아웃 뒤의 화면 이동(jsdom 미구현)까지 가지 않게 끝나지 않는 로그아웃으로 둔다.
            logoutMock.mockReturnValue(new Promise(() => {}));
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('만료가 경고 구간 밖으로 밀리면 경고를 닫고 로그아웃하지 않는다', async () => {
            setSessionExp(2 * 60 * 1000);
            render(<SessionExpiryWarning />);
            expect(await screen.findByRole('dialog')).toBeInTheDocument();

            setSessionExp(30 * 60 * 1000); // 다른 탭의 연장이 공유 쿠키를 갱신했다
            await act(() => vi.advanceTimersByTimeAsync(1500));

            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(logoutMock).not.toHaveBeenCalled();
        });

        it('화면의 남은 시간이 다 돼도 그사이 늘어난 만료 시각 전에는 로그아웃하지 않는다', async () => {
            setSessionExp(1500);
            render(<SessionExpiryWarning />);
            expect(await screen.findByRole('dialog')).toBeInTheDocument();

            setSessionExp(4 * 60 * 1000); // 여전히 경고 구간이지만 처음 본 만료 시각은 지나도 된다
            await act(() => vi.advanceTimersByTimeAsync(3000));

            expect(logoutMock).not.toHaveBeenCalled();
            expect(screen.getByRole('dialog')).toBeInTheDocument();
            expect(screen.getByText(/^3:5\d$/)).toBeInTheDocument();
        });

        it('아무도 연장하지 않으면 만료 시각에 로그아웃한다', async () => {
            setSessionExp(1500);
            render(<SessionExpiryWarning />);
            expect(await screen.findByRole('dialog')).toBeInTheDocument();

            await act(() => vi.advanceTimersByTimeAsync(3000));

            expect(logoutMock).toHaveBeenCalled();
        });

        it('만료와 함께 힌트 쿠키가 사라져도 마지막으로 읽은 만료 시각에 로그아웃한다', async () => {
            setSessionExp(90 * 1000);
            render(<SessionExpiryWarning />);
            expect(await screen.findByRole('dialog')).toBeInTheDocument();

            // 숨은 탭처럼 타이머가 밀린 사이 만료 시각이 지났고, 힌트 쿠키도 수명이 다해 사라졌다.
            document.cookie = 'session_exp=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
            vi.setSystemTime(Date.now() + 2 * 60 * 1000);
            await act(() => vi.advanceTimersByTimeAsync(1500));

            expect(logoutMock).toHaveBeenCalled();
        });

        it('연장 응답을 기다리는 사이 만료 시각이 지나도 그 요청이 연장한 세션을 끊지 않는다', async () => {
            setSessionExp(1500);
            let respond: () => void = () => {};
            reissueMock.mockImplementation(() => new Promise<void>(resolve => {
                respond = () => {
                    setSessionExp(30 * 60 * 1000);
                    resolve();
                };
            }));
            render(<SessionExpiryWarning />);
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            await user.click(await screen.findByRole('button', { name: '세션 연장' }));
            await waitFor(() => expect(reissueMock).toHaveBeenCalledTimes(1));

            await act(() => vi.advanceTimersByTimeAsync(3000)); // 만료 시각이 지났고 응답은 아직 없다
            expect(logoutMock).not.toHaveBeenCalled();

            await act(async () => respond());
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(logoutMock).not.toHaveBeenCalled();
        });

        it('기다린 연장이 실패로 끝나면 지난 만료 시각대로 로그아웃한다', async () => {
            setSessionExp(1500);
            let fail: () => void = () => {};
            reissueMock.mockImplementation(() => new Promise<void>((_, reject) => {
                fail = () => reject(new Error('503 Service Unavailable'));
            }));
            render(<SessionExpiryWarning />);
            const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
            await user.click(await screen.findByRole('button', { name: '세션 연장' }));
            await waitFor(() => expect(reissueMock).toHaveBeenCalledTimes(1));

            await act(() => vi.advanceTimersByTimeAsync(3000));
            expect(logoutMock).not.toHaveBeenCalled();

            await act(async () => fail());
            await act(() => vi.advanceTimersByTimeAsync(1500));
            expect(logoutMock).toHaveBeenCalled();
        });

        it('대체 안내 상태에서 카운트다운이 끝나 자동 종료돼도 로컬 정리(localOnly)와 expired=replaced 사유를 유지한다', async () => {
            setSessionExp(2500);
            reissueMock.mockRejectedValue({
                response: { status: 401, data: { code: 'SESSION_REPLACED' } },
            });
            logoutMock.mockResolvedValueOnce(undefined);
            const originalLocation = window.location;
            const fakeLocation = { pathname: '/admin/work-hub', search: '', href: '' };
            Object.defineProperty(window, 'location', { value: fakeLocation, configurable: true, writable: true });
            try {
                render(<SessionExpiryWarning />);
                const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
                await user.click(await screen.findByRole('button', { name: '세션 연장' }));
                expect(await screen.findByText('다른 곳에서 로그인됨')).toBeInTheDocument();

                await act(() => vi.advanceTimersByTimeAsync(4000));

                await waitFor(() => expect(logoutMock).toHaveBeenCalledWith({ localOnly: true, reason: 'replaced' }));
                expect(fakeLocation.href).toContain('/login?expired=replaced&redirect=');
            } finally {
                Object.defineProperty(window, 'location', { value: originalLocation, configurable: true, writable: true });
            }
        });
    });
});
