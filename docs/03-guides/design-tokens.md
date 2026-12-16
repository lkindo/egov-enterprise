# 디자인 토큰 & 브랜딩 규약 (Design Tokens & Branding Convention)

> **목적**: 컴포넌트가 브랜드 리터럴이 아니라 안정된 시맨틱 계약을 소비하도록 하는 색상 토큰 SSOT.
> 프론트엔드 헌법 제6조(디자인 토큰) 실무 지침. 색은 팔레트 리터럴(`slate-500`)이 아니라 **시맨틱 토큰**으로 참조한다.
> **정의 위치**: 값의 소유자는 [frontend/src/styles/themes/](../../frontend/src/styles/themes/)의 **프로필 CSS**(`premium.css`·`krds-aligned.css`)다. [globals.css](../../frontend/src/app/globals.css)는 `@theme` 간접 참조(`--color-x: hsl(var(--x))`)만 소유하며 `:root` 시맨틱 블록을 되돌리면 계약이 red다(theme-token-contract).
> **구조**: [ADR-0003](../02-architecture/decisions/ADR-0003-frontend-ux-modernization-principles.md)의 브랜드 프로필 × 색상 모드 2축이 **구현 완료**됐다 — `<html data-brand-theme>`가 서버 env(`BRAND_THEME`)에서 전역 배선되며(레이아웃 1곳, 라우트별 배정은 ADR-0004 금지), 프로필 선택은 배포 단위 설정이다.
> **프로필 주장 경계**: 지원 프로필은 [brand-theme.ts](../../frontend/src/lib/theme/brand-theme.ts)의 allowlist가, `krds-standard`의 미구현 범위와 KRDS 준수 주장 경계는 [프로필 추적 매트릭스](../02-architecture/krds-profile-mapping.md)가 정한다. 프로필 구현을 접근성·KRDS 준수 완료로 표현하지 않는다.

폰트 호환 경계: `globals.css`의 `@theme`는 `--default-font-family`에 시스템 fallback을 명시해 Tailwind 업데이트 전의 글자 폭을 보존한다. [layout.tsx](../../frontend/src/app/layout.tsx)의 `next/font` 변수는 2026-09-16부터 `<html>`(:root)에 선언한다 — `--font-sans` 별칭이 같은 :root에서 계산되므로 `body`에만 두면 별칭이 무효가 되어 시스템 글꼴로 떨어졌다(GAP-UIF-001). 실사용 판정은 선언이 아니라 계산된 글꼴이며, e2e가 로그인 화면에서 `getComputedStyle(document.body).fontFamily`를 확인하고 단위 가드가 스코프 회귀를 막는다. 글자 폭이 실제로 달라지므로 시각 회귀 기준선은 CI에서 다시 생성한다. 본문 글꼴은 2026-11-15부터 Pretendard Variable 을 글자 범위별 조각으로 나눈 **Nuri Sans** 다 — OFL 예약 이름이라 이름을 바꿨고, [생성기](../../frontend/scripts/fonts/build-nuri-sans.py)가 조각·`@font-face` CSS·생성 기록을 만들며, 브라우저는 `unicode-range` 가 화면 글자와 겹치는 조각만 받는다(로그인 첫 화면 약 185KB, 종전 2MB). KS X 1001 밖의 드문 음절은 화면 문구에 쓰인 것만 담고 나머지는 시스템 글꼴로 그린다. 단위 가드가 조각 CSS 와 생성 기록(파일 해시·굵기·형식)·범위 겹침·KS X 1001 수록을 대조하고, e2e 가 로그인 화면이 요청한 조각(구간 조각을 받지 않는다)과 첫 화면 세 조각을 받아 올 수 있는지 본다.

---

## 1. 30분 브랜드 프로필 — 새 브랜드 추가 레시피

새 SI 프로젝트의 브랜드는 **globals.css를 수정하지 않는다**. 프로필 CSS 한 장을 추가하고 allowlist에 올리면 끝이다:

