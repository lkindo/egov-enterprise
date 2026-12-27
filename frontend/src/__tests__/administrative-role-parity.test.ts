// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canPermission } from '@/lib/auth/permissions';
import { inProjection } from '@/test-utils/projection';
import { codeWithoutComments } from '../../../scripts/code-without-comments.mjs';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 화면의 관리자 표시 판정과 라우트 게이트의 판정이 **같은 값 집합**인지 고정한다.
 *
 * 두 축이 어긋나면 조용히 죽는 결함이 된다 — proxy 는 /admin 을 열어주는데 화면은 액션을
 * 숨겨서, 권한 있는 사용자에게 기능이 "없는 것"이 된다. 2026-08-25 실측으로 게시판 마스터의
 * 생성 마법사가 정확히 이 방식으로 사라졌고(role 은 authority id 라 `ROLE_ADMIN`),
 * 하단 마케팅 배너가 같은 동작을 중복 제공하던 동안 가려져 있었다.
 */
function proxyUsesCurrentPermissions(): boolean {
  const proxy = readFileSync(join(SRC_DIR, 'proxy.ts'), 'utf8');
  return proxy.includes('await loadPageAuthorization(accessToken, userSubject, request.headers)') &&
    proxy.includes('canEnterRegisteredPage(pathname, authorization)') &&
    !proxy.includes('normalizedRole');
}

/**
 * 한 소스가 **자기만의 관리자 역할 집합**을 정의하는가.
 *
 * 판정 기준은 "관리자 역할 리터럴이 하나의 배열/Set 리터럴 안에 둘 이상" 이다. 값 하나짜리
 * fixture 는 판정이 아니라 데이터이므로 걸리지 않는다.
 */
export function definesOwnAdministrativeRoleSet(source: string): boolean {
  /*
    수집한 리터럴이 **판정에 쓰이는가**를 함께 본다. msw 목 응답처럼 역할 값을 데이터로
    나르기만 하는 파일까지 잡으면 경로 예외 목록을 만들게 되고, 그 목록이 곧 서랍이 된다.
    판정의 표식은 role 을 대상으로 한 멤버십 검사다.
  */
  const membershipTest = /\.(?:has|includes)\s*\(\s*[^)]*role/i;
  if (!membershipTest.test(source)) return false;

  const ROLE_TOKEN = /'(?:ROLE_)?(?:ADMIN|SYSTEM)'/g;
  for (const literal of source.matchAll(/\[[^\][]*\]/g)) {
    const found = literal[0].match(ROLE_TOKEN);
    if (found && found.length >= 2) return true;
  }
  return false;
}

/**
 * 한 소스가 관리자 판정을 **스스로** 하는가 — role 리터럴 `===` 비교이거나 자체 역할 집합이다.
 *
 * 주석 속 언급은 세지 않는다. 주석 제거는 공용 판정(scripts/code-without-comments.mjs)이 한다. 종전 정규식은 줄 주석을
 * 먼저 지우게 순서를 바꿨어도(2026-08-31) 문자열 속 주석 기호에서 블록 주석을 열어 그 뒤 코드를 통째로 지웠고, 그 구간의
 * 판정은 넣어도 녹색이었다(FE-CONTRACT-01).
 */
function judgesAdministrativeRole(source: string, fileName: string): boolean {
  const code = codeWithoutComments(source, fileName);
  if (/\brole\s*===\s*'[A-Za-z_]+'/.test(code)) return true;
  /*
    [2026-08-29] 리터럴 === 비교만 보면 **자체 집합을 만든 화면을 놓친다.**

    BoardDetailClient 가 정확히 그랬다 — 관리자 역할 4종을 담은 Set 을 따로 두고
    원문으로 비교했다. 값은 같았지만 SSOT·proxy 가 흡수하는 대소문자를 흡수하지
    않아, 서버 표기가 흔들리면 **라우트는 열어 주는데 화면에서만 기능이 사라진다**
    (파일 머리가 기록한 게시판 마스터 생성 마법사 결함과 같은 방향).

    그래서 "관리자 역할 리터럴을 둘 이상 모아 둔 컬렉션" 자체를 금지한다. 값 하나를
    가진 fixture(role: 'ROLE_ADMIN' 같은 목 응답)는 판정이 아니므로 대상이 아니다.
  */
  return definesOwnAdministrativeRoleSet(code);
}

describe('자체 역할 집합 탐지기', () => {
  it('멤버십 검사에 쓰이는 자체 집합을 잡는다', () => {
    expect(definesOwnAdministrativeRoleSet(
      "const OWN = new Set(['ADMIN', 'SYSTEM', 'ROLE_ADMIN', 'ROLE_SYSTEM']);"
      + " if (OWN.has(user.role)) return true;",
    )).toBe(true);
  });

  it('역할 값을 데이터로 나르기만 하는 목 응답은 잡지 않는다', () => {
    expect(definesOwnAdministrativeRoleSet(
      "const users = [{ id: 'a', role: 'ROLE_ADMIN' }, { id: 'b', role: 'ROLE_SYSTEM' }];",
    )).toBe(false);
  });

  it('값이 하나뿐인 집합은 판정 중복이 아니다', () => {
    expect(definesOwnAdministrativeRoleSet(
      "const ONLY = ['ADMIN']; if (ONLY.includes(user.role)) return true;",
    )).toBe(false);
  });
});

