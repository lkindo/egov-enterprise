# 거버넌스 검토 수명과 기관 도입 가이드

일반 검토 일정이 지나도 동일한 코드·정책 계약은 같은 결과를 낸다. 정기 검토 상태는 실제 시계로 별도 보고하고, 기관 배포·이관은 해당 제품과 환경의 승인 원장으로 확인한다. 결정 정본은 [ADR-0018](../02-architecture/decisions/ADR-0018-governance-review-lifecycle-and-adoption.md)이다.

## 1. 세 가지 판정

| 판정 | 대상과 기준 | 실패·후속 작업 |
|---|---|---|
| 기술 계약 | 현재 소스, 정책, exact census, 승인 근거 | 실제 위반·변조·drift는 기존 기술 CI에서 실패 |
| 정기 검토 최신성 | 기록된 `reviewBy`·`checkBy`와 현재 시각 | 예정·기한 경과·미완료를 보고하고 책임자가 후속 검토 |
| 기관 사용 승인 | 제품·프로필·환경, 현재 scope digest, 통제별 evidence, 유효기간 | 미승인·대상 불일치·근거 오류·만료는 기관 preflight 실패 |

일반 일정은 URL-state census·승인 부류, route capabilities, UI quality, KRDS 매핑, 화면 용어를 다룬다. 기존 날짜와 검토자·근거는 보존하며 생성 명령이 날짜를 오늘로 바꾸거나 미검토 항목을 승인하지 않는다. 날짜 형식·검토 시점과의 순서·소유자·UI quality의 기록된 90일 상한, KRDS 매핑과 화면 용어 계약 규범의 검토 시점 기준 120일 상한은 기술 계약에서도 필요하다.

E2E shard 실행시간 profile의 120일 최신성도 정기 보고의 `performanceEvidence`에서 추적한다. 오래된 측정만으로 shard 계획이나 기술 CI를 중단하지 않는다. 성공 실행 provenance, 실제 spec 모집단, 양수 duration과 미래 시각 금지는 계속 검사한다. 오래된 값으로 계획한 shard의 균형이 현재 성능을 증명하는 것은 아니다.

SAST·ZDM·skip waiver 등 실제 예외의 기한과 인증 토큰·세션 수명은 이 변경의 대상이 아니다. 일반 일정과 같은 필드 이름을 쓴다는 이유로 다른 정책의 날짜 검사를 끄지 않는다.

## 2. 검토 상태 확인

저장소 루트에서 실행한다.

```bash
npm run review:status
npm run review:migration
```

`review:status`는 온라인 제품의 검토 상태를 JSON으로 출력한다. `review:migration`은 독립 이관 도구 범위를 보고하며 UI 검토를 도입 조건으로 가져오지 않는다. 두 이름은 원본 저장소의 것이다 — 독립 이관 제품에서는 `npm run review:status` 가 이관 도구 범위를 보고한다. `sourceScope`는 `{product, profile, fileCount, digest}`를 제공한다. 보고는 현재 자료의 최신성을 드러내는 절차이며 일반 일정 경과만으로 기술 CI나 이미 실행 중인 화면을 중단시키지 않는다.

생산 저장소의 [예약 워크플로](../../.github/workflows/governance-review.yml)는 코드 변경이 없는 기간에도 같은 보고를 실행한다. 생산 저장소의 required `secret-scan` 보고 step·artifact도 같은 자료를 제공하며 기존 required context 6개를 유지한다. 이 예약 작업은 생성물에서 자동 활성화되지 않는다. 기관은 보고 일정과 배포 직전 검사를 자기 환경에 연결하고, 유효기간과 실제 사용 대상을 아래 preflight에서 다시 확인한다.

각 검토일은 해당 날짜를 포함한다. URL census·승인·route·화면 용어·KRDS는 UTC의 다음 날 00:00부터, UI quality는 Asia/Seoul의 다음 날 00:00부터 `overdue`다. 30일 이내 예정은 `due-soon`으로 구분한다. 형식 오류나 검토 모집단 소실은 보고 오류다.

