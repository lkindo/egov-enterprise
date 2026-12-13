# Adopter 기준선 재동결 절차 (Baseline Refreeze Runbook)

> 2026-08-23 사용자 위임으로 도입한 절차다(당시 전환 계획의 D10). 재동결 diff 검토 의무는 이 절차의 채택 조건이다(§1).
> 이 문서는 파생 제품(adopter)이 이 저장소를 base 로 채택한 뒤, 자체 밀도·브랜드·래칫 **기준선을 자기 제품의 실측값으로 재동결**하는 절차를 정의한다.

## 1. 배경과 원칙

base 저장소의 게이트 다수는 "현재 실측값과 정확히 같아야 한다"는 **양방향 동결(exact census/baseline)** 방식이다. adopter 가 브랜드 프로필을 갈아끼우고 화면을 추가·삭제하면 이 동결값들은 필연적으로 어긋난다. 그때 게이트를 끄거나 목록을 비우는 것이 아니라, **자기 실측값으로 재동결**하는 것이 이 절차의 목적이다.

공식 core·collaboration·demo 생성 직후의 실패를 기관에 넘기는 절차는 아니다. [ADR-0018](../02-architecture/decisions/ADR-0018-governance-review-lifecycle-and-adoption.md)의
프로필 생성·검증 경로가 시작 구성마다의 기술 통과를 요구한다. 이 런북은 기관 고유 변경으로 원래 검토 범위가
바뀐 경우에 적용한다. 생성물 snapshot·소스·원장·lock의 무결성이 달라졌다면 실제 변경 근거를 검토하고
출시 산출물을 다시 생성·검증한다. 기존 승인을 유지하려고 hash만 다시 쓰는 방식은 허용하지 않는다.

