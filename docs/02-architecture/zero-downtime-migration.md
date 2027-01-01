# 무중단 배포 4단계 이행 및 DDL 린터 아키텍처 (Zero-Downtime Migration & Linter)

## 1. 아키텍처 개요
PostgreSQL 스키마 변경의 구버전 호환성 파손 위험을 줄이기 위해 Expand-and-Contract 절차와 정적 DDL 린터를 사용한다. 이 하네스는 [DB 표준화 헌법 제7조](../../.agent/knowledge/db-standard-constitution/artifacts/constitution.md)의 명시된 SQL 패턴·예외 승인 계약을 검사한다. 실제 테이블 lock이나 downtime을 없애는 실행 장치는 아니므로 live schema·데이터 실측, 배포 순서·잠금 제한·롤백 증거가 별도로 필요하다.

이 시스템은 개발자가 파괴적인 DDL(`DROP COLUMN`, `ALTER COLUMN TYPE` 등)을 Flyway SQL에 추가했을 때 하네스 테스트에서 차단한다.

## 2. DDL 린터 하네스 (`ZeroDowntimeMigrationLinterTest.java`)
[`ZeroDowntimeMigrationLinterTest`](../../api-server/src/test/java/nuri/api/harness/ZeroDowntimeMigrationLinterTest.java)는 `:api-server:harnessTest`를 통해 Flyway migration 디렉터리의 SQL을 검사한다. `check`·`localGate`·해당 CI 경로가 이 task를 소비하며, 모든 개별 통합 테스트 실행에 자동 포함되는 것은 아니다.

### 2.1. 차단되는 파괴적 DDL 규칙 (Forbidden Anti-Patterns)
1. **`DROP COLUMN` 금지**
   - **원인**: 구버전 앱(A)이 여전히 해당 컬럼을 참조하고 있을 때 컬럼이 즉시 삭제되면 에러율이 급증함.
   - **대안**: 애플리케이션에서 컬럼 참조를 제거(Contract Phase 1)한 후, 최종 마이그레이션에서 삭제.
2. **`ALTER COLUMN ... TYPE` 금지**
   - **원인**: 타입 변환은 변경 형태에 따라 재작성·잠금 비용과 호환성 위험이 달라지므로 정적 린터는 기본 차단한다. 모든 변경이 full rewrite라는 뜻은 아니다. 같은 VARCHAR 타입의 길이 확장처럼 개별 검토한 변경은 실제 schema·데이터와 잠금 제한을 확인하고 승인 waiver를 사용한다([IPv6 확장 검증](../../api-server/src/test/java/nuri/api/schema/IpAddressIpv6MigrationIntegrationTest.java)).
   - **대안**: 새로운 컬럼(Expand) 추가 ➔ 듀얼 라이팅(Dual Writing) ➔ 백필(Backfill) ➔ 구버전 컬럼 삭제.
3. **`RENAME COLUMN`·`RENAME TABLE` 금지**
   - **원인**: 컬럼·테이블 이름을 바꾸면 구버전 앱에서 즉각적인 SQL 쿼리 실패 발생.
   - **대안**: 새로운 컬럼 추가 및 동기화 이후 참조 변경.
4. **`ADD COLUMN ... NOT NULL` (without `DEFAULT`) 금지**
   - **원인**: 기본값 없이 NOT NULL 컬럼을 추가하면 구버전 앱이 수행하는 기존 INSERT 쿼리들이 실패함.
5. **`DROP TABLE` / `DROP SEQUENCE` 금지**
   - **원인**: 구버전 코드·FK·채번 문자열의 소비가 남아 있으면 즉시 런타임 파손 또는 데이터 손실이 발생함.
6. **`TRUNCATE` 금지**
   - **원인**: 조건 없는 비가역 데이터 소거이며 온라인 호환성 검증으로 정당화할 수 없음.
7. **`ALTER SEQUENCE ... RENAME` 금지**
   - **원인**: `@SequenceGenerator`와 `nextval` 문자열 소비처가 새 이름과 원자적으로 배포되지 않으면 채번이 실패함.

1~3번은 `ALTER TABLE` 문장 단위로 판정한다. `IF EXISTS`·`ONLY`를 건너 표 이름 뒤의 동작 목록을 괄호·따옴표 밖의 쉼표로 나눠 동작마다 보므로, 한 문장의 둘째 동작(`ADD …, DROP COLUMN …`)과 `ALTER COLUMN … SET DATA TYPE`도 같은 규칙으로 잡는다(2026-11-19 — 종전에는 표 이름 바로 뒤의 첫 동작만 보아 이 변형들이 통과했다). 예외 표시는 문장 첫 줄에서 읽는다.

