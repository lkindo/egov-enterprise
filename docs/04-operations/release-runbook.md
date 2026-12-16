# 릴리스 런북 — 태그를 자르는 시점과 절차

이 저장소는 다른 프로젝트의 베이스다. main 은 병합마다 움직이므로, 도입 프로젝트가 "어느 원본에서 만들었는가"를 가리킬 고정점은
`v*` 태그뿐이다. 이 문서는 태그를 언제·어떻게 자르고, 도입자에게 무엇을 함께 넘기는지를 정한다. 워크플로 단계의 정본은
[release.yml](../../.github/workflows/release.yml)이다.

원본 저장소의 절차다. 생성 프로젝트에는 릴리스 워크플로와 4절의 사전 점검 스크립트가 없다 — 생성 프로젝트는 원본 릴리스의
이행 노트(5절)를 읽는 쪽이고, 자기 릴리스 절차는 도입 기관이 따로 정한다.

## 1. 태그가 하는 일과 하지 않는 일

`v*` 태그를 push 하면 `release.yml` 이 돈다.

| 단계 | 하는 일 |
|---|---|
| `verify` | 태그 커밋이 main 이력에 있고 필수 체크 6종이 성공했는지, 직전 릴리스 이후 main 에 빨간 채 남은 CI 실행이 없는지([release-main-history.mjs](../../scripts/release-main-history.mjs)) 본 뒤 컴파일·하네스·타입 검사를 다시 돈다 |
| `build-and-push` | API·프런트 이미지를 빌드해 취약점 검사·SBOM 을 만들고 GHCR(`egov-api`·`egov-frontend`)에 `X.Y.Z`·`X.Y`·`sha-<커밋>` 태그로 올린다. 출처 증명을 붙이고 GitHub 릴리스를 만든다(자동 생성 노트 + 이미지 매니페스트·검사 증거·SBOM 첨부) |

하지 않는 일도 분명히 한다.

- **운영 배포를 일으키지 않는다.** 배포 잡은 main CI 뒤의 지속 배포 경로에서만 돈다([continuous-deploy.md](continuous-deploy.md)).
- **DB 에 아무것도 적용하지 않는다.** 마이그레이션은 새 API 가 기동할 때 적용된다.
- **[마이그레이션 릴리스 기록](migration-release-log.md)에 행을 만들지 않는다.** 그 표는 배포 사실의 기록이라, 태그만 있고 배포하지 않은
  릴리스는 적지 않는다.

태그는 생성기의 공식 산출물 조건이기도 하다. 생성기는 로컬 `HEAD` 를 가리키는 `v` + 숫자 태그(`v0.2.0`)가 있고 작업 트리가 깨끗할 때만 공식
산출물로 기록한다. [재사용 Base 생성](../03-guides/reusable-base-guide.md)은 그 밖의 상태를 기본으로 거부하고 허용 옵션을 줬을
때만 개발용(`localDevelopmentBuild`)으로 만들며, [프로젝트 생성기](../03-guides/project-composer-guide.md)는 개발용으로 기록해
만든다. 기관에 넘길 프로젝트는 릴리스 워크플로가 성공한 태그를 체크아웃해 만든다 — 생성기는 태그의 유무만 보고 그 태그의
릴리스가 발행됐는지는 보지 않는다.

## 2. 버전 번호

정본은 git 태그 `vMAJOR.MINOR.PATCH` 다. 이미지 태그와 GitHub 릴리스가 이 값에서 나오고, 생성 프로젝트는
`reusable-base-lock.json` 의 원본 커밋으로 식별된다. `package.json`(1.0.0)·`frontend/package.json`(0.1.0)·Gradle
(`0.0.1-SNAPSHOT`)의 버전 표기는 릴리스 버전이 아니다 — 이미지 태그와 릴리스 이름은 git 태그에서만 나오므로 이 값들은 태그에 맞추지 않는다.

1.0 전에는 아래로 올린다.

| 올리는 자리 | 조건 |
|---|---|
| MINOR | 도입자가 손을 써야 하는 변경이 하나라도 있다 — Contract 마이그레이션, 필수가 된 환경 변수, 인증·인가·권한 코드의 의미 변경, 생성기 입력(`config/modules`·recipe) 형식 변경, 운영 compose·edge 의 필수 설정 변경 |
| PATCH | 위 변경이 없는 수정 묶음 |
| MAJOR | 저장소 소유자가 정한다 |