온라인 제품의 요약은 기한이 지났거나 30일 안에 도래하는 URL census 기록 수와 승인 부류 수를 따로 표시한다. 전체 원장의 미승인 항목 수(`unapprovedItems`)와 해당 기록 수(`unapprovedRecords`)는 한 기록에 여러 항목이 있으면 다르다. JSON의 `urlState.unapprovedByClass`는 항목을 이름으로 묶고 부류가 없으면 `unclassified`로 센다. 항목을 식별하지 못하고 상태가 없다는 근거도 없는 기록은 `opaqueRecords`로 따로 검토한다. 승인은 [기록 ID까지 대조](#6-코드정책이-바뀔-때)한다.

검토할 때는 `maintenance.entries`의 `overdue`와 `due-soon`을 원장·기한별로 모은다. URL 상태는 이미 승인된 부류인데 기록 ID가 범위 밖인 항목부터 확인하고, 나머지 미승인 항목과 판독할 수 없는 기록을 구분한다. 기존 승인과 상태 부재의 근거도 재확인한다. 검토한 범위만 원장에 반영하고 근거가 부족한 건은 보류 사유와 재개 조건을 남긴다. E2E 실행시간 재측정일은 별도 `performanceEvidence.remeasureAt`에서 확인한다.

보고의 `technicalValidation`은 `not-executed`이며 기술 테스트 실행을 대신하지 않는다. 기관 preflight의 `approvalEnvelopeValid`도 제출 원장의 정합 판정이다. `liveEnvironmentVerified: false`를 유지해 실제 환경 검증과 구분한다.

기한이 지난 항목은 소유자가 관련 소스·정책·운영 환경과 근거를 다시 검토한다. 검토한 범위와 결과를 기록한 뒤에만 일정·근거를 갱신한다. 미검토 상태와 `unmeasured`는 그대로 둘 수 있으며, 그것이 안전·측정 완료 판정으로 승격되는 것은 아니다. 일괄 날짜 연장이나 hash 재계산은 승인 행위가 아니다.

## 3. 온라인 제품의 기관 도입

기본 원장은 [adoption-review.json](../../config/governance/adoption-review.json)이며 `status: pending`으로 제공한다. 제품은 `online`, 프로필은 `core`·`collaboration`·`demo`·`custom` 중 실제 산출물과 같아야 한다. 원본 제품의 승인 이력이 도입 기관 환경의 승인까지 대신하지 않는다.

| 필드 | 기록할 내용 |
|---|---|
| `status` | 기본 `pending`. 기관이 아래 필드와 통제별 근거를 실제로 검토·승인한 뒤에만 `approved` 로 바꾼다 — `approved` 가 아니면 기관 preflight 는 실패한다 |
| `environmentId` | 기관에서 구별 가능한 실제 대상 환경 식별자 |
| `owner` | 검토 결과에 책임지는 명명된 사람 또는 책임 역할 |
| `reviewedAt` | 실제 검토한 과거 UTC 시각 (`Z` 접미사) |
| `validUntil` | 해당 환경 사용 승인의 UTC 유효기간; 이 시각부터 기관 preflight 실패 |
| `scopeDigest` | `review:status`의 `sourceScope.digest`; 현재 제품·프로필의 소스·정책 범위 |
| `evidence` | 통제마다 `{control, path, sha256}` 하나씩; 경로는 저장소 내부의 실제 근거 파일 |

온라인 통제는 다음 아홉 가지다.

| control | 검토 내용 |
|---|---|
| `data-classification` | 실제 업무 데이터, 허용 URL 상태·검색 안내·입력 목적, 기관의 노출 허용 범위 |
| `authorization` | 실제 그룹·기능·메뉴·객체 접근과 허용/거부 결과. 배포 시점의 앱 버전과 구 권한 writer의 종료, 그 뒤의 로그인·복수 그룹·권한 회수·메뉴 동작을 함께 확인한다 — DB 적용만으로는 증명되지 않는다. `NOTICE_EDIT`·`FAQ_EDIT`·`BOARD_PIN`·`DWORK_READ`·`DWORK_RETRY`·`MFA_RECOVER`·`CMS_PURGE`는 기본 그룹이 없어 자동 배정되지 않는다(ADR-0025, `BOARD_PIN`은 ADR-0040, `CMS_PURGE`는 ADR-0042 — 파기를 처리하는 동안만 주고 회수한다). 특히 공지·FAQ 게시판 쓰기는 배정 전까지 관리자도 거부되므로, 새 앱 배포 뒤 담당 그룹을 정해 배정하고 같은 트랜잭션에 변경 이력을 남긴다(먼저 넣으면 구 앱이 모르는 권한 코드로 그룹 저장을 거부할 수 있다). 재사용 생성물은 권한 카탈로그를 구성 코드로 투영한다. 이미 운영 중인 DB 에 다시 생성한 소스를 배포할 때는 구성 밖 OPERATION 배정이 남았는지 먼저 확인하고, 남았으면 배포 전에 정리하고 변경 이력을 남긴다 — 남겨 두면 그 그룹 사용자의 권한 스냅숏이 모르는 코드로 인증을 막는다(업그레이드 키트 선행 조건). 보호 계정 MFA 강제(`MFA_REQUIRE_PROTECTED`, 앱 기본 꺼짐 · 운영 오버레이 기본 켜짐) 상태와 복구 준비(`MFA_RECOVER` 담당·대체 담당 배정, 본인확인 절차, 암호화 키 백업, 복구코드 보관)를 이 환경에서 함께 확인한다. 끄고(`false`) 있으면 등록 유예·단계 적용 계획과 그 사유를 근거에 남긴다([ADR-0025](../02-architecture/decisions/ADR-0025-enterprise-completeness-and-durable-operations.md), [ADR-0054](../02-architecture/decisions/ADR-0054-production-overlay-mfa-default-and-preflight.md), [MFA 운영](../04-operations/mfa-operations.md#키-회전백업운영-적용)) — 키 없이 켜면 배포 스크립트와 앱이 기동을 거부하므로 앱 템플릿 기본값은 켜지 않고 운영 오버레이에서만 기본 강제한다. 이 확인은 검토자의 절차이고, 도입 검증기는 근거의 내용까지 심사하지 않는다 |
| `request-logging` | 프록시·WAF·앱·분석 도구의 수집 필드, 검색어 복제·보존·접근 정책 |
| `accessibility` | 기관 화면·사용자·지원 환경의 접근성 및 필요한 수동 평가 |
| `backup-recovery` | 실제 백업 세트의 존재와 접속 토폴로지, 목표 RTO/RPO, 운영 규모 restore drill과 복원 후 앱 smoke 결과. 템플릿 권장 시작값·훈련 도구·기록 양식은 [백업·복원 런북 §4·§5](../04-operations/backup-and-restore-runbook.md#4-주기보존rtorpo--템플릿-권장-시작값)에 있다 — 시작값은 승인 값이 아니다 |
| `crypto-lifecycle` | 이 환경의 암호 자재 상태 — 노출 가능했던 자격의 회전·폐기 완료, 그리고 레거시 password hash·이전 키 암호문의 read-only census와 호환 adapter 처분 판단 |
| `attachment-operations` | 이 환경의 첨부 운영 증거 — 도메인 참조 생성 actor 와 파일 마스터 원 업로더를 대조하는 read-only aggregate provenance census(원시 값·식별자 비노출) 결과, 정기 첨부 점검(03:15 Asia/Seoul)의 실제 실행·영속 볼륨·INCOMPLETE/FAILED 경보·파기 전후 결속, 그리고 삭제(`useYn='N'`)된 게시글과 그 첨부의 보존·파기 정책(복구 창·감사 보존 의무·용량 — 원본은 파기하지 않는다) |
| `operational-assurance` | 운영 규모 부하 시험 결과, NVD 전량 의존성 검사의 triage·SLA 운영 증거, 인증된 admin 컨텍스트의 ZAP 결과와 판정 |
| `execution-artifacts` | 실제 실행 descriptor의 경로와 SHA-256; 배포할 API·프런트 이미지 digest를 명시 |

⚠ `backup-recovery`·`crypto-lifecycle` 두 통제는 2026-09-21 에 공용 gap 인덱스에서 이전했다. 원본 저장소에는 운영 환경이 없어 그 증거를 만들 대상 자체가 없다 — 의무의 수신자가 원본이 아니라 채택 기관이기 때문이다. 원본에서 닫히지 않았다는 사실이 채택 환경에서 면제된다는 뜻은 아니다.

⚠ 자격·키의 **값**은 근거 파일에 적지 않는다. 회전 수행 사실·대상 범위·관측 시점만 남기고, 값은 기관의 비밀 관리 경로에 둔다.

근거 파일에는 대상·검토 범위·결과·관측 시점과 필요한 후속 작업을 남긴다. 비밀·개인정보·원시 운영 로그는 넣지 않는다. 파일의 SHA-256은 내용 결속을 확인할 뿐, 검토 내용의 적절성이나 작성자의 신원을 자동 증명하지 않는다.

실제 원장을 검토·작성한 뒤 온라인 제품 저장소에서 대상 환경을 명시해 확인한다(독립 이관 제품에서 같은 이름의 명령은 이관 원장을 본다 — §4).

```bash
npm run review:adoption -- --environment institution-staging
```

`institution-staging`은 명령 형식의 예시이므로 기관의 실제 `environmentId`로 바꾼다. 기본 `pending` 원장을 그대로 실행하면 실패하는 것이 정상이다. 빈 소유자·미래 검토 시각·누락/중복 통제·범위 digest 불일치·근거 파일 변경·유효기간 만료도 실패한다.

프로필은 실제 생성 산출물 metadata에서 확인한다. 원본 demo에 `--profile core`만 지정해 검증 범위를 줄일 수 없다. 기관용 core·collaboration을 검토하려면 해당 프로필을 먼저 생성하고 그 디렉터리에서 실행한다. 직접 CLI가 필요하면 `node scripts/governance-review.mjs --product online --mode adoption --environment institution-staging`를 사용한다.

이 명령은 원장 정합만 확인한다. 실제 배포 직전에는 아래 실행 진입점을 사용한다. 참조 프레임워크의 CI·릴리스는 임의 기관의 `pending`을 전역 차단 조건으로 사용하지 않는다. 개발·빌드 가능 여부와 기관 운영 승인 여부는 별도 결과다.

### 3.1 기관 실행 진입점

[adoption-execute.mjs](../../scripts/adoption-execute.mjs)는 기관 원장과 실행 대상을 먼저 확인하고 제품의 기술 검증을 실행한 뒤, 같은 원장·소스·대상·유효기간을 다시 확인한다. 기본 명령은 검사만 한다.

```bash
npm run adoption:check -- --execution config/governance/execution.json --environment institution-staging
```

기관이 작성하는 `execution.json`의 온라인 예시는 다음과 같다. 꺾쇠 안의 값은 실제 registry의 이미지 digest로 바꾼다. 온라인 실행은 해당 프로필의 `reusable-base-lock.json`이 있는 생성물에서만 허용한다.

시작 파일은 [online-execution.example.json](../../config/governance/online-execution.example.json)을 복사한다.
빈 예시는 승인된 실행물이 아니며 실제 값을 채우고 기관 검토를 받아야 한다.

```json
{
  "schemaVersion": 1,
  "product": "online",
  "profile": "core",
  "environmentId": "institution-staging",
  "dbMode": "bundled",
  "images": {
    "api": "registry.example.org/institution/api@sha256:<실제 64자리 digest>",
    "frontend": "registry.example.org/institution/frontend@sha256:<실제 64자리 digest>"
  },
  "releaseManifest": {
    "path": "execution/release-manifest.json",
    "sha256": "<승인된 완성 manifest 원본 바이트의 64자리 SHA-256>"
  }
}
```

`"dbMode"` 는 선택 필드이며 생략 시 기본값은 `"bundled"` 다. 기관이 외부 관리형 PostgreSQL DB(`DEPLOY_DB_MODE=managed`)로 배포하려면 승인 전에 `"dbMode": "managed"` 를 명시해 원장 검토·해시 바인딩을 받아야 한다(PostgreSQL 외 벤더 projection 산출물은 `"bundled"` 만 허용한다). 기관 승인 원장의 `execution-artifacts` evidence는 이 descriptor의 정확한 경로·원본 바이트 SHA-256을 가리켜야 한다. `releaseManifest`는 승인된 두 이미지 발행을 완료한 manifest의 저장소 내부 경로와 원본 바이트 SHA-256이며, 그 두 digest는 `images`와 같아야 한다. manifest 없는 과거 descriptor는 자동 변환하지 않고 재검토 대상으로 차단한다. 같은 태그의 내용 변경을 허용하지 않도록 이미지 태그 대신 digest를 사용한다. descriptor·manifest 변경·기술 검사 실패·검사 중 근거 변경·기관 승인 만료·`DEPLOY_DB_MODE` 불일치는 최종 실행을 차단한다.

승인된 실제 배포를 시작할 때만 같은 명령에 `--execute`를 추가한다. 온라인은 검토된 manifest 경로와 두 image ref를 `scripts/deploy.sh`에 전달한다(jq 필요). 이관은 아래 ADR-0008 load 진입점으로 연결한다. 명령을 직접 우회할 수 없는 운영 권한·파이프라인 구성은 기관의 책임이며, 이 wrapper의 통과는 외부 인가·로그·접근성의 실측 완료 판정이 아니다.

## 4. 독립 migration-tool 도입

기술 검증은 UI 없는 모듈 경로로 실행한다.

```bash
npm run verify:migration
```

이 명령은 원본 저장소의 이름이며(독립 이관 제품에서는 `npm run verify`) migration-tool의 테스트와 bootJar를 검증한다. 원본 온라인 제품의 프런트 census·UI 검토 날짜를 이관 도구 빌드 조건으로 요구하지 않는다. 전체 온라인 제품 빌드나 운영 데이터 적재를 수행했다는 뜻도 아니다.

프런트와 온라인 모듈이 없는 별도 소스 제품은 생산 저장소에서 생성한다.

```bash
npm run migration:export -- --output build/migration-product/my-institution
```

출력은 `build/migration-product/` 안의 새 디렉터리여야 한다. 생성물의 Gradle settings는 migration-tool 하나만 포함하며 독립 package·hook·workflow와 새 `pending` 원장을 제공한다. 기존 기관 승인이나 온라인 공용 메모리를 복사하지 않는다. 생성 후 해당 디렉터리에서 `npm run verify`, `npm run test:operational-contracts`, `npm run review:status`를 실행한다. Node·JDK·Docker는 필요하지만 프런트 설치와 npm 의존성 설치는 필요하지 않다. 새 저장소의 required check와 hook 활성화는 도입 기관이 연결해야 한다.

생성기는 출력 전에 생산 저장소의 Git에서 duration profile의 실측 커밋이 현재 HEAD의 조상인지 검증한다. 검증한 커밋·run ID·실측 시각·생산 HEAD와 정규화한 profile의 SHA-256은 `migration-product-lock.json`에 결속하고, 생성 계약은 그 기록의 digest와 profile을 대조한다. 따라서 생성물을 원본 이력이 없는 새 저장소로 옮겨도 자체 계약을 실행할 수 있다. 원본 저장소의 검증은 계속 Git 이력을 요구하며, lock 파일을 놓아 우회할 수 없다. 생성물의 검증은 생산 시점의 검증 기록과 파일 무결성을 확인하는 것으로, 외부 발행자 서명이나 도입 저장소에서 upstream 조상 관계를 새로 증명하는 것은 아니다. 계약·lock·profile을 함께 바꿀 권한이 있는 작성자까지 인증하지 않는다.

기관 이관 원장은 [migration-adoption-review.json](../../config/governance/migration-adoption-review.json)이다. 제품은 `migration-tool`, 프로필은 `null`이며 온라인 원장과 별도로 `pending`에서 시작한다. 환경·소유자·UTC 유효기간·scope digest·근거 파일 계약은 온라인과 같다(§3 의 필드 표, `status` 포함). 기관의 실제 승인이 끝난 뒤에만 이 원장의 `status` 를 `approved` 로 기록한다 — 필드와 근거를 모두 채워도 `pending` 이면 검토 명령과 `adoption:check` 가 실패한다.

| control | 검토 내용 |
|---|---|
| `source-target-identity` | 실제 source/target 식별·접속 대상·쓰기 권한·허용 범위 |
| `mapping-schema-driver` | mapping, target schema, driver 및 이관 실행 계약의 정합. 보호 컬럼(주민등록번호 등, `encrypt`)을 이관하면 그 법적 근거와, 이관 호스트의 `MIGRATION_ALGORITHM_KEY` 가 온라인 `ALGORITHM_KEY` 와 같다는 확인(도구는 이 일치를 증명하지 못한다 — [ADR-0029](../02-architecture/decisions/ADR-0029-legacy-standardization-migration.md) 결정 4). 키 값은 근거 파일에 적지 않는다. 원장 승인 예외로 행을 격리하면(`isolate`) 원장 행마다의 위반·상한(`maxRows`, 최대 1000)·사유와, 실행 JSON 의 `isolated`·`isolations` 가 그 상한 안이라는 확인. 외부 보관(ARCHIVE)·격리가 있으면 보관 덤프·격리 키 파일의 위치(저장소·승인 산출물·Git 작업 트리 밖 `archiveDir`)·보존 기한·접근 통제(권한·암호화·폐기 절차 — Windows 는 0600 을 강제하지 못한다)와, 주민등록번호 모양 값을 덤프에 그대로 두는 U2 결정([설계](../02-architecture/legacy-migration-tool-design.md#보관-덤프))에 따른 원장 `archive.personalData: acknowledged` 확인(덤프 행마다 실리는 정렬 키 원값 포함), 실행 JSON 의 `archives`(보관·정렬 키 컬럼별 모양 수)·`isolatedKeyExports`·`keymapRetention` 과 파일 SHA-256 대조, 강제 종료 뒤 남은 임시 파일·증거에 없는 덤프의 폐기 기록. load 안 대사([대사](../02-architecture/legacy-migration-tool-design.md#대사adr-0029-l4-d2)·[공통코드 대사](../02-architecture/legacy-migration-tool-design.md#공통코드-대사adr-0029-l4-d7))를 위해 이관 역할에 대상 `tb_com_cd`·`tb_com_dtl_cd` SELECT 권한과, 물리 FK 를 증명하지 못할 때 고아 대조가 읽는 매핑 대상·그 FK 의 부모 표(매핑하지 않은 표 포함) SELECT 권한이 있다는 확인, COMMIT 실행 JSON 이 형식 5 이상이고 `reconciliation` 에 FAIL 이 없다는 확인, `NOT_COVERED`·`UNRECONCILED`·`orphanCandidates`·건수가 있거나 질의 실패 사유가 붙은 `RECORDED`·`references[].proofNote` 의 업무 소유자 확인·서명, 격리 표의 `verify.references` 나 `verify.referencedBy: none` 사유 확인. 덤프 파일·값은 근거 파일에 넣지 않는다 |
| `recovery-cutover` | 실패·재개·중복 방지, 백업·복구·cutover와 운영 책임 |
| `execution-artifacts` | 실행할 JAR·mapping·inventory·plan의 경로·SHA-256, mode·adapter·schema·source freeze 확인이 담긴 descriptor |

```bash
npm run review:adoption:migration -- --environment institution-migration
```

위 명령은 원본 저장소의 이름이다. 독립 이관 제품에서는 같은 검토가 `npm run review:adoption -- --environment institution-migration` 이다(원본 저장소의 `review:adoption` 은 온라인 제품의 원장을 본다).

이 기관 검토 원장은 [ADR-0008](../02-architecture/decisions/ADR-0008-multi-source-approved-migration-workflow.md)의 discover → plan → validate → load 승인 artifact와 대상 identity 검사를 대체하지 않는다. 원장 검증을 통과해도 실제 쓰기는 이관 도구 자체의 안전 경계와 운영 승인 절차를 거친다. 승인 원장만으로 실제 복구·cutover 검증이 완료되었다고 주장하지 않는다.

이관 실행 descriptor는 `product: migration-tool`, `profile: null`, 실제 `environmentId`와 `migration`을 기록한다. `migration.jar`·`mapping`·`inventory`·`plan`은 각각 `{path, sha256}`이며 저장소 내부의 실재 파일을 가리킨다. 나머지는 `mode: dry-run` 또는 `commit`, `sourceAdapter: postgresql-pg-catalog`, source `schemas` 배열, 실제 동결을 확인한 `ackSourceFreeze: true`다. 선택 항목 `ackControlSchemaUpgrade`(boolean)는 대상의 이미 있는 제어 스키마(`migration_control`)를 이 도구의 버전으로 올리는 확인이며 `mode: commit`에서만 `true`일 수 있다 — 진행 중인 run 이 없을 때만 쓴다(ADR-0029 L3c). 선택 키 `archiveDir` 는 `commit` 에서만 받는 보관 덤프·격리 키 반출 디렉터리로, 이 저장소 밖의 정규화한 절대 경로여야 하며 load 에 `--archive-dir` 로 전달된다(ADR-0029 L3e). mapping 에 외부 보관이나 `isolate` 가 있으면 commit 은 이 키 없이 시작하지 않는다. 두 선택 키는 함께 쓸 수 있다. wrapper는 현재 built-in PostgreSQL adapter만 지원한다. 기존 CLI의 다른 조사 경로를 지원 완료로 승격하지 않는다.

[migration-execution.example.json](../../config/governance/migration-execution.example.json)을 복사해 실제 대상과
파일 SHA-256을 작성한다. 독립 이관 소스 제품에도 같은 예시를 제공하며 기본 빈 값으로는 실행되지 않는다.

`adoption:check`에 이 descriptor와 환경 ID를 넘겨 검사한 뒤, 승인된 실행에만 `--execute`를 추가한다. 검증 후 JAR가 다시 만들어져 hash가 달라지면 실행 전에 재검토해야 한다. 이 경계는 기술 검사 때문에 달라진 산출물을 자동 승인하지 않는다. 접속 비밀은 descriptor·근거·명령행에 기록하지 않고 기존 환경 변수 계약으로 전달한다.

## 5. 재사용 산출물의 검토 이력

[소스 생성기](../../scripts/generate-reusable-base-source.mjs)는 투영 후 [거버넌스 투영](../../scripts/reusable-governance-projection.mjs)을 적용한다.

1. 원본 URL census·승인·route·UI quality·화면 용어·KRDS 원장, 프로필 소유권·적용범위 계약과 공용 메모리를 `config/governance/upstream-review/`의 snapshot과 SHA-256으로 보존한다.
2. 선택한 프로필의 실제 소스에서 active URL·route census를 재생성한다.
3. 남은 동일 소스·관측에만 승인 record selector를 제한하고 원본 검토자·날짜·근거는 그대로 둔다. 변경되거나 새로 생긴 검색 범위를 이름만으로 승계하지 않는다.
4. UI 시나리오·pilot·KRDS 적용범위를 [적용범위 계약](../../config/governance/reusable-review-scopes.json)의 소유 기능(`requiredDomains`)으로 계산한다. 소유 기능이 모두 구성에 있는 행만 남고, 소유 기능이 없는 행은 공통 기반 소유라 모든 구성에 남는다. 적용 대상 파일이 사라졌으면 실패하고, 비대상 범위에는 제외 사유를 남긴다. 브랜드 프로필 세 종류는 별도 축으로 보존한다. 실행·접근성 근거를 자동 생성하지 않는다. 원본 저장소 소유자의 화면 문구 유지 결정(`accepted-by-owner`)은 입력 대기(`blocked-input`)로 되돌린다.
5. 온라인 환경 검토는 새 `pending` 원장으로 생성한다. 이관 환경 검토 원장은 생성 애플리케이션 프로젝트에 만들지 않는다 — 독립 이관 제품(§4)이 자기 `pending` 원장으로 시작한다(ADR-0062). 공용 메모리도 현재 프로필과 기관 승인 정본을 연결하는 짧은 인덱스로 작성하고, 원본 운영 사실은 upstream 이력으로만 보존한다.
6. 투영 manifest에 남은·승계한·미검토 범위와 snapshot·소스 결속을 기록하고 프로필 lock과 연결한다.

snapshot은 과거 근거다. active 원장이나 기관 승인을 대신하지 않으며, 과거 근거를 오늘 승인한 것처럼 날짜를 다시 쓰지 않는다. 기관의 실제 메뉴 노출·권한·접근성은 별도로 검토한다.

[무결성 검사](../../scripts/reusable-governance-integrity.mjs)는 실제 소스·snapshot·승계 selector·원장 모집단·메모리·lock을 독립 대조한다. 활성 UI 계약은 검증된 적용범위에서 실행한다. 생산 저장소의 `npm run base:verify -- --profile core`와 CI의 시작 구성 matrix(PR 은 시작 구성 셋을 한 레이아웃씩, main 은 다섯을 두 레이아웃씩)는 실제 DB·소스를 생성하여 이 계약과 Java 하네스·스키마·프런트 타입·lint·build까지 검사한다.

온라인 생성물의 CI는 자기 프로필에서 `node scripts/verify-reusable-artifact.mjs`를 직접 실행하는 `artifact-verification` job 하나다. 같은 job에서 기존 버전의 gitleaks working-tree·incremental 검사를 유지한다. 다른 프로필을 다시 생성하거나 원본 시작 구성 matrix를 실행하지 않는다.

생산 저장소의 workflow 전부, required-check 명세, package와 pre-push는 `config/governance/upstream-verification/`에 SHA-256이 붙은 비활성 이력으로 보존된다. 원본 CodeQL·E2E·mutation·배포·예약 작업은 기관 범위에 맞춰 별도로 결속해야 한다. 생성물 기본 CI를 원본 6개 required context와 동등한 검증이나 기관 운영 인증으로 해석하지 않는다.

생성물의 `.github/required-checks.json`은 `artifact-verification` 한 context를 제안하는 기관용 템플릿이다. `remoteApplied: false`, `branch: null`, `integrationId: null`이며 실제 원격 ruleset은 설정하지 않는다. 기관은 대상 브랜치·GitHub App·검토 정책을 정하고 실제 workflow와 ruleset을 연결해야 한다. 생성물의 명령 별칭과 정확한 검사 범위는 [재사용 가이드 §4](reusable-base-guide.md#4-산출물-검증)를 따른다. 실제 기관 브라우저 시나리오 실행은 기본 기술 검사에 포함되지 않는다.

## 6. 코드·정책이 바뀔 때

URL 상태 승인 원장은 census 전체 해시에 묶이지 않는다. 승인은 부류가 고정한 기록 ID(`selector.recordIds`) 단위다 — 기록의 관측이 바뀌면 ID 가 바뀌어 승인이 풀리고, 새 기록은 사람이 그 부류의 기록 ID 에 더하기 전에는 승인되지 않으며, 기록 ID 없는 승인 부류는 열리지 않는다. 후보 생성 과정은 기존 정확한 검색 record를 판정할 수 있도록 열려 있지만, 승인 원장과 census의 정합은 별도 계약이 계속 차단한다. 기록 ID 를 더하기 전에 영향 범위와 기존 판단이 여전히 유효한지 확인한다.

기관 승인은 현재 소스·정책 범위 digest와 evidence 파일 내용에 결속된다. 범위나 근거가 바뀌면 해당 기관 승인을 재검토한다. 운영 환경이 코드 없이 바뀌는 경우에도 담당자가 근거와 승인 기록을 재검토해야 한다. 코드 해시만으로 외부 환경 변경을 발견할 수는 없다.

생성물 무결성은 변경되지 않은 출시 산출물의 검증 경계다. 도입 기관이 개발을 계속할 수 없다는 뜻은 아니며, 변경 이후에는 기존 승계 증거를 현재 소스의 승인으로 재사용할 수 없다는 뜻이다. 변경의 실제 검토와 재생성 없이 metadata·lock의 hash만 갱신해 인증을 복원하지 않는다. 기관 승인 원장 자체는 이후 실제 검토로 갱신할 수 있으며 생성 시 `pending`이었다는 사실과 현재 원장 상태를 구분한다.

온라인 범위에는 애플리케이션 소스·설정뿐 아니라 저장소의 Dockerfile·운영 compose·배포 스크립트도 포함한다. 소스 텍스트의 CRLF는 LF로 정규화해 Windows와 Linux 체크아웃의 줄바꿈 차이로 재승인을 요구하지 않는다. 바이너리와 제출한 근거 파일의 SHA-256은 원본 바이트 기준이다. 기관이 저장소 밖에서 사용하는 추가 배포 설정·운영 변경은 별도 근거에 기록하고 검토해야 한다.

### 6.1 F의 제한된 URL 계약 pilot

첫 적용 범위는 `/search`의 `q`다. [search-url-state.ts](../../frontend/src/lib/navigation/search-url-state.ts)가
route·key·최대 길이·중복·알 수 없는 key 처리를 선언하고 서버 검색 입력·검색 폼·명령 센터가 이를 소비한다.
중복 `q`, 잘못된 타입·Unicode, 길이 초과는 거부하며 임의로 잘라서 다른 검색어로 바꾸지 않는다.
Next가 해석한 값을 다시 decode하거나 trim하지 않고, serializer는 선언된 `q` 값만 인코딩한다.
알 수 없는 query는 검색 상태에 포함하지 않으며, 이미 주소에 있는 문자열을 지우거나 로그 노출을 복구하는 기능은 아니다.

이 pilot은 기존 `/search?q=` 북마크와 네이티브 GET 검색 경로를 유지한다. ADR-0009의 사람 이름 검색 허용과
브라우저·프록시·로그 노출의 accepted-risk는 그대로다. parser 연결과 부정 입력 검증은 기술 계약이며 새로운
데이터 분류·기관 승인이 아니다. 다른 화면으로의 확대는 화면별 목적·key·값·소유권을 검토하고 소비자와
직접 query 조작 우회 검사를 함께 연결한 뒤 진행한다. 전체 URL census와 승인 근거 검사는 계속 유지한다.
