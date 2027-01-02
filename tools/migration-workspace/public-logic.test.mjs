import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areExcerptsValid,
  artifactLabel,
  buildProfilePayload,
  codeGuidance,
  computeReviewSignature,
  evaluateCredentialChoice,
  evaluateOperationStatus,
  findActiveJob,
  findLedgerArtifact,
  findUnacknowledgedUnknown,
  isReviewStale,
  isWorkspaceReadOnly,
  nextGuidanceStep,
  normalizeArtifacts,
  profileIdentity,
  resolveCredentialAction,
  supportsOperation,
  vendorFieldConfig,
  vendorNotice,
} from './public/workspace-logic.mjs';

test('profile identity, payload builder and credential transitions handle DBMS-specific fields', () => {
  const basePg = { vendor: 'postgresql', host: 'db.local', port: '5432', database: 'app', username: 'migrator', oracleMode: 'sid', instance: 'INST1', driverJar: '', driverClass: 'org.postgresql.Driver' };
  const otherOracleMode = { ...basePg, oracleMode: 'service', instance: 'OTHER' };
  assert.equal(profileIdentity(basePg), profileIdentity(otherOracleMode), 'oracleMode/instance are ignored for PostgreSQL');

  const oracleService = { ...basePg, vendor: 'oracle', oracleMode: 'service' };
  const oracleSid = { ...basePg, vendor: 'oracle', oracleMode: 'sid' };
  assert.notEqual(profileIdentity(oracleService), profileIdentity(oracleSid), 'oracleMode participates in Oracle identity');

  assert.deepEqual(
    buildProfilePayload({ vendor: 'oracle', host: ' db ', port: '1521', database: 'ORCL', username: 'u', oracleMode: 'sid', instance: 'IGNORED', password: 'secret' }),
    { vendor: 'oracle', host: 'db', port: 1521, database: 'ORCL', username: 'u', oracleMode: 'sid' },
  );

  const same = evaluateCredentialChoice({ credentialReady: true, savedProfile: basePg, currentProfile: basePg, password: '', keepPassword: true });
  assert.equal(same.changedIdentity, false);
  assert.equal(same.keepHidden, false);
  assert.equal(same.keepDisabled, false);

  const switchedHost = evaluateCredentialChoice({ credentialReady: true, savedProfile: basePg, currentProfile: { ...basePg, host: 'db2.local' }, password: '', keepPassword: true });
  assert.equal(switchedHost.changedIdentity, true);
  assert.equal(switchedHost.keepDisabled, true);

  assert.equal(resolveCredentialAction({ password: 'new', credentialReady: true, keepPassword: true }), 'replace');
  assert.equal(resolveCredentialAction({ password: '', credentialReady: true, keepPassword: true }), 'keep');
  assert.equal(resolveCredentialAction({ password: '', credentialReady: true, keepPassword: false }), 'clear');

  assert.equal(vendorFieldConfig('sqlserver', 'service', 'SQLX').portDisabled, true);
  assert.equal(vendorFieldConfig('cubrid').defaultPort, '33000');
  assert.equal(vendorFieldConfig('cubrid').driverClass, 'cubrid.jdbc.driver.CUBRIDDriver');
  assert.equal(vendorFieldConfig('tibero').defaultPort, '8629');
  assert.equal(vendorFieldConfig('tibero').driverClass, 'com.tmax.tibero.jdbc.TbDriver');
  assert.equal(vendorFieldConfig('oracle', 'sid').databaseLabel, 'Oracle SID');
  assert.equal(vendorFieldConfig('postgresql').schemaPlaceholder, 'public');
  assert.equal(vendorNotice('postgresql', 'source'), '');
  assert.equal(vendorNotice('oracle', 'target'), '');
  for (const vendor of ['oracle', 'mysql', 'mariadb', 'sqlserver']) {
    assert.match(vendorNotice(vendor, 'source'), /UNVERIFIED.*COMMIT이 차단/u, vendor);
  }
  assert.match(vendorNotice('oracle', 'source'), /service 방식의 verify-full만 지원/u);
  for (const vendor of ['cubrid', 'tibero']) {
    assert.match(vendorNotice(vendor, 'source'), /UNVERIFIED.*COMMIT이 차단.*UNSUPPORTED_TLS.*disable/u, vendor);
  }
  assert.match(vendorNotice('tibero', 'source'), /실행 검증 범위 밖/u);
});

