import { expect } from '../fixtures/browser-test';
import type { Page } from '@playwright/test';
export async function downloaded(page: Page, action: () => Promise<unknown>) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()]);
  try {
    expect(await file.failure()).toBeNull();
    const stream = await file.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    expect(bytes.length).toBeGreaterThan(150);
    if (file.suggestedFilename().endsWith('.xlsx')) expect(bytes.readUInt16LE(0)).toBe(0x4b50);
  } finally {
    await file.delete();
  }
}
