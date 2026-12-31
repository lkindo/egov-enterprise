import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AUTH_BFF_ROUTES, BFF_ALIAS_ROUTES, PATHS, evaluateEdgeTrustBoundary, loadRepositoryFiles } from './edge-trust-boundary-contract.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repository = loadRepositoryFiles(root);

function mutate(path, from, to) {
  const source = repository[path];
  assert.ok(source.includes(from), `fixture anchor missing in ${path}: ${from}`);
  return { ...repository, [path]: source.replace(from, to) };
}

test('the repository satisfies the client IP trust boundary (ADR-0019)', () => {
  assert.deepEqual(evaluateEdgeTrustBoundary(repository), []);
});

test('every way back to spoofable or collapsed client IPs is red', () => {
  const cases = [
    ['edge appends instead of overwriting', mutate(PATHS.edgeTemplate, 'X-Forwarded-For $remote_addr;', 'X-Forwarded-For $proxy_add_x_forwarded_for;'), /덮어쓰지 않습니다/],
    ['edge drops the original Host', mutate(PATHS.edgeTemplate, 'proxy_set_header Host $http_host;', 'proxy_set_header Host $proxy_host;'), /원래 Host/],
    ['edge image loses its digest', mutate(PATHS.composeProd, 'nginxinc/nginx-unprivileged@sha256:', 'nginxinc/nginx-unprivileged:stable-alpine#'), /digest/],
    ['envsubst filter removed', mutate(PATHS.composeProd, 'NGINX_ENVSUBST_FILTER: "^EDGE_"', 'NGINX_ENVSUBST_FILTER: ""'), /EDGE_\* 로 한정/],
    ['Next published again in production', mutate(PATHS.composeProd, 'ports: !reset []', 'ports: ["3000:3000"]'), /호스트 공개 포트/],
    ['switch left off in production', mutate(PATHS.composeProd, 'TRUSTED_EDGE_PROXY: "true"', 'TRUSTED_EDGE_PROXY: "false"'), /TRUSTED_EDGE_PROXY: "true" 가 없습니다/],
    ['switch turned on in the dev stack', { ...repository, [PATHS.composeBase]: `${repository[PATHS.composeBase]}\n# \nx-dev:\n  TRUSTED_EDGE_PROXY: "true"\n` }, /docker-compose\.yml 가 TRUSTED_EDGE_PROXY 를 켭니다/],
    ['server interceptor stops forwarding', mutate(PATHS.clientInterceptor, 'forwardedClientIpHeaders(await headers())', '({} as Record<string, string>)'), /서버 측 API 인터셉터/],
    ['login BFF stops forwarding', mutate(AUTH_BFF_ROUTES[0], '...forwardedClientIpHeaders(request.headers),', ''), /login\/route\.ts 가 백엔드 호출에/],
    ['a new raw backend call skips the helper', { ...repository, 'frontend/src/app/api/new/route.ts': "const url = process.env.BACKEND_API_URL;\nexport const x = () => axios.post(`${url}/x`, {});\n" }, /new\/route\.ts 가 백엔드를 직접/],
    ['the page entry check stops forwarding', mutate('frontend/src/lib/auth/page-authorization.ts', '...forwardedClientIpHeaders(requestHeaders)', ''), /page-authorization\.ts 가 백엔드를 직접/],
  ];
  for (const [name, files, expected] of cases) {
    const errors = evaluateEdgeTrustBoundary(files);
    assert.ok(errors.some((error) => expected.test(error)), `${name} was not detected: ${JSON.stringify(errors)}`);
  }
});