test('artifact normalization, review staleness and operation readiness enforce blockers accurately', () => {
  const objectState = {
    capabilities: { operations: ['discover', 'plan', 'commit'], ai: true },
    artifacts: { suggestions: { sha256: 's1' }, ledgerDraft: { format: 'json', sha256: 'l1' }, appUsage: { sha256: 'u1' } },
    jobs: [{ id: 'j1', status: 'unknown' }],
    operationReadiness: {
      discover: { ready: true, blockers: [] },
      commit: { ready: false, blockers: ['JOB_RESULT_UNKNOWN'] },
    },
  };
  assert.equal(normalizeArtifacts(objectState).length, 3);
  assert.equal(findLedgerArtifact(objectState)?.kind, 'ledgerDraft');
  assert.equal(findUnacknowledgedUnknown(objectState)?.id, 'j1');
  assert.equal(findActiveJob(objectState), undefined);
  assert.equal(isWorkspaceReadOnly(objectState), false);
  assert.equal(artifactLabel({ kind: 'ledgerDraft' }), '분석에서 생성한 원장 초안');

  const sig = computeReviewSignature(objectState);
  assert.equal(isReviewStale(true, sig, objectState), false);
  assert.equal(isReviewStale(true, sig, { ...objectState, artifacts: { ...objectState.artifacts, suggestions: { sha256: 's2' } } }), true);

  assert.equal(supportsOperation(objectState, true, 'discover'), true);
  assert.equal(supportsOperation(objectState, false, 'discover'), false);
  assert.equal(supportsOperation(objectState, true, 'app-scan'), false);

  const dirty = evaluateOperationStatus({ state: objectState, ready: true, busy: false, operation: 'discover', hasDirtyProfile: role => role === 'source', sourcePathDirty: false, ledgerDirty: false });
  assert.equal(dirty.ready, false);
  assert.match(dirty.message, /원천/);

  const unknownBlocked = evaluateOperationStatus({ state: objectState, ready: true, busy: false, operation: 'commit', hasDirtyProfile: () => false, sourcePathDirty: false, ledgerDirty: false });
  assert.equal(unknownBlocked.ready, false);
  assert.match(unknownBlocked.message, /결과 불명 적재/);

  const ro = isWorkspaceReadOnly({ operationReadiness: { discover: { ready: false, blockers: ['WORKSPACE_READ_ONLY'] } } });
  assert.equal(ro, true);

  assert.equal(areExcerptsValid([{ lineCount: 10 }, { lineCount: 40 }], 'u1', objectState), true);
  assert.equal(areExcerptsValid([{ lineCount: 41 }], 'u1', objectState), false);
  assert.equal(areExcerptsValid([{ lineCount: 10 }], 'stale-sha', objectState), false);
  assert.match(codeGuidance('AI_TRANSMISSION_LOG_FULL'), /\(AI_TRANSMISSION_LOG_FULL\)/);
  assert.equal(codeGuidance('UNKNOWN_CODE'), 'UNKNOWN_CODE');
});

test('nextGuidanceStep prioritizes read-only, unknown load, dirty profiles and validation gates', () => {
  const readyState = {
    capabilities: { operations: ['discover', 'profile', 'term-suggest', 'mapping-generate', 'plan', 'validate', 'dry-run', 'commit'] },
    profiles: { source: { credentialReady: true }, target: { credentialReady: true } },
    artifacts: { inventory: { sha256: '1' }, profile: { sha256: '2' }, suggestions: { sha256: '3' }, confirmedLedger: { format: 'json', sha256: '4' }, skeleton: { sha256: '5' }, standardColumns: { sha256: '6' }, mapping: { sha256: '7' }, plan: { sha256: '8' } },
    readiness: { validated: true, dryRun: false },
    operationReadiness: {
      'dry-run': { ready: true, blockers: [] },
      commit: { ready: false, blockers: ['DRY_RUN_REQUIRED'] },
    },
  };
  assert.equal(nextGuidanceStep({ state: readyState, ready: false, busy: false, hasDirtyProfile: () => false, hasAnyDirtyProfile: () => false, sourcePathDirty: false, ledgerDirty: false })[0], 'start');
  assert.equal(nextGuidanceStep({ state: readyState, ready: true, busy: false, hasDirtyProfile: () => false, hasAnyDirtyProfile: () => true, sourcePathDirty: false, ledgerDirty: false })[0], 'connect');
  assert.equal(nextGuidanceStep({ state: readyState, ready: true, busy: false, hasDirtyProfile: () => false, hasAnyDirtyProfile: () => false, sourcePathDirty: false, ledgerDirty: false })[1], '리허설 준비·실행');
  const doneState = { ...readyState, readiness: { validated: true, dryRun: true, committed: true }, operationReadiness: { commit: { ready: true, blockers: [] } } };
  assert.equal(nextGuidanceStep({ state: doneState, ready: true, busy: false, hasDirtyProfile: () => false, hasAnyDirtyProfile: () => false, sourcePathDirty: false, ledgerDirty: false })[0], 'results');
});
