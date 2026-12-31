#!/usr/bin/env node
/**
 * 외부 관리형 DB 배포 전 접속 변수 검사(Wave 4, docker-compose.managed-db.yml).
 *
 * DB_URL 은 번들 DB(db:5432)·루프백이 아닌 PostgreSQL 주소여야 하고, 서버 인증서를 검증해야 한다(sslmode=verify-full 과
 * /app/certs/db/ 아래 sslrootcert). 드라이버의 클래스 이름을 받는 옵션(sslfactory·socketFactory 등)은 허용 목록 밖이라 거부한다 —
 * URL 하나로 임의 클래스를 앱에 싣지 않게 한다. 값은 출력하지 않는다(이름과 이유만).
 *
 *   node scripts/managed-db-env-check.mjs        # 현재 환경 변수를 검사한다. 문제가 있으면 1
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ALLOWED_PARAMETERS = new Set([
  'sslmode', 'sslrootcert', 'currentSchema', 'prepareThreshold', 'connectTimeout', 'socketTimeout',
  'ApplicationName', 'targetServerType',
]);
const LOCAL_HOSTS = new Set(['db', 'localhost', '127.0.0.1', '::1', '[::1]']);
const REQUIRED = ['DB_URL', 'DB_USERNAME', 'DB_PASSWORD', 'DB_SSL_CA_DIR'];

/** 문제 목록(빈 배열이면 통과). 값은 담지 않는다. */
export function evaluateManagedDbEnvironment(env) {
  const problems = [];
  for (const name of REQUIRED) {
    if (!env[name] || !String(env[name]).trim()) problems.push(`${name} 가 비어 있습니다.`);
  }
  const rawCaDir = env.DB_SSL_CA_DIR === undefined || env.DB_SSL_CA_DIR === null ? '' : String(env.DB_SSL_CA_DIR);
  const caDir = rawCaDir.trim();
  if (caDir) {
    if (rawCaDir !== caDir) {
      problems.push('DB_SSL_CA_DIR 앞뒤에 공백을 둘 수 없습니다.');
    }
    const isAbsolute = path.posix.isAbsolute(caDir) || path.win32.isAbsolute(caDir);
    const afterDrive = caDir.replace(/^[A-Za-z]:/, '');
    if (!isAbsolute || afterDrive.includes(':') || /[\r\n]/.test(caDir) || caDir.split(/[\\/]/).includes('..')) {
      problems.push('DB_SSL_CA_DIR 은 절대 경로여야 합니다(상대 경로는 Compose 가 named volume 으로 해석합니다).');
    }
  }
  const rawUrl = env.DB_URL === undefined || env.DB_URL === null ? '' : String(env.DB_URL);
  const url = rawUrl.trim();
  if (!url) return problems;
  if (rawUrl !== url) {
    problems.push('DB_URL 앞뒤에 공백을 둘 수 없습니다.');
    return problems;
  }
  const match = /^jdbc:postgresql:\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?\/([A-Za-z0-9_]+)(?:\?(.*))?$/.exec(url);
  if (!match) {
    problems.push('DB_URL 은 jdbc:postgresql://<host>[:port]/<db>?<옵션> 형식이어야 합니다.');
    return problems;
  }
  const [, host, port, , query = ''] = match;
  if (LOCAL_HOSTS.has(host.toLowerCase())) {
    problems.push('DB_URL 이 번들 DB·루프백을 가리킵니다 — 관리형 DB 오버레이에서는 외부 DB 주소를 씁니다.');
  }
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) problems.push('DB_URL 의 포트가 범위를 벗어났습니다.');
  const parameters = new Map();
  for (const pair of query.split('&').filter(Boolean)) {
    const separator = pair.indexOf('=');
    const rawName = separator < 0 ? pair : pair.slice(0, separator);
    // 드라이버는 옵션 이름을 디코딩하지 않는다 — 인코딩한 이름(%73slmode)은 검사기와 드라이버가 다르게 읽으므로 받지 않는다.
    if (rawName.includes('%')) problems.push(`DB_URL 옵션 이름은 인코딩할 수 없습니다(${rawName.replace(/%/g, '%%').slice(0, 40)}).`);
    const name = rawName;
    const value = separator < 0 ? '' : decodeURIComponent(pair.slice(separator + 1));
    if (parameters.has(name)) problems.push(`DB_URL 옵션 ${name} 이 두 번 있습니다.`);
    parameters.set(name, value);
  }
  for (const name of parameters.keys()) {
    if (!ALLOWED_PARAMETERS.has(name)) problems.push(`DB_URL 옵션 ${name} 은 허용 목록 밖입니다.`);
  }
  if (parameters.get('sslmode') !== 'verify-full') {
    problems.push('DB_URL 은 sslmode=verify-full 이어야 합니다 — 서버 인증서와 호스트 이름을 검증합니다.');
  }
  const rootCert = parameters.get('sslrootcert') ?? '';
  if (!/^\/app\/certs\/db\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(rootCert)
      || rootCert.split('/').some((segment) => segment === '.' || segment === '..')) {
    problems.push('DB_URL 의 sslrootcert 는 /app/certs/db/<경로> 이어야 합니다(DB_SSL_CA_DIR 을 읽기 전용으로 붙인 자리).');
  }
  const connectTimeout = parameters.get('connectTimeout') ?? '';
  if (!/^\d+$/.test(connectTimeout) || Number(connectTimeout) < 1 || Number(connectTimeout) > 60) {
    problems.push('DB_URL 은 connectTimeout=1..60(초)을 명시해야 합니다.');
  }
  const socketTimeout = parameters.get('socketTimeout') ?? '';
  if (!/^\d+$/.test(socketTimeout) || Number(socketTimeout) < 1 || Number(socketTimeout) > 600) {
    problems.push('DB_URL 은 socketTimeout=1..600(초)을 명시해야 합니다 — 누락하거나 0으로 두면 소켓 대기가 무한이 됩니다.');
  }
  return problems;
}

