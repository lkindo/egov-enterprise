# 승인형 이관과 부분 적재 복구

2026-09-09 검증. 이 절차는 [ADR-0008](../02-architecture/decisions/ADR-0008-multi-source-approved-migration-workflow.md)의 승인형 CLI를 구체화한다. 운영 변경은 대상·영향·점검 창을 명시해 승인받은 뒤 실행한다.

기관 실행 진입점은 [ADR-0018 검토 수명 가이드](../03-guides/governance-review-lifecycle.md)를 따른다.
`migration-adoption-review.json`의 실제 기관 승인과 `execution-artifacts` 근거에 JAR·mapping·inventory·plan,
환경·mode·adapter·source schema·freeze 확인을 결속한다. `npm run adoption:check -- --execution config/governance/execution.json --environment <기관-환경-ID>`는 기술 검증과 승인 재확인만 하며,
승인된 실행에만 `--execute`를 추가한다. 미승인·만료·소스/근거/실행 파일 변경은 load 호출 전에 실패한다.
기존 discover → plan → validate → load 승인과 실제 source/target 재검증은 그대로 필요하다.

2026-12-16 사용자 승인 범위는 격리된 합성 데이터 검증까지다. PostgreSQL의 중단·재개와 Oracle Free·MySQL·MariaDB·SQL Server에서 PostgreSQL로 옮기는 스칼라 적재의 롤백·재개·변조 탐지를 확인했다. CUBRID 원천은 [별도 격리 실행](readiness-followups.md#이관-cubrid-실행-환경과-검증-경계)에서 스칼라 적재의 롤백·재개·변조 탐지도 확인했다. Tibero 기동과 기관 데이터 전환은 검증 범위 밖이다. 원천별 공개 COMMIT 자격은 [기존 판정](readiness-followups.md#이관-oracle-free-표준화-리허설)을 유지한다.

## 비 PostgreSQL 원천의 격리 복구 시험

Docker와 해당 이미지의 사용 허가를 갖춘 시험기에서 실행한다. Testcontainers가 원천과 대상 PostgreSQL을 띄우며 합성 데이터만 쓴다. 실제 기관의 접속 정보나 실행 승인은 필요하지 않다. Windows에서는 저장소의 무거운 검증 대기열을 사용한다.

```sh
node scripts/heavy-run-queue.mjs run --kind gradle -- ./gradlew :migration-tool:test --tests '*EtlMySqlPostgresIntegrationTest' --tests '*EtlMySqlCrashRecoveryIntegrationTest' --tests '*EtlMariaDbPostgresIntegrationTest' --tests '*EtlMariaDbCrashRecoveryIntegrationTest' --tests '*EtlOraclePostgresIntegrationTest' --tests '*EtlOracleCrashRecoveryIntegrationTest' --tests '*OracleStandardizationRehearsalIntegrationTest'
node scripts/heavy-run-queue.mjs run --kind gradle -- ./gradlew :migration-tool:test --tests '*EtlSqlServerPostgresIntegrationTest' --tests '*EtlSqlServerCrashRecoveryIntegrationTest'
```

2026-12-17 격리 실행에서 위 대상의 통합 시험 46건이 실패·건너뜀 없이 통과했다. Oracle Free 12건(표준화 5건 포함), MySQL 9건, MariaDB 10건, SQL Server 15건이다. 실제 도입 버전과 기관 데이터의 처리량·복구 시간은 별도로 측정한다.

승인 절차와 직접 적재 경계를 함께 확인할 때는 다음 묶음을 실행한다. 2026-12-18 격리 실행에서 Oracle Free 10건, MySQL 14건, MariaDB 14건, SQL Server 21건이 실패·건너뜀 없이 통과했다. 위 시험과 일반 적재 37건이 겹친다.

```sh
node scripts/heavy-run-queue.mjs run --kind gradle -- node scripts/run-gradle.mjs :migration-tool:test --tests '*MySqlWorkflowPostgresIntegrationTest' --tests '*MariaDbWorkflowPostgresIntegrationTest' --tests '*OracleWorkflowPostgresIntegrationTest' --tests '*SqlServerWorkflowPostgresIntegrationTest' --tests '*EtlMySqlPostgresIntegrationTest' --tests '*EtlOraclePostgresIntegrationTest' --tests '*EtlMariaDbPostgresIntegrationTest' --tests '*EtlSqlServerPostgresIntegrationTest'
```

각 실행 직후 `migration-tool/build/test-results/test`에서 요청한 시험 클래스별 XML과 실패·건너뜀 수를 확인한다. 다음 실행은 앞 실행의 결과를 교체할 수 있다.

- 일반 적재 시험에서는 실패한 묶음의 롤백, 재개, 긴 본문과 이진 값의 보존, 대상 변조 탐지를 확인한다.
- 프로세스 종료 시험에서는 체크포인트가 저장된 뒤 별도 JVM을 종료하고 같은 실행을 재개한다. 중복이나 누락이 생기면 전환을 보류한다.
- Oracle Free 표준화 시험은 타임스탬프 경계, 조회 및 분할 매핑, 대사를 포함한다.
- Tibero 기동은 시험용 라이선스가 필요하다. 격리 시험을 통과해도 공개 COMMIT 차단은 유지한다.

### 원천별 중단과 재개 재검증

2026-12-20에 다음 8개 클래스의 JUnit XML을 확인했다. 18건 모두 실패·오류·건너뜀이 없었다. 시험 시간은 JVM 기동과 데이터 준비, 재실행, 대사 등을 포함한 클래스별 시간이며 실제 장애 복구 시간은 아니다.

| 원천 | 시험 수 | 시험 시간(초) | 확인 범위 |
|---|---:|---:|---|
| PostgreSQL | 3 | 75.5 + 29.8 | 강제 종료 후 재개 1건, 일부 묶음 저장 뒤 오류·행 변환 실패 복구 2건 |
| MariaDB | 1 | 177.0 | 별도 JVM 종료 후 재개·재실행과 대용량 본문·이진 값 대사 |
| MySQL | 1 | 307.1 | 별도 JVM 종료 후 재개·재실행과 대용량 본문·이진 값 대사 |
| Oracle Free | 1 | 176.9 | 별도 JVM 종료 후 재개·재실행과 대용량 본문·이진 값 대사 |
| SQL Server | 1 | 164.2 | 별도 JVM 종료 후 재개·재실행과 대용량 본문·이진 값 대사 |
| CUBRID 어댑터 | 7 | 4.3 | 어댑터 단위 시험. DB를 기동하는 [합성 복구](#cubrid-합성-복구-재현)는 별도로 실행한다. |
| 공통 어댑터 | 4 | 0.1 | [지원 등급·읽기 전용 사전 검사](../../migration-tool/src/test/java/nuri/migration/adapter/SourceAdapterCapabilityContractTest.java). Tibero는 등급 확인만 포함한다. |

```sh
node scripts/heavy-run-queue.mjs run --kind gradle -- node scripts/run-gradle.mjs :migration-tool:test --tests '*EtlCrashRecoveryPostgresIntegrationTest' --tests '*EtlPartialLoadRecoveryPostgresIntegrationTest' --tests '*EtlMySqlCrashRecoveryIntegrationTest' --tests '*EtlMariaDbCrashRecoveryIntegrationTest' --tests '*EtlOracleCrashRecoveryIntegrationTest' --tests '*EtlSqlServerCrashRecoveryIntegrationTest' --tests '*SourceAdapterCapabilityContractTest' --tests '*CubridSourceAdapterTest' --max-workers=2 --rerun
```

2026-12-22와 2026-12-31에 같은 8개 클래스를 격리 DB와 합성 데이터로 재실행했다. PostgreSQL의 중단·부분 적재 복구 3건과 MariaDB·MySQL·Oracle Free·SQL Server의 중단 복구 각 1건, 어댑터 시험 11건이 모두 통과했다. JUnit 결과에 실패·오류·건너뜀은 없었다. 아래 CUBRID 실행은 18건과 별도다. 시험용 라이선스와 발급 호스트가 필요한 Tibero는 포함하지 않았다.

### 배포용 JAR과 원천 조회 범위

2026-12-19에 일회용 DB와 합성 데이터로 아래 12개 클래스의 86건을 실행했다. 실패·건너뜀은 없었다.

위 86건과 별도로 매핑 로더의 식별자 보존 시험 2건이 통과했다. [ADR-0008](../02-architecture/decisions/ADR-0008-multi-source-approved-migration-workflow.md) 작성 당시의 YAML 식별값 유실 문제는 현재 [매핑 로더](../../migration-tool/src/main/java/nuri/migration/model/MappingLoader.java)가 원천과 대상의 `endpointId`를 보존하며 [회귀 시험](../../migration-tool/src/test/java/nuri/migration/model/MappingLoaderEndpointBindingTest.java)이 확인한다.

| 시험 | 확인한 범위 |
|---|---|
| 배포용 JAR 5건 | PostgreSQL은 [작업 공간](../../migration-tool/src/test/java/nuri/migration/MigrationWorkspacePackagedCliIntegrationTest.java)에서 실제 CLI로 원천 탐색·검토·모의 적재를 실행하고 입력 변경을 거부했다. Oracle Free·MySQL·MariaDB·SQL Server는 각각 원천 탐색부터 검토한 계획의 검증과 모의 적재까지 성공했다. 미검토 계획, 바뀐 애플리케이션 JAR, 공개 COMMIT은 거부했다. |
| 원천 조회 범위 57건 | Oracle Free 6건, MySQL 14건, MariaDB 18건, SQL Server 19건으로 계정이 확인할 수 있는 객체의 범위와 전체 목록으로 인정할 수 없는 경우를 구분했다. |
| PostgreSQL 복구·대사 24건 | 프로세스 강제 종료와 재개 1건, 대상 환경 결속 4건, 적재 결과 대사 19건을 확인했다. |

```sh
node scripts/heavy-run-queue.mjs run --kind gradle -- node scripts/run-gradle.mjs :migration-tool:test --tests '*PackagedCliIntegrationTest' --tests '*DiscoveryVisibilityIntegrationTest' --tests '*EtlCrashRecoveryPostgresIntegrationTest' --tests '*TargetEnvironmentBindingPostgresIntegrationTest' --tests '*ReconciliationPostgresIntegrationTest' --rerun --warning-mode fail
```

CUBRID와 Tibero는 위 묶음에 없다. 이 결과는 도입 계정의 실제 조회 권한이나 기관 환경의 전환 자격을 부여하지 않는다. [지원 등급과 전환 조건](#대상-고정과-승인)은 그대로 적용한다.

2026-12-21에 [기준 커밋 `e739ecb9e`의 이관 CI](https://github.com/lkindo/egov-enterprise/actions/runs/50760994270)의 JUnit 결과에서 원천별 시험을 대조했다. PostgreSQL 대상으로 MySQL 8건·MariaDB 9건·Oracle 6건·SQL Server 14건의 `Etl*PostgresIntegrationTest`와 이 네 원천 및 PostgreSQL 자체의 강제 종료·재개 시험 각 1건이 모두 통과했다. 이 42건에는 실패·오류·건너뜀이 없다. Tibero는 [시험용 라이선스와 발급 호스트](readiness-followups.md)가 있어야 별도로 기동할 수 있다.

### CUBRID 합성 복구 재현

[CUBRID 격리 실행](readiness-followups.md#이관-cubrid-실행-환경과-검증-경계)에 기록된 JDBC 버전과 SHA-256을 확인한 로컬 파일을 사용한다. 드라이버를 저장소나 배포 JAR에 넣지 않는다. 다음 명령은 외부 DB 주소를 받지 않으며 Testcontainers의 CUBRID 11.4와 PostgreSQL 17에서만 실행한다.

```sh
node scripts/heavy-run-queue.mjs run --kind gradle -- node scripts/run-gradle.mjs :migration-tool:cubridRecoveryDrill -PcubridDrillDriver=/absolute/path/to/JDBC-11.3.1.0050-cubrid.jar
```

2026-12-21, 2026-12-22, 2026-12-31에 위 [합성 복구 시험](../../migration-tool/src/test/java/nuri/migration/CubridRecoveryDrill.java)을 실행해 `CUBRID recovery PASS`를 확인했다. 1,001행 모의 읽기에서는 쓰기가 없었다. 501번째 행의 제약 오류 후 첫 500행과 체크포인트만 남았다. 오류를 고친 뒤 같은 실행을 재개하고 한 번 더 실행했을 때 모두 1,001행의 본문이 일치했고 대상 변조도 탐지했다. 실제 기관 데이터나 전환 승인은 검증하지 않는다.

## PostgreSQL 원천 사전 리허설

2026-12-17 기준 `postgres:17-alpine`(17.10)과 번들 JDBC 42.7.15로 아래 14개 시험 클래스의 73건을 확인했다. 어댑터·카탈로그 단위 시험 27건과 격리 통합 시험 46건이 통과했으며 건너뛴 시험은 없다.

기관 데이터에 접근하기 전에 원본 저장소에서 다음 묶음을 실행한다. Docker와 Testcontainers가 격리한 PostgreSQL 17을 쓰며 기관 접속 정보가 필요 없다.

```sh
node scripts/heavy-run-queue.mjs run --kind gradle -- ./gradlew :migration-tool:test \
  --tests '*PostgreSql*Test' \
  --tests '*EtlCrashRecoveryPostgresIntegrationTest' \
  --tests '*EtlPartialLoadRecoveryPostgresIntegrationTest' \
  --tests '*TargetEnvironmentBindingPostgresIntegrationTest' \
  --tests '*ReconciliationPostgresIntegrationTest' \
  --tests '*EtlPostgresCopyIntegrationTest' \
  --tests '*EtlGeneratedIdentityPostgresIntegrationTest' \
  --tests '*EtlSequenceResetPostgresIntegrationTest' \
  --tests '*EtlSplitMappingPostgresIntegrationTest' \
  --tests '*SourceAdapterCapabilityContractTest' \
  --rerun --warning-mode fail
```

Windows PowerShell에서는 줄 연결 문자 대신 한 줄로 실행하고 `./gradlew`를 `.\gradlew.bat`로 바꾼다. Docker Desktop의 `desktop-linux` 컨텍스트와 API 1.44를 쓸 때는 실행할 셸에서 `$env:DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine'`, `$env:DOCKER_API_VERSION='1.44'`를 설정한다.

`migration-tool/build/test-results/test`에서 실패·오류·건너뛴 시험이 없는지와 다음 결과를 확인한다.

| 확인할 경계 | 통과 조건 |
|---|---|
| 원천 가시성·대상 고정 | 스키마 접근 권한이나 카탈로그 조회 증거가 부족하면 진행을 막고, 같은 스키마와 이름을 가진 다른 인스턴스에 기존 승인을 적용하지 않는다. |
| 강제 종료·부분 실패 | 미완료 청크는 롤백되고 앞서 커밋한 청크는 유지된다. 새 프로세스에서 재개해 중복 없이 원천과 대사된다. |
| 적재 후 검증 | 생성 키·시퀀스와 후속 입력이 충돌하지 않고, 값 변조와 건수 차이는 대사에서 드러난다. |

기관 전환 판단에는 실제 서버·드라이버 버전, 읽기 권한, 원천 동결 시점, 대상 식별값과 승인된 매핑으로 수행한 리허설 증거가 별도로 필요하다. 격리 시험 통과 후에도 PostgreSQL은 `EXPERIMENTAL`·`MANUAL_ONLY`를 유지한다.

## 대상 고정과 승인

1. 소스 쓰기 중지, 대상 쓰기 중지, DB·첨부·암호화 키의 일관된 백업을 준비한다. 절차는 대상 온라인 애플리케이션 저장소의 [백업·복원 런북](backup-and-restore-runbook.md)(`docs/04-operations/backup-and-restore-runbook.md` — 독립 이관 제품에는 싣지 않는다)을 따른다. 그 런북의 백업·복원은 번들 PostgreSQL·첨부 볼륨 전용이므로 관리형·외부 DB(예: OCI)에는 번들 Compose 절차를 그대로 실행하지 않는다 — DB 는 기관이 승인한 DB 공급자 절차로, 첨부는 그 저장소의 절차로, 암호화 키는 그 시점의 key-id/version 을 기록해 기관 비밀 관리 절차로 따로 받고, 셋을 같은 시점의 한 세트로 묶어 둔다.
2. mapping의 source/target `endpointId`, run의 `runId`·`sourceNamespace`, JDBC 접속 위치를 확인한다. 업무 target은 `public.tb_example`처럼 스키마를 명시한다. 기본 허용 스키마는 `public`이며, 다른 스키마는 plan/load 양쪽에 같은 `--target-schemas=schema_a,schema_b`를 지정한다. 시스템 스키마와 `migration_control`은 업무 적재 대상으로 허용하지 않는다.
3. mapping 은 검토한 용어 매핑 원장에서 `mapping-generate` 로 만든다. plan·load 는 원장을 선언하지 않은 mapping 을 받지 않는다. **이관해야 할 데이터를 APPROVED_IGNORE 로 우회하지 않는다** — 이관 제외는 키로만 쓰거나 업무상 옮기지 않기로 사유와 함께 정한 컬럼에만 쓴다. 확정하지 못한 컬럼은 원장에서 정하거나, 표준 용어가 없으면 비표준 대상(U1)으로 확정하고, 의미를 끝내 정하지 못한 값은 외부 보관(ARCHIVE, 보존 기한과 `archive.personalData: acknowledged`)으로 정해 commit 의 같은 세션 보관 덤프로 남긴다([보관 덤프](../02-architecture/legacy-migration-tool-design.md#보관-덤프)). 외부 보관이 있으면 commit 은 저장소·승인 산출물·Git 작업 트리 밖의 `--archive-dir` 를 받아야 시작한다.
4. discover → plan → review → plan → validate를 수행한다. target digest는 실제 스키마, 허용 스키마 목록, 자격증명을 제외한 설정·연결 JDBC 위치, PostgreSQL cluster system identifier, DB OID·이름·기본 스키마에 결속된다. 이전 스키마 전용 digest의 plan은 재작성·재승인해야 한다. 계정/암호 회전은 위치 digest를 바꾸지 않는다.
5. load 직전에 실제 환경을 다시 조회해 승인 digest와 비교한다. 필요한 identity 조회가 거부되면 중단하며 약한 식별자로 대체하지 않는다. `pg_control_system()`은 클러스터 정보를 제공한다([PostgreSQL 17 문서](https://www.postgresql.org/docs/17/functions-info.html#FUNCTIONS-CONTROLDATA)). 물리 복제본은 같은 cluster identifier를 가질 수 있으므로 네트워크 위치·점검 창·접속 경로도 계속 고정해야 한다.
6. source adapter·driver·scope·변환 계약·실제 inventory 검증과 기존 `--ack-adapter`, `--ack-source-freeze` 조건도 충족해야 한다. `UNVERIFIED` vendor와 외부 driver의 commit 금지는 유지된다.

## 실행 결과와 중단 판정

load는 plan 옆에 `<plan filename>.load-<UUID>.json`을 만든다. 적재 시작 전 `STARTED`를 원자적으로 기록하지 못하면 쓰기를 시작하지 않는다. 검증 완료 후 `PASS`, 실패 후 `FAILED`로 갱신한다. 같은 run을 재개해도 실행 파일은 별도로 생긴다.

파일에는 승인·mapping·target digest, 모드, 시각, 테이블별 건수·검증 상태만 담는다. 접속정보, 행 값, checkpoint 키, 예외 원문은 담지 않는다. 프로세스 강제 종료나 저장 장치 장애로 `STARTED`가 남으면 **결과 미확정**이다. 파일의 `DRY_RUN/PASS`는 실제 적재 성공을 의미하지 않는다. 중간 chunk가 커밋된 상태에서 `FAILED`가 될 수 있다.

보관 덤프·격리 키 파일(ADR-0029 L3e)이 있는 commit 은 표의 파일을 최종 이름으로 옮길 때마다 `STARTED` 를 그때까지의 `archives`·`isolatedKeyExports` 로 다시 쓴다. load 가 강제로 끝나면(종료 신호·kill·메모리 부족·전원) 처리 중이던 표의 임시 파일(`.archive-*.tmp`·`.isolated-*.tmp`)과 0바이트 예약(`archive-*.jsonl`·`isolated-*.jsonl`)이 보관 디렉터리에 남는다 — 원시 값 조각이다. 다음 load 는 그런 파일이 있으면 시작하지 않는다. 그때는 (1) 남은 `STARTED` 실행 JSON 의 `archives`·`isolatedKeyExports` 에 실린 파일은 그 run 이 끝까지 옮긴 것이므로 SHA-256 을 대조해 기관 보존 정책대로 다루고, (2) 임시 파일·빈 예약과 어떤 실행 JSON 에도 없는 덤프(옮긴 직후 증거를 다시 쓰기 전에 끝난 것)는 미완성으로 보고 기관 폐기 절차로 지운 뒤, (3) 같은 run 으로 재개한다 — 재개는 덤프를 새 파일로 다시 쓴다. 남은 파일을 다른 디렉터리로 옮겨 검사를 피하지 않는다.

## 재개와 reconciliation

1. 소스·대상의 점검 창을 유지한다. 최초 승인 plan, 실행 JSON, 같은 `runId`·`sourceNamespace`를 보존한다. 새 run ID로 중복 삽입을 시도하지 않는다.
2. `migration_control.tb_migration_run`, `tb_migration_checkpoint`, `tb_migration_key_map`을 읽어 커밋 범위를 확인한다. 원시 키와 업무 값을 일반 로그나 Git에 복사하지 않는다.
3. 이미 커밋된 소스 행·대상 행·checkpoint를 변경하지 않는다. 실패한 미커밋 행의 데이터 오류만 권위 원천에서 수정한다. 스키마·mapping·변환 의미가 바뀌면 plan을 재작성·재승인한다. 행 변환 실패(`ROW_TRANSFORM_FAILED`)면 실패 행이 있던 chunk, 같은 테이블의 뒤 chunk, 그 뒤 테이블이 미커밋이다. 오류의 `row=N` 은 원천 정렬(`orderBy`/`orderByKeys`) 순서의 위치이고 값은 담지 않는다. 미매핑 코드는 codemap 에 승인된 대응을 더하고, 시각이 붙은 날짜는 원천을 고치거나 `date-truncate` 를 승인한 뒤 재개한다. 쓰기 단계 오류(`ATOMIC_WRITE_FAILED`·`ROW_RETRY_TRANSFORM_FAILED`·`TARGET_GENERATED_WRITE_FAILED`)도 같다 — 실패 행이 있던 chunk 전체, 같은 테이블의 뒤 chunk, 그 뒤 테이블이 미커밋이다. 오류의 `row=N` 은 처음 실패한 행이고 `SQLSTATE` 로 위반 종류(예: 23502 NOT NULL·23505 UNIQUE·23514 CHECK·23503 FK·22001 길이)를 구분한다. 원인을 고친 뒤 같은 run 으로 재개하면 그 chunk 부터 다시 쓴다. 격리 정지(`격리 상한 초과 … ISOLATION_CAP_EXCEEDED`, `격리하지 않음(…)`)도 그 chunk 부터 미커밋이다. 상한을 올리려면 원장 승인 예외를 사람이 고치고 mapping 을 다시 만들어 plan 을 재승인한다. 이미 커밋된 행이 새로 실패한 `ISOLATION_ON_DURABLE_ROW` 는 소스가 적재 뒤에 바뀐 것이므로 소스 freeze 부터 다시 확인한다. 격리한 컬럼이 시퀀스로 채번되는 키라 그 번호를 모르는 `ISOLATION_KEY_UNKNOWN` 은 원천의 키를 고치거나 그 컬럼의 승인 예외를 빼고 mapping·plan 을 다시 만든다.
4. 동일 run으로 load를 재개한다. 기존 checkpoint의 checksum·identity를 대조한 뒤 완료 행은 재사용한다. target INSERT와 checkpoint는 같은 트랜잭션으로 기록된다.
5. verifier의 target 실측 건수·checksum 대조와 load 안 대사([대사 증거](#대사-증거))가 `PASS`이고 run이 `COMPLETED`인지 확인한다. 키맵 부재·중복·행 변조·source checksum 차이는 실패다. 정상 재개를 위해 검증을 끄거나 checkpoint를 지우지 않는다.
6. 한 소스 표를 나눈 매핑(ADR-0029 L3c)은 매핑마다 따로 재개한다. 재개하는 run 의 매핑 id 와 그 id 의 대상 표를 바꾸지 않는다 — 바꾸면 load 가 시작 전에 `MAPPING_ID_CHANGED` 로 멈춘다. id 를 되돌리거나 새 run ID 로 처음부터 적재한다.
7. 대상의 제어 스키마(`migration_control`)를 이 도구의 버전으로 올려야 하면 load 가 시작 전에 `CONTROL_SCHEMA_UPGRADE_UNACKNOWLEDGED` 로 멈춘다. 진행 중인 run 이 없을 때 run 과 run 사이에 백업을 확인하고 `--ack-control-schema-upgrade`(기관 wrapper 는 `ackControlSchemaUpgrade: true`)로 올린다. 올린 뒤 같은 run 은 기존 checkpoint 를 기본 매핑으로 대조해 이어서 재개한다. 실행 JSON 의 `controlSchema` 가 적용 전후 버전을 남긴다. 공유 대상 DB 에 올리는 일은 별도 승인 경계다.
8. 조회 조인(ADR-0029 L3d)을 쓰는 매핑의 조회 표도 같은 source freeze 대상이다. 첫 실행 뒤 조회 표의 값이 바뀌면 재개가 `resume checkpoint/source checksum 불일치` 로 멈춘다 — 조회 표를 되돌리거나 새 run ID 로 처음부터 적재한다. `LOOKUP_FANOUT`·`LOOKUP_MISSING`·`LOOKUP_KEY_MISMATCH`·`LOOKUP_MISSING_CAP_EXCEEDED` 는 다른 행 변환 실패와 같이 그 chunk 부터 미커밋이다. 권위 원천에서 조회 표를 고치거나(중복 키·누락) `cardinality`·`maxMissing` 을 원장과 함께 다시 승인한 뒤 재개한다. `LOOKUP_KEY_UNIQUENESS_UNPROVEN` 은 행을 읽기 전에 멈춘 것이라 커밋된 행이 없다([조회 조인](../02-architecture/legacy-migration-tool-design.md#조회-조인adr-0029-l3d)).
9. 원천 값 읽기가 `LOCAL_TIMESTAMP_IN_ZONE_GAP`(JVM 기본 시간대에 없는 지역 일시 — 일광절약 간격)이나 `LOCAL_TIMESTAMP_READ_FAILED`(드라이버가 지역 일시를 주지 못함)로 멈추면 그 chunk 부터 미커밋이다([Oracle 원천 경계](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위)). 간격이면 고정 오프셋 시간대(`-Duser.timezone=UTC` 등)로 실행해야 한다. 같은 run 을 다른 JVM 시간대로 재개해도 되는지(이미 기록한 checkpoint checksum 과 맞는지)는 확인하지 않았다 — 앞 chunk 가 커밋됐으면 재개하지 말고 아래 전체 롤백 절차(승인 백업 복원) 뒤 고정 오프셋 시간대로 처음부터 적재한다. 처음부터 같은 시간대로 실행하면 이 절차가 필요 없다. `LOCAL_TIMESTAMP_READ_FAILED` 는 같은 driver 로 다시 실행해도 같으므로 driver 를 바꾸고 그 증거로 plan 을 다시 승인한다.
10. 대사(ADR-0029 L4)는 load 안에서 한다. 원천 집계 문장이 COUNT 전용으로도 실패하면 행을 읽기 전에 `SOURCE_AGGREGATE_FAILED(SQLSTATE=…)` 로(SQLSTATE 로 원천 권한·형 변환·세션 설정을 가른다), 대상 쓰기 세션의 `session_replication_role` 이 origin 이 아니면 그 표를 쓰기 전에 `SESSION_REPLICATION_ROLE_NOT_ORIGIN` 으로 멈춘다 — 원천 권한·형 변환이나 세션 설정을 고치고 같은 run 으로 재개한다. 공통코드 쓰기 전 게이트(`VALIDATE_BINDING_CODEMAP_REQUIRED`·`CODE_OUTPUT_NOT_ACTIVE`·`CODE_GROUP_ABSENT`)는 plan·load 가 행을 쓰기 전에 멈춘다 — 상세코드를 먼저 넣거나 원장·codemap 을 고쳐 plan 을 다시 승인받는다. 매핑 대상의 유일 인덱스가 이미 집행되지 않으면(`indisvalid`·`indisready` 거짓) plan·load 가 `UNIQUE_INDEX_NOT_ENFORCED` 로 멈춘다 — 인덱스를 다시 만든 뒤 plan 을 다시 승인받는다. 적재 뒤 대사가 FAIL 이면 run 은 `FAILED` 다. 원인을 고친 뒤 같은 runId 로 다시 load 한다. 쓴 행은 checkpoint 대조 뒤 건너뛰지만 원천 전체를 다시 읽고 대사를 다시 하므로 점검 창과 source freeze 가 다시 필요하다.

2026-09-15 `LocalDateTime` checksum 정규화는 JDBC `Timestamp`의 기존 영속 hash를 유지하지만,
이전 `T` 구분 표현의 `LocalDateTime` hash는 바꾼다([MySQL 값 타입 관측](readiness-followups.md#이관-mysql-후속-단계-실측)).
구현 digest가 바뀐 기존 plan은 재작성·재승인해야 한다. 이전 표현으로 기록한 checkpoint run의 자동 재개 호환성은
보장하지 않는다. 해당 run은 checkpoint·최초 승인·실행 파일을 보존하고 소스·대상·영속 hash를 별도로 대조해
reconciliation 절차와 재개 방법을 승인받는다. plan 재승인만으로 기존 checkpoint가 호환된다고 판단하거나
checkpoint 삭제·checksum 검증 해제로 우회하지 않는다.

[PostgreSQL 복구 회귀 테스트](../../migration-tool/src/test/java/nuri/migration/EtlPartialLoadRecoveryPostgresIntegrationTest.java)는 501행 중 첫 500행 커밋 후 실패, 실패 행 수정, 같은 run 재개, 중복 없는 재실행과 대상 변조 탐지를 실행한다. 레거시 숫자/UUID 키의 검증 파라미터는 PostgreSQL이 실제 컬럼 타입으로 해석하도록 바인딩하며, typed 복합키는 기존 JDBC 타입을 보존한다.

[프로세스 종료 회귀](../../migration-tool/src/test/java/nuri/migration/EtlCrashRecoveryPostgresIntegrationTest.java)는 별도 JVM을 실제로 종료한 뒤 같은 run을 재개한다. 격리 PostgreSQL의 1,501행·30MB 초과 text/bytea, 500행 체크포인트와 128MiB 자식 JVM 힙으로 재개·무중복·변조 탐지를 확인했다. 이 테스트의 실행과 PIT에는 `migration.drill.classpath`가 필요하며 [모듈 빌드](../../migration-tool/build.gradle)가 각각 주입한다. 운영 규모나 다른 vendor의 Blob/Clob까지 검증했다는 의미는 아니다([2026-09-10 검증 범위](readiness-followups.md#이관-프로세스-종료와-큰-필드)).

## 전체 롤백과 cutover

아래 문단은 벤더별 실측의 요지다. CUBRID는 [합성 복구 재현](#cubrid-합성-복구-재현)에서 다룬다. 벤더별 구현 상태와 load 경계의 표는 [이관 도구 설계](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위)에 있고, 실측 기록 원문과 남은 범위는 원본 저장소의 `docs/04-operations/readiness-followups.md` 와 [GAP-MIG-001](../../.agent/memory/known-gaps.md)에 있다.

Oracle 후속 단계의 실제 경계는 [2026-09-15 실측](readiness-followups.md#이관-oracle-후속-단계-실측)을 따른다.
명시한 local owner의 테이블·컬럼·기본키 범위에서 승인 plan·validate·dry-run과 직접 엔진의 BLOB/CLOB
내용 적재·checksum·오류 행 재개를 확인했다. 지원 범위·값 크기 제한·프로세스 종료 시험은 해당 실측 문서를 따른다.
Oracle `UNVERIFIED`와 외부 driver의 공개 commit 차단은 유지한다. owner 가시성 증명은 SELECT-only 권한이나
SCN 스냅샷 증명이 아니며, 실제 버전·driver별 자격과 운영 승인을 별도로 확보해야 한다.

MySQL의 경계는 [MySQL 후속 실측](readiness-followups.md#이관-mysql-후속-단계-실측)을 따른다.
MySQL 8.4.11·Connector/J 26.7.0의 직접 엔진에서 1,001행·LONGBLOB/LONGTEXT 합계 152MiB를
최대 힙 128MiB JVM의 500·504 영속 checkpoint에서 강제 종료하고 재개·재반복·전체 본문·변조 탐지를 확인했다.
MySQL 전용 LONGVARCHAR/LONGVARBINARY의 값·행 제한과 원천 cursor/sentinel의 차이는 해당 실측에 둔다.
이 결과는 모든 허용 크기의 힙 상한이나 운영 처리 시간을 보장하지 않는다. 단일 InnoDB REPEATABLE READ와
operator freeze 확인을 사용하며, 재시작 사이의 동일 snapshot이나 운영 cutover를 자동 증명하지 않는다.
공개 workflow/배포 CLI의 최종 결과는 실측 문서를 확인한다. MySQL `UNVERIFIED`와 isolated 외부 driver의
공개 COMMIT 차단은 유지한다. MariaDB·SQL Server·Tibero의 자격은 각각 별도로 검증한다.

MariaDB의 별도 경계는 [MariaDB 후속 실측](readiness-followups.md#이관-mariadb-후속-단계-실측)을 따른다.
2026-09-15~16 MariaDB 11.4.13·Connector/J 3.5.10·PostgreSQL 17.10의 직접 엔진에서
152MiB LONG을 최대 힙 128MiB JVM으로 읽고 500·504 checkpoint에서 강제 종료한 뒤 새 JVM으로
재개·재반복·전체 본문 hash·변조 거절을 확인했다. 실제 bootJar의 승인 workflow는 dry-run까지 확인했다.
인접 DB 컬럼 혼입은 실제 DB에서 재현한 뒤 schema pattern escape와 catalog·schema·table 대조로 막았다.
고정 image digest, 회차별 시험 수와 수정 전 red·수정 후 green 증거의 정본은 위 실측 문서다.
기본 CATALOG metadata 탐색을 승인 가시성으로 승격하지 않는다. 명시적 `useCatalogTerm=SCHEMA`의
`getCatalog()=def`·`getSchema()=<DB>`와 직접 DB SELECT·활성 role 없음의 좁은 범위만 증명한다.
원천 SQL 이름은 `table` 또는 `DB.table`이며 3단 이름은 차단한다. LONG 값·행·페이지 제한은 전체 힙 상한이 아니다.
positive fetch1의 ResultSet을 Statement보다 먼저 닫는 순서를 유지한다. MariaDB 3.5.10 공식 소스의
SQL_SELECT_LIMIT 적용과 byte 기준 조기 close의 추가 드레인 I/O는 작은 fixture의 Rows_sent 관측과 구분한다.
이번 보완의 영향받은 MariaDB 가시성·workflow와 공통 단위 경계·compile, 변경 5개 클래스의
scoped Delta PIT가 통과했다. 최신 영향 검사와 기존 Oracle/MySQL 실측의 범위는 위 실측 문서에서 구분한다.
MariaDB **UNVERIFIED**와 공개·isolated 외부 driver COMMIT 차단은 유지한다. 최대 허용 LOB·GB/TB 규모·처리량,
수동 freeze의 운영 이행·재시작 snapshot·cutover·전체 백업 복원을 이번 합성 시험으로 승인하지 않는다.

SQL Server의 별도 경계는 [SQL Server 후속 실측](readiness-followups.md#이관-sql-server-후속-단계-실측)을 따른다.
SQL Server 2022 16.00.4295·Microsoft JDBC 13.6.0.0·PostgreSQL 17.10에서 실제 DB 시험 47개의 개별 통과를 확인했다.
직접 엔진은 MAX 물리 저장량 144MiB·PostgreSQL 내용 152MiB를 최대 힙 128MiB JVM의 500·504 checkpoint에서
강제 종료한 뒤 재개·재반복·전체 SHA-256·무중복·변조 거절을 확인했다. 공개 workflow·배포 CLI는 dry-run까지다.
공개 가시성은 현재 비시스템 DB의 sysadmin·dbo 관계형 범위만 증명하며 최소권한 계정 자격은 미검증이다.
실제 READ_ONLY DB의 물리 증거로 preflight를 통과해도 JDBC 신호 false·privilege 경고·ack/freeze 조건은 유지한다.
SQL Server **UNVERIFIED**와 isolated 외부 driver COMMIT 금지는 유지한다. MAX 상한·adaptive fetch1 시험은
전체 힙 보장·GB/TB 규모·snapshot·운영 cutover·전체 백업 복원을 승인하지 않는다. Oracle 19c 는 19.3 EE 에서 직접 엔진·승인 workflow DRY_RUN·JVM 종료 복구·배포 bootJar 를 실측했고
([Oracle 19c 실측](readiness-followups.md#이관-oracle-19c-후속-단계-실측), 2026-09-16) UNVERIFIED 공개 COMMIT 은 거절된다.
Tibero 는 유효 라이선스가 없어 기동하지 못했다 — 승인된 설치 매체·사용 허가와 driver·접속 설정을 확보한 뒤 별도로 검증한다.

부분 커밋을 일반 SQL `ROLLBACK` 한 번으로 되돌릴 수 없다. target의 업무 데이터를 자동 DELETE하거나 checkpoint만 제거하지 않는다. 재개가 불가능하면 승인된 **이관 전 DB·첨부·키 백업 세트**를 별도 격리 대상에 복원하고 무결성을 검증한다. 복원과 검증의 절차는 대상 온라인 애플리케이션 저장소의 백업·복원 런북(`docs/04-operations/backup-and-restore-runbook.md`, 번들 PostgreSQL·첨부 볼륨 전용)을 따른다. 관리형·외부 DB 이면 DB 는 기관이 승인한 DB 공급자 절차로, 첨부는 그 저장소의 절차로, 암호화 키는 백업 시점의 key-id/version 에 대응하는 기관 비밀 관리 절차로 각각 복구하고, 셋이 같은 백업 시점의 세트인지(DB 가 가리키는 첨부가 있고 그 키로 암호문이 풀리는지) 확인한 뒤에만 전환한다 — 이 런북은 복원할 세트와 전환 조건만 정한다. 운영 접속 전환은 복원 검증·동일 버전 앱 확인·명시적 운영 승인 후 수행한다.

cutover 조건은 오류 0, source/target 행·checksum reconciliation 통과, load 안 대사 통과(아래 [대사 증거](#대사-증거)), FK/제약·첨부/키 검증, 승인된 서비스 smoke 통과다. 행 수는 **소스 행 = 대상 행 + 원장 상한 안의 승인 격리**여야 한다(ADR-0029 L3b, [예외 행 격리](../02-architecture/legacy-migration-tool-design.md#예외-행-격리)) — 실행 JSON 의 표마다 `isolated` 와 `isolations`(원장 행·컬럼·위반·행 순번)가 원장 승인 예외와 맞는지 확인한다. 격리한 행은 처리를 끝냈거나(원천을 고쳐 같은 run 으로 다시 적재) 키를 반출했어야 한다 — commit 은 격리 행마다 정렬 키 원값·순번·위반을 보관 디렉터리의 격리 키 파일로 반출하므로, 실행 JSON 의 `isolatedKeyExports` 가 격리한 표마다 있고 행 수가 `isolated` 와 같은지 본다(값·키는 실행 JSON 에 없다). 외부 보관이 있으면 실행 JSON 의 `archives` 에 선언한 덤프마다 파일 이름·행 수·SHA-256 이 있고 덤프 행 수가 그 표의 조회 수와 같아야 하며, 그 파일이 기관이 정한 위치·접근 통제 아래 실제로 있고 SHA-256 이 맞는지 확인한다. 덤프나 격리 키를 지우거나 다른 run 의 것으로 바꾸지 않는다. `keymapRetention` 이 있으면 keymap(`migration_control.tb_migration_key_map`)을 그 보존 기한(덤프의 가장 늦은 retainUntil)까지 지우지 않는다 — 덤프의 키를 대상 행과 다시 잇는 유일한 대응이다. 이관해야 할 데이터를 이관 제외(APPROVED_IGNORE)로 돌려 격리·보관 조건을 피하지 않는다. 격리 순번은 소스 freeze 를 전제로 하므로 순번으로 행을 찾을 때까지 소스를 바꾸지 않는다. 격리한 행을 가리키는 자식(물리 FK 없이 키를 복사하는 표) 가운데 같은 mapping 이 적재하는 자식은 그 mapping 의 `verify.references` 로 선언해 대사가 세게 한다. 선언은 부모와 자식이 모두 같은 mapping 의 대상일 때만 받으므로, 이관하지 않는 표나 다른 mapping 이 적재하는 자식(이 run 밖의 참조)은 도구가 찾지 못한다 — 종전처럼 기관 환경에서 읽기 전용 `NOT EXISTS` 쿼리로 고아를 대사한다. 선언 대신 `verify.referencedBy: none` 을 두었으면 그 사유가 맞는지와 `orphanCandidates` 건수를 업무 소유자가 확인한다. 원본 키를 쓴 시퀀스의 재설정은 적재·재설정하는 동안 온라인 앱이 대상 table·시퀀스를 쓰지 않는다는 전제에 기대며 도구가 강제하지 않는다 — 온라인 쓰기를 막은 창에서 적재하고, 트래픽을 열기 전에 실행 JSON 의 `sequenceResets` 가 모두 오류 없이 끝났는지 확인한다. `nullify` 를 선언한 매핑은 실행 JSON 의 `nullified`(대상 테이블·컬럼별로 NULL 로 바꾼 행 수, ADR-0029 L3a-1)가 업무가 예상하고 승인한 수와 맞는지 확인한다 — 상한 안이면 도구는 멈추지 않으므로, 바꾼 행 수가 승인 근거와 맞는지는 사람이 본다. 실패하면 트래픽을 열지 않고 기존 서비스를 유지하거나 승인된 백업으로 복구한다. CDC·임의 upsert·자동 역방향 DML은 지원 범위가 아니다. 운영 규모·지원 DB 버전·LOB·최소권한·장애 전환 실증은 별도 채택 증거가 필요하다.

### 원천별 복구 기록

도입 기관의 승인된 보관소에 원천·버전·드라이버 조합별로 다음 표를 작성한다. 합성 시험과 기관 리허설은 각각 구분해 기록한다. 실제 값이나 접속 정보는 넣지 않고 증거 문서의 식별자를 쓴다.

| 시점 | 남길 증거 | 대조 방법 |
|---|---|---|
| 적재 전 | 원천과 대상 버전, 매핑 판본, 원천 동결 확인, 기준 백업과 승인 기록 | 같은 입력과 백업으로 재개·복원하는지 확인한다. |
| 중단 직후 | 마지막 확정 묶음과 확정 행 수, 중단 시각, 미확정 묶음의 잔존 행 수 | 미확정 묶음이 롤백됐는지 확인한다. |
| 재개 후 | 원천·대상·승인 격리 건수, 중복·누락 건수, 대사 보고서와 미검사 항목 검토 결과 | 매핑별 건수와 체크섬을 대조하고 재실행해도 행 수가 늘지 않는지 확인한다. |
| 전체 복원 후 | 기준 백업 식별자, 복원 시작·종료와 서비스 확인 시각, 첨부·키·업무 확인 결과 | 복원본과 적재 전 기준을 대조하고 DB 복원 시간과 서비스 복구 시간을 구분한다. |

### 대사 증거

ADR-0029 L4 부터 load 는 적재 뒤 대사를 지나야 PASS 다([설계](../02-architecture/legacy-migration-tool-design.md#대사adr-0029-l4-d2)). cutover 근거로 쓰는 COMMIT 실행 JSON 은 형식 5 이상이고 `reconciliation` 이 있어야 한다 — 형식 4 이하이거나 `reconciliation` 이 없으면 대사를 지나지 않은 적재다. 다음을 확인한다.

- `replicationRole` 이 `ORIGIN` 이다.
- `mappings[].status`·`references[].status`·`uniqueIndexes[].status`·`codeSets[].status` 에 `FAIL` 이 없다. load 가 PASS 면 없다.
- `NOT_COVERED`(`mappings[].notCovered`·`checks[].status`·`uniqueIndexes[].status`), `codeSets` 의 `UNRECONCILED`, `orphanCandidates` 는 load 를 막지 않는다. 업무 소유자가 확인하고 서명한다. `codeSets` 의 `RECORDED`(표시 바인딩) 가운데 `missingRows`·`inactiveRows` 가 0 이 아니거나 질의 실패 사유(`CODE_SET_QUERY_FAILED`)가 붙은 것도 같다 — 화면에 이름이 비는 코드다. `UNRECONCILED` 컬럼의 값은 [비데이터 객체 이관 가이드](../03-guides/legacy-non-data-migration-guide.md#63-공통코드)의 Q-C2 로 읽기 전용 확인한다. `orphanCandidates` 가 0 이 아니면 그 자식 컬럼이 정말 격리 키를 가리키는지 보고, 가리키면 원천을 고쳐 다시 적재하거나 참조를 선언한다.
- `references[].proofNote` 를 본다. `origin` 이 `PHYSICAL` 이고 `method` 가 `SCANNED` 이며 메모가 `TRIGGER_NOT_ENABLED`·`CATALOG_ROW_CHANGED`·`REPLICATION_ROLE_UNPROVEN` 이면 RI 트리거나 세션 설정이 적재 중 집행되지 않았다는 뜻이다 — 고아가 0 이어도 컷오버 전에 트리거·제약 상태를 바로잡거나 서명한다. `PRIOR_EXECUTION_ROWS` 는 재개한 run 이라 고아를 센 것이다. `method` 가 `PROVEN` 이고 메모가 `NOT_VALIDATED` 이면 이번 run 의 쓰기는 증명됐지만 `NOT VALID` FK 라 그 전부터 있던 행은 검사되지 않았다 — `VALIDATE CONSTRAINT` 나 읽기 전용 `NOT EXISTS` 쿼리로 확인하고 서명한다.
- 물리 FK 를 증명하지 못하면 대사가 매핑 대상과 그 FK 의 부모 표를 읽는다. 매핑하지 않은 부모 표도 읽으므로 이관 역할에 그 표의 `SELECT` 가 필요하다 — 없으면 `REFERENCE_QUERY_FAILED(SQLSTATE=42501)` 로 FAIL 이다.
- `codeSets` 의 `groupAbsent`(표시 전용 그룹의 머리가 대상에 없음 — 예: 참조 데이터를 아직 넣지 않은 대상의 COM009)와 `deferred`(같은 run 이 공통코드 표를 적재함)는 사유를 기록한다.
- `SOURCE_ROWS` FAIL 은 원천이 읽는 동안 바뀌었다는 신호다 — READ COMMITTED 원천은 집계와 본 읽기가 다른 문장이다. source freeze 를 다시 확인한다.

대사가 FAIL 이면 트래픽을 열지 않는다. 원인(공통코드 등록, 원천 정정, 참조 선언)을 고친 뒤 같은 runId 로 다시 load 한다 — 비용은 위 재개 절 10번과 같다. 대사를 끄는 옵션은 없다. 실행 JSON 에는 검사 이름·결과·건수·사유 코드만 있고 값·합·키는 없으므로, 값 확인은 기관 환경에서 읽기 전용 쿼리로 한다.
