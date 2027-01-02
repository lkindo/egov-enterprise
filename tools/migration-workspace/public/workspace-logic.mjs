/**
 * Pure UI state/profile/readiness calculation helpers shared by the
 * migration-workspace browser app (`profiles.js`, `app.js`) and Node unit tests.
 */

export const VENDORS = Object.freeze([
  ['postgresql', 'PostgreSQL'],
  ['oracle', 'Oracle'],
  ['mysql', 'MySQL'],
  ['mariadb', 'MariaDB'],
  ['sqlserver', 'Microsoft SQL Server'],
  ['cubrid', 'CUBRID'],
  ['tibero', 'Tibero'],
]);

export const DEFAULT_PORTS = Object.freeze({
  postgresql: '5432',
  oracle: '1521',
  mysql: '3306',
  mariadb: '3306',
  sqlserver: '1433',
  cubrid: '33000',
  tibero: '8629',
});

export const DRIVER_CLASSES = Object.freeze({
  postgresql: 'org.postgresql.Driver',
  oracle: 'oracle.jdbc.OracleDriver',
  mysql: 'com.mysql.cj.jdbc.Driver',
  mariadb: 'org.mariadb.jdbc.Driver',
  sqlserver: 'com.microsoft.sqlserver.jdbc.SQLServerDriver',
  cubrid: 'cubrid.jdbc.driver.CUBRIDDriver',
  tibero: 'com.tmax.tibero.jdbc.TbDriver',
});

const PROFILE_IDENTITY_FIELDS = Object.freeze([
  'vendor', 'host', 'port', 'database', 'username', 'oracleMode', 'instance', 'driverJar', 'driverClass',
]);

export function profileIdentity(profile = {}) {
  return JSON.stringify(PROFILE_IDENTITY_FIELDS.map(name => (
    name === 'oracleMode' && profile.vendor !== 'oracle'
      || name === 'instance' && profile.vendor !== 'sqlserver'
      ? ''
      : String(profile[name] ?? '').trim()
  )));
}

export function vendorFieldConfig(vendor, oracleMode = 'service', instance = '') {
  return {
    driverClass: DRIVER_CLASSES[vendor] ?? '',
    defaultPort: DEFAULT_PORTS[vendor] ?? '',
    showOracleMode: vendor === 'oracle',
    showInstance: vendor === 'sqlserver',
    portDisabled: vendor === 'sqlserver' && Boolean(String(instance ?? '').trim()),
    databaseLabel: vendor === 'oracle'
      ? (oracleMode === 'sid' ? 'Oracle SID' : 'Oracle 서비스 이름')
      : '데이터베이스 이름',
    schemaPlaceholder: vendor === 'oracle'
      ? '스키마 소유자'
      : vendor === 'sqlserver'
        ? 'dbo'
        : vendor === 'postgresql'
          ? 'public'
          : '데이터베이스와 동일한 범위',
  };
}

export function vendorNotice(vendor, role = 'source') {
  if (role !== 'source' || vendor === 'postgresql') return '';
  if (vendor === 'cubrid') {
    return 'CUBRID는 현재 미검증(UNVERIFIED) 등급이라 공개 COMMIT이 차단되며 외부 JDBC JAR가 필요합니다. 검증된 JDBC TLS 옵션을 지원하지 않아 verify-full·require는 UNSUPPORTED_TLS로 차단되므로 격리망·터널 구성 후 TLS 사용 안 함(disable)을 명시 선택하세요.';
  }
  if (vendor === 'tibero') {
    return 'Tibero는 현재 미검증(UNVERIFIED)·실행 검증 범위 밖이라 공개 COMMIT이 차단되며 외부 JDBC JAR가 필요합니다. 검증된 JDBC TLS 옵션을 지원하지 않아 verify-full·require는 UNSUPPORTED_TLS로 차단되므로 격리망·터널 구성 후 TLS 사용 안 함(disable)을 명시 선택하세요.';
  }
  if (vendor === 'oracle') {
    return 'Oracle은 현재 미검증(UNVERIFIED) 등급이라 공개 COMMIT이 차단됩니다(외부 JDBC JAR 필요). TLS는 service 방식의 verify-full만 지원합니다(require 및 SID+TLS는 차단).';
  }
  if (['mysql', 'mariadb', 'sqlserver'].includes(vendor)) {
    const label = vendor === 'sqlserver' ? 'SQL Server는' : vendor === 'mariadb' ? 'MariaDB는' : 'MySQL은';
    return `${label} 현재 미검증(UNVERIFIED) 등급이라 공개 COMMIT이 차단됩니다(외부 JDBC JAR 필요).`;
  }
  return '';
}

