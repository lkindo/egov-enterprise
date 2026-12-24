import { expect } from '../fixtures/browser-test';
import type { Page } from '@playwright/test';
/** @param expectedText 글 파일(CSV)에 있어야 하는 값. 주면 크기 대신 이 값으로 본다 — 자료가 한 줄뿐이면 정상 파일도 작다. */
export async function downloaded(page: Page, action: () => Promise<unknown>, expectedText?: string) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()]);
  try {
    expect(await file.failure()).toBeNull();
    const stream = await file.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    if (expectedText === undefined) expect(bytes.length).toBeGreaterThan(150);
    else expect(bytes.toString('utf8')).toContain(expectedText);
    if (file.suggestedFilename().endsWith('.xlsx')) expect(bytes.readUInt16LE(0)).toBe(0x4b50);
  } finally {
    await file.delete();
  }
}