1. **프로필 CSS 생성**: `frontend/src/styles/themes/<name>.css` — `premium.css`를 복사해 값만 바꾼다. 셀렉터 형태는 계약이 강제한다: 라이트 `:root[data-brand-theme="<name>"]`, 다크는 특이성 함정 때문에 반드시 조합 셀렉터 `:root[data-brand-theme="<name>"].dark`.
2. **키 패리티**: 라이트 블록은 기준 프로필과 **같은 시맨틱 키 집합을 완전 정의**해야 한다(누락 시 이전 프로필 값이 캐스케이드로 남는 조용한 파손 — theme-token-contract가 차단).
3. **import 연결**: `globals.css`에 `@import "../styles/themes/<name>.css";` 추가.
4. **allowlist 등록**: [brand-theme.ts](../../frontend/src/lib/theme/brand-theme.ts)의 `BRAND_THEMES`에 `'<name>'` 추가 — allowlist 밖 env 값은 premium으로 강등된다.
5. **대비 검증**: 상태색 pair와 채움 단추의 호버 면(`--primary-hover`·`--destructive-hover` 위 `-foreground`)은 status-token-contrast 계약이 양 모드 4.5:1을 수학 검증한다 — 값 선정 시 이 하한을 만족해야 계약이 green이다. 호버 토큰은 라이트·다크 두 블록에 모두 선언한다(다크에 빠지면 라이트 값을 물려받는다).
6. **활성화**: 배포 env `BRAND_THEME=<name>`. 미설정 시 premium(기본 셀렉터 `:root,`가 premium에 붙어 있어 속성 유무와 무관하게 동일).

검증: `pnpm -C frontend exec vitest run src/__tests__/theme-token-contract.test.ts src/__tests__/status-token-contrast.test.ts`.

바꾸는 값의 의미는 아래 표를 따른다(수정 대상은 이제 프로필 CSS다):

| 바꾸려는 것 | 프로필 CSS에서 수정할 토큰(라이트 블록, 필요 시 다크 블록) |
|---|---|
| 주 브랜드색 | `--primary`, `--primary-hover`, `--ring` |
| 다크 서피스(프리미엄 다크 카드/히어로) 색조 | `--surface-inverse` (+ `-foreground`/`-muted`/`-border`) |
| 중립 바탕/보조 | `--background`·`--card`·`--muted`·`--border`·`--muted-foreground` |
| 강조 카테고리(대시보드 위젯) | `--hub-blue`·`--hub-orange`·`--hub-purple`·… (다크 전경 재정의 포함) |
| 다계열 차트 마크 | `--chart-1`~`--chart-5` (라이트/다크 모두 표면 대비 3:1 이상, `useChartColors().series`) |
| 상태색 | `--success`·`--warning`·`--info`·`--destructive` (+ `-foreground`; `--destructive-hover` 는 위험 단추의 호버 면; `-emphasis` 는 success·destructive 만 — 페이지·카드와 자기 색 5~20% 틴트 위 모두 4.5:1) |

---

## 2. 시맨틱 토큰 어휘 (컴포넌트에서 이것만 쓴다)

