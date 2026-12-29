/** 헷갈리는 글자(0·O·o, 1·l·I)를 뺀다 — 종이나 말로 전한 비밀번호를 다르게 읽지 않게 한다. */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
/** CSV 의 구분 글자(쉼표·따옴표)와 수식 시작 글자(= + - @)를 뺀 기호. */
const SYMBOLS = '!#$%&*?';
const LENGTH = 14;

/** 0 이상 limit 미만의 고른 난수. 나머지 연산으로 생기는 치우침을 버린다. */
function randomBelow(limit: number): number {
  const ceiling = Math.floor(0x1_0000_0000 / limit) * limit;
  let value: number;
  do {
    value = globalThis.crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
  } while (value >= ceiling);
  return value % limit;
}

const pick = (characters: string) => characters.charAt(randomBelow(characters.length));

/**
 * 새 계정의 첫 비밀번호. 본인이 처음 로그인할 때 바꾼다. 영문·숫자·기호가 모두 들어가고 첫 글자는 영문이다 — 비밀번호 목록을
 * CSV 로 내보낼 때 수식 막음이 앞에 글자를 붙여 비밀번호를 바꾸지 않게 한다.
 */
export function createTemporaryPassword(): string {
  const rest = [pick(DIGITS), pick(DIGITS), pick(SYMBOLS)];
  while (rest.length < LENGTH - 1) rest.push(pick(LETTERS + DIGITS + SYMBOLS));
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const other = randomBelow(i + 1);
    [rest[i], rest[other]] = [rest[other] as string, rest[i] as string];
  }
  return pick(LETTERS) + rest.join('');
}