export function evaluateCredentialChoice({ credentialReady, savedProfile, currentProfile, password, keepPassword }) {
  const changedIdentity = Boolean(savedProfile && profileIdentity(savedProfile) !== profileIdentity(currentProfile));
  const hasPassword = Boolean(password);
  const keepHidden = !credentialReady;
  const keepDisabled = !credentialReady || changedIdentity || hasPassword;
  const hint = hasPassword
    ? '새 비밀번호로 교체합니다.'
    : changedIdentity
      ? '접속 대상·계정·드라이버가 바뀌어 기존 비밀번호를 유지할 수 없습니다. 새 비밀번호를 입력하세요.'
      : keepPassword
        ? '현재 세션 비밀번호를 유지합니다. 다시 시작한 실행기에는 비밀번호를 재입력해야 합니다.'
        : '새 비밀번호 없이 저장하면 현재 세션 비밀번호가 해제됩니다.';
  return { changedIdentity, keepHidden, keepDisabled, hint };
}

export function buildProfilePayload(values = {}) {
  const profile = {};
  const vendor = String(values.vendor ?? '');
  for (const [name, rawValue] of Object.entries(values)) {
    if (name === 'password') continue;
    if (name === 'oracleMode' && vendor !== 'oracle') continue;
    if (name === 'instance' && vendor !== 'sqlserver') continue;
    const trimmed = String(rawValue ?? '').trim();
    if (trimmed) profile[name] = name === 'port' ? Number(trimmed) : trimmed;
  }
  return profile;
}

export function resolveCredentialAction({ password, credentialReady, keepPassword }) {
  return password ? 'replace' : credentialReady && keepPassword ? 'keep' : 'clear';
}

export const OPERATIONS = Object.freeze([
  ['discover', '1', '구조 조사', '원천에 연결해 객체·컬럼·권한 가시성을 조사합니다.'],
  ['profile', '2', '데이터 품질 분석', '선택 범위의 결측·길이·코드와 날짜 형태를 집계합니다.'],
  ['app-scan', '3', '소스 근거 분석', '등록한 소스에서 SQL·화면·업무 의미의 근거를 찾습니다.'],
  ['term-suggest', '4', '표준 용어 후보', '현재 표준 자료와 분석 결과로 규칙 기반 후보를 만듭니다.'],
  ['mapping-generate', '5', '검토 원장 → 매핑', '확정 원장과 표준 구조를 검증해 매핑을 생성합니다.'],
  ['plan', '6', '실행 계획 작성', '원천·매핑·대상 계약을 실행 계획에 결속합니다.'],
  ['validate', '7', '계획 검증', '계획과 입력·승인·대상 계약의 일치를 확인합니다.'],
  ['dry-run', '8', '리허설', '기존 CLI의 dry-run 계약에 따라 적재 준비 상태를 확인합니다.'],
]);

export const OPERATION_NAMES = Object.freeze({
  ...Object.fromEntries(OPERATIONS.map(([id, , title]) => [id, title])),
  commit: '실제 적재',
});

export const ACTIVE_JOB_STATUSES = new Set(['starting', 'running', 'cancelling', 'queued']);