## 3. 무중단 4단계 이행 가이드 (Expand and Contract Phase)
안전한 배포를 위해 다음과 같은 4단계 파이프라인을 따릅니다.

1. **Phase 1: Expand (확장)**
   - 기존 데이터를 건드리지 않고 새로운 테이블/컬럼 추가 (예: NULL 허용 컬럼 추가).
   - 행이 있는 표에 CHECK·FK 를 더하면 `ADD CONSTRAINT … NOT VALID` 로 새 행만 검사하게 걸고, 기존 행 검증(`VALIDATE CONSTRAINT`)은 다음 마이그레이션 파일로 나눈다. 같은 파일에서 검증하면 `ADD COLUMN` 의 ACCESS EXCLUSIVE 잠금을 쥔 채 전체 행을 읽어 그동안 그 표의 읽기·쓰기가 멈춘다. 별도 트랜잭션의 `VALIDATE` 는 SHARE UPDATE EXCLUSIVE 라 읽기·쓰기를 막지 않는다([V2_156](../../api-server/src/main/resources/db/migration/V2_156__add_user_edit_version.sql)→[V2_158](../../api-server/src/main/resources/db/migration/V2_158__validate_user_edit_version_check.sql)). 린터는 제약 추가를 판정하지 않으므로 검토에서 본다.
2. **Phase 2: Sync (동기화)**
   - 앱 수준의 이중 쓰기(Dual Writing) 또는 배치 마이그레이션(Backfill)을 통해 신규 구조와 데이터를 완벽히 동기화. (헌법 제7조 2항 Sync 단계의 세부 절차)
     - **Dual Writing**: 앱이 신규/기존 컬럼 모두에 데이터를 기록.
     - **Backfill**: 백그라운드 스크립트 또는 배치로 과거 데이터를 신규 컬럼으로 마이그레이션.
3. **Phase 3: Redirect (이관)**
   - 모든 비즈니스 로직과 API 참조 대상을 신규 구조로 일원화하고, 프론트엔드 연동 상태를 재검증.
