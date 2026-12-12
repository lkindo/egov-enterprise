import { describe, expect, it } from 'vitest';

import {
  authLoginDataSchema,
  authLoginResponseSchema,
  authLogoutDataSchema,
  authLogoutResponseSchema,
  authReissueResponseSchema,
} from '../auth-bff-contract';

const authorization = { groups: ['USER'], permissions: [], authorizationVersion: 'v1' };

describe('local auth BFF Zod contract', () => {
  it('accepts only the redacted login role payload', () => {
    expect(authLoginDataSchema.parse({ role: 'ROLE_USER', ...authorization })).toEqual({ role: 'ROLE_USER', ...authorization });
    // 그룹이 없는 사용자는 role 없이 빈 권한만 받는다. 빈 문자열 role 은 여전히 거부한다.
    const noGroups = { groups: [], permissions: [], authorizationVersion: 'v1' };
    expect(authLoginDataSchema.parse(noGroups)).toEqual(noGroups);
    expect(authLoginDataSchema.safeParse({ role: '', ...noGroups }).success).toBe(false);
    expect(authLoginDataSchema.safeParse({
      role: 'ROLE_USER',
      ...authorization,
      accessToken: 'must-not-enter-js-state',
    }).success).toBe(false);
  });

  it('keeps login success and failure envelopes strict', () => {
    expect(authLoginResponseSchema.safeParse({
      success: true,
      data: { role: 'ROLE_ADMIN', ...authorization },
    }).success).toBe(true);
    expect(authLoginResponseSchema.safeParse({
      success: false,
      code: 'LOGIN_PROXY_ERROR',
      message: 'safe message',
      debug: 'internal trace',
    }).success).toBe(false);
  });

  it('forbids token material in the reissue response', () => {
    expect(authReissueResponseSchema.safeParse({ success: true, data: authorization }).success).toBe(true);
    expect(authReissueResponseSchema.safeParse({
      success: true,
      data: { ...authorization, accessToken: 'must-not-enter-js-state' },
    }).success).toBe(false);
  });

  it('rejects incomplete authorization snapshots on login and refresh', () => {
    expect(authLoginDataSchema.safeParse({ role: 'ROLE_ADMIN' }).success).toBe(false);
    expect(authReissueResponseSchema.safeParse({ success: true, data: {} }).success).toBe(false);
    expect(authLoginDataSchema.safeParse({ role: 'USER', ...authorization, groups: undefined }).success).toBe(false);
  });

  it('uses one strict logout acknowledgement that tells whether the server-side logout was confirmed', () => {
    for (const serverLogout of ['confirmed', 'unconfirmed', 'not-requested']) {
      const acknowledgement = { cleared: true, serverLogout };
      expect(authLogoutDataSchema.parse(acknowledgement)).toEqual(acknowledgement);
      expect(authLogoutResponseSchema.safeParse({ success: true, data: acknowledgement }).success).toBe(true);
      expect(authLogoutDataSchema.safeParse({ ...acknowledgement, token: 'private' }).success).toBe(false);
    }
    // 서버 처리 결과를 빼거나 모르는 값으로 보낸 응답은 받지 않는다 — 빠지면 확인하지 못한 로그아웃이 확인된 것과 같아 보인다.
    expect(authLogoutDataSchema.safeParse({ cleared: true }).success).toBe(false);
    expect(authLogoutDataSchema.safeParse({ cleared: true, serverLogout: 'failed' }).success).toBe(false);
  });
});