export const READINESS_REASONS = Object.freeze({
  WORKSPACE_READ_ONLY: '읽기 전용 작업공간입니다.',
  JOB_ACTIVE: '현재 작업이 끝난 뒤 진행하세요.',
  JOB_RESULT_UNKNOWN: '결과 불명 적재가 있습니다. 작업 기록에서 실행 증거를 확인하고 확인 기록을 남겨야 새 리허설·적재를 시작할 수 있습니다.',
  PREVIOUS_PROCESS_ALIVE: '이전 실행기의 CLI 프로세스가 아직 남아 있거나 종료 여부를 확인하지 못했습니다. 그 프로세스가 끝날 때까지 모든 단계와 결과 불명 작업의 확인 기록을 막습니다. 종료와 산출물을 먼저 확인하세요.',
  SOURCE_PROFILE_REQUIRED: '원천 DB 설정을 저장하세요.',
  SOURCE_CREDENTIALS_REQUIRED: '원천 DB 세션 비밀번호를 입력하고 저장하세요.',
  TARGET_PROFILE_REQUIRED: '대상 DB 설정을 저장하세요.',
  TARGET_CREDENTIALS_REQUIRED: '대상 DB 세션 비밀번호를 입력하고 저장하세요.',
  SOURCE_DRIVER_REQUIRED: '원천 DB에 맞는 외부 JDBC JAR를 준비하세요.',
  SOURCE_REQUIRED: '소스 폴더 또는 검사한 ZIP을 등록하세요.',
  INVENTORY_REQUIRED: '현재 입력으로 구조 조사를 완료하세요.',
  PROFILE_ARTIFACT_REQUIRED: '현재 원천의 데이터 품질 분석을 완료하세요.',
  SKELETON_REQUIRED: '대상 구조와 적재 범위(skeleton)를 가져오세요.',
  CONFIRMED_LEDGER_REQUIRED: '기관 Git 검토 확정 원장을 선택하세요.',
  STANDARD_COLUMNS_REQUIRED: '대상 컬럼 스냅샷(db_columns.json)을 가져오세요.',
  MAPPING_REQUIRED: '현재 확정 원장으로 매핑을 생성하세요.',
  PLAN_REQUIRED: '현재 입력으로 실행 계획을 작성하세요.',
  VALIDATION_REQUIRED: '현재 입력의 계획 검증을 통과해야 합니다.',
  DRY_RUN_REQUIRED: '현재 입력의 리허설을 통과해야 합니다.',
  COMMIT_UNVERIFIED: '현재 원천 DBMS는 공개 실제 적재 자격이 없습니다.',
});

// 서버가 고정 코드만 돌려주는 요청 오류(AI 연결·전송 등)의 안내. 코드는 괄호로 함께 보인다. 판정은 서버가 한다.
export const REQUEST_ERRORS = Object.freeze({
  AI_TRANSMISSION_RECORD_FAILED: '작업공간에 AI 전송 기록을 남기지 못해 자료를 보내지 않았습니다. 작업공간 상태와 읽기 전용 여부를 확인한 뒤 다시 시도하세요.',
  AI_TRANSMISSION_LOG_FULL: '이 작업공간의 AI 전송 기록이 가득 차 더는 보내지 않습니다. 기록은 지우지 않으므로 새 작업공간에서 이어가세요.',
  AI_PROFILE_ROW_LIMIT_REQUIRED: '데이터 품질 집계를 허용하려면 표당 행 한도를 1~100000 정수로 입력하세요.',
  AI_READ_PLAN_INVALID: '읽기 계획의 형식이 맞지 않습니다. 표당 행 한도는 데이터 품질 집계를 허용할 때만 함께 보냅니다. 선택을 다시 확인하세요.',
  CODEX_HOME_CONFIG_PRESENT: '작업공간의 official-codex-client 폴더에 Codex 설정·지시 파일이 있어 공식 Codex를 열지 않았습니다. 실행기가 만들지 않은 설정·지시 파일을 치운 뒤 다시 시도하세요.',
});

export function codeGuidance(code) {
  return typeof code === 'string' && Object.hasOwn(REQUEST_ERRORS, code) ? `${REQUEST_ERRORS[code]} (${code})` : code;
}

export function normalizeArtifacts(state) {
  if (Array.isArray(state?.artifacts)) return state.artifacts.map(item => typeof item === 'string' ? { id: item, kind: item } : item);
  return Object.entries(state?.artifacts ?? {}).map(([kind, value]) => typeof value === 'string' ? { id: kind, kind, path: value } : { id: kind, kind, ...value });
}

export function stateJobs(state) {
  return Array.isArray(state?.jobs) ? state.jobs : [];
}

export function findActiveJob(state) {
  return stateJobs(state).find(job => ACTIVE_JOB_STATUSES.has(job.status));
}

// 사람 확인 기록이 없는 결과 불명 작업. 새 적재만 막고 읽기 단계는 막지 않는다(서버 단계별 준비 조건이 최종 판정).
export function findUnacknowledgedUnknown(state) {
  return stateJobs(state).find(job => job.status === 'unknown' && !job.acknowledgement);
}

const ARTIFACT_LABELS = Object.freeze({
  inventory: '원천 DB 구조',
  profile: '데이터 품질 분석',
  appUsage: '소스 사용 근거',
  suggestions: '표준 용어 후보',
  ledgerDraft: '분석에서 생성한 원장 초안',
  ledger: '편집 중인 용어 원장',
  confirmedLedger: '기관 검토 확정 원장',
  mapping: '변환 매핑',
  skeleton: '대상 구조와 적재 범위',
  standardColumns: '대상 컬럼 스냅샷',
  plan: '실행 계획',
  review: '실행 검토 기록',
  execution: '실행·대사 결과',
  ddl: '가져온 스키마 초안',
});

