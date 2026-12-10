import { describe, expect, it } from 'vitest';
import { loginMethodLabel } from '../login-method-label';

describe('loginMethodLabel', () => {
  it('운영 기록 경로가 넣는 값은 한국어로 보인다', () => {
    expect(loginMethodLabel('WEB')).toBe('웹');
  });

  // 모르는 값을 지어내거나 감추지 않는다 — 객체의 내장 속성 이름과 겹치는 값도 원문이다.
  it.each(['SSO', 'web', 'toString', ''])('모르는 값 %j 은 원문 그대로다', (code) => {
    expect(loginMethodLabel(code)).toBe(code);
  });
});
