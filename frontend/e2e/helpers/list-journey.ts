import { expect } from '../fixtures/browser-test';
import type { Page, Locator, Response, APIRequestContext } from '@playwright/test';
import { randomBytes } from 'node:crypto';

const endpoint = (r: Response) => new URL(r.url()).pathname;
const button = (target: Page | Locator, s: string | RegExp) =>
  target.getByRole('button', { name: s, exact: typeof s === 'string' });
const visibleText = (target: Page | Locator, s: string | RegExp) => target.getByText(s, { exact: typeof s === 'string' });
const labelled = (target: Page | Locator, s: string | RegExp) => target.getByLabel(s, { exact: typeof s === 'string' });
const dialog = (target: Page) => target.getByRole('dialog').last();
async function ready(target: Page) {
  await target.waitForLoadState('domcontentloaded');
  await expect(target.locator('main').last()).toBeVisible();
}
async function openScreen(target: Page, location: string) {
  const response = await target.goto(location);
  expect(response?.status()).toBe(200);
  await ready(target);
  expect(new URL(target.url()).pathname).toBe(location.split('?')[0]);
}
const prefix = '/api/v1',
  sys = prefix + '/admin/system',
  auth = prefix + '/admin/authorization',
  users = sys + '/users',
  groups = sys + '/groups';
const uniqueSuffix = () => randomBytes(3).toString('hex');
const tab = (target: Page | Locator, s: string | RegExp) =>
  target.getByRole('tab', { name: s, exact: typeof s === 'string' }).click();
const click = (target: Page | Locator, s: string | RegExp) => button(target, s).click();
const textbox = (target: Page | Locator, s: string | RegExp) => target.getByRole('textbox', { name: s });
const row = (target: Page | Locator, s: string | RegExp) => target.getByRole('row').filter({ hasText: s });
const nextPage = (target: Page | Locator) =>
  button(target, /다음 페이지|다음 쪽/)
    .last()
    .click();
async function readData(adminApi: APIRequestContext, url: string, params: Record<string, string | number> = {}) {
  const r = await adminApi.get(url, { params });
  expect(r.status(), 'GET ' + url.split('?')[0]).toBe(200);
  return (await r.json()).data;
}
async function writeData(adminApi: APIRequestContext, url: string, body: unknown, method = 'POST') {
  const r = await adminApi.fetch(url, { data: body, method });
  expect(r.ok(), method + ' ' + url.split('?')[0] + ' ' + r.status()).toBeTruthy();
  return r.status() === 204 ? null : (await r.json())?.data;
}
async function waitForAction(target: Page, pattern: RegExp | string, act: () => Promise<unknown>, method = 'GET') {
  const [r] = await Promise.all([
    target.waitForResponse(
      (r) => r.request().method() === method && (typeof pattern === 'string' ? endpoint(r) === pattern : pattern.test(endpoint(r))),
      { timeout: 8000 },
    ),
    act(),
  ]);
  expect(r.ok(), method + ' ' + pattern + ' ' + r.status()).toBeTruthy();
  return r;
}
async function readAction(target: Page, pattern: RegExp | string, act: () => Promise<unknown>, method = 'GET') {
  const r = await waitForAction(target, pattern, act, method);
  return r.status() === 204 ? null : (await r.json())?.data;
}
async function search(l: Locator, s: string) {
  await l.fill(s);
  await l.press('Enter');
}
/**
 * 서버의 추측 방지 규칙(PasswordPolicy)은 비밀번호의 글자만 이어 흔한 낱말과 대조한다. 16진수의 글자(a~f)만으로는 우연히
 * abcde 가 되어 거부되므로, 낱말 앞뒤 허용 글자 수를 넘기는 고정 글자를 뒤에 붙인다.
 */
const randomPassword = () => 'T9!a' + randomBytes(7).toString('hex') + 'Zk#m';
async function createUser(adminApi: APIRequestContext, t: string, idPrefix: 'rv' | 'a0' = 'rv') {
  const id = idPrefix + t;
  await writeData(adminApi, users, {
    userId: id,
    userNm: '실측' + t.slice(-6),
    pswd: randomPassword(),
    role: 'USER',
  });
  const user = await readData(adminApi, users + '/' + id);
  expect(user.userId).toBe(id);
  return user;
}
async function readPage(target: Page, pattern: RegExp | string, act: () => Promise<unknown>, page = 2, filter?: string) {
  const [r] = await Promise.all([
    target.waitForResponse(
      (r) => {
        const u = new URL(r.url());
        return (
          r.request().method() === 'GET' &&
          (typeof pattern === 'string' ? endpoint(r) === pattern : pattern.test(endpoint(r))) &&
          u.searchParams.get('page') === String(page) &&
          (!filter || [...u.searchParams.values()].includes(filter))
        );
      },
      { timeout: 9000 },
    ),
    act(),
  ]);
  expect(r.ok()).toBe(true);
  return (await r.json()).data;
}

export {
  button,
  visibleText,
  labelled,
  dialog,
  textbox,
  tab,
  click,
  row,
  search,
  nextPage,
  ready,
  readData,
  writeData,
  waitForAction,
  readAction,
  createUser,
  randomPassword,
  openScreen,
  uniqueSuffix,
  readPage,
  prefix,
  sys,
  auth,
  users,
  groups,
  endpoint,
};
