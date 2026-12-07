# 생성 프로젝트에 Java와 권한 추가하기

새로 생성한 프로젝트에서 변경하기 전에 초기화한다. 원본 저장소에서 실행하는 명령이 아니다.

```sh
node scripts/adopter-project.mjs init
```

기존 온라인 모듈의 `src/main/java`에 새 Java를 더하고 `config/governance/permission-catalog.json`에 새 권한을 정의한다. 새 코드는 20자 이내의 대문자·숫자·밑줄이며 기본 그룹은 반드시 빈 배열이다.

```json
{ "code": "ADOPTER_READ", "domain": "ADOPTER", "action": "READ", "name": "기관 업무 조회", "defaultGroups": [] }
```

새 API를 노출한다면 인가 원장에 새 handler와 새 권한의 `PERMISSION` 바인딩 및 해당 endpoint/service/manual guard를 추가한다. 기존 원장 행은 수정하지 않고 뒤에 덧붙인다. 기존 그룹에 새 권한을 자동 부여하지 않는다. 도메인 owner 검사와 관리자 범위는 기존 하네스·구현 규칙대로 적용한다.

operation/endpoint의 handler는 FQN(`nuri.api.controller.adopter.ExampleController#read`), service guard의 target은 Java 하네스와 같은 단순 클래스명(`ExampleService#read`)을 쓴다. 추가 타입의 단순 이름도 유지·제거된 타입과 중복될 수 없다.

새 조회 API의 OpenAPI 계약은 `api-docs.json`에 추가한다. 기존 연산·스키마·설정은 보존하고 새 연산은 추가한 handler의 바인딩에 대응해야 한다. 새 스키마와 태그만 추가할 수 있으며 외부 `$ref`는 허용하지 않는다. 등록은 이 명세에서 기존 API 타입·Zod·operations 생성기를 실행해 생성물을 만든다. 생성 타입을 손으로 수정하지 않는다. 도입자 검증의 governance 단계도 임시 재생성과 현재 생성물을 대조한다.

`config/governance/permission-bundles.json`의 `excluded`에도 새 코드와 개별 사유를 덧붙인다. 이는 역할 묶음의 분류이며 품질 검사 예외가 아니다. 기존 묶음·제외 행은 변경할 수 없다. 새 권한을 기존 묶음에 넣으면 묶음 적용 시 의도치 않게 배정될 수 있으므로 추가 전용 등록은 이를 허용하지 않는다.

```json
{ "code": "ADOPTER_READ", "reason": "기관 추가 조회 권한은 기존 역할 묶음에 자동 포함하지 않는다." }
```

```sh
node scripts/adopter-project.mjs register --reason "기관 업무의 새 조회 서비스와 미배정 권한 추가"
npm run regen
npm run verify:adopter
```

새 연산과 operation binding은 GET만 받는다. 기존 연산과 리터럴·템플릿 세그먼트가 겹치는 새 경로도 거부한다. 예를 들어 기존 `GET /x/{id}`에 `GET /x/probe`를 더해 기존 요청을 가릴 수 없다.

`register`는 API 계약·권한·하네스 출력을 만든다. 이어지는 `regen`은 계약 변경에 따른 경계 census 등 나머지 파생물을 동기화하므로 함께 실행한다. 복잡한 스키마 표현은 기존 투영·생성기의 지원 범위를 따른다.

등록 명령은 Java 파일·권한 입력의 현재 해시와 사유를 기록하고 권한 생성물 및 하네스 census를 다시 만든다. 추가분을 고친 뒤에는 다시 등록한다. 등록하지 않은 변경, 기존 소스의 변경·삭제, 원본에서 제거된 기능의 부활, 기본 그룹 부여, 공개 접근 바인딩 추가는 거부한다. 실패하면 이 호출의 생성물만 복원하며 입력 수정은 남는다. `adopter-project.json`과 관련 diff를 함께 검토·커밋한다. 이 파일에는 비밀 값이나 운영 데이터를 넣지 않는다.