| 용도 | 토큰 유틸리티 | 라이트/다크 |
|---|---|---|
| 페이지 바탕 | `bg-background` / `text-foreground` | flip |
| 카드 표면 | `bg-card` / `text-card-foreground` | flip |
| 은은한 바탕 / 보조 텍스트 | `bg-muted` / `text-muted-foreground` | flip |
| 강조 바탕 | `bg-secondary` · `bg-accent` | flip |
| 경계 / 링 / 구분선 | `border-border` · `ring-ring` · `ring-border` · `divide-border` | flip |
| 입력 경계·스위치 OFF | `border-input` · `bg-input`. 인접 면 대비 3:1 이상이다. 입력 컨트롤에 `border-border` 를 쓰지 않는다. 브라우저 기본 선택 목록은 `NativeSelect`(`@/components/ui/native-select`)이고 화면의 날 `<select>` 는 lint 가 막는다 | flip |
| 다크 입력 채움 | `bg-input-fill/30` 등. `--input` 을 반투명 채움으로 쓰지 않는다 | flip |
| 주 브랜드 | `bg-primary` / `text-primary` / `border-primary` / `ring-primary` | flip |
| 상태 | `bg-success`·`bg-warning`·`bg-info`·`bg-destructive` (+ `-foreground`) | flip |
| 상태 표지(배지) | `Badge` 변형 하나 — 채움 `success`·`destructive`·`info`·`muted`, 연한 `*-soft`(틴트 `/15`·테두리 `/40`, 글자는 success·destructive 가 `-emphasis`, warning·info·primary 가 `text-foreground`), 작은 표지는 `size="sm"`. 표 칸의 상태 표지는 연한 변형으로 그린다(채움 `default`·`success`·`destructive`·`info` → `primary-soft`·`success-soft`·`destructive-soft`·`info-soft`, 무채색 `secondary`·`muted` 는 그대로). 도메인 배지(StatusBadge·HubStatusBadge·AbsenceBadge·게시 상태)는 상태→변형만 정한다 | flip |
| 선택·현재 위치(메뉴·탭·목록에서 고른 항목) | `bg-primary/10` + `font-bold text-foreground`, 표식(아이콘·점·테두리)만 `text-primary`·`border-primary`(불투명 `bg-muted` 묶음 안 헤더 서비스 영역 알약은 `border border-primary/40 bg-card shadow-xs`). 그 틴트 위의 `text-primary` 글자는 4.5:1 에 못 미치는 조합이 있어 쓰지 않는다. 나머지 항목은 `font-medium` — 굵기와 표식이 색 밖 단서다. 펼친 상위 메뉴는 면 없이 `text-foreground` 만. 탭 목록과 같은 모양의 보기 전환 묶음(`aria-pressed`)은 [standard-tabs.tsx](../../frontend/src/app/components/ui/standard-tabs.tsx)의 `SEGMENT_LIST_CLASS`·`segmentItemClass`(테두리 묶음 + 이 선택 값)로 그린다 — 화면마다 이 클래스를 손으로 쓰지 않는다 | flip |
| 호버(보조 단추·메뉴 행·탭) | `hover:bg-muted hover:text-foreground`, 전환은 `transition-colors`. 호버·누름으로 요소를 옮기거나 키우거나 돌리지 않는다 | flip |
| 호버(기본·위험 채움 단추) | `hover:bg-primary-hover` · `hover:bg-destructive-hover` — 단추의 기본·위험 변형이 쓰는 불투명한 호버 면이다(두 프로필의 값은 라이트에서 평상보다 어둡고 다크에서 밝다). 새 채움 단추에 반투명 호버(`/90`)를 쓰지 않는다 — 아래 면과 섞여 그 위 글자의 대비를 보장하지 못한다. 레이아웃 관리 화면에서 고른 브랜드 색의 호버는 그 색에서 유도한다 — 글자색에서 멀어지는 쪽으로 명도를 옮기며, 검정·흰색처럼 명도 끝에 있는 색은 옮길 자리가 없어 호버 면이 평상과 같거나 거의 같다(글자 대비는 유지된다 — 2026-12-11 소유자 수용). 이 호버 면은 변형의 글자색(`-foreground`)과만 짝이 맞는다 — 단추의 평상 면이나 글자색을 호출부에서 바꾸면 호버 면과 호버 글자도 호출부에서 함께 정한다(역면 단추는 `hover:bg-primary hover:text-primary-foreground dark:bg-primary dark:text-primary-foreground`). 역면 단추의 라이트 호버 면은 브랜드 색 그대로라, 고른 브랜드 색이 역면 색과 같거나 가까우면 호버 변화가 보이지 않는다(글자 대비는 유지된다 — 2026-12-11 소유자 수용) | flip |
| 대화상자·서랍 배경막 | `bg-black/40 dark:bg-black/60`, blur 없음 | 모드별 고정 |
| **다계열 차트** | `useChartColors().series` (`--chart-1`~`--chart-5`) | flip (양 모드 3:1 이상) |
| **카테고리 액센트** | `bg-hub-blue`·`bg-hub-indigo`·`bg-hub-purple`·`bg-hub-emerald`·`bg-hub-rose`·`bg-hub-amber`·`bg-hub-orange` | 고정색(다중 색조 변이) |
| **의도적 다크 서피스** | **`bg-surface-inverse` / `text-surface-inverse-foreground` / `text-surface-inverse-muted` / `border-surface-inverse-border`** | **항상 어두움(고정)** |

