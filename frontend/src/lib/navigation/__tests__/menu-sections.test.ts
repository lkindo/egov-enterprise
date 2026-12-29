import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MenuInfo } from '@/types/foundation/menu';
import vocabulary from '@/lib/navigation/menu-vocabulary.ko.json';
import { logSections, workSections } from '@/lib/navigation/menu-sections';

/**
 * 기본 메뉴는 하나도 빠짐없이 묶음 표에 있어야 한다. 표에 없는 메뉴가 하나라도 섞이면 목록 전체의 제목이 사라지므로, 메뉴를 더하면서 표를
 * 고치지 않으면 화면에서만 드러난다.
 */
interface MenuRow { menu_sn: number; up_menu_sn: number | null; menu_ordr: number; menu_nm: string; use_yn: string; del_yn: string }

const rows = (JSON.parse(readFileSync(join(resolve(process.cwd(), '..'), 'config', 'project-composer-menus.json'), 'utf8')) as { menus: MenuRow[] }).menus
  .filter((row) => row.use_yn === 'Y' && row.del_yn === 'N');

function defaultMenu(name: string): MenuInfo {
  const parent = rows.find((row) => row.menu_nm === name);
  if (!parent) throw new Error(`기본 메뉴에 없는 묶음: ${name}`);
  const children = rows.filter((row) => row.up_menu_sn === parent.menu_sn).sort((left, right) => left.menu_ordr - right.menu_ordr)
    .map((row) => ({ menuNo: row.menu_sn, menuNm: row.menu_nm, upperMenuId: parent.menu_sn, upMenuSn: parent.menu_sn, menuOrdr: row.menu_ordr }));
  return { menuNo: parent.menu_sn, menuNm: name, upperMenuId: 0, upMenuSn: 0, menuOrdr: parent.menu_ordr, children };
}

describe('메뉴 묶음', () => {
  it('기본 배치의 모든 메뉴가 묶음에 들고, 묶음은 이어져 있다', () => {
    const work = defaultMenu(vocabulary.work.parent);
    const logs = defaultMenu(vocabulary.logs.parent);
    for (const [children, keys] of [[work.children!, workSections(work, work.children!)], [logs.children!, logSections(logs)]] as const) {
      expect(children.length).toBeGreaterThan(1);
      expect(keys).toHaveLength(children.length);
      expect(keys.filter((key, index) => key !== keys[index - 1])).toHaveLength(new Set(keys).size);
    }
  });

  it('회의록과 문서함은 한 묶음이다', () => {
    const work = defaultMenu(vocabulary.work.parent);
    const items = work.children!.filter((menu) => vocabulary.work.meetingsDocuments.includes(menu.menuNm));
    expect(workSections(work, items)).toEqual(items.map(() => 'navMeetingsDocuments'));
  });

  it('표에 없는 메뉴가 섞이면 제목을 붙이지 않는다', () => {
    const work = defaultMenu(vocabulary.work.parent);
    const added = { ...work.children![0], menuNo: -1, menuNm: '기관이 더한 메뉴', menuOrdr: 99 };
    expect(workSections(work, [...work.children!, added])).toEqual([]);
  });
});