export function artifactLabel(item) {
  return String(item.label ?? ARTIFACT_LABELS[item.kind] ?? item.name ?? item.kind ?? item.id ?? '산출물');
}

export function findLedgerArtifact(state) {
  const list = normalizeArtifacts(state);
  return list.find(item => item.kind === 'ledger') ?? list.find(item => ['ledgerDraft', 'confirmedLedger'].includes(item.kind) && item.format === 'json');
}

export function computeReviewSignature(state) {
  return JSON.stringify([findLedgerArtifact(state)?.sha256 ?? null, state?.artifacts?.suggestions?.sha256 ?? null]);
}

export function isReviewStale(ledgerLoaded, reviewSignature, state) {
  return Boolean(ledgerLoaded && reviewSignature !== computeReviewSignature(state));
}

export function supportsOperation(state, ready, operation) {
  if (!ready) return false;
  const configured = state?.capabilities?.operations;
  if (Array.isArray(configured)) return configured.includes(operation);
  if (configured && Object.hasOwn(configured, operation)) {
    const item = configured[operation];
    return item === true || item?.available === true || item?.enabled === true;
  }
  return state?.capabilities?.cliAvailable !== false;
}

export function evaluateOperationStatus({ state, ready, busy, operation, hasDirtyProfile, sourcePathDirty, ledgerDirty }) {
  if (!ready) return { ready: false, message: '실행기 상태를 먼저 확인하세요.' };
  if (!supportsOperation(state, ready, operation)) return { ready: false, message: '현재 실행기에서 이 단계를 지원하지 않습니다.' };
  if (busy) return { ready: false, message: '현재 요청을 처리 중입니다.' };
  if (findActiveJob(state)) return { ready: false, message: READINESS_REASONS.JOB_ACTIVE };
  const roles = ['discover', 'profile'].includes(operation) ? ['source']
    : operation === 'term-suggest' ? ['target']
      : ['mapping-generate', 'plan', 'dry-run', 'commit'].includes(operation) ? ['source', 'target'] : [];
  const dirty = roles.filter(role => hasDirtyProfile(role));
  if (dirty.length) return { ready: false, message: `${dirty.map(role => role === 'source' ? '원천' : '대상').join('·')} 연결에 미저장 입력이 있습니다. 먼저 저장하세요.` };
  if (operation === 'app-scan' && sourcePathDirty) return { ready: false, message: '소스 경로의 미등록 입력을 먼저 등록하세요.' };
  if (ledgerDirty && ['mapping-generate', 'plan', 'dry-run', 'commit'].includes(operation)) {
    return { ready: false, message: '원장의 미저장 초안을 먼저 정리하세요. 저장 후 기관 확정본과 후속 계획을 다시 검토해야 합니다.' };
  }
  const preparation = state?.operationReadiness?.[operation];
  if (!preparation || typeof preparation.ready !== 'boolean') {
    return { ready: false, message: '실행기에서 단계별 준비 조건을 확인하지 못했습니다. 상태를 새로고침하세요.' };
  }
  if (!preparation.ready) {
    return {
      ready: false,
      message: Array.isArray(preparation.blockers) && preparation.blockers.length
        ? preparation.blockers.map(code => READINESS_REASONS[code] ?? '실행기의 추가 준비 조건을 확인하세요.').join(' ')
        : '실행기의 준비 조건을 확인하세요.',
    };
  }
  return { ready: true, message: '요청 가능 · 실제 연결과 파일·승인 계약은 실행기가 최종 확인합니다.' };
}

export function isWorkspaceReadOnly(state) {
  return Object.values(state?.operationReadiness ?? {}).some(item => item.blockers?.includes('WORKSPACE_READ_ONLY'));
}

export function areExcerptsValid(selectedExcerpts, excerptDigest, state) {
  return selectedExcerpts.length <= 5
    && selectedExcerpts.every(item => Number.isSafeInteger(item.lineCount) && item.lineCount >= 1 && item.lineCount <= 40)
    && (!selectedExcerpts.length || excerptDigest === state?.artifacts?.appUsage?.sha256);
}