test('every way the edge login limit drifts from the backend bucket or the screens is red (ADR-0059)', () => {
  const T = PATHS.edgeTemplate;
  const cases = [
    ['login key map removed', mutate(T, 'map $uri $edge_login_limit_key', 'map $uri $edge_removed_key'), /로그인 경로 판정/],
    ['other paths counted too', mutate(T, '    default                         "";', '    default                         $binary_remote_addr;'), /기본 키가 비어 있지 않습니다/],
    ['MFA BFF path dropped', mutate(T, '    ~*^/api/auth/(login|mfa/)       $binary_remote_addr;', '    ~*^/api/auth/(login)            $binary_remote_addr;'), /\/api\/auth\/\(login\|mfa\/\) 를 접속 주소로/],
    ['password path dropped', mutate(T, '    ~*^/api/v1/users/me/password    $binary_remote_addr;', ''), /\/api\/v1\/users\/me\/password 를 접속 주소로/],
    ['backend password path moved', mutate(PATHS.backendRateLimitFilter, 'PASSWORD_CHANGE_PATH = "/api/v1/users/me/password"', 'PASSWORD_CHANGE_PATH = "/api/v1/account/password"'), /비밀번호 변경 경로\(\/api\/v1\/account\/password\)/],
    ['rate hard-coded', mutate(T, 'rate=${EDGE_LOGIN_REQUESTS_PER_MINUTE}r/m', 'rate=30r/m'), /EDGE_LOGIN_REQUESTS_PER_MINUTE\(분당\)/],
    ['limit not applied to the proxy', mutate(T, '        limit_req zone=edge_login burst=${EDGE_LOGIN_REQUESTS_PER_MINUTE} nodelay;', ''), /limit_req zone=edge_login burst=한도 nodelay/],
    ['burst queues instead of rejecting', mutate(T, 'burst=${EDGE_LOGIN_REQUESTS_PER_MINUTE} nodelay;', 'burst=${EDGE_LOGIN_REQUESTS_PER_MINUTE};'), /limit_req zone=edge_login burst=한도 nodelay/],
    ['rejection becomes 503', mutate(T, 'limit_req_status 429;', 'limit_req_status 503;'), /거부 상태가 429 가 아닙니다/],
    ['rejection loses the contract body', mutate(T, 'error_page 429 = @edge_login_limited;', ''), /계약 본문\(@edge_login_limited\)/],
    ['named location returns another status', mutate(T, 'return 429 $edge_login_limited_body;', 'return 503 $edge_login_limited_body;'), /429 와 경로별 본문/],
    ['screen message changed alone', mutate(PATHS.loginFailureMessages, "LOGIN_RATE_LIMITED_MESSAGE = '로그인 요청이 많습니다.", "LOGIN_RATE_LIMITED_MESSAGE = '요청이 많습니다."), /로그인 BFF 거부 본문/],
    ['MFA BFF message changed alone', mutate(PATHS.mfaBffRoute, "status === 429 ? '인증 요청이 많습니다.", "status === 429 ? '요청이 많습니다."), /추가 인증 BFF 거부 본문/],
    ['backend body changed alone', mutate(PATHS.backendRateLimitFilter, '요청 한도를 초과했습니다. 잠시 후 다시 시도해 주세요.', 'Too many requests.'), /백엔드 rewrite 경로 거부 본문/],
    ['BFF login alias gets the backend body', mutate(T, "    ~*^/api/(v1/)?auth/login        '", "    ~*^/api/auth/login              '"), /로그인 BFF 거부 본문/],
    ['BFF MFA alias gets the backend body', mutate(T, "    ~*^/api/(v1/)?auth/mfa/         '", "    ~*^/api/auth/mfa/               '"), /추가 인증 BFF 거부 본문/],
    ['backend predicate drops the password path', mutate(PATHS.backendRateLimitFilter, '|| path.equals(PASSWORD_CHANGE_PATH)', ''), /판정식이 edge 경로 집합을 정할 때와 다릅니다/],
    ['backend predicate widens MFA', mutate(PATHS.backendRateLimitFilter, 'path.startsWith("/api/v1/auth/mfa/")', 'path.contains("/auth/mfa/")'), /판정식이 edge 경로 집합을 정할 때와 다릅니다/],
    ['edge limit not forwarded', mutate(PATHS.composeProd, '      EDGE_LOGIN_REQUESTS_PER_MINUTE: ${RATE_LIMIT_LOGIN_REQUESTS_PER_MINUTE:-30}', '      # removed'), /같은 변수\(RATE_LIMIT_LOGIN_REQUESTS_PER_MINUTE\)/],
    ['edge limit uses its own variable', mutate(PATHS.composeProd, 'EDGE_LOGIN_REQUESTS_PER_MINUTE: ${RATE_LIMIT_LOGIN_REQUESTS_PER_MINUTE:-30}', 'EDGE_LOGIN_REQUESTS_PER_MINUTE: ${EDGE_LOGIN_REQUESTS_PER_MINUTE:-30}'), /같은 변수\(RATE_LIMIT_LOGIN_REQUESTS_PER_MINUTE\)/],
    ['edge default drifts from the backend default', mutate(PATHS.composeProd, '${RATE_LIMIT_LOGIN_REQUESTS_PER_MINUTE:-30}', '${RATE_LIMIT_LOGIN_REQUESTS_PER_MINUTE:-60}'), /기본값\(60\)이 백엔드 기본값\(30\)/],
  ];
  for (const [name, files, expected] of cases) {
    const errors = evaluateEdgeTrustBoundary(files);
    assert.ok(errors.some((error) => expected.test(error)), `${name} was not detected: ${JSON.stringify(errors)}`);
  }
});