## 3. 자르는 시점

- 도입자에게 영향 있는 변경(2절의 MINOR 조건, 보안 수정)이 main 에 쌓였을 때 자른다. 그런 변경이 없어도 **한 달에 한 번은** 자른다 —
  간격이 벌어지면 이행 노트가 한 번에 읽을 수 없는 분량이 되고, 그동안 만든 산출물은 모두 개발용으로 남는다.
- 새 도입 프로젝트를 만들기 직전에 자른다(1절의 공식 산출물 조건).
- Expand 마이그레이션을 운영에 내보낼 때 자른다. 뒤따르는 Contract 의 waiver 는 선행 Expand 가 실린 릴리스의 배포 기록을
  지목하므로([마이그레이션 릴리스 기록](migration-release-log.md)), 그 배포를 가리킬 태그가 있어야 한다.

## 4. 절차

1. **대상 커밋.** main 끝 커밋으로 한다. 그 커밋의 main CI 가 끝나 필수 체크 6종이 성공이어야 한다. 커밋은 한 번만 정해
   아래 단계가 모두 같은 값을 쓴다 — 단계마다 `origin/main` 을 다시 읽으면 그사이 main 이 움직여 점검한 커밋과 태그한 커밋이
   달라진다.

   ```bash
   git fetch origin main --tags
   TARGET="$(git rev-parse origin/main)"
   ```

