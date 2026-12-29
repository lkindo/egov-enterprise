import { z } from 'zod';

/**
 * 인증 서버로 떠나기 전에 이 탭이 하던 일. 돌아온 화면이 로그인을 끝낼지 잇기를 끝낼지 이 기록으로 정하고, 기록이 없으면 끝내지 않는다 — 다른 사람이
 * 만든 돌아오는 주소를 이 탭에서 연 경우다.
 */
const KEY = 'sso-flow';
const flowSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('login'), redirect: z.string().max(2000) }),
  z.strictObject({ kind: z.literal('link') }),
]);
export type SsoFlow = z.infer<typeof flowSchema>;

export function rememberSsoFlow(flow: SsoFlow): void {
  window.sessionStorage.setItem(KEY, JSON.stringify(flow));
}

/** 한 번만 꺼낸다. 새로고침으로 같은 답을 두 번 보내지 않는다. */
export function takeSsoFlow(): SsoFlow | null {
  try {
    const stored = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return stored ? flowSchema.parse(JSON.parse(stored)) : null;
  } catch {
    return null;
  }
}