test('a removed BFF alias moves its rejection body back to the backend contract (ADR-0059)', () => {
  // 별칭이 없으면 /api/v1/auth/login 은 백엔드로 rewrite 된다 — 그때 템플릿이 여전히 BFF 본문을 주면 계약이 붉다.
  const files = { ...repository };
  delete files[BFF_ALIAS_ROUTES.login];
  assert.ok(evaluateEdgeTrustBoundary(files).some((error) => /로그인 BFF 거부 본문/.test(error)));
});

test('valid nginx spacing, trailing comments and braces in comments keep the edge login limit green (ADR-0059)', () => {
  const T = PATHS.edgeTemplate;
  let template = repository[T]
    .replace('map $uri $edge_login_limit_key {', 'map\t$uri   $edge_login_limit_key\t{')
    .replace('    ~*^/api/v1/users/me/password    $binary_remote_addr;', '    ~*^/api/v1/users/me/password    $binary_remote_addr;  # 비밀번호 변경 { 백엔드 }')
    .replace('        limit_req_status 429;', '        limit_req_status 429;  # 화면 안내 } 계약');
  for (const anchor of ['map\t$uri', '# 비밀번호 변경 {', '# 화면 안내 }']) assert.ok(template.includes(anchor), `fixture anchor missing: ${anchor}`);
  assert.deepEqual(evaluateEdgeTrustBoundary({ ...repository, [T]: template }), []);
});

test('a comment that only mentions the helper does not satisfy a route', () => {
  const route = AUTH_BFF_ROUTES[1];
  const files = mutate(route, '...forwardedClientIpHeaders(request.headers),', '// ...forwardedClientIpHeaders(request.headers),');
  assert.ok(evaluateEdgeTrustBoundary(files).some((error) => error.includes(route)));
});