/** 오버레이 원문이 번들 DB 를 빼고 api 의 db 대기를 지우며 CA 를 읽기 전용으로 붙이는가. */
export function evaluateManagedDbOverlay(source) {
  const problems = [];
  if (!/^ {2}db:\n {4}profiles: \["bundled-db"\]/m.test(source)) problems.push('db 서비스를 bundled-db 프로필로 빼야 합니다.');
  if (!/^ {4}depends_on: !reset \{\}/m.test(source)) problems.push('api 의 depends_on 을 !reset 으로 지워야 합니다.');
  if (!/\$\{DB_SSL_CA_DIR:\?[^}]*\}:\/app\/certs\/db:ro/.test(source)) problems.push('CA 디렉터리를 /app/certs/db 에 읽기 전용으로 붙여야 합니다.');
  // 주석은 안내 문장이라 보지 않는다(YAML 은 # 만 주석이다).
  const code = source.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  if (/TRUSTED_EDGE_PROXY|SPRING_APPLICATION_JSON|POSTGRES_PASSWORD/.test(code)) {
    problems.push('관리형 DB 오버레이는 신뢰 경계·datasource JSON·번들 DB 자격을 다시 정하지 않습니다.');
  }
  return problems;
}

/** DB_URL 쿼리에서 sslrootcert 값을 디코딩해 꺼낸다. */
function extractSslRootCert(dbUrl) {
  const url = dbUrl ? String(dbUrl).trim() : '';
  const queryIndex = url.indexOf('?');
  const query = queryIndex >= 0 ? url.slice(queryIndex + 1) : '';
  for (const pair of query.split('&').filter(Boolean)) {
    const sep = pair.indexOf('=');
    const key = sep < 0 ? pair : pair.slice(0, sep);
    if (key === 'sslrootcert') {
      return sep < 0 ? '' : decodeURIComponent(pair.slice(sep + 1));
    }
  }
  return '';
}

