// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inProjection, keepInProjection } from '@/test-utils/projection';
import { codeWithoutComments } from '../../../scripts/code-without-comments.mjs';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

function source(relativePath: string): string {
  return readFileSync(join(SRC, relativePath), 'utf8');
}

describe('r6 accessibility regressions', () => {
  it('makes the bounded scrollers of the user/org hub keyboard reachable and named', () => {
    // [2026-10-18 허브 분해] 부서 조직도(이 화면이 직접 만드는 유계 스크롤러)는 UserOrgDeptMaster.tsx 로 옮겼다 — 허브와 함께 읽는다.
    const userHub = [
      source('app/admin/user/UserOrgHubClient.tsx'),
      source('app/admin/user/UserOrgDeptMaster.tsx'),
    ].join('\n');
    const dataTable = source('app/components/ui/standard-data-table.tsx');

    /*
      [2026-09-20 업무형 이행] 종전 anchor 는 이 화면이 **직접** 만든 스크롤 영역의 탭 분기
      aria-label 이었다(`activeTab === 'DEPTS' ? '부서 조직 구조' : '조직·사용자 결과 스크롤 영역'`).
      사용자 결과가 StandardDataTable 로 넘어가면서 그 else 가지는 도달할 수 없는 코드가 됐고,
      표의 유계 스크롤은 셸이 `useOverflowRegion` 으로 소유한다 — 그쪽은 **실제로 넘칠 때만**
      role=region·tabIndex=0·이름을 붙이므로 손으로 만든 상시 tab stop 보다 정확하다.

      불변식은 그대로다: 이 화면의 유계 스크롤 영역은 키보드로 도달 가능하고 이름이 있다.
      anchor 만 (a) 화면에 남은 손수 스크롤 영역(부서 조직도)과 (b) 표에 대한 위임 사실로 옮긴다.
    */
    // (a) 부서 조직도 — 이 화면이 직접 만드는 유계 스크롤러.
    expect(userHub).toContain('aria-label="부서 조직 구조"');
    expect(userHub).toMatch(/role="region"[\s\S]*tabIndex=\{0\}[\s\S]*overflow-y-auto[^\"]*focus-visible:ring-2/);

    /*
      (b) 상세 본문 — 부서 탭에서는 포커스 가능한 자손이 하나도 없다(액션은 헤더가 갖고,
      권한 안내는 사용자 탭 전용이다). 부서 설명은 4,000자까지 들어가고 정의 목록은 의도적으로
      truncate 하지 않으므로 고정 높이 안에서 실제로 넘친다 → 키보드만 쓰는 사용자가 볼 방법이
      없어진다. 표와 같은 훅으로 **넘칠 때만** role·tabIndex·이름을 붙인다.
    */
    //     ⚠ 훅은 스크롤 노드와 같은 컴포넌트에서 불러야 한다 — 허브에서 부르고 props 만 내려보내면
    //       상세 패널이 선택 뒤에 마운트되므로 effect 가 다시 돌지 않아 **한 번도 붙지 않는다**.
    //       그래서 소스 문자열이 아니라 렌더 결과를 고정하는 계약이 따로 있다
    //       (app/admin/user/__tests__/detail-scroll-area.test.tsx). 여기서는 배선 형태만 본다.
    const parts = source('app/admin/user/UserOrgHubParts.tsx');
    expect(userHub).toContain('<UserOrgDetailPanel');
    expect(parts).toContain('<DetailScrollArea>');
    expect(parts).toContain("useOverflowRegion<HTMLDivElement>('상세 정보 스크롤 영역')");

    /*
      (c) 사용자·부재 결과 — 유계 스크롤은 StandardDataTable 이 소유한다.

      ⚠ 이 축을 `not.toContain('stickyHeader={false}')` 같은 **부재 검사**로만 두면 안 된다.
        표가 통째로 사라지고 수제 `<div className="max-h-[600px] overflow-y-auto">` 로 되돌아가는
        회귀에서 그 단언은 공허하게 참이 되고(검사 대상이 없으니 금지 문자열도 없다), 속성 사이
        공백(`stickyHeader={ false }`)으로도 우회된다. 표의 존재를 **긍정으로** 고정한 뒤 그
        블록 안에서만 금지한다.
    */
    const tableBlock = userHub.match(/<StandardDataTable<UserManage>[\s\S]*?\/>/);
    expect(tableBlock, '사용자 목록은 StandardDataTable 을 경유해야 한다').not.toBeNull();
    expect(tableBlock?.[0]).not.toMatch(/stickyHeader\s*=\s*\{\s*false\s*\}/);
    expect(dataTable).toContain('useOverflowRegion<HTMLDivElement>');
    expect(dataTable).toContain('스크롤 영역');
  });

  it('does not dim repeated user identifiers or the empty-selection notice below the muted token', () => {
    // [2026-10-18 허브 분해] 허브에서 옮긴 화면 조각(부서 마스터·상세 동작·일괄 대화상자·툴바)도 같은 금지를 받는다.
    const userHub = [
      source('app/admin/user/UserOrgHubClient.tsx'),
      source('app/admin/user/UserOrgHubParts.tsx'),
      source('app/admin/user/UserOrgDeptMaster.tsx'),
      source('app/admin/user/UserOrgDetailActions.tsx'),
      source('app/admin/user/UserOrgBulkDialogs.tsx'),
      source('app/admin/user/UserOrgToolbarActions.tsx'),
    ].join('\n');

    expect(userHub).not.toContain('text-[10px] font-bold tracking-tight opacity-60');

    /*
      종전 anchor 였던 `text-3xl font-black text-muted-foreground tracking-tighter` 는 '선택 대기 중'
      히어로 heading 의 클래스였고, 업무형 이행에서 그 heading 자체가 한 줄 안내로 대체됐다.
      장식 클래스 문자열 대신 **성질**을 직접 검사한다 — 미선택 안내와 반복 식별자를 muted
      토큰보다 더 흐리게 만들지 않는다(투명도를 깎은 전경색은 대비를 조용히 떨어뜨린다).
    */
    expect(userHub).not.toMatch(/text-muted-foreground\/[0-9]/);
    expect(userHub).not.toMatch(/text-foreground\/[0-9]/);
    // 미선택 안내 자체에 고정한다 — 합친 소스에는 정책 링크의 다른 role="status"(UserOrgHubParts)가 먼저 있어,
    // 앞의 느슨한 정규식은 안내가 사라지거나 흐려져도 green 이었다.
    expect(userHub).toMatch(
      /<p\s+role="status"\s+className="(?:[^"]*\s)?text-muted-foreground(?=[\s"])[^"]*"\s*>\s*조직 구조에서 확인하거나 편집할 부서를 선택하세요\./,
    );
  });

  // 선택하지 않은 기능의 파일은 생성물에서 투영으로 빠진다 — 원장에 있고 실제로 없는 파일만 뺀다(원본에서는 그대로다).
  if (inProjection(join(SRC, 'app/help/HelpClient.tsx'))) it('keeps FAQ labels on full-strength semantic foreground tokens', () => {
    const help = source('app/help/HelpClient.tsx');

    expect(help).toContain('text-primary text-3xl');
    expect(help).not.toContain('text-primary opacity-30 text-3xl');
    expect(help).not.toContain('text-muted-foreground/60 hover:text-foreground');
    // 탭 글자색은 분절형 공용 값에서 온다 — 화면은 그 값을 쓰고, 공용 값은 흐리게 하지 않은 토큰이다.
    expect(help).toContain('className={segmentItemClass(active)}');
    expect(source('app/components/ui/segment-styles.ts')).toContain('text-muted-foreground hover:bg-muted hover:text-foreground');
    expect(source('app/components/ui/standard-tabs.tsx')).toContain("export { SEGMENT_LIST_CLASS, segmentItemClass } from './segment-styles';");
  });

  /**
   * [2026-08-29] 이 검사가 보던 라벨이 사라졌다.
   *
   * 종전에는 감사 타임라인 헤더의 '보안 거버넌스 엔진 활성' 배지가 theme-aware
   * success-emphasis 토큰을 쓰는지(라이트 테마 대비 미달 회귀 방지) 확인했다. r6 시점의
   * 그 수정은 옳았지만, **그 배지 자체가 사실이 아니었다** — '보안 거버넌스 엔진' 이라는
   * 구성요소도 '실시간 데이터 무결성 모니터링' 이라는 동작도 저장소에 없다. 이 컴포넌트가
   * 하는 일은 tb_sys_log 조회 결과를 시간순으로 그리는 것뿐인데, 방패 아이콘과 초록색까지
   * 붙어 보안 장치가 돌고 있다는 뜻으로 읽혔다. 대비만 완벽한 거짓 상태였다.
   *
   * 검사를 지우면 emerald 리터럴이 다시 들어와도 아무도 모른다. 그래서 **하드코딩 금지**
   * 쪽으로 뒤집는다 — 배지가 되살아나더라도 토큰을 쓰게 강제된다.
   */
  it('감사 타임라인 상태 라벨에 emerald 리터럴이 되살아나지 않는다', () => {
    const timeline = source('app/components/ui/visual-audit-timeline.tsx');

    // 배지 자체의 부재(정직성 축)는 honest-affordance-contract 가 소유한다 — 그쪽은 주석을
    // 지우고 보므로 사유를 코드 옆에 적을 수 있다. 이 파일의 source() 는 원문을 그대로 읽어
    // 설명 주석까지 위반으로 신고하므로, 여기서는 r6 의 본래 축(하드코딩 대비 회귀)만 남긴다.
    expect(timeline).not.toContain('text-emerald-700 tracking-tight');
  });

  /**
   * [2026-10-18] 초점 표시. 아래 단추들은 `outline-none`(또는 `focus:outline-none`)으로 브라우저 기본 윤곽선을 지우고 대신할
   * 표시를 두지 않아 키보드 초점이 보이지 않았다(WCAG 2.4.7). 단추마다 초점 윤곽선을 둔다. 전역 기본값(globals.css)은
   * utilities 층에 지므로 이런 단추를 대신 고치지 못한다 — 그래서 단추 자신을 본다.
   */
  it('초점을 지웠던 단추들이 focus-visible 윤곽선을 보인다', () => {
    // [파일, 그 단추 class 만 갖는 토큰들] — 토큰이 모두 든 class 문자열은 파일마다 정확히 하나다.
    const buttons: Array<[file: string, marker: string[]]> = [
      ['app/note/NoteComposeModal.tsx', ['ml-1', 'hover:text-destructive-emphasis']],
      ['components/admin/user/UserManageForm.tsx', ['flex-1', 'hover:bg-muted', 'cursor-pointer']],
      ['components/admin/user/DepartmentForm.tsx', ['flex-1', 'hover:bg-muted', 'cursor-pointer']],
      ['app/admin/security/group/SecurityGroupClient.tsx', ['flex-1', 'hover:bg-muted', 'cursor-pointer']],
    ];
    // 노트 화면은 생성물의 기능 선택에 따라 빠질 수 있다.
    // core 소유 3행(사용자·부서·보안 그룹 폼)은 늘 남아 이 단언이 공허해지지 않는다.
    for (const [file, marker] of keepInProjection(buttons, ([file]) => join(SRC, file))) {
      const classes = source(file).split(/["'`]/)
        .map((segment) => segment.split(/\s+/))
        .filter((tokens) => marker.every((token) => tokens.includes(token)));
      expect(classes, `${file}: '${marker.join(' ')}' 단추의 class 가 하나가 아니다 — 시험이 공허하거나 모호하다`).toHaveLength(1);
      const [tokens] = classes;
      expect(tokens, `${file}: 초점을 지우는 outline-none 이 되살아났다`).not.toContain('outline-none');
      expect(tokens, `${file}: 초점을 지우는 focus:outline-none 이 되살아났다`).not.toContain('focus:outline-none');
      expect(tokens, `${file}: '${marker.join(' ')}' 단추에 focus-visible 윤곽선이 없다`).toContain('focus-visible:outline-ring');
    }
  });

  it('기본 입력 컴포넌트는 강제 색상 모드에서 초점일 때만 윤곽선을 남긴다(focus-visible:outline-hidden)', () => {
    // [2026-11-26] 이 부품들은 초점을 고리(box-shadow)로 보이는데, Windows 고대비 같은 강제 색상 모드에서는 box-shadow 가 사라진다.
    //   outline-none 은 그때도 윤곽선을 지워 초점이 보이지 않고(WCAG 2.4.7), 접두 없는 outline-hidden 은 초점이 없는 칸에도 같은
    //   윤곽선을 그려 현재 위치를 가리지 못한다(Codex 검토 2회차). focus-visible:outline-hidden 이 초점일 때만 시스템 색으로 남긴다.
    // 파일마다 초점을 받는 부품 수만큼 있어야 한다 — select.tsx 는 트리거와 항목 둘이라, 한쪽이 빠져도 다른 쪽이 가리지 않게 센다.
    const expected: Record<string, number> = { input: 1, textarea: 1, select: 2, 'native-select': 1, checkbox: 1, switch: 1 };
    for (const [name, count] of Object.entries(expected)) {
      // 주석은 뺀다 — native-select.tsx 의 설명 주석이 이 낱말들을 말한다.
      const code = codeWithoutComments(source(`components/ui/${name}.tsx`), `components/ui/${name}.tsx`);
      // 중요 표기(!)는 떼고 본다 — focus-visible:outline-none! 도 같은 outline-none 이다.
      const tokens = code.split(/[\s"'`]+/).map((token) => token.replace(/^!|!$/g, ''));
      expect(tokens.filter((token) => token.split(':').pop() === 'outline-none'), `${name}: 초점을 지우는 outline-none`).toEqual([]);
      expect(tokens, `${name}: 초점이 없어도 윤곽선을 그리는 접두 없는 outline-hidden`).not.toContain('outline-hidden');
      expect(tokens.filter((token) => token === 'focus-visible:outline-hidden'), `${name}: focus-visible:outline-hidden 수`).toHaveLength(count);
    }
  });

  it('globals.css 의 초점 기본값은 특이성 0 의 base 층 규칙이라 컴포넌트의 초점 모양과 다투지 않는다', () => {
    const globals = source('app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const base = globals.match(/@layer base \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(base, 'globals.css 의 @layer base 블록을 찾지 못했다').not.toBe('');
    expect(base).toMatch(/:where\(:focus-visible\)\s*\{[^}]*outline:\s*2px solid hsl\(var\(--ring\)\)/);
    // 층 밖(무레이어)에 두면 utilities 의 outline-none·focus-visible:* 를 이겨 컴포넌트가 정한 초점 모양을 덮는다.
    const outsideBase = globals.replace(/@layer base \{[\s\S]*?\n\}/, '');
    expect(outsideBase).not.toMatch(/:focus-visible/);
  });

  it('keeps A2 aria-current selection visible in Windows forced-colors mode', () => {
    const globals = source('app/globals.css');
    const forcedColors = globals.match(/@media \(forced-colors: active\) \{[\s\S]*?\n  \}/)?.[0] ?? '';

    expect(forcedColors).toContain('[aria-current="true"]');
    expect(forcedColors).toMatch(/\[aria-current="true"\][\s\S]*outline:\s*2px solid Highlight/);
    // 포인터로 가리킨 목록 항목(data-highlighted)도 강제 색상에서 표시가 남는다(Codex 검토 3회차).
    expect(forcedColors).toMatch(/\[role="option"\]\[data-highlighted\]\s*\{[^}]*outline:\s*2px dashed Highlight/);
  });
});