4. **Phase 4: Contract (축소 및 정리)**
   - 앱에서 기존 컬럼 참조가 완전히 제거된 후, 구버전 컬럼을 안전하게 `DROP`하고 인덱스/제약조건 네이밍 표준화를 이행.
   - **Linter Ignore (라인 단위)**: 신규 Contract 예외는 해당 SQL과 같은 라인에 `-- linter:ignore ZDM-YYYY-NNNN <인라인 사유>` 형식의 안정 ID와 사유를 두고, [`zdm-waivers.json`](../../config/governance/zdm-waivers.json)의 `waivers`에 같은 ID와 `path`, `directive`, `reason`, `owner`, `approvedAt`, `expiresAt`, `evidence`를 등록한다. marker와 레지스트리는 한 곳에만 1:1로 존재해야 하며, 미등록·중복·사유 누락·만료·경로 불일치는 하네스를 실패시킨다.
   - **선행 Expand 결속**: 린터가 DROP/RENAME 등 Contract 성격으로 판정한 대상 SQL의 waiver는 `expandMigration`도 필요하다. 지목한 migration이 실제로 존재하고 대상보다 앞선 버전이어야 하며 같은 파일·후행 버전은 실패한다. 또한 Contract waiver는 선행 Expand의 배포·관측 기록을 `expandRelease{tag,deployedAt,environment,evidence}`로 남겨야 한다. 린터는 릴리스 태그 형식, 미래 날짜, `deployedAt` 기준 7일 관측 기간, 그리고 [릴리스 기록](../04-operations/migration-release-log.md)의 해당 태그 행이 선행 Expand를 싣고 Contract 자신은 싣지 않았는지를 대조한다. 2026-09-16 이전 승인분 13건은 `id·path·expandMigration` 조합으로 동결하며 소급 승인이 아니다. 사용자가 승인한 [V2_127](../../api-server/src/main/resources/db/migration/V2_127__drop_retired_program_ledger_and_personal_page_contents.sql)의 같은 릴리스 예외와 [V2_204](../04-operations/standard-metadata-disposition.md#비밀번호-힌트정답-폐기-pd-db-006)의 즉시 삭제 예외는 릴리스 기록·7일 관측 검사만 면제한다. [린터](../../api-server/src/test/java/nuri/api/harness/ZeroDowntimeMigrationLinterTest.java)가 각각 `id·path·expandMigration`을 고정하며 V2_204는 줄바꿈을 정규화한 SQL 해시까지 대조한다. 도입 기관은 두 예외를 승계하지 않는다. 이 검사는 저장소 기록 대조이므로 실제 배포와 관측 증거는 여전히 운영 환경에서 확인한다.
   - **Linter Disable File (파일 단위)**: 파일 전체 면제가 불가피하면 `-- linter:disable-file ZDM-YYYY-NNNN <인라인 사유>`와 `directive: "disable-file"`을 같은 방식으로 등록한다. 모든 규칙을 끄므로 일반 해법으로 사용하지 않고 가능한 한 라인 단위 예외로 축소한다.

### 3.1 적용 완료 migration의 레거시 예외

레지스트리 도입 전에 적용된 versioned Flyway SQL은 checksum 때문에 주석도 고칠 수 없다. 따라서 기존 자유형 `linter:ignore` 188건/43파일은 승인된 waiver로 소급 변환하지 않고 `legacyDebt`에 `status: legacy-debt-unapproved`로 기록한다. 각 항목은 파일별 marker 수, 줄바꿈을 정규화한 전체 내용 SHA-256, owner, reviewBy와 “소급 승인이 아님”이라는 사유를 갖는다.

- 기존 파일의 내용 또는 marker 수 drift는 실패한다.
- 레지스트리에 없는 신규 자유형 marker는 실패한다.
- `reviewBy`가 도래한 레거시 부채와 `expiresAt`이 도래한 신규 waiver는 실패한다.
- 이 인벤토리는 기존 파괴 DDL의 안전성을 증명하거나 승인하지 않는다. 정기 검토 시 운영 증거를 확인하고, 적용 migration을 수정하는 대신 후속 보정 migration·문서·배포 통제로 부채를 해소한다.

### 3.2 보호 이력에 있던 versioned SQL의 불변성

기존 ZDM 게이트가 Git 보호 기준에 존재한 `V*__*.sql`의 변경·삭제·개명을 추가로 차단한다. 커밋, index, 현재 작업 파일을 모두 비교하므로 작업 파일만 복원해서 커밋될 변경을 가릴 수 없다. 줄바꿈은 기존 fingerprint와 같이 정규화하며 SQL 내용·주석·공백 변경은 허용하지 않는다. 기준에 없던 새 버전과 `R__` repeatable SQL의 변경은 이력 불변성 검사 대상이 아니며, 기존 DDL·waiver 검사는 계속 적용된다. 이 검사는 저장소 이력을 보호하며 실제 운영 DB에 적용된 버전을 증명하지 않는다.

- PR은 event의 immutable base/head SHA와 실제 checkout merge의 두 부모를 대조한다. 부모 PR을 대상으로 한 stacked PR도 보호 branch와 base의 공통 조상에 있던 SQL을 검사한다.
- branch push는 event의 `before`가 유효하고 tested SHA의 조상이어야 한다. zero SHA·누락된 object·비조상 push를 현재 HEAD로 대체하지 않는다. 보호 branch 또는 기존 CI의 `master` push만 지원한다.
- release tag push는 tag가 tested SHA를 가리키고 그 commit이 보호 branch 이력에 포함되어야 한다. 새 tag의 zero `before`는 branch push와 구분한다. release의 기존 required CI 증거 검증은 별도로 유지한다.
- 지속 배포의 `workflow_run`([지속 배포](../04-operations/continuous-deploy.md))은 event의 `workflow_run.head_sha`가 tested SHA와 같고 그 commit이 보호 branch 이력에 포함되어야 한다. 그 commit이 기존 migration SQL을 바꿨다면 그것을 부른 main push CI가 `before`와 대조했으므로 release tag와 같이 다시 비교하지 않는다.
- 로컬과 `workflow_dispatch`는 [required-checks](../../.github/required-checks.json)의 보호 branch에 대한 `origin/<branch>`와 tested HEAD의 공통 조상을 사용한다. GitHub 실행은 추가로 `GITHUB_SHA`와 checkout을 결속한다. 다른 GitHub event는 실패한다.

원본 저장소와 commit 또는 ref가 있는 파생 저장소는 전체 이력과 보호 remote ref가 필요하다. CI backend checkout은 `fetch-depth: 0`이며 `onlineBuild → check → harnessTest` 결과가 기존 required `backend-build`로 집계된다. 로컬 실행은 `./gradlew :api-server:harnessTest --tests '*ZeroDowntimeMigrationLinterTest'`를 사용한다. 이력이 없으면 먼저 `git fetch origin main`을 실행하고, shallow clone이면 `git fetch --unshallow origin`으로 전체 이력을 준비한다(보호 branch가 다른 파생 저장소는 해당 branch 사용). 기준 ref를 임의의 HEAD로 재동결하는 우회 옵션은 제공하지 않는다.

[ADR-0018](decisions/ADR-0018-governance-review-lifecycle-and-adoption.md)의 생성 산출물은 원본 V2 이력을 V1 baseline으로 바꾼다. 기존 `ReusableHarnessProfile`의 profile·lock·manifest hash·소스 모집단 검증을 통과한 산출물은 자체 `.git`이 없는 archive 또는 생성기가 `git init`만 수행한 빈 저장소일 때 원본 Git 이력 검사를 적용하지 않는다. 빈 저장소는 자체 Git 디렉터리·동일 top-level·비얕은 이력을 확인하고, 성공한 전체 ref 조회가 비어 있으며 정상 symbolic HEAD가 `refs/heads/...`를 가리켜 commit이 없는 unborn 상태임을 확인해야 한다. Git 명령 실패나 손상된 HEAD·refs를 빈 이력으로 해석하지 않는다. HEAD commit 또는 ref가 하나라도 있으면 초기 생성물로 통과시키지 않는다.

부모 producer 저장소의 Git 이력을 기준으로 사용하지 않으며, DDL·waiver·생성물 무결성 검사는 유지한다. 일반 소스 archive·미표시 빈 Git 저장소나 잘못된 projection 증거는 실패한다. 정상 생성물·HEAD만 있는 저장소·refs만 있는 저장소·도입 후 SQL 변조·손상된 Git 메타데이터·shallow 저장소를 같은 기존 하네스의 격리 fixture로 검사한다.

### 3.3 여러 파일로 나눈 단계의 배포 경계

한 변경을 여러 Flyway 파일로 나눴다면(예: 길이 확장 → 입력 CHECK → 물리 축소, Expand → Fence → Contract) 운영 중인 환경에서는 단계 사이에 Flyway target 을 그 단계의 버전으로 고정한다. target 은 후속 단계 파일까지 읽을 수 있는 실제 Flyway 실행기에 건다 — 앱 기동이 적용하는 환경(`spring.flyway.enabled` 기본값 켜짐)이면 앱의 `spring.flyway.target` 이고, 앱의 Flyway 를 끄고 별도 실행기로 적용하는 환경(공유 DB 를 쓰는 개발 실행기는 `SPRING_FLYWAY_ENABLED=false` 로 띄운다)이면 그 실행기다. 적용하지 않는 쪽에만 걸면 다음 단계 코드의 배포와 구버전 작업의 소진을 확인하기 전에 축소·Contract 가 함께 실행된다. 서비스가 없는 격리 환경은 단계별 검증 뒤 한 번에 적용해도 된다. 길이 축소는 제한 코드를 먼저 배포하고 CHECK 로 입력을 막은 뒤 초과가 0 인지 다시 확인하고 물리 폭을 줄인다. 넓힌 폭에 새 데이터가 쓰이면 옛 폭으로 되돌리지 않고 forward-fix 한다([ADR-0013](decisions/ADR-0013-standard-text-length-alignment.md) 결정 2·3·결과, [ADR-0014](decisions/ADR-0014-deferred-standard-design-alignment.md) 「단계와 복구」).

표준 길이 정합(V2_91~96)을 아직 적용하지 않은 환경에 이 순서를 쓸 때, Flyway 2.88 에서 출발하면 앞선 V2_89·90 이 블로그 도메인을 걷으므로 블로그 데이터가 없는지와 블로그 필드를 읽는 구버전 애플리케이션이 종료됐는지를 먼저 확인한다([ADR-0012](decisions/ADR-0012-retire-blog-domain.md) 결정 4·5). 적용 뒤에는 Flyway 이력 검증, PK/FK·행 수·값 보존, 표준 길이 감사(V2_93 뒤에는 보류 6개만 남고 V2_96 뒤에는 0)와 API 경계·화면 입력·발송 접수 흐름을 다시 확인한다.

## 4. 모니터링 연동
이 하네스는 `./gradlew :api-server:harnessTest`에 포함되고, 소스 변경 시 로컬 pre-push와 상위 검증 경로에서 실행된다. 문서-only fast-pass는 이를 실행하지 않는다. 위반 감지 시 JUnit 테스트를 실패시키며, 규칙이나 실행 경로를 바꿀 때는 의도적 위반이 red가 되는지 확인한다.

현재 헌법 제7조 3항과 구현은 같은 계약을 사용한다. 환경별 warn-only 모드 없이 항상 hard-stop하고, 마이그레이션 디렉터리의 전체 SQL을 전수 검사하며, 헌법에 열거된 파괴적 패턴을 차단한다.

다만 이 하네스는 정규식 기반 정적 검사이며, 레지스트리의 `evidence`도 증거 위치와 승인 수명 주기를 결속할 뿐 내용의 진실성을 자동 증명하지 않는다. 실제 lock 시간, 배포 순서, dual-write/backfill 완결성, 구버전 인스턴스의 참조 제거는 소비처 census와 실제 배포·롤백 증거로 별도 확인한다.

---
*Verified against `ZeroDowntimeMigrationLinterTest` and its harness execution path: 2026-09-10*
