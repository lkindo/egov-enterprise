import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertLoopbackUrl, isNativePostgresArtifact } from './e2e-isolation.mjs';

const definitions = {
  core: { profile: 'core', layout: 'multi-module', domains: [], tests: [
    ['journeys/common-codes.spec.ts', '행정 구역 코드를 화면에서 등록·조회·새로고침·수정·삭제한다'],
  ] },
  'approval-survey': { profile: 'custom', layout: 'single-module', domains: ['informalsanction', 'survey'], tests: [
    ['journeys/approvals.spec.ts', 'Workflow: 결재를 올리고 승인해 세 탭을 완주한다'],
    ['journeys/public-navigation.spec.ts', '설문 생성·참여·선택답 확인: 기간 등록·수정과 관리자 목록·상세 표시'],
  ] },
};

export function reusableRuntimePlan(mode) {
  if (!Object.hasOwn(definitions, mode)) throw new Error('unknown reusable runtime scenario');
  return definitions[mode];
}

export function reusableRuntimeProject(root, mode) {
  const { profile, layout, domains } = reusableRuntimePlan(mode);
  const lock = JSON.parse(readFileSync(resolve(root, 'reusable-base-lock.json'), 'utf8'));
  const composition = lock.composition;
  if (lock.profile !== profile || lock.layout !== layout || !isNativePostgresArtifact(lock)
      || !/^[a-f0-9]{40}$/.test(lock.sourceCommit ?? '')
      || !/^[a-f0-9]{64}$/.test(composition?.compositionHash ?? '')
      || !Array.isArray(composition?.resolvedDomains) || JSON.stringify(composition.resolvedDomains) !== JSON.stringify(domains)) {
    throw new Error(`runtime ${mode} requires the exact PostgreSQL ${profile}/${layout} composition`);
  }
  return { sourceCommit: lock.sourceCommit, compositionHash: composition.compositionHash, profile, layout, domains, database: 'postgresql' };
}

export function runtimeReceiptPath(root) {
  return resolve(root, 'build/reports/reusable-base/runtime.json');
}

export function runtimeTestCases(mode) {
  return [{ file: 'auth.setup.ts', title: 'authenticate-admin', project: 'setup' },
    ...reusableRuntimePlan(mode).tests.map(([file, title]) => ({ file, title, project: 'full-suite' }))];
}

function closedEndpoint(status) {
  return status === 403 || status === 404;
}

function closedWebEndpoint(status, routePermissionDenied) {
  return closedEndpoint(status) || (status === 307 && routePermissionDenied === true);
}

export async function verifyExcludedMail({ apiUrl, webUrl, administratorToken, verifyOwner, request = fetch }) {
  assertLoopbackUrl(apiUrl, '/api/v1');
  assertLoopbackUrl(webUrl, '/');
  if (typeof administratorToken !== 'string' || !administratorToken) throw new Error('generated runtime administrator session is missing');
  const read = async (url, headers) => {
    verifyOwner();
    const response = await request(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(30000) });
    await response.body?.cancel();
    return response;
  };
  const apiAuthentication = { Authorization: `Bearer ${administratorToken}` };
  const webAuthentication = { Cookie: `accessToken=${administratorToken}` };
  const { status: apiControl } = await read(`${apiUrl}/auth/me`, apiAuthentication);
  const { status: webControl } = await read(`${webUrl}/admin/system/common-code`, webAuthentication);
  if (apiControl !== 200 || webControl !== 200) {
    throw new Error(`Isolated E2E: generated runtime administrator identity did not authenticate (API ${apiControl}, web ${webControl}).`);
  }
  const { status: api } = await read(`${apiUrl}/mails`, apiAuthentication);
  const response = await read(`${webUrl}/admin/collaboration/mail-history`, webAuthentication);
  const route = response.status;
  const permissionPath = '/?auth_error=unauthorized';
  const location = response.headers.get('location');
  const routePermissionDenied = route === 307 && response.headers.get('x-mw-auth') === 'cookie=1;v=ok;deny=permission'
    && (location === permissionPath || location === new URL(permissionPath, webUrl).href);
  if (!closedEndpoint(api) || !closedWebEndpoint(route, routePermissionDenied)) {
    throw new Error(`Isolated E2E: excluded mail API and screen must both be denied or absent (API ${api}, web ${route}).`);
  }
  return { apiControl, webControl, api, route, routePermissionDenied };
}

export function verifyRuntimeTestOutcomes(mode, report) {
  const expected = new Map(runtimeTestCases(mode).map(({ file, title, project }) => [`${file}\n${title}`, project]));
  const visit = (suites) => {
    for (const suite of suites ?? []) {
      for (const spec of suite.specs ?? []) {
        const key = `${spec.file.replaceAll('\\', '/')}\n${spec.title}`;
        const [result] = spec.tests ?? [];
        if (!expected.has(key) || spec.tests?.length !== 1 || result?.projectName !== expected.get(key)
            || result.status !== 'expected' || result.expectedStatus !== 'passed'
            || result.results?.length !== 1 || result.results[0]?.status !== 'passed') {
          throw new Error(`runtime ${mode} has an unexpected or failed test outcome`);
        }
        expected.delete(key);
      }
      visit(suite.suites);
    }
  };
  visit(report.suites);
  if (expected.size) throw new Error(`runtime ${mode} is missing ${expected.size} required test result(s)`);
}

export function verifyReusableRuntime({ artifact, mode, run }) {
  const project = reusableRuntimeProject(artifact, mode);
  const output = runtimeReceiptPath(artifact);
  if (existsSync(output)) throw new Error('runtime verification requires a fresh artifact without a prior receipt');
  run('node', ['scripts/run-isolated-e2e.mjs', `--reusable-runtime=${mode}`], { root: artifact });
  if (!existsSync(output)) throw new Error('runtime verification did not produce its receipt');
  const report = JSON.parse(readFileSync(output, 'utf8'));
  const tests = runtimeTestCases(mode);
  if (report.schemaVersion !== 1 || report.result !== 'passed' || report.scenario !== mode
      || report.runtime !== 'owned-disposable-postgresql-17' || !/^[a-f0-9]{24}$/.test(report.runId ?? '')
      || JSON.stringify(report.project) !== JSON.stringify(project)
      || report.testsPassed !== tests.length || JSON.stringify(report.tests) !== JSON.stringify(tests)
      || report.excludedMail?.apiControl !== 200 || report.excludedMail?.webControl !== 200
      || !closedEndpoint(report.excludedMail?.api)
      || !closedWebEndpoint(report.excludedMail?.route, report.excludedMail?.routePermissionDenied)) {
    throw new Error('runtime verification receipt does not prove the requested generated project and scenario');
  }
  return report;
}