검증은 등록만으로 통과하지 않는다. 새 엔티티에는 물리 스키마가 필요하고, 새 handler·DTO에는 원래 계약과 시험이 필요하다. 기존 소스 수정, 새 화면·마이그레이션, 기존 권한/기본 그룹 변경은 이 추가 전용 자동 등록이 지원하지 않는다. 그런 개발은 아래 [원본 결속 해제](#원본-결속-해제) 뒤 기관의 설계·검증 절차로 다룬다.

신규 자원 생성 POST처럼 `ResponseContractLinterTest.CREATED_HANDLERS` 등 동결된 개별 분류표의 변경이 필요한 작업도 이 자동 등록 범위 밖이다. 등록이 하네스 분류·부채 상한·소비자 배선 검토를 대신하지 않는다. 추가분 전체를 철회하려면 Git에서 초기화 전 커밋으로 관련 입력·생성물·등록 파일을 함께 되돌리고 원본 full 검증을 실행한다.

생성 CI와 pre-push는 유효한 등록이 있으면 같은 검사 묶음을 도입자 범위로 실행한다. 직접 실행할 때는 `npm run verify:adopter`를 쓴다. `npm run verify`와 `verify:full`은 생성 당시 결속을 계속 검사하므로 추가 뒤에는 실패하는 것이 정상이다. 원본의 잠금·투영 해시를 덮어써서 통과시키지 않는다.

## 원본 결속 해제

추가 전용 등록 밖의 개발 — 기존 소스 수정, 새 화면·마이그레이션, 의존성 갱신, 리브랜딩(`scripts/rename-project.ps1`), 도메인 뼈대(`scripts/generate-domain.ps1`) — 을 하면 생성 당시 소스 결속이 깨져 생성 CI 가 붉다. 그 개발을 하기로 했으면 먼저 원본 승계 주장을 포기한다.

```sh
node scripts/adopter-project.mjs detach --owner "<책임자>" --reason "기관 업무 화면과 마이그레이션을 직접 개발한다"
```

- 기관 승인 원장(`config/governance/adoption-review.json`)의 `upstreamInheritance` 가 `relinquished` 가 되고 기록 시각(UTC)·책임자·사유가 남는다. 이 파일을 커밋해 검토자가 보게 한다.
- 그 뒤 생성 CI·pre-push(`node scripts/adopter-project.mjs verify`)는 원본 결속 검사(거버넌스·UI 거버넌스·진입점 계약) 대신 일반 검증을 돈다: 컴파일·하네스·스키마(벤더 구성은 벤더 통합·차등)·프런트 타입 검사·lint·빌드. CI 의 비밀 스캔·백엔드 시험·프런트 시험은 그대로다. 보고서는 `build/reports/reusable-base/independent.json`(`certificationEligible: false`)이다.
- 잠금·투영·하네스 기준선·`adopter-project.json` 은 고치지 않는다. 해제 뒤에는 추가분 등록(`init`·`register`)을 쓰지 않는다.
- 해제한 프로젝트는 원본 인증·벤더 인증을 승계한다고 말하지 않는다. 리브랜딩처럼 하네스 기준선이 바뀌는 변경은 `npm run harness:baseline -- --write` 로 다시 동결하고(바뀐 키를 diff 로 확인한다) [SAST 예외 원장](../../config/security/false-positive-review.json)을 재검토한다. 환경 승인은 소스 범위 digest 에 묶여 있어 소스가 바뀌면 다시 받는다.
- 되돌리는 명령은 없다. 다시 결속을 주장하려면 그 원본 릴리스로 새로 생성한다. `npm run verify`·`verify:full` 은 계속 생성 당시 결속을 검사하므로 해제 뒤에는 실패하는 것이 정상이다.
- 원본의 갱신은 자동으로 따라오지 않는다. 원본 릴리스의 [도입자 이행 노트](../04-operations/release-runbook.md#5-도입자-이행-노트)를 보고 옮길 변경을 고른다([ADR-0066](../02-architecture/decisions/ADR-0066-adopter-detach-and-upstream-upgrade.md)).

`build/reports/reusable-base/adopter.json`은 등록된 소스의 기술 검증 결과다. `adopterRevision`에는 봉인된 codeScope와 등록 파일의 원시 바이트 SHA가 실리므로 줄 끝이 다른 체크아웃의 등록 SHA는 다를 수 있다. 원본 `full.json`·벤더 인증·기관 승인을 대체하지 않는다. 기관의 권한 부여·업무 시나리오·운영 환경 승인은 현재 소스에 대해 별도로 확보한다. [ADR-0057](../02-architecture/decisions/ADR-0057-adopter-java-and-permission-registration.md)에 경계와 근거가 있다.
