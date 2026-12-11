/**
 * 비밀번호 규칙을 항목별로 가른다 — 입력하는 동안 어느 조건이 남았는지 보여 주는 데 쓴다.
 *
 * 모든 항목이 충족이면 공용 규칙(password-policy 의 passwordRuleSchema)을 통과하고 그 역도 같다. 서버 정규식은 조건을 한 식에 합쳐
 * 두어 항목별 판정을 따로 적는데, 둘이 어긋나지 않는지는 password-policy.test.ts 가 표본으로 대조한다.
 *
 * 문구를 두지 않는다 — 번역 화면이 이 모듈을 가져오고, 항목 이름은 화면이 카탈로그로 붙인다.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 64;

const isLetter = (code: number) => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
/** 공백을 뺀 출력 가능한 ASCII(`!`~`~`) — 서버가 받는 글자 전부다. */
const isAllowed = (code: number) => code >= 0x21 && code <= 0x7e;

function someCode(value: string, test: (code: number) => boolean): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (test(value.charCodeAt(index))) return true;
  }
  return false;
}

const CHECKS = {
  length: (value: string) => value.length >= PASSWORD_MIN_LENGTH && value.length <= PASSWORD_MAX_LENGTH,
  letter: (value: string) => someCode(value, isLetter),
  digit: (value: string) => someCode(value, isDigit),
  // 특수문자는 받는 글자 가운데 영문·숫자가 아닌 것이다.
  special: (value: string) => someCode(value, (code) => isAllowed(code) && !isLetter(code) && !isDigit(code)),
  // 공백·한글처럼 받지 않는 글자가 하나도 없어야 한다. 빈 값은 아직 충족이 아니다.
  charset: (value: string) => value.length > 0 && !someCode(value, (code) => !isAllowed(code)),
} as const;

export type PasswordRuleId = keyof typeof CHECKS;

export const PASSWORD_RULE_IDS = Object.keys(CHECKS) as PasswordRuleId[];

/** 규칙마다 지금 값이 충족하는지. 순서는 화면에 보이는 순서다. */
export function passwordRuleChecks(value: string): { id: PasswordRuleId; met: boolean }[] {
  return PASSWORD_RULE_IDS.map((id) => ({ id, met: CHECKS[id](value) }));
}