2. **사전 점검.** 태그를 밀기 전에 `verify` 가 볼 main 이력을 같은 스크립트로 먼저 본다. 태그를 민 뒤에 막히면 발행되지 않은 태그가 남는다.

   ```bash
   GITHUB_REPOSITORY=<소유자>/<저장소> GH_TOKEN="$(gh auth token)" \
     node scripts/release-main-history.mjs --tag-sha "$TARGET"
   ```

   막는 커밋이 나오면 그 커밋의 main 실행에서 실패한 잡만 다시 돌려 초록을 만든 뒤 다시 점검한다. GitHub 는 첫 실행 뒤 30일까지만
   다시 돌리기를 받으므로, main 의 빨간 실행은 생긴 주에 처리한다 — 미루면 그 커밋은 다시 초록이 될 수 없다. 다시 돌릴 수 없거나
   다시 돌려도 실패하는 실행은(실제 결함이면 고쳐 병합한 뒤) main 의 수동 전수 실행으로 덮는다. 성공한 수동 전수 실행은 그
   커밋과 그 앞의 커밋을 모두 덮는다.

   ```bash
   gh workflow run ci.yml --ref main
   ```

   수동 전수 실행은 main 에서만 초록이 될 수 있다 — UI 품질 증거의 append-only 검사가 main 에서는 원장을 바꾼 main 커밋을
   처음부터 모두 검사하고, 다른 ref 의 수동 실행은 거부한다(PR 필수 체크의 초록을 대신하지 못하게).

   - **시작하기 전에.** 지속 배포가 켜져 있으면 `production` 환경의 가장 최근 배포 기록이 main 끝 커밋이고 성공인지 본다.
     그럴 때만 수동 전수 실행이 배포를 다시 부르지 않는다([지속 배포 1.1절](continuous-deploy.md#11-문서만-바뀐-병합은-배포하지-않는다)).
     main 끝 커밋의 배포가 아직 돌고 있으면, 또는 기록이 그보다 앞 커밋에 머물러 있고(옛 커밋의 배포 잡을 다시 돌린 경우) 그
     사이에 문서가 아닌 변경이 있으면 수동 전수 실행이 main 끝 커밋을 한 번 더 배포한다 — 배포가 끝나기를 기다리거나 중단을
     감수하고 시작한다. 판정은 수동 전수 실행이 끝나 배포 판정 단계가 도는 시점의 기록으로 하므로, 실행이 도는 동안 옛 커밋의
     배포 잡을 다시 돌리지 않는다.
   - **끝난 뒤에.** 수동 전수 실행은 시작한 순간의 main 끝 커밋에서 돌고, 그 커밋과 그 앞만 덮는다. 실행의
     커밋(`gh run view <실행> --json headSha`)이 1단계의 대상과 다르면 대상을 그 커밋으로 다시 정해 사전 점검부터 다시 한다 —
     대상이 그 커밋보다 앞이면 덮이지 않는다.

   덮지 못한 커밋이 남으면 태그하지 않는다 — 태그해도 `verify` 가 막는다. 워크플로 밖에서 릴리스를 손으로 만들어 이 검증을
   건너뛰지 않는다.
3. **이행 노트 초안.** 5절의 항목을 직전 태그와의 차이에서 채운다.
4. **태그.** 주석 태그로 만들어 민다.

   ```bash
   git tag -a vX.Y.Z "$TARGET" -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

5. **결과 확인.** `release.yml` 의 `verify`·`build-and-push` 가 성공하고 GitHub 릴리스가 생겼는지 본다. 기반 설비 문제로 실패했으면
   실패한 잡만 다시 돌린다. 대상 커밋을 바꿔야 하면 밀어 둔 태그를 옮기지 않고 다음 PATCH 번호로 새로 자른다 — 태그를 받아 간
   체크아웃과 어긋나지 않게 한다.
6. **릴리스 본문.** 자동 생성 노트 위에 이행 노트를 붙인다. `--notes-file` 은 본문을 통째로 바꾸므로 기존 본문을 읽어 합치고,
   읽기가 하나라도 실패하면 바꾸지 않는다. 합친 파일은 작업 트리 밖에 둔다 — 미추적 파일이 남은 체크아웃은 생성기가 공식
   산출물로 보지 않는다. 본문을 붙인 뒤 `release.yml` 을 다시 돌리면 릴리스 액션이 자동 노트로 본문을 통째로 바꾸므로, 다시
   돌렸으면 이 단계를 다시 한다.

   ```bash
   NOTES=<이행 노트 파일 경로>
   BODY="$(mktemp)"
   { cat "$NOTES" && echo && gh release view vX.Y.Z --json body --jq .body; } > "$BODY" \
     && gh release edit vX.Y.Z --notes-file "$BODY"
   ```

## 5. 도입자 이행 노트

생성 프로젝트에 원본의 갱신을 자동으로 합치는 경로는 없다([GAP-COMPOSE-002](../../.agent/memory/known-gaps.md)). 도입자는 릴리스
본문의 이행 노트를 보고 자기 프로젝트에 무엇을 옮길지 정한다. 그래서 노트는 "무엇이 바뀌었나"가 아니라 "도입자가 무엇을 해야 하나"로
쓴다. 해당 없는 항목은 '없음'으로 남긴다.

| 항목 | 적는 것 | 직전 태그와의 차이를 보는 경로 |
|---|---|---|
| DB | 새 마이그레이션 번호 범위, Contract 여부와 선행 조건, 수동 절차가 있는 마이그레이션 | `api-server/src/main/resources/db/migration/` |
| 환경 변수 | 새로 생긴 변수와 기본값, 필수가 된 변수, 기본값이 바뀐 변수 | `.env.example`, `docker-compose.prod.yml`, `api-server/src/main/resources/application*.yml` |
| 인증·권한 | 새 권한 코드와 기본 배정, 의미가 바뀐 권한, 로그인·세션 정책 변화 | `config/governance/permission-catalog.json`, `config/governance/permission-bundles.json` |
| 운영 | compose·edge 설정, 컨테이너 상한, 경보 규칙의 변화 | `docker-compose.prod.yml`, `config/edge/`, `config/observability/` |
| 생성기 | 기능 선언·시작 구성·recipe 형식의 변화, 생성 프로젝트 검증 명령의 변화 | `config/modules/`, `scripts/adopter-project.mjs` |
| 알려진 한계 | 이 릴리스에 남은 위험 가운데 도입자가 알아야 할 것 | [known-gaps.md](../../.agent/memory/known-gaps.md) |

```bash
git diff --stat vPREV.."$TARGET" -- api-server/src/main/resources/db/migration .env.example docker-compose.prod.yml \
  config/governance/permission-catalog.json config/modules config/edge config/observability
```