export function nextGuidanceStep({ state, ready, busy, hasDirtyProfile, hasAnyDirtyProfile, sourcePathDirty, ledgerDirty }) {
  if (!ready) return ['start', '실행기 상태 확인', '실행기에 연결한 뒤 현재 입력과 단계별 준비 조건을 확인합니다.'];
  if (isWorkspaceReadOnly(state)) return ['results', '읽기 전용 결과 확인', '이 작업공간에서는 저장·실행할 수 없습니다. 기존 작업 기록과 산출물을 확인하세요.'];
  if (findActiveJob(state)) return ['pipeline', '진행 기록 확인', '현재 작업이 실행 중입니다. 완료 결과를 확인한 뒤 다음 단계를 결정하세요.'];
  if (findUnacknowledgedUnknown(state)) return ['pipeline', '결과 불명 적재 확인', '이전 적재의 결과가 불명확합니다. 작업 기록에서 실행 증거와 대상 상태를 확인하고 확인 기록을 남기기 전에는 새 리허설·적재를 시작할 수 없습니다. 읽기 단계는 계속 진행할 수 있습니다.'];
  if (hasAnyDirtyProfile()) return ['connect', '미저장 연결 확인', '화면의 연결 변경을 먼저 저장하세요. 기존에 저장된 값으로 실행하지 않도록 해당 단계를 보류했습니다.'];
  const statusFor = operation => evaluateOperationStatus({ state, ready, busy, operation, hasDirtyProfile, sourcePathDirty, ledgerDirty });
  const list = normalizeArtifacts(state);
  const has = kind => list.some(item => item.kind === kind);
  const latestJob = stateJobs(state).at(-1);
  if (latestJob?.status === 'failed' && latestJob.inputRevision === state.inputRevision) {
    return ['pipeline', '실패 원인 확인', '최근 작업이 실패했습니다. 작업 기록의 원인·조치를 확인한 뒤 해당 단계를 다시 실행하세요.'];
  }
  if (!state.profiles?.source || !state.profiles.source.credentialReady) {
    return ['connect', '원천 DB 연결 준비', '원천 설정과 세션 비밀번호를 저장하세요. 구조 조사에는 대상 DB나 소스 폴더가 필요하지 않습니다.'];
  }
  if (!has('inventory')) return ['pipeline', '구조 조사 실행', statusFor('discover').message];
  if (!has('profile')) return ['pipeline', '데이터 품질 분석', statusFor('profile').message];
  if (state.inputs?.sourceRoot && !has('appUsage')) return ['source', '등록 소스 근거 분석', statusFor('app-scan').message];
  if (!state.profiles?.target || !state.profiles.target.credentialReady) {
    return ['connect', '대상 표준 DB 준비', '표준 용어 후보는 대상 DB의 표준 자료를 사용합니다. 대상 설정과 세션 비밀번호를 저장하세요. 소스 근거 분석은 선택 입력입니다.'];
  }
  if (!has('suggestions') || !findLedgerArtifact(state)) return ['review', '표준 용어 후보 생성', statusFor('term-suggest').message];
  if (ledgerDirty || !has('confirmedLedger')) return ['review', '용어 검토·기관 확정본 선택', '후보와 소스 근거를 검토하세요. 화면 초안 저장은 기관 확정이 아니며, 매핑에는 기관 Git의 검토 확정본이 필요합니다.'];
  if (!has('skeleton') || !has('standardColumns')) return ['review', '매핑 필수 자료 준비', '대상 구조·적재 범위(skeleton)와 대상 컬럼 스냅샷(db_columns.json)을 가져오세요.'];
  if (!has('mapping')) return ['pipeline', '확정 원장에서 매핑 생성', statusFor('mapping-generate').message];
  if (!has('plan')) return ['pipeline', '실행 계획 작성', statusFor('plan').message];
  if (!state.readiness?.validated || state.operationReadiness?.commit?.blockers?.includes('VALIDATION_REQUIRED')) {
    return ['pipeline', '현재 계획 검증', statusFor('validate').message];
  }
  if (!state.readiness?.dryRun || state.operationReadiness?.commit?.blockers?.includes('DRY_RUN_REQUIRED')) {
    return ['pipeline', '리허설 준비·실행', statusFor('dry-run').message];
  }
  if (state.readiness?.committed) return ['results', '실행·대사 결과 확인', '실제 적재 결과와 대사·보관 산출물을 확인하세요.'];
  return ['pipeline', '최종 적재 조건 확인', statusFor('commit').message];
}