### 2.1 hub-* — 카테고리 액센트 팔레트 (다중 색조)

컴포넌트가 **색 변이 옵션**(대시보드 위젯·배지·아이콘칩)으로 제공하는 다중 색조는 `hub-*` 고정색 토큰을 쓴다.
`--hub-blue`(≈브랜드 primary)·`--hub-indigo`·`--hub-purple`·`--hub-emerald`·`--hub-rose`·`--hub-amber`·`--hub-orange`.
액센트 리브랜딩은 이 토큰 색조만 바꾼다. ⚠ **상태색(success/warning/destructive)** 은 별도 — 카테고리 액센트로 쓰지 말 것.

### 2.2 `surface-inverse` — 의도적 다크 서피스 패턴 (중요)

밝은 페이지 위에 **의도적으로 어두운** 카드/히어로/CTA(예: 프리미엄 다크 패널, 다이얼로그 헤더)는
테마와 무관하게 **항상 어두워야** 한다. 이를 `bg-card`(테마 추종 = 라이트에서 흰색) 로 바꾸면 **다크 카드가 흰색으로 파손**된다.
→ 이런 표면은 **`bg-surface-inverse`** 를 쓴다. 그 위의 밝은 텍스트/경계는 `text-surface-inverse-foreground`/
`-muted`/`border-surface-inverse-border`. 이 토큰군은 `:root` 에만 정의되어 `.dark` 에서도 동일하게 어둡다(고정).
리브랜딩 시 이 토큰 색조만 바꾸면 모든 다크 서피스가 함께 바뀐다.

### 2.3 색 밖의 토큰과 축의 독립

- 간격·반경·z-index·motion은 기존 컴포넌트와 §5 밀도 토큰이 정한 값을 재사용한다. 임의 수치를 새 전역 규약처럼 문서화하지 않는다.
- 브랜드 프로필과 light/dark/high-contrast 전략은 서로 독립된 축이다. 지원하는 모든 조합이 같은 시맨틱 토큰 이름과 접근성 하한을 제공해야 한다.
- `dark:` 변형은 토큰과 같은 `<html class="dark">` 를 따른다(`globals.css` 의 `@custom-variant dark`). OS 설정을 따르게 두면 OS 다크·앱 라이트에서 `dark:` 유틸리티가 라이트 토큰 위에 켜진다.
- 입력 부품의 초점은 `focus-visible:outline-hidden` + 고리다. `outline-none` 은 강제 색상 모드(Windows 고대비)에서 고리와 함께 초점 표시를 모두 지우고, 접두 없는 `outline-hidden` 은 초점이 없는 칸에도 같은 윤곽선을 그린다.

---

## 3. 팔레트 리터럴 → 토큰 매핑 SPEC (신규 코드·마이그레이션 공통)

중립 팔레트(`slate`/`gray`/`zinc`/`neutral`/`stone`)-NNN 하드코딩은 아래 규칙으로 토큰화한다.
**액센트(blue/indigo/purple 등)·상태색(red/green/amber 등)은 별도** — 중립만 이 표를 따른다.

### R1. 라이트+다크 페어 → collapse (dark: 변형 삭제)
| 하드코딩 페어 | → 토큰 |
|---|---|
| `bg-white dark:bg-slate-900\|950\|800` | `bg-card` |
| `bg-slate-50\|100 dark:bg-slate-800\|900` | `bg-muted` (카드면 `bg-card`) |
| `text-slate-900\|800 dark:text-white\|slate-100` | `text-foreground` |
| `text-slate-600\|500 dark:text-slate-300\|400` | `text-muted-foreground` |
| `border-slate-200 dark:border-slate-700\|800` | `border-border` |

