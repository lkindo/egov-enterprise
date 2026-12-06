const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** TLS 가 앞단에서 끝나면 여기서는 스킴을 알 수 없다. 기본 포트(80·443)는 같은 값으로 보고 나머지 포트는 정확히 비교한다. */
function effectivePort(port: string): string {
  return port === '80' || port === '443' ? '' : port;
}

/**
 * 쓰기 요청의 출처가 이 요청의 Host 와 같은가. 비교 대상은 Next 의 내부 URL 이 아니라 Edge 가 그대로 넘긴 Host 다.
 * 루프백끼리는 포트를 묻지 않고(개발 서버), 공개 주소로 온 요청의 루프백 Origin 은 받지 않는다(OriginValidationFilter 와 같다).
 */
export function isSameRequestAuthority(source: string, host: string): boolean {
  try {
    const sourceUrl = new URL(source);
    const hostUrl = new URL(`http://${host}`);
    const sourceHostname = sourceUrl.hostname.toLowerCase();
    const hostHostname = hostUrl.hostname.toLowerCase();
    if (LOOPBACK_HOSTNAMES.has(hostHostname)) return LOOPBACK_HOSTNAMES.has(sourceHostname);
    return sourceHostname === hostHostname && effectivePort(sourceUrl.port) === effectivePort(hostUrl.port);
  } catch {
    return false;
  }
}

/** 브라우저가 스스로 불러오는 부속 자원. 본문에 심은 <img>·SVG·CSS url() 도 여기에 든다. */
export const SUBRESOURCE_DESTINATIONS = new Set([
  'image',
  'audio',
  'video',
  'track',
  'style',
  'script',
  'font',
  'object',
  'embed',
]);
