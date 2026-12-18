const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * 외부 쓰기 요청은 TLS 종료 지점의 공개 HTTPS 주소를 기준으로 한다. Next 내부 URL이나 클라이언트가 보낸
 * 전달 헤더로 스킴을 추측하지 않는다. 개발 서버끼리의 HTTP와 포트 차이는 루프백 안에서만 허용한다.
 */
export function isSameRequestAuthority(source: string, host: string): boolean {
  try {
    if (!/^https?:\/\//i.test(source) || /[\s/@?#\\]/.test(host)) return false;
    const sourceUrl = new URL(source);
    if (sourceUrl.username || sourceUrl.password) return false;
    const publicUrl = new URL(`https://${host}`);
    if (LOOPBACK_HOSTNAMES.has(publicUrl.hostname)) return LOOPBACK_HOSTNAMES.has(sourceUrl.hostname);
    return sourceUrl.origin === publicUrl.origin;
  } catch {
    return false;
  }
}

/** 화면 코드의 fetch와 문서 이동에만 세션을 전달한다. Fetch Metadata가 없는 기존 클라이언트도 지원한다. */
export function canForwardSession(destination: string | null): boolean {
  return destination === null || destination === 'empty' || destination === 'document';
}