모든 단계에 다음 원칙이 적용된다([AGENTS.md Evidence guardrails](../../AGENTS.md#evidence-guardrails)).

- **red 실측 후 재동결 (H2·H5)** — 동결값을 바꾸기 전에 반드시 해당 게이트를 실행해 red 와 함께 출력되는 **실측 카운트를 확인**하고, 그 값으로만 갱신한다. 게이트를 돌려보지 않고 상수를 추정치로 고치는 것은 금지다.
- **신호 은폐 금지 (H2)** — 예외 목록을 늘리거나 baseline 을 올려 red 를 지우지 않는다. 상향(악화 방향)은 사유를 코드 리뷰에 명시해야 한다.
- **diff 리뷰 의무 (D10 채택 조건)** — 재동결 커밋은 기준선 파일만 바꾸는 **단독 커밋**으로 만들고, PR 리뷰에서 "왜 이 값이 되었는가"를 항목별로 설명한다. 생성 스크립트가 있는 기준선은 스크립트로만 재생성하고 수기 편집하지 않는다.

## 2. 재동결 대상 목록 (현존 게이트 실측)

아래 8개 축은 이 런북이 다루는 기준선 재동결 범위다. 기관 운영 검토와 승인은
[ADR-0018 검토 수명 가이드](../03-guides/governance-review-lifecycle.md)에 따라 별도로 수행한다.

| # | 축 | 동결 위치 | 재동결 방법 |
|---|---|---|---|
| 1 | 팔레트 원색 하드코딩 | `frontend/eslint.config.mjs` 의 `local-theme/enforce-design-tokens` — 남은 동결분은 그 줄의 동결 표지 `palette-frozen:` | 동결표 없음 — 고친 클래스만 표지에서 지운다 (§3) |
| 2 | 흐린 보조 글자 불투명도 | [hardcoded-color-guard.test.ts](../../frontend/src/__tests__/hardcoded-color-guard.test.ts) 의 `MUTED_OPACITY_BASELINE` 파일별 표 | red 실측 → 표만 갱신 (§3) |
| 3 | URL 상태 census | [config/ui-url-state-census.json](../../config/ui-url-state-census.json) | `node scripts/ui-url-state-census.mjs --write` (§4) |
| 4 | 거버넌스 게이트 exact census | [config/governance/gates.json](../../config/governance/gates.json) | manifest 를 실제 게이트 소스와 함께 갱신 (§5) |
| 5 | 브랜드 프로필 키 패리티 | [theme-token-contract.test.ts](../../frontend/src/__tests__/theme-token-contract.test.ts) | 프로필 CSS·allowlist 3방향 패리티 충족 (§6) |
| 6 | e2e shard 시간 프로필 | [frontend/e2e/shard-duration-profile.json](../../frontend/e2e/shard-duration-profile.json) | 자기 CI 성공 run 실측으로 재작성 (§7) |
| 7 | 컨트롤 고정 높이 덮어쓰기 | [work-screen-grammar-contract.test.ts](../../frontend/src/__tests__/work-screen-grammar-contract.test.ts) 의 `CONTROL_HEIGHT_OVERRIDES` 파일별 수 | red 실측 → 파일별 수 갱신 (§3) |
| 8 | 메시지 번들 계약 | [MessageBundleContractTest](../../foundation/src/test/java/nuri/foundation/core/config/MessageBundleContractTest.java) 의 `MIN_ERROR_CODES`·`MIN_BEAN_VALIDATION_REFS` 하한과 고아 키 단언 | 생성기가 빠진 기능의 ErrorCode 번들 키를 걷고 하한을 지운 몫만큼 내린다([reusable-source-messages.mjs](../../scripts/reusable-source-messages.mjs)). 기관이 이후 ErrorCode·요청 DTO 를 더하거나 지운 변경분만 red 실측으로 고아 키를 정리하고 하한을 다시 정한다 — 하한을 낮추는 이유를 커밋에 남긴다 |

마지막으로 required checks 결속(§8)을 adopter 자신의 원격 저장소에 다시 건다.

## 3. 색 기준선 — 팔레트 원색과 흐린 보조 글자

팔레트 원색(상태·중립·브랜드 액센트)은 `frontend/eslint.config.mjs` 의 `local-theme/enforce-design-tokens` 가 막고, 남은 동결분은 그 줄 바로 위의 동결 표지 `palette-frozen: <클래스…> -- <사유>` 다(종전 파일별 동결표 두 개를 걷었다). 투영으로 빠진 파일의 표지는 파일과 함께 사라지므로 재동결할 표가 없다. 기관이 리터럴을 토큰으로 고치면 그 클래스를 표지에서 지운다 — 남겨 두면 lint 가 붉다.

흐린 보조 글자 불투명도는 [hardcoded-color-guard.test.ts](../../frontend/src/__tests__/hardcoded-color-guard.test.ts) 의 파일별 `MUTED_OPACITY_BASELINE` 표가 실측과 같아야 green 이다(감소도 red). 현재 동결값은 이 문서가 아니라 테스트 파일이 정본이다.

절차:

1. adopter 소스가 안정된 시점에 lint 와 테스트를 실행한다.

   ```powershell
   pnpm -C frontend run lint
   pnpm -C frontend exec vitest run src/__tests__/hardcoded-color-guard.test.ts
   ```

2. red 실패 메시지가 실측과 방향(증가/감소)을 출력한다. **이 출력값이 유일한 재동결 근거다.** 추정·수기 집계로 상수를 바꾸지 않는다.
3. 감소(개선)면 해당 파일의 값만 실측값으로 내린다. 증가(악화)면 먼저 토큰으로 줄이는 것이 원칙이고, 불가피하게 올릴 때는 사유를 코드 리뷰에 남긴다.
4. 재실행해 green 을 확인하고, 변경을 diff 리뷰로 승인받는다.

컨트롤 고정 높이 덮어쓰기 동결도 같은 절차다. 차이는 총계 없이 **파일별 수**만 둔다는 점이다. 생성기 투영으로 사라진 파일의 항목은 시험이 투영 원장으로 빼므로 손대지 않고, 기관이 이후 지우거나 바꾼 파일의 항목만 고친다. 수가 늘면 올리지 말고 해당 컨트롤을 `--control-h` 로 되돌린다.

```powershell
pnpm -C frontend exec vitest run src/__tests__/work-screen-grammar-contract.test.ts
```

## 4. URL 상태 census 재생성

프론트 화면·URL 상태의 census 는 [config/ui-url-state-census.json](../../config/ui-url-state-census.json) 에 동결돼 있고, 검사는 [scripts/ui-url-state-census.mjs](../../scripts/ui-url-state-census.mjs) 의 `--check` 모드(gates.json 등재 generator)가 drift 를 red 로 만든다. adopter 가 화면을 추가·삭제하면 반드시 어긋난다.

```powershell
node scripts/ui-url-state-census.mjs --write
```

- **수기 편집 금지** — 이 파일은 생성물이다. `--write` 로만 재생성한다.
- 재생성 후 diff 를 리뷰한다: 새로 잡힌 URL 상태가 개인정보·프라이버시 분류 대상인지 확인한다(검색 상태 URL 허용 경계는 [ADR-0009](../02-architecture/decisions/ADR-0009-controlled-url-search-state.md), 승인 원장은 [config/ui-url-state-approval.json](../../config/ui-url-state-approval.json)).
- census 재생성은 사람의 승인을 갱신하지 않는다. 승인 부류가 고정한 기록 ID가 census에서 사라지면 관련 분류·범위·근거를 다시 확인한 뒤 원장의 `selector.recordIds`를 고친다(census 전체 해시 결속은 걷었다). 새 검색 surface·자격증명 key는 즉시 차단 대상이며 날짜 연장으로 해결할 수 없다.
- `reviewBy`는 기존 정기 검토 일정으로 유지한다. 경과는 `npm run review:status`의 운영 신호이며 정상 코드 계약을 자동 무효화하지 않는다. 원본 snapshot과 기관 `pending` 검토는 별도 자료다.

## 5. 거버넌스 게이트 exact census — gates.json

[config/governance/gates.json](../../config/governance/gates.json) 은 governance JUnit·ArchUnit·schema-validation 게이트, runner catalog, execution profile, quality population 과 quality ratchet 을 **소스 파일·task·실행 tier·CI 소비자에 exact-match** 로 결속하는 중앙 registry 다. 검증은 [scripts/governance-gates-contract.mjs](../../scripts/governance-gates-contract.mjs)([계약 테스트](../../scripts/governance-gates-contract.test.mjs))가 수행하며, 등재 안 된 게이트 신설·등재된 게이트 소실 양쪽 모두 red 다.

adopter 절차:

1. 게이트(테스트 클래스·ratchet)를 추가·삭제·개명하는 변경은 **같은 변경 세트에서** gates.json 의 해당 행을 갱신한다. registry 만 고치고 소스를 안 고치거나 그 반대는 계약이 red 로 잡는다.
2. `qualityRatchets` 의 하한(coverage·mutation 등)을 adopter 실측으로 조정할 때도 §1 원칙대로 red 실측을 먼저 확인하고, 하한 하향(악화)은 사유를 리뷰에 남긴다.
3. 생산 저장소에서는 `npm run verify:fast`에 registry 계약이 포함된다. 생성물의 `verify:fast`는 산출물 `full` 범위이므로, 기관에서 확정한 registry·실행 tier를 검사하는 계약을 별도로 연결하고 직접 실행한다. 명령 이름이 같다는 이유로 원본 registry 검사 전체가 실행됐다고 판단하지 않는다.

## 6. 브랜드 프로필 키 패리티 — theme-token-contract

adopter 가 자기 브랜드 프로필 CSS 를 추가/교체하면 [theme-token-contract.test.ts](../../frontend/src/__tests__/theme-token-contract.test.ts) 의 다음 계약을 충족해야 한다.

- 프로필 파일마다 `:root[data-brand-theme="<profile>"]` 라이트 블록과 `:root[data-brand-theme="<profile>"].dark` 다크 블록이 있어야 한다.
- **시맨틱 키 집합 패리티**: 모든 프로필의 라이트·다크 토큰 키 집합이 기준 프로필과 완전히 같아야 한다. 밀도·구조 토큰 12종(`--control-h` 등)도 이 패리티에 포함된다 — 새 프로필은 값만 바꾸고 키는 전부 재선언한다.
- **3방향 완전 패리티**: 프로필 CSS 파일 ↔ [globals.css](../../frontend/src/app/globals.css) `@import` ↔ resolver allowlist 가 일치해야 한다. 밀도 축(`data-density`) 배선은 [density.ts](../../frontend/src/lib/theme/density.ts)·globals.css 의 compact 오버라이드 블록 계약을 따른다.

검증:

```powershell
pnpm -C frontend exec vitest run src/__tests__/theme-token-contract.test.ts
```

## 7. e2e shard-duration-profile 재생성

내부 e2e 는 [frontend/e2e/shard-duration-profile.json](../../frontend/e2e/shard-duration-profile.json) 의 spec 별 실행시간으로 shard 를 균형 분배한다([scripts/e2e-shard-plan.mjs](../../scripts/e2e-shard-plan.mjs)). 검증기는 발견된 spec 과 프로필 기록이 **양방향으로 완전 일치**할 것을 요구한다 — spec 추가 시 `missing duration profile`, 삭제 시 `stale duration profile` 로 red 다.

기록 후 120일 경과는 `review:status`의 `performanceEvidence`에 재측정 필요로 보고한다. 경과만으로
shard 계획을 차단하거나 `capturedAt`을 오늘로 바꾸지 않는다. 재측정은 실제 성공 run이 있을 때만 갱신한다.

adopter 절차:

1. adopter 의 e2e spec 집합이 안정된 뒤, **자기 CI 의 최근 성공 run** 에서 spec 별 실행시간을 수집한다.
2. 프로필 JSON 을 재작성한다 — `schemaVersion: 1`, `source` 증거 필드(`workflowRunId`·`commit`·`capturedAt`(ISO, 미래 불가)·`runner`·`workers`), 전체 spec 의 `durationsMs`. source 증거 없는 임의 숫자는 검증기가 거부한다.
3. 생산 저장소는 shard 수와 무관한 안정 context `e2e-test`를 사용한다([CI workflow](../../.github/workflows/ci.yml)). 생성물의 기본 CI에는 E2E 실행이 없으므로, 기관은 자기 spec·서비스·집계 job을 먼저 구성하고 실제 context를 ruleset에 연결한다. 원본 context 이름만 복사해 검증이 결속됐다고 판단하지 않는다.

## 8. required checks 결속 재확인

기준선 재동결의 마지막은 **병합 권위 재결속**이다. adopter 의 원격 저장소는 base 의 ruleset 을 자동 승계하지 않는다.

1. 생산 저장소의 [.github/required-checks.json](../../.github/required-checks.json)은 6개 required context와 원본 review policy를 검증한다. 온라인 생성물의 같은 경로에는 `artifact-verification` 한 context의 기관용 템플릿이 생성된다. `remoteApplied: false`, `branch: null`, `integrationId: null`이므로 원격 적용 완료나 원본 기관 정책의 승계를 뜻하지 않는다.
2. 생성물 CI는 자기 프로필의 기술 검증과 gitleaks working-tree·incremental 검사를 실행한다. 원본 workflow 전부·required 명세·package·pre-push는 `config/governance/upstream-verification/`의 비활성 이력이다. CodeQL·E2E·mutation·외부 배포·예약 작업은 기관 범위에 맞춰 다시 결속해야 한다. 기본 CI를 원본 6개 context와 동등한 검증이나 기관 운영 인증으로 해석하지 않는다.
3. 기관은 대상 브랜치·GitHub App·리뷰 인력에 맞는 정책을 정하고 실제 workflow context를 ruleset에 적용한 뒤 원격 상태를 읽어 대조한다. 생성물 실행 경로·템플릿 정합은 [실행 경로 계약](../../scripts/reusable-artifact-entrypoints-contract.mjs)이 검사한다. 원본 [required-check 계약](../../scripts/required-checks-contract.mjs)과 [원격 점검기](../../scripts/verify-branch-protection.mjs)를 도입하려면 기관의 명세·계약·결정 기록을 함께 조정해야 하며, 생성물에는 생산자 전용 `verify:ops` 별칭이 제공되지 않는다.

## 9. 실행 순서 요약과 완료 기준

1. §3 색 guard 2종·컨트롤 높이 동결 → §4 URL census → §5 gates.json → §6 프로필 패리티 → §7 shard 프로필 → 메시지 번들 계약(§2 표 8번) 순으로 로컬 재동결.
2. 각 항목은 "red 실측 → 재생성/갱신 → green 재실행" 을 개별 커밋으로 남긴다.
3. 생성물 통합 검증은 `npm run verify` 또는 `verify:fast`·`verify:full`(생성 당시 결속을 검사하는 `full`)로 실행한다. `verify:push`는 생성 CI·pre-push와 같은 현재 프로젝트 검사라 결속 해제 기록이 있으면 `independent`, 추가 등록이 있으면 `adopter`, 없으면 `full`이고, `verify:adopter`는 `adopter`다. 추가 등록한 소스나 결속 해제 뒤 바꾼 소스가 있으면 `verify`·`verify:full`이 실패하는 것이 정상이다(해제 자체는 실패 사유가 아니고, 해제 뒤 결과는 통과해도 인증 증거가 아니다 — [추가분 가이드](../03-guides/generated-project-additions.md)). `verify:docs`는 `contracts`, `verify:be`는 `backend`, `verify:fe`는 `frontend`다. 공통 활성 계약은 `independent`와 PostgreSQL 외 DB 생성물 전용 `vendor-schema`를 뺀 각 범위에서 먼저 실행한다. `base:*`·`verify:e2e`·`verify:ops` 별칭은 생성물에서 제거되므로, 마지막 원격 검증은 §8에서 기관이 연결한 절차를 따른다.
4. **완료 기준**: 전 게이트 green + 재동결 diff 가 항목별 사유와 함께 PR 리뷰로 승인됨. 게이트 비활성화·예외 목록 확대로 green 을 만든 항목이 0건이어야 한다.

## 10. 이 문서가 다루지 않는 것

- 기관 배포·이관의 운영 승인. [온라인·이관 전용 preflight](../03-guides/governance-review-lifecycle.md)가 실제 환경·소유자·UTC 유효기간·현재 scope digest·통제별 근거를 검사한다. 기준선 재동결만으로 기관 사용이 승인되지 않는다.
- base 저장소 자체의 baseline 변경 정책(그건 각 게이트 파일 상단 주석과 AGENTS.md 가 정본).
- 시각 회귀 스냅샷(리눅스 기준선은 update-visual-baseline workflow 경로, `frontend/e2e/quality/visual-baselines.spec.ts` 머리 주석 참조)과 UI quality evidence(r12, ADR-0005) — adopter 가 해당 축을 승계할 때는 각 정본 문서를 따른다.
- KRDS/KWCAG 등 외부 표준 준수 판정 — 이 절차는 저장소 내부 게이트 재동결만 다룬다.
