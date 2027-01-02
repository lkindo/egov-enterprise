import { randomInt } from 'node:crypto';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
import { auth, readData, writeData } from './list-journey';
import { expect } from '../fixtures/browser-test';
import type { APIRequestContext } from '@playwright/test';

const access = {
  '/admin/system/codes/institution': ['INST_CODE_READ', 'INST_CODE_IMPORT'],
  '/admin/system/common-code': ['CODE_READ', 'INST_CODE_READ', 'INST_CODE_IMPORT'],
  '/admin/community/boards/master': [
    'BBS_MST_READ',
    'BBS_MST_READ_ALL',
    'BOARD_READ',
    'BOARD_READ_ALL',
    'BOARD_PIN',
    'BOARD_UPDATE_ALL',
  ],
  '/admin/system/durable-jobs': ['DWORK_READ', 'DWORK_RETRY'],
  '/admin/security/reviews': ['ACS_CHCK_READ', 'ACS_CHCK_UPDATE', 'AUTHRT_READ', 'AUTHRT_ASSIGN'],
  '/reservations': ['RSVT_READ', 'RSVT_UPDATE', 'RSVT_READ_ALL', 'RSVT_UPDATE_ALL'],
} as const;

export async function createOperator(api: APIRequestContext, baseURL: string, route: keyof typeof access) {
  await assertIsolatedTarget();
  const code = ('ROLE_E2E_RV_' + randomInt(10_000_000, 100_000_000)) as `ROLE_E2E_RV_${number}`;
  await writeData(api, auth + '/groups', { code, name: '격리' + code, description: '일회용 점검' });
  const group = auth + '/groups/' + code;
  const removeGroup = async () => {
    const removed = await api.delete(group, { params: { version: (await readData(api, group)).version } });
    expect(removed.ok()).toBeTruthy();
  };
  try {
    const catalog = await readData(api, auth + '/catalog');
    type Nav = { code: string; parentCode?: string; route: string; useYn: string };
    const navigation: Nav[] = catalog.navigation;
    let menu = navigation.find((entry) => entry.route === route && entry.useYn !== 'N');
    const grants: { code: string; type: string }[] = access[route].map((code) => ({ code, type: 'OPERATION' }));
    const seen = new Set<string>();
    while (menu) {
      if (seen.has(menu.code)) throw new Error('상위 메뉴가 순환합니다.');
      seen.add(menu.code);
      grants.push({ code: menu.code, type: 'NAVIGATION' });
      const parent = menu.parentCode;
      if (!parent) break;
      menu = navigation.find((entry) => entry.code === parent);
    }
    await writeData(api, group + '/grants', { grants, reason: 'E2E 권한 준비', complete: true, version: (await readData(api, group)).version }, 'PUT');
    const actor = await createVisualAdmin(api, baseURL, { group: code });
    return {
      storageState: actor.storageState,
      dispose: async () => {
        try {
          await actor.dispose();
        } finally {
          await removeGroup();
        }
      },
    };
  } catch (error) {
    await removeGroup();
    throw error;
  }
}
