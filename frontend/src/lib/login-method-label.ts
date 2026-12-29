/**
 * 로그인 로그의 접속 방법 코드를 화면 표기로 바꾼다. 모르는 값은 원문 그대로 보인다.
 * 반출 파일의 값에는 쓰지 않는다(원문 코드를 둔다).
 */
const LOGIN_METHOD_LABELS: ReadonlyMap<string, string> = new Map([['WEB', '웹'], ['OIDC', '통합로그인']]);

export function loginMethodLabel(code: string): string {
  return LOGIN_METHOD_LABELS.get(code) ?? code;
}
