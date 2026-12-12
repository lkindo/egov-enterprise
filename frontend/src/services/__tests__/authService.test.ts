vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { authService, normalizeAuthUser } from '../foundation/auth/authService';
import { mfaService } from '../foundation/auth/mfaService';
import api from '@/lib/api/client';
import { getCurrentUserOperation } from '@/types/generated-operations';

const { executeGeneratedOperationMock, reissueSessionMock } = vi.hoisted(() => ({
  executeGeneratedOperationMock: vi.fn(),
  reissueSessionMock: vi.fn(),
}));

vi.mock('@/lib/api/client', () => ({
  default: {
    getRaw: vi.fn(),
    requestRaw: vi.fn(),
  },
  reissueSession: (...args: unknown[]) => reissueSessionMock(...args),
}));

vi.mock('@/lib/api/generated-api-client', () => ({
  executeGeneratedOperation: (...args: unknown[]) => executeGeneratedOperationMock(...args),
}));

vi.mock('axios', () => ({
  default: { post: vi.fn(), get: vi.fn() },
}));

const mockedPost = vi.mocked(axios.post);

describe('authService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('login should call the local auth BFF and parse its strict response', async () => {
    const mockResponse = { role: 'ROLE_USER', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    mockedPost.mockResolvedValue({
      data: { success: true, data: mockResponse },
    });

    const loginData = { userId: 'testuser', password: 'password' };
    const result = await authService.login(loginData);

    // baseURL:'' 오버라이드로 Route Handler 직결(이중 프리픽스 회귀 방어)
    //   [2026-11-26 ADR-0063] 백엔드 문구의 언어는 지금 화면의 로케일이다 — 고른 로케일이 없으면 한국어다.
    expect(mockedPost).toHaveBeenCalledWith('/api/auth/login', loginData, {
      baseURL: '',
      withCredentials: true,
      timeout: 20_000,
      headers: { 'Accept-Language': 'ko' },
    });
    expect(result).toEqual(mockResponse);
  });

  it('login rejects a local BFF payload containing undeclared token data', async () => {
    mockedPost.mockResolvedValue({
      data: {
        success: true,
        data: { role: 'ROLE_USER', accessToken: 'must-not-enter-js-state' },
      },
    });

    await expect(authService.login({ userId: 'testuser', password: 'password' }))
      .rejects.toThrow();
  });

  it('login parses a strict local BFF failure without exposing undeclared upstream detail', async () => {
    mockedPost.mockRejectedValue({
      response: {
        data: {
          success: false,
          code: 'LOGIN_INVALID_CREDENTIALS',
          message: '안전한 로그인 오류',
        },
      },
    });

    await expect(authService.login({ userId: 'testuser', password: 'wrong' }))
      .rejects.toThrow('안전한 로그인 오류');
  });

  it('login does not propagate an undeclared error payload through the Axios error object', async () => {
    const privateValue = 'jdbc://private-auth-store/session-token';
    mockedPost.mockRejectedValue({
      response: {
        data: {
          success: false,
          code: 'INTERNAL_TRACE',
          message: privateValue,
        },
      },
    });

    await expect(authService.login({ userId: 'testuser', password: 'wrong' }))
      .rejects.toThrow('로그인 응답이 올바르지 않습니다.');
  });

  it('logout should call the local auth BFF and return whether the server-side logout was confirmed', async () => {
    mockedPost.mockResolvedValue({
      data: { success: true, data: { cleared: true, serverLogout: 'unconfirmed' } },
    });

    await expect(authService.logout()).resolves.toBe('unconfirmed');

    expect(mockedPost).toHaveBeenCalledWith('/api/auth/logout', undefined, {
      baseURL: '',
      withCredentials: true,
      timeout: 20_000,
    });
  });

  it('logout with localOnly sends X-Logout-Scope: local to the local auth BFF', async () => {
    mockedPost.mockResolvedValue({
      data: { success: true, data: { cleared: true, serverLogout: 'not-requested' } },
    });

    await expect(authService.logout({ localOnly: true })).resolves.toBe('not-requested');

    expect(mockedPost).toHaveBeenCalledWith('/api/auth/logout', undefined, {
      baseURL: '',
      withCredentials: true,
      timeout: 20_000,
      headers: { 'X-Logout-Scope': 'local' },
    });
  });

  it('logout rejects a local BFF payload that is not the strict cleared acknowledgement', async () => {
    mockedPost.mockResolvedValue({
      data: {
        success: true,
        data: { cleared: true, serverLogout: 'confirmed', token: 'must-not-enter-js-state' },
      },
    });

    await expect(authService.logout()).rejects.toThrow();
  });

  it('bounds both MFA GET and POST browser requests', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(new Error('timeout'));
    mockedPost.mockRejectedValueOnce(new Error('timeout'));
    await expect(mfaService.status()).rejects.toThrow('timeout');
    await expect(mfaService.verify({ code: '012345' })).rejects.toThrow('timeout');
    const transport = {
      baseURL: '',
      withCredentials: true,
      xsrfCookieName: 'XSRF-TOKEN',
      xsrfHeaderName: 'X-XSRF-TOKEN',
      timeout: 20_000,
      headers: { 'Accept-Language': 'ko' },
    };
    expect(axios.get).toHaveBeenCalledWith('/api/auth/mfa/status', transport);
    expect(mockedPost).toHaveBeenCalledWith('/api/auth/mfa/verify', { code: '012345' }, transport);
  });

  // 재발급은 API client 를 직접 부르지 않는다. 백엔드가 리프레시 토큰을 회전시키므로
  // 자동 재발급(인터셉터)과 **같은 단일 실행**을 공유해야 하고, 그 소유자가 reissueSession 이다.
  // 여기서 client 의 별도 요청으로 되돌아가면 두 경로가 각자 쏘아 늦은 쪽이 401 이 되는 회귀가 재발한다.
  it('reissue 는 단일 실행 reissueSession 에 위임하고 client 로 직접 요청하지 않는다', async () => {
    reissueSessionMock.mockResolvedValue(undefined);

    await authService.reissue();

    expect(reissueSessionMock).toHaveBeenCalledTimes(1);
    expect(api.requestRaw).not.toHaveBeenCalled();
    expect(api.getRaw).not.toHaveBeenCalled();
  });

  it('reissue 실패는 호출자에게 그대로 전파된다', async () => {
    reissueSessionMock.mockRejectedValue(new Error('401 Unauthorized'));

    await expect(authService.reissue()).rejects.toThrow('401 Unauthorized');
  });

  it('getCurrentUser uses the generated operation and preserves the auth-state allowlist', async () => {
    const wireUser = {
      id: 'user01',
      name: 'Tester',
      esntlId: 'ESNTL_000000000001',
      role: 'ROLE_USER',
      userSe: 'USR',
      email: 'tester@example.test',
      pswd: 'must-not-enter-auth-state',
    };
    executeGeneratedOperationMock.mockResolvedValue(wireUser);

    const result = await authService.getCurrentUser();

    expect(executeGeneratedOperationMock).toHaveBeenCalledWith(getCurrentUserOperation, {});
    expect(api.getRaw).not.toHaveBeenCalled();
    expect(result).toEqual({
      id: 'user01',
      name: 'Tester',
      esntlId: 'ESNTL_000000000001',
      role: 'ROLE_USER',
      userSe: 'USR',
      email: 'tester@example.test',
      groups: [],
      permissions: [],
      authorizationVersion: '',
    });
    expect(result).not.toHaveProperty('pswd');
  });

  it('does not synthesize esntlId from the human login id', () => {
    expect(normalizeAuthUser({ id: 'user01', name: 'Tester', role: 'USER' })).toEqual({
      id: 'user01',
      name: 'Tester',
      role: 'USER',
      groups: [],
      permissions: [],
      authorizationVersion: '',
    });
  });

  it('preserves the backend multi-group permission snapshot and drops undeclared fields', () => {
    expect(normalizeAuthUser({
      id: 'user01', name: 'Tester', role: 'ROLE_ADMIN', groups: ['ROLE_ADMIN', 'REVIEW'],
      permissions: ['EXAMPLE_READ'], authorizationVersion: 'v2', accessToken: 'unexpected',
    })).toEqual({
      id: 'user01', name: 'Tester', role: 'ROLE_ADMIN', groups: ['ROLE_ADMIN', 'REVIEW'],
      permissions: ['EXAMPLE_READ'], authorizationVersion: 'v2',
    });
  });

  it('keeps the expired-password reason only together with the change obligation', () => {
    expect(normalizeAuthUser({ id: 'user01', name: 'Tester', passwordChangeRequired: true, passwordExpired: true }))
      .toMatchObject({ passwordChangeRequired: true, passwordExpired: true });
    expect(normalizeAuthUser({ id: 'user01', name: 'Tester', passwordChangeRequired: true }))
      .not.toHaveProperty('passwordExpired');
    expect(normalizeAuthUser({ id: 'user01', name: 'Tester', passwordExpired: true }))
      .not.toHaveProperty('passwordExpired');
  });

  it.each([
    null,
    {},
    { id: '', name: 'Tester' },
    { id: 'user01', name: '' },
    { id: ' user01', name: 'Tester' },
  ])('rejects an ambiguous current-user response: %j', (wireValue) => {
    expect(() => normalizeAuthUser(wireValue)).toThrow('현재 사용자 응답이 올바르지 않습니다.');
  });
});