describe('관리자 판정 parity', () => {
  it('both client affordances and the route gate require current functional grants', () => {
    expect(proxyUsesCurrentPermissions()).toBe(true);
    const roleOnly = { role: 'ROLE_ADMIN', permissions: [], authorizationVersion: 'v1' };
    // 예시 권한은 core 코드다 — 생성물은 권한 목록을 구성 코드로 줄인다(Phase 2 10단계 10b). 게시판 관리 권한으로 시험하면
    // 게시판이 빠진 구성에서 이 판정이 늘 거짓이다.
    expect(canPermission(roleOnly, 'MENU_CREATE')).toBe(false);
    expect(canPermission({ permissions: ['MENU_CREATE'], authorizationVersion: 'v1' }, 'MENU_CREATE')).toBe(true);
  });

  // 선택하지 않은 기능의 파일은 생성물에서 투영으로 빠진다 — 원장에 있고 실제로 없는 파일만 뺀다(원본에서는 그대로다).
  //   게시판이 빠진 생성물에서는 아래 전역 금지가 남은 화면을 그대로 본다.
  const boardMasterClient = join(SRC_DIR, 'app/admin/community/boards/master/BoardMasterListClient.tsx');
  if (inProjection(boardMasterClient)) it('관리자 전용 화면 액션이 단일 리터럴 비교로 되돌아가지 않는다', () => {
    // 되돌아가면 e2e 가 잡기 전까지 "관리자에게 버튼이 없다"가 정상처럼 보인다.
    const client = readFileSync(boardMasterClient, 'utf8');
    expect(client).toContain("canPermission(user, 'BBS_MST_CREATE')");
    expect(client).not.toMatch(/user\?\.role === '[A-Z_]+'/);
  });

  /**
   * 한 파일만 지키면 다음 화면이 같은 실수를 반복한다.
   *
   * 실제로 그랬다 — 위 케이스가 BoardMasterListClient 만 보는 동안 KnowledgeHubClient·
   * BoardListClient·MemoReportManagementClient 세 곳이 리터럴 비교를 그대로 갖고 있었고,
   * 셋 다 SYSTEM 권한 관리자에게 기능이 사라지는 상태였다(2026-08-28 실측).
   *
   * 그래서 검사를 **전역 금지**로 넓힌다. 예외 목록은 두지 않는다 — 목록을 만들면 그 목록이
   * 곧 서랍이 되고, 다음 위반은 목록에 한 줄 더하는 것으로 통과한다(H2 와 같은 방향의 왜곡).
   */
  it('어느 화면도 role 을 리터럴로 비교하지 않는다 — 판정은 SSOT 한 곳뿐이다', () => {
    const violations: string[] = [];
    let scanned = 0;

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          walk(full);
          continue;
        }
        if (!/\.tsx?$/.test(entry.name)) continue;
        // 라우트 게이트는 별도 현재 권한 계약으로 검사한다.
        if (full.endsWith(join('src', 'proxy.ts'))) continue;

        scanned += 1;
        if (judgesAdministrativeRole(readFileSync(full, 'utf8'), full)) {
          violations.push(full.slice(SRC_DIR.length + 1).replace(/\\/g, '/'));
        }
      }
    };
    walk(SRC_DIR);

    // 스캔이 0건이면 게이트가 vacuous 하게 통과한다 — 그 자체를 실패로 본다.
    expect(scanned).toBeGreaterThan(100);
    expect(violations).toEqual([]);
  });

  it('문자열 속 주석 기호 뒤의 판정도 잡고 주석 속 언급은 세지 않는다', () => {
    // 실측 모양(FE-CONTRACT-01): 파일 업로더의 accept 값 '*/*'·'image/*' 뒤, JSX 블록 주석 앞의 코드를 종전 정규식 제거가
    //   통째로 지웠다. 그 구간의 리터럴 비교가 잡혀야 하고, 주석에만 있는 비교는 위반이 아니다.
    const hidden = [
      "const accept = '*/*';",
      "const images = ['image/*'];",
      "export const View = ({ user }) => (user.role === 'ROLE_ADMIN' ? <div>{/* Drop Zone */}</div> : null);",
    ].join('\n');
    expect(judgesAdministrativeRole(hidden, 'standard-file-uploader.tsx'), '문자열 속 주석 기호 뒤의 리터럴 비교를 놓쳤다').toBe(true);
    expect(judgesAdministrativeRole("// if (user.role === 'ROLE_ADMIN') 는 쓰지 않는다\nexport const x = 1;", 'x.ts')).toBe(false);
  });
});
