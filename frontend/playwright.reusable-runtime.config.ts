import { defineConfig, devices } from '@playwright/test';
import { reusableRuntimePlan } from '../scripts/reusable-runtime-scenarios.mjs';

const { tests } = reusableRuntimePlan(process.env.E2E_REUSABLE_RUNTIME);
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export default defineConfig({
    testDir: './e2e',
    globalSetup: './e2e/fixtures/global-setup.ts',
    timeout: 180000,
    expect: { timeout: 20000 },
    forbidOnly: true,
    workers: 1,
    use: { baseURL: process.env.NEXT_PUBLIC_WEB_URL },
    projects: [
        { name: 'setup', testMatch: '**/auth.setup.ts', grep: /authenticate-admin$/ },
        {
            name: 'full-suite',
            testMatch: tests.map(([file]: [string, string]) => `**/${file}`),
            grep: new RegExp(`(?:${tests.map(([, title]: [string, string]) => escapeRegExp(title)).join('|')})$`),
            dependencies: ['setup'],
            use: { ...devices['Desktop Chrome'], storageState: 'playwright/.auth/admin.json' },
        },
    ],
});