/** POSIX 권한 비트(user/group/other)를 컨테이너 실행 UID/GID 기준으로 판정한다. */
function hasPosixPermission(stat, bit, targetUid, targetGid) {
  if (typeof stat?.mode !== 'number') return true;
  if (Number.isInteger(targetUid) && targetUid >= 0) {
    if (targetUid === 0) return true;
    if (typeof stat.uid === 'number' && stat.uid === targetUid) {
      return (stat.mode & (bit << 6)) !== 0;
    }
    if (Number.isInteger(targetGid) && targetGid >= 0 && typeof stat.gid === 'number' && stat.gid === targetGid) {
      return (stat.mode & (bit << 3)) !== 0;
    }
    return (stat.mode & bit) !== 0;
  }
  const requiredAll = (bit << 6) | (bit << 3) | bit;
  return (stat.mode & requiredAll) === requiredAll;
}

/** 호스트의 CA 디렉터리와 DB_URL sslrootcert 파일 존재·읽기 가능·심볼릭 링크 탈출 여부를 검사한다. */
export function evaluateManagedDbCaFiles(env, fsOps = fs, options = {}) {
  const { containerUid = null, containerGid = null, deferRuntimeUid = false } = options;
  const problems = [];
  const rawCaDir = env.DB_SSL_CA_DIR === undefined || env.DB_SSL_CA_DIR === null ? '' : String(env.DB_SSL_CA_DIR);
  const caDir = rawCaDir.trim();
  const rootCert = extractSslRootCert(env.DB_URL);
  const certPrefix = '/app/certs/db/';
  if (!caDir || !rootCert.startsWith(certPrefix)) {
    return problems;
  }
  if (rawCaDir !== caDir) {
    problems.push('DB_SSL_CA_DIR 앞뒤에 공백을 둘 수 없습니다.');
    return problems;
  }
  const certFileName = rootCert.slice(certPrefix.length);
  const { statSync, lstatSync, readlinkSync, realpathSync, accessSync, constants } = {
    statSync: fsOps.statSync ?? fs.statSync,
    lstatSync: fsOps.lstatSync ?? (fsOps === fs ? fs.lstatSync : null),
    readlinkSync: fsOps.readlinkSync ?? (fsOps === fs ? fs.readlinkSync : null),
    realpathSync: fsOps.realpathSync ?? fs.realpathSync,
    accessSync: fsOps.accessSync ?? fs.accessSync,
    constants: fsOps.constants ?? fs.constants,
  };

  let caDirReal;
  let caDirStat;
  try {
    caDirStat = statSync(caDir);
    if (!caDirStat.isDirectory()) {
      problems.push('DB_SSL_CA_DIR 이 디렉터리가 아닙니다.');
      return problems;
    }
    caDirReal = realpathSync(caDir);
  } catch {
    problems.push('DB_SSL_CA_DIR 경로에 접근할 수 없습니다.');
    return problems;
  }

  const checkPosixMode = !deferRuntimeUid && (process.platform !== 'win32' || fsOps !== fs);
  if (checkPosixMode && !hasPosixPermission(caDirStat, 0o1, containerUid, containerGid)) {
    problems.push('DB_SSL_CA_DIR 디렉터리에 컨테이너 실행 계정(spring) 탐색 권한(예: 0755 또는 소유·그룹 0750)이 필요합니다.');
  }

  const certPath = path.join(caDir, certFileName);
  try {
    if (lstatSync && readlinkSync) {
      const queue = certFileName.split('/').filter(Boolean);
      const relSegments = [];
      let hops = 0;
      while (queue.length > 0) {
        const segment = queue.shift();
        if (!segment || segment === '.') continue;
        if (segment === '..') {
          if (relSegments.length === 0) {
            problems.push('sslrootcert 인증서 파일이 DB_SSL_CA_DIR 바깥을 가리킵니다.');
            return problems;
          }
          relSegments.pop();
          continue;
        }
        const candidate = path.join(caDir, ...relSegments, segment);
        const entryStat = lstatSync(candidate);
        if (entryStat.isSymbolicLink()) {
          if (++hops > 16) {
            problems.push('sslrootcert 경로의 심볼릭 링크 깊이가 허용 한도를 초과했습니다.');
            return problems;
          }
          const linkTarget = readlinkSync(candidate);
          if (path.isAbsolute(linkTarget) || path.posix.isAbsolute(linkTarget) || /^[A-Za-z]:/.test(linkTarget)) {
            problems.push('sslrootcert 경로의 절대 심볼릭 링크는 컨테이너 마운트(/app/certs/db) 안에서 깨지므로 일반 파일 또는 DB_SSL_CA_DIR 내부 상대 링크만 허용합니다.');
            return problems;
          }
          const targetParts = linkTarget.split(/[\\/]+/).filter(Boolean);
          queue.unshift(...targetParts);
        } else {
          relSegments.push(segment);
          if (queue.length > 0 && checkPosixMode && !hasPosixPermission(entryStat, 0o1, containerUid, containerGid)) {
            problems.push('DB_SSL_CA_DIR 하위 디렉터리에 컨테이너 실행 계정(spring) 탐색 권한(예: 0755 또는 소유·그룹 0750)이 필요합니다.');
          }
        }
      }
    }
    const certStat = statSync(certPath);
    if (!certStat.isFile()) {
      problems.push('sslrootcert 가 가리키는 인증서 파일이 일반 파일이 아닙니다.');
      return problems;
    }
    if (!deferRuntimeUid && (!checkPosixMode || !Number.isInteger(containerUid))) {
      accessSync(certPath, constants.R_OK);
    }
    if (checkPosixMode && !hasPosixPermission(certStat, 0o4, containerUid, containerGid)) {
      problems.push('sslrootcert 인증서 파일에 컨테이너 실행 계정(spring) 읽기 권한(예: 0644 또는 소유·그룹 0640)이 필요합니다.');
    }
    const certReal = realpathSync(certPath);
    const basePrefix = caDirReal.endsWith(path.sep) ? caDirReal : `${caDirReal}${path.sep}`;
    if (certReal !== caDirReal && !certReal.startsWith(basePrefix)) {
      problems.push('sslrootcert 인증서 파일이 DB_SSL_CA_DIR 바깥을 가리킵니다.');
    }
  } catch {
    problems.push('DB_SSL_CA_DIR 안에서 sslrootcert 인증서 파일을 읽을 수 없습니다.');
  }
  return problems;
}