test('edge safe logging, correlation headers, and scoped timeout regressions are red', () => {
  const T = PATHS.edgeTemplate;
  const cases = [
    ['log format leaks raw $request', mutate(T, '"$request_method $uri $server_protocol"', '"$request_method $uri $request $server_protocol"'), /edge_safe/],
    ['log format leaks $args', mutate(T, '"$request_method $uri $server_protocol"', '"$request_method $uri?$args $server_protocol"'), /edge_safe/],
    ['log format leaks raw $http_referer', mutate(T, '"$edge_log_referer"', '"$http_referer"'), /edge_safe/],
    ['log format leaks braced ${request_uri}', mutate(T, '"$request_method $uri $server_protocol"', '"$request_method $uri ${request_uri} $server_protocol"'), /edge_safe/],
    ['log format leaks mixed-case $http_Referer', mutate(T, '"$edge_log_referer"', '"$http_Referer"'), /edge_safe/],
    ['duplicate case-variant log_format EDGE_SAFE added', mutate(T, 'log_format edge_safe', "log_format EDGE_SAFE '$request_uri';\nlog_format edge_safe"), /edge_safe/],
    ['referer map returns raw $http_referer', mutate(T, '    "~^([^?#]+)"     $1;', '    "~^([^?#]+)"     $http_referer;'), /Referer 정제 map/],
    ['referer map prepends permissive rule before sanitizer', mutate(T, '    "~^([^?#]+)"     $1;', '    "~^(https://.+)" $1;\n    "~^([^?#]+)"     $1;'), /Referer 정제 map/],
    ['log format drops $upstream_response_time', mutate(T, 'urt="$upstream_response_time"', 'urt="-"'), /edge_safe/],
    ['access_log stops using edge_safe', mutate(T, 'access_log /var/log/nginx/access.log edge_safe;', 'access_log /var/log/nginx/access.log main;'), /edge_safe/],
    ['extra main access_log added', mutate(T, 'access_log /var/log/nginx/access.log edge_safe;', 'access_log /var/log/nginx/access.log edge_safe;\n    access_log /var/log/nginx/raw.log main;'), /edge_safe 외 접근 로그/],
    ['same-line extra access_log added', mutate(T, 'access_log /var/log/nginx/access.log edge_safe;', 'access_log /var/log/nginx/access.log edge_safe; access_log /dev/stdout combined;'), /edge_safe 외 접근 로그/],
    ['server-level access_log off disables logging', mutate(T, 'access_log /var/log/nginx/access.log edge_safe;', 'access_log /var/log/nginx/access.log edge_safe;\n    access_log off;'), /edge_safe 외 접근 로그/],
    ['edge drops X-Request-Id forwarding', mutate(T, 'proxy_set_header X-Request-Id $request_id;', ''), /상관 ID|중복/],
    ['edge drops traceparent forwarding', mutate(T, 'proxy_set_header traceparent "00-$edge_trace_id-$edge_span_id-$edge_trace_flags";', ''), /상관 ID|중복/],
    ['edge drops proxy_hide_header X-Request-Id', mutate(T, 'proxy_hide_header X-Request-Id;', ''), /중복/],
    ['edge restores global 300s read timeout', mutate(T, 'proxy_read_timeout 60s;', 'proxy_read_timeout 300s;'), /기본 proxy_read_timeout/],
    ['location / overrides proxy_set_header and breaks inheritance', { ...repository, [T]: repository[T].replace(/(location \/ \{\r?\n)/, '$1        proxy_set_header X-Custom 1;\n') }, /location\(\/\).*상속을 끊습니다/],
    ['location / overrides 300s read timeout', { ...repository, [T]: repository[T].replace(/(location \/ \{\r?\n)/, '$1        proxy_read_timeout 300s;\n') }, /기본 location\(\/\)/],
    ['upload location drops 300s timeout', { ...repository, [T]: repository[T].replace(/(proxy_request_buffering off;\r?\n)\s*proxy_send_timeout 300s;\r?\n\s*proxy_read_timeout 300s;/, '$1') }, /멀티파트 업로드 location/],
    ['websocket location drops 300s timeout', { ...repository, [T]: repository[T].replace(/(location ~ \^\/ws\(\?:\/\|\$\) \{\r?\n)\s*proxy_send_timeout 300s;\r?\n\s*proxy_read_timeout 300s;/, '$1') }, /WebSocket location/],
    ['websocket location path drifts to /ws2', mutate(T, 'location ~ ^/ws(?:/|$) {', 'location ~ ^/ws2(?:/|$) {'), /WebSocket location/],
  ];
  for (const [name, files, expected] of cases) {
    const errors = evaluateEdgeTrustBoundary(files);
    assert.ok(errors.some((error) => expected.test(error)), `${name} was not detected: ${JSON.stringify(errors)}`);
  }
});
