// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeWithoutComments } from '../../../scripts/code-without-comments.mjs';

const FRONTEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const THEMES_DIR = join(FRONTEND_DIR, 'src', 'styles', 'themes');

/**
 * 상태색 WCAG 대비 계약.
 *
 * 배경: "다크 모드에서 상태색 6종이 위반"이라는 가설로 다크 전용 값 신설이 승인됐으나,
 * 2026-08-22 실측은 반대였다 — 배지 표면 축(bg-{status} + 그 위 -foreground)은 라이트·다크
 * **모두 통과**하고, 실제 위반은 배지 전경 토큰을 다크 서피스 위 단독 텍스트로 오용한
 * 이후 퇴역한 워크플로우 목업 한 곳뿐이었다. 사람 grep 은 -foreground 매칭에 속아 사용처를
 * 과대집계했다. 그래서 이 판정을 사람 판단이 아니라 **수학 계약**으로 고정한다.
 *
 * 이 계약이 red 가 되면: 상태 토큰 값이 대비를 깨는 방향으로 바뀐 것이다. 그때의 올바른
 * 대응은 이 임계값 완화가 아니라 값 재조정이다(H2). 4.5:1 하한은 WCAG AA 라 협상 대상이 아니다.
 */

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: string, b: string): number {
  // "222.2 47.4% 4.3%" — 단위(%·deg)가 붙으므로 Number 가 아니라 parseFloat 로 읽어야 한다.
  const parse = (v: string) => v.trim().split(/\s+/).map((n) => parseFloat(n)) as [number, number, number];
  const la = relativeLuminance(hslToRgb(...parse(a)));
  const lb = relativeLuminance(hslToRgb(...parse(b)));
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function parseHsl(value: string): [number, number, number] {
  const [h = Number.NaN, s = Number.NaN, l = Number.NaN] = value.trim().split(/\s+/).map((n) => parseFloat(n));
  return [h, s, l];
}

/** `bg-{top}/{alpha}` 가 `under` 면 위에 놓였을 때 보이는 색(sRGB 알파 합성). */
function tint(top: string, alpha: number, under: string): [number, number, number] {
  const [tr, tg, tb] = hslToRgb(...parseHsl(top));
  const [ur, ug, ub] = hslToRgb(...parseHsl(under));
  const mix = (t: number, u: number) => t * alpha + u * (1 - alpha);
  return [mix(tr, ur), mix(tg, ug), mix(tb, ub)];
}

function contrastRgb(a: [number, number, number], b: [number, number, number]): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** 프로필 CSS의 라이트/다크 블록에서 토큰 → 값 맵을 만든다. 다크는 라이트 위에 오버레이된다. */
function readTokens(file: string): { light: Map<string, string>; dark: Map<string, string>; darkOwn: Map<string, string> } {
  const css = readFileSync(join(THEMES_DIR, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = [...css.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
  expect(blocks.length, `${file} 에서 선언 블록을 찾지 못했습니다 — 계약이 vacuous 합니다`).toBeGreaterThanOrEqual(2);

  const toMap = (body: string) =>
    new Map([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)].map((m) => [m[1]!, m[2]!.trim()]));

  const light = toMap(blocks[0]!);
  const darkOwn = toMap(blocks[1]!);
  const dark = new Map(light);
  for (const [k, v] of darkOwn) dark.set(k, v);
  return { light, dark, darkOwn };
}

const PROFILE_FILES = readdirSync(THEMES_DIR).filter(
  (name) => name.endsWith('.css') && !name.startsWith('_'),
);

const AA_TEXT = 4.5;
/** WCAG 1.4.11 비텍스트 대비. 입력 컨트롤은 경계가 곧 식별이라 면제되지 않는다. */
const NON_TEXT = 3;

describe.each(PROFILE_FILES)('상태색 WCAG 대비 계약 — %s', (profileFile) => {
  const { light, dark, darkOwn } = readTokens(profileFile);
  const get = (map: Map<string, string>, key: string): string => {
    const value = map.get(key);
    expect(value, `${key} 가 ${profileFile} 에 정의돼 있지 않습니다`).toBeTruthy();
    return value as string;
  };

  it.each(['success', 'warning', 'info', 'destructive'] as const)(
    '배지 표면: %s 전경이 자기 배경 위에서 라이트·다크 모두 4.5:1 이상이다',
    (status) => {
      for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
        const surface = get(tokens, `--${status}`);
        const foreground = get(tokens, `--${status}-foreground`);
        const ratio = contrast(foreground, surface);
        expect(
          ratio,
          `[${mode}] --${status}-foreground(${foreground}) on --${status}(${surface}) = ${ratio.toFixed(2)}:1 — ` +
            '배지 위 텍스트가 AA(4.5:1)를 깨뜨립니다.',
        ).toBeGreaterThanOrEqual(AA_TEXT);
      }
    },
  );

  it.each(['primary', 'destructive'] as const)(
    '단추 호버 면: --%s-foreground 가 자기 호버 면 위에서 라이트·다크 모두 4.5:1 이상이고, 다크 블록이 호버 면을 따로 선언한다',
    (tone) => {
      // 다크 블록에서 빠지면 라이트 호버 면이 물려 내려온다 — 위험 단추는 그래도 대비를 넘겨 쌍 검사만으로는 잡히지 않는다.
      expect(darkOwn.has(`--${tone}-hover`), `${profileFile} 다크 블록에 --${tone}-hover 가 없습니다`).toBe(true);
      for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
        const hover = get(tokens, `--${tone}-hover`);
        // 불투명한 세 채널이어야 아래 계산이 실제 대비다 — 값 끝에 알파가 붙으면 아래 면과 섞인다.
        expect(hover, `[${mode}] --${tone}-hover(${hover}) 는 알파 없는 HSL 세 채널이어야 합니다`).toMatch(/^[\d.]+ [\d.]+% [\d.]+%$/);
        const ratio = contrast(get(tokens, `--${tone}-foreground`), hover);
        expect(ratio, `[${mode}] --${tone}-foreground on --${tone}-hover(${hover}) = ${ratio.toFixed(2)}:1 — 호버한 단추 글자가 AA 를 깨뜨립니다.`)
          .toBeGreaterThanOrEqual(AA_TEXT);
      }
    },
  );

  // ⚠ 의도적으로 검사하지 않는 축 — "배지 표면 vs 페이지 배경" 경계 대비.
  //   이 계약의 초안은 그 축에 3:1 을 요구했고 현행 값 3건이 걸렸다
  //   (light warning 2.14 · light info 2.85 · dark destructive 1.99, 2026-08-22 실측).
  //   그러나 WCAG 1.4.11 은 시각 경계가 컴포넌트 **식별에 필수**인 경우에만 적용되며,
  //   내부 텍스트가 4.5:1 로 읽히는 채움형 배지는 표면-배경 경계 대비를 요구하지 않는다
  //   (W3C Understanding 1.4.11). 명세를 넘는 하한을 계약에 넣으면 출하 중인
  //   bg-warning 10곳·bg-destructive 19곳의 값을 근거 없이 바꾸는 churn 이 된다.
  //   위 실측 3건은 위반이 아니라 기록이다 — 배지를 테두리 없는 아이콘 단독 표시 등
  //   "경계가 곧 식별"인 용법으로 바꾸는 날에는 이 축을 계약으로 승격해야 한다.

  it.each(['success-emphasis', 'destructive-emphasis'] as const)(
    '단독 텍스트: %s 가 페이지 배경·카드 위에서 라이트·다크 모두 4.5:1 이상이다',
    (token) => {
      for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
        const value = get(tokens, `--${token}`);
        for (const adjacent of ['--background', '--card'] as const) {
          const ratio = contrast(value, get(tokens, adjacent));
          expect(
            ratio,
            `[${mode}] --${token}(${value}) on ${adjacent} = ${ratio.toFixed(2)}:1 — ` +
              'emphasis 토큰은 단독 텍스트 전용이므로 페이지·카드 위에서 AA 를 만족해야 합니다.',
          ).toBeGreaterThanOrEqual(AA_TEXT);
        }
      }
    },
  );

  // [2026-11-26] emphasis 글자는 자기 색 연한 틴트(bg-success/15 등) 위에도 얹힌다 — 연한 배지(Badge success-soft·destructive-soft)와
  //   안내 줄 60여 곳. 위 축은 페이지·카드만 봐서, 기본 프로필(premium) 라이트의 success 가 틴트 위 3.27:1 인 것을 놓쳤다.
  //   Tailwind 4 의 `bg-x/15` 는 투명과의 색 혼합이라 결과는 아래 면 위 알파 합성과 같다.
  it.each(['success', 'destructive'] as const)(
    '연한 틴트 위 텍스트: --%s-emphasis 가 자기 색 5~20% 틴트(페이지·카드·muted 위) 위에서 라이트·다크 모두 4.5:1 이상이다',
    (status) => {
      for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
        const value = get(tokens, `--${status}-emphasis`);
        for (const under of ['--background', '--card', '--muted'] as const) {
          for (const alpha of [0.05, 0.1, 0.15, 0.2]) {
            const surface = tint(get(tokens, `--${status}`), alpha, get(tokens, under));
            const ratio = contrastRgb(hslToRgb(...parseHsl(value)), surface);
            expect(
              ratio,
              `[${mode}] --${status}-emphasis(${value}) on --${status} ${alpha * 100}% over ${under} = ${ratio.toFixed(2)}:1 — ` +
                '연한 배지·안내 줄의 글자가 AA 를 깨뜨립니다. 임계값이 아니라 emphasis 명도를 조정한다.',
            ).toBeGreaterThanOrEqual(AA_TEXT);
          }
        }
      }
    },
  );

  it('흐린 배지: --muted-foreground 가 --muted 위에서 라이트·다크 모두 4.5:1 이상이다(Badge muted)', () => {
    for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
      const ratio = contrast(get(tokens, '--muted-foreground'), get(tokens, '--muted'));
      expect(ratio, `[${mode}] --muted-foreground on --muted = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it.each(['success', 'warning', 'info', 'destructive', 'primary'] as const)(
    '연한 배지 글자: --foreground 가 %s 15% 틴트(페이지·카드·muted 위) 위에서 라이트·다크 모두 4.5:1 이상이다',
    (tone) => {
      // warning·info·primary 는 emphasis 토큰이 없어 연한 배지가 --foreground 글자를 쓴다(Badge *-soft).
      for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
        for (const under of ['--background', '--card', '--muted'] as const) {
          const surface = tint(get(tokens, `--${tone}`), 0.15, get(tokens, under));
          const ratio = contrastRgb(hslToRgb(...parseHsl(get(tokens, '--foreground'))), surface);
          expect(ratio, `[${mode}] --foreground on --${tone} 15% over ${under} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_TEXT);
        }
      }
    },
  );

  it('surface-inverse 위 상태 텍스트: --warning 이 고정 다크 서피스에서 4.5:1 이상이다', () => {
    // 이 조합을 쓰던 목업은 퇴역했지만 공용 토큰의 대비 하한은 유지한다. surface-inverse 는
    // 모드와 무관하게 어두운 고정 서피스이므로 라이트 값 기준 한 번만 검사한다.
    const ratio = contrast(get(light, '--warning'), get(light, '--surface-inverse'));
    expect(
      ratio,
      `--warning on --surface-inverse = ${ratio.toFixed(2)}:1 — 다크 서피스 위 상태 라벨이 깨집니다. ` +
        '(배지 전경 토큰 -foreground 를 이 자리에 쓰면 안 된다는 것이 2026-08-22 실결함이었다.)',
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it.each(['--background', '--card', '--popover', '--muted'] as const)(
    '입력 경계·스위치 OFF: --input 이 %s 위에서 라이트·다크 모두 3:1 이상이다',
    (adjacent) => {
      for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
        const value = get(tokens, '--input');
        const ratio = contrast(value, get(tokens, adjacent));
        expect(
          ratio,
          `[${mode}] --input(${value}) on ${adjacent} = ${ratio.toFixed(2)}:1 — 입력칸과 꺼진 스위치의 경계가 보이지 않습니다.`,
        ).toBeGreaterThanOrEqual(NON_TEXT);
      }
    },
  );

  it.each(['--ring', '--destructive-emphasis'] as const)(
    '입력 상태 경계: %s 가 입력이 놓이는 면 위에서 라이트·다크 모두 3:1 이상이다',
    (token) => {
      for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
        for (const adjacent of ['--background', '--card', '--popover', '--muted'] as const) {
          const value = get(tokens, token);
          const ratio = contrast(value, get(tokens, adjacent));
          expect(
            ratio,
            `[${mode}] ${token}(${value}) on ${adjacent} = ${ratio.toFixed(2)}:1 — 포커스·오류 경계가 평소 입력 경계보다 약해 보입니다.`,
          ).toBeGreaterThanOrEqual(NON_TEXT);
        }
      }
    },
  );

  it('입력 채움: --input-fill 은 경계와 나뉘어 프로필에 라이트·다크 모두 정의돼 있다', () => {
    for (const tokens of [light, dark]) {
      expect(get(tokens, '--input-fill')).not.toBe(get(tokens, '--input'));
    }
  });

  it.each(['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const)(
    '차트 다계열 마크: --%s 가 페이지 배경·카드 위에서 라이트·다크 모두 비텍스트 대비(3:1) 이상이다',
    (chartToken) => {
      for (const [mode, tokens] of [['light', light], ['dark', dark]] as const) {
        const value = get(tokens, `--${chartToken}`);
        for (const adjacent of ['--background', '--card'] as const) {
          const ratio = contrast(value, get(tokens, adjacent));
          expect(
            ratio,
            `[${mode}] --${chartToken}(${value}) on ${adjacent} = ${ratio.toFixed(2)}:1 — ` +
              '차트 데이터 마크는 WCAG 1.4.11 비텍스트 대비(3:1) 이상이어야 합니다.',
          ).toBeGreaterThanOrEqual(3.0);
        }
      }
    },
  );
});