/** deploy.sh 가 DEPLOY_DB_MODE=bundled(기본값) / managed 만 받고 pull 전에 사전 검증과 오버레이 연결·번들 DB 차단을 수행하는지 본다. */
export function evaluateManagedDbDeployScript(source) {
  const problems = [];
  const code = source.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join('\n');
  if (!code.includes('DEPLOY_DB_MODE_EFFECTIVE=$(printf \'%s\' "${DEPLOY_DB_MODE:-bundled}" | tr \'[:upper:]\' \'[:lower:]\')')) {
    problems.push('deploy.sh 가 DEPLOY_DB_MODE 기본값(bundled)과 정규화를 선언하지 않습니다.');
  }
  if (!code.includes('if [ "$DEPLOY_DB_MODE_EFFECTIVE" = "bundled" ]; then')) {
    problems.push('deploy.sh 에 bundled 분기가 없습니다.');
  }
  if (!code.includes('elif [ "$DEPLOY_DB_MODE_EFFECTIVE" = "managed" ]; then')) {
    problems.push('deploy.sh 에 managed 분기가 없습니다.');
  }
  if (!/else\s*\n\s*echo "ERROR: DEPLOY_DB_MODE[^\n]*\n\s*exit 1/m.test(code)) {
    problems.push('deploy.sh 가 허용되지 않은 DEPLOY_DB_MODE 를 fail-closed 로 거부하지 않습니다.');
  }
  if (!code.includes('command -v node')) {
    problems.push('deploy.sh 가 managed 모드에서 node 존재 여부를 확인하지 않습니다.');
  }
  if (!code.includes('docker-compose.managed-db.yml') || !code.includes('COMPOSE_FILES+=(-f docker-compose.managed-db.yml)')) {
    problems.push('deploy.sh 가 managed 모드에서 docker-compose.managed-db.yml 오버레이를 연결하지 않습니다.');
  }
  const checkCall = 'managed-db-env-check.mjs" --check-ca-files --defer-runtime-uid';
  const checkIdx = code.indexOf(checkCall);
  const servicesQuery = 'if ! MANAGED_SERVICES=$(docker compose "${COMPOSE_FILES[@]}" config --services 2>/dev/null); then';
  const servicesQueryIdx = code.indexOf(servicesQuery);
  const serviceCase = '*"${NL}db${NL}"*)';
  const serviceCaseIdx = code.indexOf(serviceCase);
  const bundledDbQuery = 'if ! EXISTING_BUNDLED_DB=$(docker compose -f docker-compose.yml -f docker-compose.prod.yml ps -q db 2>/dev/null); then';
  const bundledDbQueryIdx = code.indexOf(bundledDbQuery);
  const namedDbQuery = "if ! EXISTING_NAMED_DB=$(docker ps -a --format '{{.Names}}' 2>/dev/null); then";
  const namedDbQueryIdx = code.indexOf(namedDbQuery);
  const namedDbCase = '*"${NL}egov-postgres${NL}"*)';
  const namedDbCaseIdx = code.indexOf(namedDbCase);
  const pullIdx = code.indexOf('docker pull "$ref"');
  const certPathQuery = 'if ! CA_CERT_IN_CONTAINER=$(node "$WORKSPACE_DIR/scripts/managed-db-env-check.mjs" --print-sslrootcert); then';
  const certPathQueryIdx = code.indexOf(certPathQuery);
  const runtimeMountProbe = 'if ! MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL=\'*\' docker run --rm --entrypoint sh -v "${DB_SSL_CA_DIR}:/app/certs/db:ro" "$API_IMAGE_REF"';
  const runtimeMountProbeIdx = code.indexOf(runtimeMountProbe);
  const composeUpIdx = code.indexOf('docker compose "${COMPOSE_FILES[@]}" up --no-build -d --wait');
  if (checkIdx < 0) {
    problems.push('deploy.sh 가 managed 모드에서 pull 전 managed-db-env-check.mjs --check-ca-files --defer-runtime-uid 를 실행하지 않습니다.');
  } else if (pullIdx < 0 || checkIdx > pullIdx) {
    problems.push('deploy.sh 가 managed DB 사전 검증을 docker pull "$ref" 보다 뒤에 둡니다.');
  }
  if (
    certPathQueryIdx < 0 ||
    !/if ! CA_CERT_IN_CONTAINER=\$\(node "\$WORKSPACE_DIR\/scripts\/managed-db-env-check\.mjs" --print-sslrootcert\); then\s*\n\s*echo [^\n]+\n\s*exit 1\s*\n\s*fi/m.test(code)
  ) {
    problems.push('deploy.sh 가 managed 모드에서 sslrootcert 추출 실패를 fail-closed(exit 1)로 거부하지 않습니다.');
  } else if (pullIdx < 0 || certPathQueryIdx < pullIdx || composeUpIdx < 0 || certPathQueryIdx > composeUpIdx) {
    problems.push('deploy.sh 가 sslrootcert 추출을 pull 뒤~compose up 전 구간에 두지 않습니다.');
  }
  if (
    runtimeMountProbeIdx < 0 ||
    !/if ! MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='\*' docker run --rm --entrypoint sh -v "\$\{DB_SSL_CA_DIR\}:\/app\/certs\/db:ro" "\$API_IMAGE_REF" -c 'test -f "\$1" && test -r "\$1" && head -c 1 "\$1" >\/dev\/null' _ "\$CA_CERT_IN_CONTAINER" >\/dev\/null 2>&1; then\s*\n\s*echo [^\n]+\n\s*exit 1\s*\n\s*fi/m.test(code)
  ) {
    problems.push('deploy.sh 가 managed 모드에서 실제 API 컨테이너 마운트 CA 읽기 검증 실패(MSYS 경로 변환 비활성화 포함)를 fail-closed(exit 1)로 거부하지 않습니다.');
  } else if (pullIdx < 0 || runtimeMountProbeIdx < pullIdx || composeUpIdx < 0 || runtimeMountProbeIdx > composeUpIdx) {
    problems.push('deploy.sh 가 실제 API 컨테이너 마운트 CA 읽기 검증을 pull 뒤~compose up 전 구간에 두지 않습니다.');
  }
  const hasFailClosedBlock = (pattern) => pattern.test(code);
  if (
    servicesQueryIdx < 0 ||
    !hasFailClosedBlock(/if ! MANAGED_SERVICES=\$\(docker compose "\$\{COMPOSE_FILES\[@\]\}" config --services 2>\/dev\/null\); then\s*\n\s*echo [^\n]+\n\s*exit 1\s*\n\s*fi/m)
  ) {
    problems.push('deploy.sh 가 managed 모드에서 compose config --services 실패를 fail-closed(exit 1)로 거부하지 않습니다.');
  } else if (pullIdx < 0 || servicesQueryIdx > pullIdx) {
    problems.push('deploy.sh 가 managed 모드 compose 서비스 목록 조회를 docker pull "$ref" 보다 뒤에 둡니다.');
  }
  if (/(?:\$(?:MANAGED_SERVICES|EXISTING_NAMED_DB)(?![A-Za-z0-9_])|\$\{(?:MANAGED_SERVICES|EXISTING_NAMED_DB)\})[^\n]*\|\s*grep\s+-q/.test(code)) {
    problems.push('deploy.sh 가 set -o pipefail 아래에서 파이프 + grep -q(SIGPIPE 위험)로 컨테이너·서비스 이름을 검사합니다.');
  }
  if (
    serviceCaseIdx < 0 ||
    !hasFailClosedBlock(/\*"\$\{NL\}db\$\{NL\}"\*\)\s*\n\s*echo [^\n]+\n\s*exit 1\s*\n\s*;;/m)
  ) {
    problems.push('deploy.sh 가 managed 모드에서 최종 Compose 서비스 목록에 번들 db 가 섞였을 때 fail-closed(exit 1)로 차단하지 않습니다.');
  } else if (pullIdx < 0 || serviceCaseIdx > pullIdx) {
    problems.push('deploy.sh 가 managed 모드 번들 db 차단 검사를 docker pull "$ref" 보다 뒤에 둡니다.');
  }
  if (
    bundledDbQueryIdx < 0 ||
    !hasFailClosedBlock(/if ! EXISTING_BUNDLED_DB=\$\(docker compose -f docker-compose\.yml -f docker-compose\.prod\.yml ps -q db 2>\/dev\/null\); then\s*\n\s*echo [^\n]+\n\s*exit 1\s*\n\s*fi/m)
  ) {
    problems.push('deploy.sh 가 managed 모드에서 compose 번들 db 상태 조회 실패를 fail-closed(exit 1)로 거부하지 않습니다.');
  } else if (pullIdx < 0 || bundledDbQueryIdx > pullIdx) {
    problems.push('deploy.sh 가 compose 번들 db 상태 조회를 docker pull "$ref" 보다 뒤에 둡니다.');
  }
  if (
    namedDbQueryIdx < 0 ||
    !hasFailClosedBlock(/if ! EXISTING_NAMED_DB=\$\(docker ps -a --format '\{\{\.Names\}\}' 2>\/dev\/null\); then\s*\n\s*echo [^\n]+\n\s*exit 1\s*\n\s*fi/m)
  ) {
    problems.push('deploy.sh 가 managed 모드에서 Docker 컨테이너 목록 조회 실패를 fail-closed(exit 1)로 거부하지 않습니다.');
  } else if (pullIdx < 0 || namedDbQueryIdx > pullIdx) {
    problems.push('deploy.sh 가 Docker 컨테이너 목록 조회를 docker pull "$ref" 보다 뒤에 둡니다.');
  }
  const runningGuard = 'if [ -n "$EXISTING_BUNDLED_DB" ] || [ "$EXISTING_NAMED_DB_MATCH" -eq 1 ]; then';
  const runningGuardIdx = code.indexOf(runningGuard);
  if (
    namedDbCaseIdx < 0 ||
    runningGuardIdx < 0 ||
    !hasFailClosedBlock(/if \[ -n "\$EXISTING_BUNDLED_DB" \] \|\| \[ "\$EXISTING_NAMED_DB_MATCH" -eq 1 \]; then\s*\n\s*echo [^\n]+\n\s*exit 1\s*\n\s*fi/m)
  ) {
    problems.push('deploy.sh 가 managed 모드에서 이미 기동된 번들 db 컨테이너(egov-postgres) 공존을 fail-closed(exit 1)로 차단하지 않습니다.');
  } else if (pullIdx < 0 || runningGuardIdx > pullIdx || namedDbCaseIdx > pullIdx) {
    problems.push('deploy.sh 가 기존 번들 db 컨테이너 검사를 docker pull "$ref" 보다 뒤에 둡니다.');
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  let checkCaFiles = false;
  let deferRuntimeUid = false;
  let printSslRootCert = false;
  let containerUid = null;
  let containerGid = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--check-ca-files') {
      checkCaFiles = true;
    } else if (arg === '--defer-runtime-uid') {
      deferRuntimeUid = true;
    } else if (arg === '--print-sslrootcert') {
      printSslRootCert = true;
    } else if (arg === '--container-uid' || arg === '--container-gid') {
      const next = args[i + 1];
      if (!next || !/^\d+$/.test(next)) {
        console.error(`managed-db: ${arg} 값은 0 이상의 정수여야 합니다.`);
        process.exit(1);
      }
      const parsed = Number(next);
      if (arg === '--container-uid') containerUid = parsed;
      else containerGid = parsed;
      i += 1;
    } else {
      console.error(`managed-db: 알 수 없는 인자: ${arg}`);
      process.exit(1);
    }
  }
  if ((containerUid === null) !== (containerGid === null)) {
    console.error('managed-db: --container-uid 와 --container-gid 는 함께 지정해야 합니다.');
    process.exit(1);
  }
  if (deferRuntimeUid && containerUid !== null) {
    console.error('managed-db: --defer-runtime-uid 와 --container-uid 는 함께 쓸 수 없습니다.');
    process.exit(1);
  }
  const problems = evaluateManagedDbEnvironment(process.env);
  if (problems.length === 0 && checkCaFiles) {
    problems.push(...evaluateManagedDbCaFiles(process.env, fs, { containerUid, containerGid, deferRuntimeUid }));
  }
  if (problems.length > 0) {
    console.error(`managed-db: 배포 전 접속 변수 검사 실패 (${problems.length}건)`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  if (printSslRootCert) {
    console.log(extractSslRootCert(process.env.DB_URL));
  } else {
    console.log('managed-db: 접속 변수 검사 통과 (값은 출력하지 않는다)');
  }
}
