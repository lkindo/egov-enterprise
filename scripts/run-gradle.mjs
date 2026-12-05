#!/usr/bin/env node
/**
 * Cross-platform Gradle Wrapper runner for root package.json scripts.
 *
 * Accepts an optional leading `--tz=<iana-zone>` flag before Gradle arguments
 * so `TZ=Asia/Seoul` works identically on Windows, macOS, and Linux without
 * OS-specific shell helpers or `.bat` hardcoding.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const rawArgs = process.argv.slice(2);
const env = { ...process.env };
const gradleArgs = [];

for (const arg of rawArgs) {
  if (gradleArgs.length === 0 && arg.startsWith('--tz=')) {
    const zone = arg.slice('--tz='.length);
    if (zone) env.TZ = zone;
    continue;
  }
  gradleArgs.push(arg);
}

const isWin = process.platform === 'win32';
const result = isWin
  ? spawnSync('cmd.exe', ['/d', '/c', join(repoRoot, 'gradlew.bat'), ...gradleArgs], {
      cwd: repoRoot,
      env,
      stdio: 'inherit',
    })
  : spawnSync(join(repoRoot, 'gradlew'), gradleArgs, {
      cwd: repoRoot,
      env,
      stdio: 'inherit',
    });

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
