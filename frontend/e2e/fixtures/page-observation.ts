import type { Page, TestInfo } from '@playwright/test';
import { buildSpecScope, ConsoleErrorGuard } from './error-detector';

export async function observePage(page: Page, testInfo: Pick<TestInfo, 'file' | 'title'>) {
  const guard = new ConsoleErrorGuard(page, buildSpecScope(testInfo.file, testInfo.title));
  await guard.install();
  return { guard, async finish() { await guard.verify(); } };
}