### R2. 의도적 다크 서피스 → surface-inverse
`bg-slate-900\|950\|800` 이 라이트 대응 없이 단독(또는 다크 그라디언트)이면 §2.2 패턴 →
`bg-surface-inverse`, 그 위 `text-white\|slate-100`→`text-surface-inverse-foreground`,
`text-slate-200\|300`→`text-surface-inverse-muted`, `border-slate-700\|800`→`border-surface-inverse-border`.

### R3. 단독 라이트 중립
`text-slate-900\|800\|700`→`text-foreground` · `text-slate-600\|500\|400`→`text-muted-foreground` ·
`bg-slate-50\|100\|200`→`bg-muted` · `border-slate-*`→`border-border` · `ring-slate-*`→`ring-border` ·
`divide-slate-*`→`divide-border` · `placeholder-slate-*`→`placeholder:text-muted-foreground`.

---

## 4. 리터럴 예외와 래칫 운영

팔레트 리터럴은 기본적으로 시맨틱 토큰으로 바꾼다. 다만 다음처럼 단일 토큰 치환이 의미나 대비를 파손하는 경우에는 코드 리뷰에 이유와 라이트·다크 시각 증거를 남겨 예외로 유지할 수 있다.

- `bg-clip-text` 텍스트 그라디언트와 데이터 시각화 명암 스케일
- 항상 흰색인 mark/pill 위의 고정 다크 텍스트
- 다크 서피스 위 투명 오버레이와 중첩 표면
- 토큰이 아직 표현하지 못하는 파스텔 tint나 구조적 색 단계

예외는 그 줄 바로 위의 동결 표지 `palette-frozen:` 으로 남는다(아래 4.1). 기본 방향은 리터럴 감소이며, 고친 클래스는 같은 변경에서 표지에서 지운다. 신규 예외를 둘 때는 토큰으로 표현할 수 없는 이유와 시각 검증을 함께 제시한다.

### 4.1 하드코딩 차단 게이트

팔레트 원색은 `eslint.config.mjs`의 `local-theme/enforce-design-tokens` 하나가 막는다(종전 vitest 가드 두 개의 파일별 동결표를 이 규칙으로 합쳤다). 규칙은 `error` 이고 게이트 원장 `QUALITY-FRONTEND-DESIGN-TOKEN-SEVERITY` 가 그 심각도를 고정한다.

- **범위**: 화면을 그리는 생산 소스(`.tsx`·`.jsx`, 시험 제외)의 모든 문자열과 정규식 — className 리터럴뿐 아니라 `cn(...)`·cva 변형·조건식·템플릿 문자열. 주석은 보지 않는다.
- **팔레트**: 상태(red·green·emerald·rose·amber·orange·yellow·lime·pink)와 중립·브랜드 액센트(slate·gray·zinc·neutral·stone·blue·indigo·sky·violet·purple·cyan·teal·fuchsia) 전부, utility 는 `text·bg·border·ring·divide·from·to·via·placeholder·fill·stroke·shadow·ring-offset·caret·outline·decoration·accent`, 투명도 접미사 포함. 투명도 접미사가 없는 불투명 `bg-white` 도 같은 규칙이 잡는다.
- **남은 동결분**: 그 줄 바로 위의 동결 표지 `// palette-frozen: <클래스…> -- <사유>`(JSX 자식 자리에서는 `{/* … */}`)다. 표지는 그 줄에서 나열한 클래스와 개수만 푼다 — 같은 줄에 새 원색을 더하면 붉고, 고쳐서 사라진 클래스가 표지에 남아도 붉다(종전 동결표의 양방향 래칫과 같다). 표지는 팔레트만 풀며 불투명 `bg-white` 검사는 그대로다. 이 규칙을 `eslint-disable` 주석으로 끄지 않는다 — 규칙 시험이 생산 소스에서 막는다.
- **치환 지침**: green·emerald → `success`, amber·yellow·orange → `warning`, red·rose → `destructive`(강조는 `-emphasis`), 정보성 blue → `info`, 분류 표식은 `hub-*`.
- **정의되지 않은 시맨틱 색**: 같은 규칙이 `globals.css` `@theme` 에 `--color-<이름>` 이 없는 상태색 이름(`text-warning-emphasis` 등)도 잡는다 — Tailwind 는 그런 클래스를 만들지 않아 색이 조용히 빠진다(2026-11-26, 17개 파일 21곳). 경고·정보 글자는 틴트와 `text-foreground` 로 말한다.

