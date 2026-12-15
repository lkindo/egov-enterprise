import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from '@playwright/test';
import { authenticate } from '../e2e/fixtures/auth-state.mjs';
import { TEST_CREDENTIALS } from '../e2e/synthetic-test-credentials.mjs';
import { verifyBaselineAuthenticationTarget } from '../../scripts/ui-quality-baseline-launch.mjs';
import { provisionRepresentativeAccounts, rehearsesAuthorizationContract } from '../../scripts/run-isolated-e2e.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** API-only authentication: no Playwright project discovery or general E2E teardown. */
export async function authenticateBaseline({
  environment = process.env,
  root = repositoryRoot,
} = {}, {
  executeCommand,
  createRequestContext = () => request.newContext({ storageState: { cookies: [], origins: [] }, maxRedirects: 0 }),
  provisionContentEditors = provisionRepresentativeAccounts,
} = {}) {
  const verifyTarget = () => verifyBaselineAuthenticationTarget(environment, {
    repositoryRoot: root, executeCommand,
  });
  // Verify before creating a request client, and again before each account authentication.
  const { apiUrl } = verifyTarget();
  const id = environment.UI_BASELINE_ADMIN_ID;
  const secret = environment.UI_BASELINE_ADMIN_SECRET;
  if (typeof id !== 'string' || !id || typeof secret !== 'string' || !secret) {
    throw new Error('baseline authentication credentials are missing');
  }
  // 원본은 권한 전환 리허설이 관리자에게 공지·FAQ 편집 권한을 준다. 그 리허설이 없는 V1_0 생성물에서는 합성 FAQ 를 쓸 수 있게
  // 격리 E2E 실행기와 같은 판정·같은 길로 이 구성의 카탈로그에 있는 그 권한만 준다. 단일 세션이라 계정 로그인보다 먼저 한다.
  if (!rehearsesAuthorizationContract(root)) {
    await provisionContentEditors({ apiUrl, admin: { id, password: secret }, verifyOwner: verifyTarget });
  }
  const authDirectory = path.join(root, 'frontend', 'playwright', '.auth');
  // 계정마다 새 요청 문맥을 쓴다. 한 문맥을 이어 쓰면 앞 로그인 응답의 refreshToken 쿠키가 다음 로그인에 실리고,
  // API 는 쿠키 자격을 실은 쓰기를 CSRF 토큰 없이 거부한다(CredentialCookieCsrfPolicy).
  for (const [accountId, accountSecret, fileName] of [
    [id, secret, 'admin.json'],
    [TEST_CREDENTIALS.user.id, TEST_CREDENTIALS.user.password, 'user.json'],
  ]) {
    const context = await createRequestContext();
    try {
      await authenticate(context, accountId, accountSecret, path.join(authDirectory, fileName), verifyTarget);
    } finally {
      await context.dispose();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  authenticateBaseline().catch(() => {
    console.error('Baseline authentication failed; storage state was not authorized for baseline execution.');
    process.exitCode = 1;
  });
}