describe('입력 경계 토큰의 소비', () => {
  // 주석은 뺀다 — native-select.tsx 의 설명 주석이 'border-input' 을 말해, 클래스에서 빼도 낱말이 남아 통과했다(2026-11-26 red 증명).
  const ui = (name: string) => codeWithoutComments(readFileSync(join(FRONTEND_DIR, 'src', 'components', 'ui', `${name}.tsx`), 'utf8'), `${name}.tsx`);
  /** 클래스 낱말. 부분 문자열로 보면 dark: 등 변형 접두사가 붙어도 통과한다. */
  const classes = (name: string) => new Set(ui(name).split(/[\s"'`]+/));

  it('입력 컨트롤과 스위치 OFF 가 3:1 을 보장한 --input 을 쓴다', () => {
    for (const name of ['input', 'textarea', 'select', 'native-select', 'checkbox']) {
      expect(classes(name).has('border-input'), `${name} 의 경계가 --input 이 아닙니다`).toBe(true);
    }
    expect(classes('switch').has('data-[state=unchecked]:bg-input'), '라이트·다크 모두 꺼진 스위치가 --input 이어야 합니다').toBe(true);
  });

  it('입력의 포커스·오류 경계가 3:1 을 보장한 토큰을 쓴다', () => {
    for (const name of ['input', 'select', 'native-select', 'checkbox', 'textarea']) {
      expect(classes(name).has('focus-visible:border-ring'), `${name} 포커스 경계`).toBe(true);
      expect(classes(name).has('aria-invalid:border-destructive-emphasis'), `${name} 오류 경계`).toBe(true);
      expect(classes(name).has('aria-invalid:border-destructive'), `${name} 오류 경계가 다크에서 약합니다`).toBe(false);
    }
  });

  it('입력이 아닌 공용 컴포넌트는 올린 경계 토큰을 쓰지 않는다', () => {
    for (const name of ['button', 'tabs']) {
      expect([...classes(name)].filter((token) => /(^|:)border-input$/.test(token)), `${name} 의 경계가 함께 진해집니다`).toEqual([]);
    }
  });

  it('공용 컴포넌트가 --input 을 반투명 채움으로 쓰지 않는다(경계를 올리면 채움이 함께 밝아진다)', () => {
    for (const name of ['button', 'checkbox', 'input', 'select', 'native-select', 'tabs', 'textarea', 'switch']) {
      expect(ui(name), `${name} 는 채움에 --input-fill 을 쓰세요`).not.toMatch(/\bbg-input\/\d/);
    }
  });
});