```bash
pnpm -C frontend run lint
# 규칙 자체의 동작(잡는 형태·동결 표지)
pnpm -C frontend exec vitest run src/__tests__/eslint-local-rules.test.ts
```

새 동결 표지는 기본적으로 받지 않는다 — 리터럴을 시맨틱 토큰으로 치환해 해결한다. 데이터 시각화처럼 토큰으로 표현할 수 없으면 그 이유를 표지의 사유와 리뷰에 남기고 라이트·다크 시각 증거를 함께 둔다.

> **원칙**: 정적 검증(`tsc`/`next build`)은 통과해도 **색·다크모드 시각 회귀는 잡지 못한다**. 대규모 색 변경 후에는 반드시 라이트/다크 **육안 검증**을 병행한다(프론트 헌법 제6조). 변경 화면은 지원 브랜드 프로필×색상 모드와 forced-colors/high-contrast·reduced-motion 조건에서 브라우저로 확인하며, 시각 결과를 확인하지 않은 작업을 “검증 완료”라고 기록하지 않는다.

---

## 5. 밀도 축 (data-density) — 브랜드와 직교

브랜드 프로필과 **직교**하는 배포 단위 축이다. allowlist는 `comfortable`(기본)·`compact` 2값이며, 서버 env `UI_DENSITY`를 [density.ts](../../frontend/src/lib/theme/density.ts)가 allowlist 검증한 뒤 `<html data-density>` **전역 한 곳**에만 배선한다. **라우트별 밀도 배정은 브랜드 축과 동일하게 ADR-0004가 금지한다.**

- **comfortable**: 오버라이드가 전혀 없다 — 밀도·구조 토큰(`--control-h`·`--cell-py`·`--page-max-w`·`--filter-pad`·`--filter-control-h` 등)은 프로필 CSS 선언값 그대로이며, `UI_DENSITY` 미설정 배포는 렌더링이 1px도 변하지 않는다.
- **compact**: [globals.css](../../frontend/src/app/globals.css)의 `:root[data-density="compact"]` 블록 **한 곳**이 같은 토큰을 고밀도 값으로 덮어쓴다. 이 블록은 의도적으로 **무레이어**다 — 프로필 선언은 전부 `@layer base` 안이라, 무레이어 규칙이 특이성·순서와 무관하게 두 프로필 × 라이트·다크 4개 블록을 전부 이긴다. 밀도는 컬러 모드에도 불변이므로 다크 재선언이 필요 없다.
- **프로필 파일에 밀도 오버라이드를 넣지 않는다**: 밀도는 어느 브랜드에서도 같은 커스텀 프로퍼티를 같은 값으로 덮으므로, 프로필별 복제는 드리프트만 만든다.
- **업무 표 행 토큰(2026-10-05)**: `--work-cell-px`·`--work-cell-py`는 조밀한 업무 그리드 전용이다. 기본값은 프로필 4블록, `compact` 값은 위 블록이 정하고, 토큰을 읽는 컴포넌트와 공용 표를 `rowDensity="work"`로 쓰는 화면은 허용 목록에 사유와 함께 등재한다. 규칙과 등재 기준은 [업무 화면 문법 카탈로그 §4](../02-architecture/work-screen-grammar-catalog.md#4-밀도-계약)가 정본이다.

배선·토큰 전수·무레이어·import 후행은 theme-token-contract가 강제한다. 검증: `pnpm -C frontend exec vitest run src/__tests__/theme-token-contract.test.ts src/lib/theme/__tests__/density.test.ts`.

*Last reviewed against current sources: 2026-08-23.*
