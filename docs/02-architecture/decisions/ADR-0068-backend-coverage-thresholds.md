# ADR-0068 — 백엔드 전체·온라인·이관 JaCoCo 하한과 게이트 원장

- 상태: Accepted
- 결정일: 2026-12-19
- 근거: 2026-11-10 사용자가 세 검증 태스크의 하한 상향과 정본 이전을 승인했다. 적용 전 실측 여유가 줄면 다시 검토하는 조건이었다.
- 부분 대체: [ADR-0022](ADR-0022-ci-independent-module-impact-and-cache.md) 결정 4와 [ADR-0026](ADR-0026-ci-critical-path-and-reusable-impact.md) 결정 6·7의 JaCoCo 하한.

## 결정

[게이트 원장](../../../config/governance/gates.json)의 `qualityRatchets`에서 `QUALITY-BACKEND-LINE-COVERAGE`와 `QUALITY-BACKEND-BRANCH-COVERAGE`의 `current`와 `baseline`을 각각 0.88과 0.75로 함께 올린다. 이후 하한의 정본은 이 두 행이다.

[Gradle](../../../build.gradle)의 `jacocoRootCoverageVerification`, `jacocoOnlineCoverageVerification`, `jacocoMigrationCoverageVerification`이 각 범위에서 같은 하한을 독립적으로 검사한다. [기존 계약](../../../scripts/governance-gates-contract.test.mjs)이 원장과 실행값의 차이, 독립 태스크 누락과 하한 완화를 검출한다. 집계 대상·제외 목록, 이관 세 결과의 병합 조건과 foundation 별도 검증은 유지한다.

## 판단 근거

2026-12-19 상향 전 전체 검증과 온라인·이관 CI의 XML에서 각 범위를 따로 측정했다.

| 범위 | LINE | BRANCH | 상향 후 여유(각각 %p) |
|---|---|---|---|
| 로컬 전체 | 94.36% | 84.53% | 6.36 · 9.53 |
| 온라인 | 94.70% | 84.83% | 6.70 · 9.83 |
| 이관 | 93.95% | 84.26% | 5.95 · 9.26 |

승인일의 범위별 실측 기록은 확인하지 못해 기존 전체 검증에 기록된 여유(당시 LINE 0.85·BRANCH 0.70 하한 대비 각각 5.19%p·7.09%p)와 비교했다. 전체 기준으로도, 세 범위 중 가장 작은 여유로도 그보다 크다. [생성물 검증](../../../scripts/verify-reusable-artifact.mjs)은 이 커버리지 태스크를 실행하지 않는다. 생성 프로젝트에도 하한이 전달되므로 기능 구성별 실제 커버리지는 별도로 확인해야 한다.
