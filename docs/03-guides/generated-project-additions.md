# 생성 프로젝트에 Java와 권한 추가하기

새로 생성한 프로젝트에서 변경하기 전에 초기화한다. 원본 저장소에서 실행하는 명령이 아니다.

```sh
node scripts/adopter-project.mjs init
```

기존 온라인 모듈의 `src/main/java`에 새 Java를 더하거나 아래처럼 등록할 때 외부 패키지를 가져온다. 새 권한은 `config/governance/permission-catalog.json`에 정의한다. 새 코드는 20자 이내의 대문자·숫자·밑줄이며 기본 그룹은 반드시 빈 배열이다.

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

외부에 준비한 새 업무 패키지와 위의 미배정 권한을 한 번에 등록하려면 첫 번째 명령을 다음과 같이 바꾼다. `../orders/java` 아래에 선언과 일치하는 패키지 트리를 둔다.

```sh
node scripts/adopter-project.mjs register --from-tree business-app:nuri.business.orders=../orders/java --reason "기관 주문 업무와 미배정 조회 권한 추가"
```

[업무 패키지 가져오기](#새-업무-패키지-가져오기)의 `--from`, `--from-module`, `--from-tree`를 조합할 수 있다. 등록에 실패하면 이번 호출로 복사한 Java를 걷어 내며 원본 디렉터리와 직접 편집한 권한 입력은 유지한다. 성공한 뒤 수정할 때는 이미 복사한 파일을 고치고 가져오기 옵션 없이 다시 등록한다. 원본 결속 해제 뒤에는 `add-domain`으로 Java만 가져온다.

권한을 등록해도 메뉴가 자동으로 생기거나 그룹에 권한이 부여되지 않는다. 이미 배포된 화면을 연결할 때는 관리 센터의 화면 관리에서 `메뉴에 없는 화면`을 확인하고 `메뉴에 추가`로 초안을 만든다. 위치와 그룹별 표시를 검토한 뒤 승인 범위에서 저장한다. 메뉴 표시는 API 접근 권한과 별개이며 이 절차로 생성 당시의 메뉴 시드나 화면 등록 정보를 바꾸지 않는다.

새 연산과 operation binding은 GET만 받는다. 기존 연산과 리터럴·템플릿 세그먼트가 겹치는 새 경로도 거부한다. 예를 들어 기존 `GET /x/{id}`에 `GET /x/probe`를 더해 기존 요청을 가릴 수 없다.

`register`는 API 계약·권한·하네스 출력을 만든다. 이어지는 `regen`은 계약 변경에 따른 경계 census 등 나머지 파생물을 동기화하므로 함께 실행한다. 복잡한 스키마 표현은 기존 투영·생성기의 지원 범위를 따른다.

등록 명령은 Java 파일·권한 입력의 현재 해시와 사유를 기록하고 권한 생성물 및 하네스 census를 다시 만든다. 추가분을 고친 뒤에는 다시 등록한다. 등록하지 않은 변경, 기존 소스의 변경·삭제, 원본에서 제거된 기능의 부활, 기본 그룹 부여, 공개 접근 바인딩 추가는 거부한다. 실패하면 이 호출의 생성물만 복원하며 입력 수정은 남는다. `adopter-project.json`과 관련 diff를 함께 검토·커밋한다. 이 파일에는 비밀 값이나 운영 데이터를 넣지 않는다.

검증은 등록만으로 통과하지 않는다. 새 엔티티에는 물리 스키마가 필요하고, 새 handler·DTO에는 원래 계약과 시험이 필요하다. 기존 소스 수정, 새 화면·마이그레이션, 기존 권한/기본 그룹 변경은 이 추가 전용 자동 등록이 지원하지 않는다. 기존 소스 수정과 새 마이그레이션은 아래 [원본 결속 해제](#원본-결속-해제) 뒤 일반 검증으로 다루고, 권한 변경처럼 해제 뒤에도 붉은 변경은 그 절의 목록을 본다.

신규 자원 생성 POST처럼 `ResponseContractLinterTest.CREATED_HANDLERS` 등 동결된 개별 분류표의 변경이 필요한 작업도 이 자동 등록 범위 밖이다. 등록이 하네스 분류·부채 상한·소비자 배선 검토를 대신하지 않는다. 추가분 전체를 철회하려면 Git에서 초기화 전 커밋으로 관련 입력·생성물·등록 파일을 함께 되돌리고 원본 full 검증을 실행한다.

생성 CI와 pre-push는 유효한 등록이 있으면 같은 검사 묶음을 도입자 범위로 실행한다. 직접 실행할 때는 `npm run verify:adopter`를 쓴다. `npm run verify`와 `verify:full`은 생성 당시 결속을 계속 검사하므로 추가 뒤에는 실패하는 것이 정상이다. 원본의 잠금·투영 해시를 덮어써서 통과시키지 않는다.

## 원본 결속 해제

기존 소스 수정·새 마이그레이션처럼 추가 전용 등록 밖의 개발을 하면 생성 당시 소스 결속이 깨져 생성 CI 가 붉다. 그 개발을 하기로 했으면 먼저 원본 승계 주장을 포기한다.

```sh
node scripts/adopter-project.mjs detach --owner "<책임자>" --reason "기관 업무 화면과 마이그레이션을 직접 개발한다"
```

- 기관 승인 원장(`config/governance/adoption-review.json`)의 `upstreamInheritance` 가 `relinquished` 가 되고 기록 시각(UTC)·책임자·사유와 이 생성물 잠금의 digest(`lockSha256`), 해제 시점 등록 파일(`adopter-project.json`)이 있으면 그 digest(`registrationSha256`, 없으면 `null`)가 남는다. 다른 생성물의 원장을 옮겨 오거나 해제 뒤 등록 파일을 바꾸면 digest 가 달라 거부된다. 이 파일을 커밋해 검토자가 보게 한다.
- 그 뒤 생성 CI·pre-push(`node scripts/adopter-project.mjs verify`)는 원본 결속 검사(거버넌스·UI 거버넌스·진입점 계약 단계) 대신 일반 검증을 돈다: 컴파일·하네스·스키마(벤더 구성은 벤더 통합·차등)·프런트 lint·빌드(빌드가 타입 검사를 한다). CI 의 비밀 스캔·백엔드 시험·프런트 시험은 그대로다. 보고서는 `build/reports/reusable-base/independent.json`(`certificationEligible: false`)이다.
- 실측(2026-12-07, core 생성물): 해제 뒤 기존 서비스·화면 수정과 새 마이그레이션을 더한 상태로 이 검증이 모두 통과했다.
- 벤더 구성은 벤더 기준선(`V1_0__vendor_baseline.sql`)과 번역 입력을 고치면 해제 뒤에도 벤더 통합 단계가 멈춘다 — 스키마는 더 높은 번호의 마이그레이션으로 바꾼다.
- 해제 자체는 잠금·투영·하네스 기준선·`adopter-project.json` 을 고치지 않는다. 해제 뒤에는 추가분 등록(`init`·`register`)을 쓰지 않는다.
- 해제한 프로젝트는 원본 인증·벤더 인증을 승계한다고 말하지 않는다. 해제한 프로젝트의 보고서는 어느 범위든 인증 증거가 아니다(`certificationEligible: false`, 벤더 지문 없음, 벤더 증거 수집기가 거부한다). 환경 승인은 소스 범위 digest 에 묶여 있어 소스가 바뀌면 다시 받는다.
- 되돌리는 명령은 없다. 기록을 지우면 원본 결속 검사가 다시 돈다 — 등록이 없으면 생성 당시 기준선, 유효한 등록이 있으면 그 등록 기준선과 같을 때만 통과한다. `npm run verify`·`verify:full` 은 계속 생성 당시 결속을 검사하므로 해제 뒤 소스를 바꾸면 실패하는 것이 정상이다(해제만 하고 소스가 그대로면 통과하지만 인증 증거는 아니다).

### 결속 해제 후 Java 파일 추가

기존 온라인 모듈의 `src/main/java`에 새 자료형이나 계산 로직을 추가하고 다음 명령을 실행한다. 기존 서비스·화면 수정과 함께 쓸 수 있다. 새 파일을 더할 때마다 실행하며, 실행 시점에 추가된 모든 Java 파일이 대상이다.

```sh
node scripts/adopter-project.mjs extend-java --reason "기관 신청서의 기간 검증에 필요한 자료형을 추가한다"
node scripts/adopter-project.mjs verify
```

첫 명령은 생성 당시 또는 해제 전 마지막 등록 때의 하네스 기준을 확인한다. `config/governance/reusable-harness-profile.json`의 `retained`에 파일 경로·타입·사유를 더하고 `productionSources`와 하네스 매니페스트의 해당 파일 해시만 갱신한다. 두 파일과 Java 변경을 함께 검토한다. 잠금·원본 투영·등록 파일과 인증 자격은 그대로다. 두 번째 명령으로 일반 검증을 실행한다.

해제 뒤 추가한 파일은 같은 모듈에서 패키지를 옮기거나 `business-core`·`business-app`·`api-server` 사이에서 모듈을 옮길 수 있다. 모듈을 바꿀 때는 패키지를 유지해도 된다. `foundation`은 같은 모듈 안에서만 옮긴다. 파일명은 유지하고 패키지 선언과 경로를 맞춘 뒤 **이전** 경로마다 `--move-from`을 한 번씩 준다. 같은 파일명으로 목적지를 짝지으므로 인자 순서는 자유롭다. 등록은 경로·타입·사유만 바꾼다. 옮긴 타입을 사용하는 코드가 새 모듈을 참조할 수 있는지는 아래 `verify`로 확인한다.

```sh
node scripts/adopter-project.mjs extend-java --move-from business-app/src/main/java/local/Period.java --reason "기간 검증 자료형을 신청서 패키지로 이동한다"
node scripts/adopter-project.mjs verify
```

해제 뒤 추가한 파일을 삭제할 때는 먼저 파일을 지우고 이전 경로마다 `--remove`를 한 번씩 준다. 명령은 등록 목록에서 해당 항목만 빼고 파일 수와 매니페스트 해시를 갱신한다. 단건 결과에는 `removedSource`, 여러 건의 결과에는 `removedSources`가 담긴다. 이동과 삭제는 각각 따로 실행한다. 한 번에 등록할 경로를 빠뜨리거나 중복 지정하거나 다른 추가 파일을 섞으면 묶음 전체를 거부한다.

```sh
node scripts/adopter-project.mjs extend-java --remove business-app/src/main/java/local/forms/Period.java --reason "기간 자료형의 마지막 사용처가 없어져 등록을 해제한다"
node scripts/adopter-project.mjs verify
```

생성 당시 또는 해제 전에 등록한 파일은 위 명령으로 삭제하거나 옮길 수 없다. 제외된 파일을 복원하거나 단순 클래스명이 기존·제외 타입과 겹치는 파일을 추가할 수도 없다. 새 엔티티·API처럼 다른 모집단이나 인가 계약도 바뀌는 기능은 이 명령만으로 검증을 통과할 수 없다. 새 권한과 조회 API가 필요하면 위의 추가 전용 등록을 결속 해제 **전에** 마친다.

### 새 업무 도메인 뼈대 생성

원본 결속을 해제한 프로젝트에서 새 업무를 시작할 때는 다음과 같이 실행한다. 기존 Java 소스가 있으면 [패키지 가져오기](#새-업무-패키지-가져오기)를 쓴다.

```sh
node scripts/adopter-project.mjs add-domain --scaffold ExpenseClaim --reason "기관 경비 신청 업무의 초안과 서비스를 추가한다"
node scripts/adopter-project.mjs verify
```

이 명령은 `business-app/src/main/java/local/expenseclaimdomain/`에 세 파일을 만들고 한 번에 등록한다.

- `ExpenseClaimDraft`는 제목이 `null`이거나 Java의 `String.isBlank()`가 참이면 거부하고 `strip()`으로 앞뒤 공백을 제거한다. 줄 바꿈 없는 공백(NBSP) 처리 등 업무별 검증은 여기에 추가한다.
- `ExpenseClaimRepository`는 초안을 저장하는 인터페이스다. 저장 방식은 도입처가 구현한다.
- `ExpenseClaimService`는 생성자로 저장소를 받아 `create(title)`에서 초안을 검증하고 저장한다.

이름은 영문 대문자로 시작하는 영문자·숫자 1~50자로 지정한다. 패키지명은 `local.` 뒤에 이름을 소문자로 바꾸고 `domain`을 붙인다. 한 번에 이름 하나만 지정하며 가져오기 옵션과 함께 쓸 수 없다. 기존 패키지에 파일이 있거나 등록되지 않은 다른 Java 파일이 있으면 중단한다. 등록에 실패하면 이번에 생성한 파일을 걷어 낸다.

DB 테이블·엔티티·API·화면·권한은 생성하지 않는다. 원본 인증과 환경 승인 상태는 바뀌지 않는다.

#### 저장소를 연결하기 전에 경비 신청 시험하기

위 명령을 실행한 멀티모듈 생성 프로젝트에서 `addedSources`에 세 파일이 있는지 확인한다. JDK 25로 아래 코드를 `build/ExpenseClaimCheck.java`에 저장한다. 저장소 대신 메모리 목록을 사용하므로 계정이나 DB가 필요 없다.

```java
import java.util.ArrayList;
import local.expenseclaimdomain.ExpenseClaimDraft;
import local.expenseclaimdomain.ExpenseClaimService;

class ExpenseClaimCheck {
    public static void main(String[] args) {
        var saved = new ArrayList<ExpenseClaimDraft>();
        var service = new ExpenseClaimService(draft -> {
            saved.add(draft);
            return draft;
        });
        var result = service.create("  출장비  ");
        if (!result.title().equals("출장비") || !saved.equals(java.util.List.of(result))) {
            throw new AssertionError("제목을 정리한 초안 한 건을 저장해야 합니다.");
        }
        for (String invalid : new String[] { null, "  " }) {
            try {
                service.create(invalid);
                throw new AssertionError("제목이 없는 신청을 받았습니다.");
            } catch (IllegalArgumentException expected) {
                if (saved.size() != 1) throw new AssertionError("거부한 신청이 저장됐습니다.");
            }
        }
        System.out.println("PASS");
    }
}
```

생성 프로젝트 루트에서 실행한다. 컴파일이 실패하면 이전에 만든 클래스로 시험하지 않도록 중단한다.

```sh
javac -d build/expense-check business-app/src/main/java/local/expenseclaimdomain/ExpenseClaimDraft.java business-app/src/main/java/local/expenseclaimdomain/ExpenseClaimRepository.java business-app/src/main/java/local/expenseclaimdomain/ExpenseClaimService.java
java -cp build/expense-check build/ExpenseClaimCheck.java
```

`PASS`는 제목 검증과 저장 호출만 확인한다. 다음에는 업무 규칙을 초안에 추가하고 같은 예제에 거부할 입력을 넣어 확인한다. 새 저장소 구현 클래스를 직접 추가하면 [Java 파일 추가](#결속-해제-후-java-파일-추가) 절차로 등록한다. 영속화와 본인 조회는 [단계별 승인 범위와 검증](#단계별-승인-범위와-검증)을 따른다.

### 새 업무 패키지 가져오기

원본 결속을 해제한 뒤 저장소 밖에서 패키지마다 폴더를 하나씩 준비한다. 한 폴더의 Java 파일은 같은 패키지를 선언해야 한다. `--from`을 여러 번 주면 서로 다른 패키지를 한 번에 등록한다. 아래 예는 `local.forms`와 `local.rules`를 함께 추가한다.

```sh
node scripts/adopter-project.mjs add-domain --from ../forms --from ../rules --reason "기관 신청서와 기간 검증 자료형을 함께 추가한다"
node scripts/adopter-project.mjs verify
```

여러 모듈에 나눠 넣을 때는 `--from-module 모듈=폴더`를 반복한다. 대상은 `business-core`, `business-app`, `api-server`이며 `--from`의 기본 대상은 `business-app`이다. 예를 들어 공통 자료형과 서비스, 응답 자료형을 함께 등록할 수 있다.

```sh
node scripts/adopter-project.mjs add-domain --from-module business-core=../types --from ../services --from-module api-server=../views --reason "기관 신청 업무의 자료형과 서비스를 함께 추가한다"
node scripts/adopter-project.mjs verify
```

준비한 소스가 이미 패키지별 하위 폴더로 나뉘어 있으면 `--from-tree 모듈=소스루트`를 쓴다. 예를 들어 `../orders/local/orders/Order.java`와 `../orders/local/orders/detail/Line.java`가 각각 `local.orders`와 `local.orders.detail`을 선언하면 다음 명령으로 함께 가져온다.

```sh
node scripts/adopter-project.mjs add-domain --from-tree business-core=../orders --reason "기관 주문과 주문 상세 자료형을 함께 추가한다"
node scripts/adopter-project.mjs verify
```

`--from-tree`는 소스 루트 아래 경로와 패키지 선언이 일치해야 하며 빈 폴더를 거부한다. 자료형 소스만 모아 준비한다. `package-info.java`나 `module-info.java`처럼 파일명에 하이픈이 있는 파일, Java 외 파일, 심볼릭 링크가 포함되면 전체 등록을 중단한다. 모듈별로 반복하거나 `--from`·`--from-module`과 함께 쓸 수 있다. 단일 패키지를 받는 두 옵션은 하위 폴더를 허용하지 않는다.

여러 업무가 한 소스 루트에 있으면 모듈 이름 뒤에 가져올 패키지를 지정할 수 있다. 아래 명령은 `../source/local/billing`과 그 하위 패키지만 등록한다. 이미 가져온 다른 패키지는 다시 복사하지 않는다. 선택한 코드가 다른 패키지의 자료형을 참조하면 필요한 패키지도 `--from-tree`로 함께 지정한다.

```sh
node scripts/adopter-project.mjs add-domain --from-tree business-core:local.billing=../source --reason "기관 정산 자료형과 하위 항목을 추가한다"
node scripts/adopter-project.mjs verify
```

각 모듈의 `src/main/java` 아래 대상 패키지 경로가 비어 있어야 한다. `add-domain`은 복사 전에 모든 대상 경로를 확인한다. 기존 파일이나 하위 폴더가 있으면 해당 모듈과 패키지를 알리고 복사를 시작하지 않는다.

다른 형식의 파일·심볼릭 링크가 섞인 입력, 다른 미등록 Java 변경은 거부한다. 복사 뒤 `extend-java`와 같은 등록 검사를 거치며 한 패키지라도 실패하면 이번 명령으로 복사한 모든 패키지의 파일을 걷는다. 생성된 소스와 하네스 두 파일을 함께 검토한다. API 경로·DB·메뉴·권한은 따로 등록해야 하며 이 명령으로 권한을 부여하거나 환경을 승인할 수 없다.

### 별도 검토가 필요한 변경

다음 변경은 생성물 안의 하네스·스키마 시험·프런트 시험·권한 생성기가 생성 당시 스냅숏을 대조하는 범위에 남는다([known-gaps](../../.agent/memory/known-gaps.md) `GAP-COMPOSE-002`).

- 위에서 허용한 범위 밖의 Java 파일 삭제·이동과 엔티티·API 경로·화면까지 만드는 도메인 일괄 생성 — `scripts/generate-domain.ps1` 은 생성 프로젝트에서 멈춘다.
- 리브랜딩 — 구성 표지·원본 검증 이력 스냅숏까지 바뀌어 하네스가 시작하지 못한다. `scripts/rename-project.ps1` 은 생성 프로젝트에서 `-DryRun` 밖에서는 멈춘다.
- 생성 CI 워크플로·Makefile·pre-push 변경 — 하네스의 진입점 계약이 생성 템플릿 전문과 대조한다.
- 권한·메뉴 추가 — 권한 생성기·초기 관리자 시드 시험·화면의 권한 영역 시험이 생성 당시 구성을 기대값으로 쓴다.
- 환경 승인 실행(`adoption-execute`)의 기술 검증 — 원본 결속 검사(full)를 돈다.

원본의 갱신은 자동으로 따라오지 않는다. 원본 릴리스의 [도입자 이행 노트](../04-operations/release-runbook.md#5-도입자-이행-노트)를 보고 옮길 변경을 고른다([ADR-0066](../02-architecture/decisions/ADR-0066-adopter-detach-and-upstream-upgrade.md)).

`build/reports/reusable-base/adopter.json`은 등록된 소스의 기술 검증 결과다. `adopterRevision`에는 봉인된 codeScope와 등록 파일의 원시 바이트 SHA가 실리므로 줄 끝이 다른 체크아웃의 등록 SHA는 다를 수 있다. 원본 `full.json`·벤더 인증·기관 승인을 대체하지 않는다. 기관의 권한 부여·업무 시나리오·운영 환경 승인은 현재 소스에 대해 별도로 확보한다. [ADR-0057](../02-architecture/decisions/ADR-0057-adopter-java-and-permission-registration.md)에 경계와 근거가 있다.

## 경비 신청 상세 조회 설계안

[업무 도메인 뼈대](#새-업무-도메인-뼈대-생성)를 확장해 **신청자가 본인 신청 한 건을 조회**하는 예다. 업무 담당자가 신청과 소유자의 식별 기준, 응답에 필요한 필드와 보존 범위를 먼저 정한다. 관리자 대리 조회·신청 등록·승인·첨부는 이 설계에서 제외한다. 아직 엔티티·API·화면을 일괄 생성할 수 없으며, 이 예시를 검토해도 운영 적용을 승인한 것으로 보지 않는다.

### 결속 상태에 따른 진행 순서

- **해제 전**에는 [추가 전용 등록](../02-architecture/decisions/ADR-0057-adopter-java-and-permission-registration.md)으로 새 Java·미배정 조회 권한·GET 계약을 등록할 수 있다. 기존 스키마로 조회를 구현하고 검증할 수 있으면 이때 함께 등록한다. 새 테이블이 필수라면 미완성 핸들러를 미리 등록하지 않는다.
- **해제 후**에는 해제 시점의 등록 파일이 고정된다. 필요한 권한·연산이 빠져 있다면 현재 도구만으로 연결할 수 없다. [별도 검토가 필요한 변경](#별도-검토가-필요한-변경)의 범위와 검증 방법을 승인받을 때까지 연결을 보류한다. 기관이 추가할 원장 행과 하네스가 대조하는 목록을 짝지어 검토하고, 기존 행 변경과 기본 권한 부여를 거부하는 시험을 제시한다. `add-domain`으로 이 절차를 대신하거나 원본 잠금·등록 파일을 덮어쓰지 않는다.

### 단계별 승인 범위와 검증

| 단계 | 설계와 승인 대상 | 검증할 결과 |
|---|---|---|
| 엔티티와 저장소 | DB 담당자와 실제 `information_schema` 및 표준 메타에서 테이블·PK·소유자 참조·타입·길이를 대조한다. 스키마 변경은 대상 환경·변경안·영향·복구 지점을 명시해 별도 승인받는다. | 새 테이블이 필요하면 [결속 해제](#원본-결속-해제) 후 새 버전의 마이그레이션과 엔티티 매핑을 함께 시험한다. PostgreSQL에서 Flyway 적용과 JPA 스키마 검증이 통과하고 잘못된 매핑은 검출돼야 한다. |
| 조회 API | `business-app`에 초안 저장용 `save`와 별개로 조회 메서드를 둔다. `api-server`의 GET은 신청 식별자만 받고 서비스는 인증 정보에서 소유자를 확인한다. 권한 담당자가 미배정 조회 권한·핸들러 바인딩·서비스 검사와 소유자 범위를 승인한다. | 저장소에서 신청 식별자와 소유자를 함께 조건으로 쓴다. 권한이 있는 본인은 승인한 응답 DTO 필드만 받는다. 권한 없는 본인과 권한이 있는 타인은 직접 호출해도 내용을 받지 못해야 한다. |
| 상세 화면 | OpenAPI에서 생성한 타입·Zod·operations로 조회한다. 화면 담당자가 라우트·화면 진입 권한·오류 표시를 확인한다. 메뉴 노출과 실제 그룹 권한 배정은 대상 그룹별로 따로 승인받는다. | 본인 조회·없는 신청·접근 거부·계정 전환을 시험한다. 메뉴를 숨긴 상태에서도 직접 주소와 API에 같은 인가 조건을 적용하고, 계정을 바꾸면 이전 신청 내용을 표시하지 않는다. |

실제 구현에서 스키마·검사 기준·인가 변경은 독립 검토를 거친다. 적용 전에는 `node scripts/adopter-project.mjs verify` 결과와 기관의 환경 승인이 같은 소스에 대한 것인지 확인한다. DB 변경 후 전환에 실패하면 앱만 자동으로 되돌리지 않는다. [복구 절차](../04-operations/backup-and-restore-runbook.md)에 따라 DB와 앱의 호환성을 확인한 뒤 서비스를 재개한다.
