# Getting Started — 프레임워크로 새 프로젝트 시작하기 (Onboarding Runbook)

> 이 저장소는 **신규 SI 구축 / 기존 프로젝트 재개발의 베이스 프레임워크**다. 본 런북은 `복제 → 리브랜딩 → 부트스트랩 → 기동 → 커스터마이징`의 실무 절차와 **알려진 제약**을 정리한다.
> 제품 경계 결정은 [ADR-0001](../02-architecture/decisions/ADR-0001-core-app-product-boundary.md), 현재 생성 절차는 [재사용 Base 가이드](./reusable-base-guide.md)를 따른다.

---

## 0. 아키텍처 한눈에

| 레이어 | 모듈 | 역할 | 재사용 정책 |
|---|---|---|---|
| Backend Core | `foundation` | 응답봉투·예외·감사엔티티·보안백본(JWT/IAM)·crypto·i18n·config | **필수(불변 코어)** |
| Backend Admin | `business-core` | user·auth·code·menu·organization·log·system 등 관리 도메인 | **필수** |
| Backend App | `business-app` | 프로젝트 고유/참조 도메인(survey·community·promotion·event·reward 등) | **선택(삭제·교체 대상)** |
| Web Runtime | `api-server` | Controller·Security·Flyway·WebSocket | 필수 |
| Migration CLI | `migration-tool` | 레거시 소스→표준 스키마 매핑·검증·ETL | **선택(이관 기간에만)** |
| Frontend | `frontend` | Next.js 16 App Router | 필수(화면은 선택 삭제) |

> 의존 방향: `foundation ← business-core ← business-app ← api-server` (비순환 단방향, ArchUnit 강제).

---

## 1. 사전 요구사항

- **JDK 25 LTS**, **Node ≥ 22 + pnpm**, **Docker**(로컬 DB), **PowerShell**(Windows) 또는 bash.
- Gradle/wrapper는 저장소에 포함(`./gradlew`).

### Java 25 실행 환경 확인

저장소 루트에서 `java --version`과 `javac --version`이 모두 25인지 확인한다. 이어서 `./gradlew --version`(Windows에서는 `.\gradlew.bat --version`)의 Launcher JVM과 Daemon JVM을 확인한다. 셸의 `PATH`, Gradle 실행기의 `JAVA_HOME`, IDE의 Gradle JVM 설정이 서로 다를 수 있다.

`JAVA_HOME`은 JDK 25를 가리키는데 셸에서 이전 버전이 실행된다면 현재 터미널에서만 JDK 25를 먼저 찾도록 설정한다.

```powershell
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
java --version
javac --version
.\gradlew.bat --version
```

Bash에서는 `export PATH="$JAVA_HOME/bin:$PATH"`로 설정한 뒤 `java --version`, `javac --version`, `./gradlew --version`을 다시 확인한다.

[Gradle](../../build.gradle)은 하위 모듈의 컴파일과 시험에 JDK 25 툴체인을 사용한다. [프로젝트 생성기](../../scripts/project-composer-preflight.mjs)가 다른 버전의 실행 JVM에 경고만 표시해도 빌드에는 JDK 25가 필요하다. 환경을 바꿨다면 실행 중인 생성기를 다시 시작한다. [이관 작업공간](migration-workspace-guide.md)은 지정한 실행 파일이 Java 25인지 별도로 검사한다.

### Java IDE 진단

VS Code/Antigravity의 Java 확장은 Eclipse JDT로, Gradle은 JDK 25의 javac로 소스를 검사한다. 따라서 Gradle 컴파일이 통과해도 IDE의 null 계약·미사용 항목 진단은 남을 수 있다. 로컬 `java.compile.nullAnalysis.mode`는 `automatic`으로 유지하고, 수정한 파일에 이전 진단이 남으면 명령 팔레트에서 `Java: Reload Projects`를 실행한다.

외부 라이브러리의 null 계약을 추가 인식시키는 설정은 전체 소스에 영향을 준다. 적용 전후에 같은 컴파일러로 전체 진단을 비교하고, 메서드 참조의 입력 계약을 확인한다. 경고 개수만 줄이기 위한 분석 비활성화나 일괄 람다 치환은 하지 않는다.

경고는 파일의 출처와 실제 소비자를 확인해 분류한다. QueryDSL 7.9는 [생성기](https://github.com/OpenFeign/querydsl/blob/7.9/querydsl-tooling/querydsl-codegen/src/main/java/com/querydsl/codegen/DefaultEntitySerializer.java#L516-L517)가 Q 클래스마다 `StringTemplate`을 명시적으로 import한다. [JDK 21 이름 충돌 방지 변경](https://github.com/OpenFeign/querydsl/pull/481)에서 비롯된 것으로, 사용하지 않는 Q 클래스에도 JDT의 unused import 경고가 생긴다. 생성물을 손으로 고치거나 전체 미사용 진단을 끄지 말고 생성기 수정 여부를 확인한다. 직접 작성한 코드의 미사용 import·호출되지 않는 private 보조 메서드는 참조를 확인해 정리하되, `RbacDemoSurfaceAuthorizationMatrixTest.SURVEY_PACK_BOUNDARY`처럼 [프로젝트 생성기](../../scripts/project-composer-source.mjs)가 소스로 읽는 표지는 Java 호출이 없다는 이유로 삭제하지 않는다.

#### 외부 변경 반영과 생성 소스 동기화

에이전트·Gradle·Git이 디스크를 바꿨는데 IDE의 파일·브랜치·진단이 함께 낡아 있으면 Java 오류부터 수정하지 말고 파일 감시기부터 확인한다. `Developer: Open Logs Folder`의 해당 창 `fileWatcher.log`에서 `gave up attempting to restart watcher`가 보이면 감시기가 중단된 상태다. `Developer: Reload Window` 후 Git 브랜치와 외부 파일 변경이 실제로 반영되는지 확인한다. 재시작만으로 충돌 원인이 해결됐다고 판단하지 않는다.

1. 로컬 `.vscode/settings.json`을 저장소 밖에 백업하고 아래 부분 설정 예제의 관련 키만 병합한다. 객체는 항목별로, `java.import.exclusions` 배열은 기존 항목을 보존해 합친다. 이 예제는 완성된 사용자 설정이 아니다. JDK 경로·DB 연결·개인 설정을 덮어쓰거나 커밋하지 않는다.
2. `files.watcherExclude`의 광범위한 `**/build/**`, `**/.next/**`는 예제처럼 `false`로 바꾼다. 컴파일 결과·캐시·리포트만 제외해 `build/generated/**`, `.next/types/**`, `.next/dev/types/**`를 감시 대상에 남긴다. 다른 상위 경로 제외가 있으면 함께 점검한다. 루트 `bin/**` 제외는 과거 저장소 복사본의 중복 탐색을 막는 용도다. 원본 소스나 worktree를 루트 `bin`에 두지 않는다.
3. `java.configuration.updateBuildConfiguration: automatic`으로 Gradle 설정 변경을 자동 반영한다. QueryDSL·MapStruct는 Gradle annotation processor 구성을 JDT가 가져오도록 한다. `java.import.exclusions`는 **프로젝트 탐색** 범위이며 소스 classpath나 파일 감시 설정과 다르다. 생성 경로를 무조건 `sourceSets`에 추가하거나 `java.project.sourcePaths`로 Gradle 모델을 덮으려 하지 않는다.
   - Gradle 9 병렬 모델 조회에서 `annotationProcessor ... without an exclusive lock`가 나면 [JDT LS #3807](https://github.com/eclipse-jdtls/eclipse.jdt.ls/issues/3807)과 대조한다. **사용자 설정**을 별도로 백업한 뒤 `"java.import.gradle.jvmArguments": "-Dorg.gradle.parallel=false"`를 적용한다. 이 키는 Java 확장 1.58에서 `machine` 범위이므로 workspace 예제에 넣지 않는다. 기존 JVM 인자는 보존해 합치되 반대 옵션을 함께 두지 않는다. AP 모델 조회가 일반 Gradle arguments를 다시 지정하므로 `--no-parallel`만 넣는 방식에 의존하지 않는다. 이 호환성 우회는 해당 IDE의 다른 Gradle 프로젝트 import에도 적용된다. 저장소 `gradle.properties`의 병렬 빌드와 CI는 그대로 유지한다. 확장의 수정판을 적용한 뒤에는 이 JVM 인자 없이 전체 모듈 갱신과 생성 타입 진단을 확인하고 제거할 수 있다.
4. `Java: Reload Projects`에서 **루트 프로젝트와 관련 모듈**을 선택하고 import/build 완료를 기다린다. import JVM 인자 변경은 기존 빌드 연결에 바로 반영되지 않으므로 루트도 갱신해야 한다. 루트가 목록에 없으면 `Java: Import Java Projects into Workspace`로 다시 가져온다. `QAddressBook` 같은 생성 타입과 test-fixtures 의존성이 정상 해석되는지 확인한다. JDT가 만드는 각 모듈의 `bin/generated-sources/annotations`도 소스이므로 모든 `**/bin/**`을 파일 감시에서 제외하지 않는다. `NO-SOURCE`인 fixture 모듈의 출력 디렉터리를 임의로 만들어 오류를 숨기지 않는다. 갱신 실패 시 Java 출력·언어 서버 로그의 첫 원인을 확인한다.
5. 모델 복구 후에도 생성 파일 오류가 남으면 참조하는 원본 타입이 현재 존재하는지, 최신 Gradle 생성물과 일치하는지 확인한다. 패키지 이동 전에 만들어진 Q 클래스·Mapper 구현이 JDT의 `bin/generated-sources/annotations`에 남을 수 있다. 오래된 생성물임을 확인한 파일만 저장소 밖으로 백업 이동하고 진단·대응 JDT 출력이 정리되는지 확인한다. 날짜만 보고 소스나 `bin` 전체를 지우지 않는다.
6. 외부에서 안전한 임시 소스를 추가·수정했을 때 IDE 진단이 갱신되고, 원복하면 진단이 사라지는지 확인한다. Gradle 컴파일과 최신 IDE 진단을 따로 검증한다. Gradle 통과만으로 남은 IDE 오류를 모두 오탐으로 분류하지 않는다.

<details>
<summary>Workspace 부분 설정 예제 — 기존 설정에 항목별 병합</summary>

```json
{
  "java.configuration.updateBuildConfiguration": "automatic",
  "java.import.gradle.annotationProcessing.enabled": true,
  "files.watcherExclude": {
    "**/build/**": false,
    "**/.next/**": false,
    "bin/**": true,
    "**/.gradle/**": true,
    "**/node_modules/**": true,
    "**/.pnpm-store/**": true,
    "**/.tmp/**": true,
    "**/coverage/**": true,
    "**/playwright-report/**": true,
    "**/test-results/**": true,
    "**/build/classes/**": true,
    "**/build/resources/**": true,
    "**/build/tmp/**": true,
    "**/build/reports/**": true,
    "**/build/test-results/**": true,
    "**/build/libs/**": true,
    "**/build/jacoco/**": true,
    "**/.next/cache/**": true,
    "**/.next/server/**": true,
    "**/.next/static/**": true
  },
  "files.exclude": {
    "bin/**": true
  },
  "search.exclude": {
    "bin/**": true
  },
  "java.import.exclusions": [
    "**/node_modules/**",
    "**/.metadata/**",
    "**/archetype-resources/**",
    "**/META-INF/maven/**",
    "**/bin/**",
    "**/build/**",
    "**/frontend/**",
    "**/.pnpm-store/**",
    "**/.tmp/**",
    "**/.gradle/**",
    "**/playwright-report/**",
    "**/test-results/**"
  ]
}
```

</details>

근거: [VS Code 파일 감시기 구조](https://github.com/microsoft/vscode/wiki/File-Watcher-Internals), [Java 확장의 프로젝트 갱신·Gradle annotation processing 설정](https://github.com/redhat-developer/vscode-java#supported-vs-code-settings). 이 예제는 진단 강도나 CI 검증을 낮추지 않는다.

---

## 2. 복제 & 리브랜딩

```powershell
# 1) 저장소 복제
git clone <this-repo> my-platform && cd my-platform

# 2) 패키지·프로젝트명 리브랜딩 (먼저 -DryRun 으로 영향 범위 확인!)
./scripts/rename-project.ps1 -NewPackage "com.mycompany" -NewProjectName "my-platform" -DryRun
./scripts/rename-project.ps1 -NewPackage "com.mycompany" -NewProjectName "my-platform"

# 3) 리브랜딩 후 컴파일 무결성 확인
./gradlew clean compileJava compileTestJava
```

> `rename-project.ps1`은 `nuri.*` 패키지·`group`·`rootProject.name`·로깅/메트릭 태그를 일괄 치환한다. 치환은 대소문자를 구분해 소문자 구명칭만 바꾸고, 뒤에 오는 문자로 형태를 고른다(`nuri/`→경로, `nuri_`→Prometheus 지표 이름, 그 밖→패키지·설정 키). 대문자 `NURI_*` 환경변수 이름은 바꾸지 않는다. `${NURI_SMS_*}` 처럼 설정 파일의 자리표시자로 읽히는 이름은 그대로 동작하지만, 설정 키를 환경변수로 덮어쓰는(완화 바인딩) 이름 — 예: `NURI_AUTHORIZATION_ISOLATED_CUTOVER`·`NURI_AUTHORIZATION_DISPOSABLE_DATABASE_ACK`·`NURI_LOG_RETENTION_ENABLED`·`NURI_ATTACHMENT_INTEGRITY_ENABLED` — 은 키가 `com.mycompany.*` 로 바뀌므로 `COM_MYCOMPANY_*` 로 직접 고쳐야 한다(격리 E2E·readiness 러너와 compose 포함). 식별자 문자 바로 뒤에 붙은 구명칭은 바꾸지 않으며, 남은 것은 실행 끝에 경고로 보고된다. 치환 대상 확장자는 구명칭을 실제 포함하는 tracked 파일의 `git ls-files` census 로 도출했고(`.mjs`·`.sql`·`.html`·`.ps1`·`.sh`·`.py`·`.toml`·`.imports`·`CODEOWNERS` 포함), `node_modules`·`.git`·`build` 류는 경로 세그먼트 필터로 재귀에서 실제 제외된다. **반드시 `-DryRun` 선확인** 후 실행하고, 완료 후 컴파일로 검증한다. 컴파일 통과만으로 끝나지 않는다 — 패키지 줄이 바뀌면 소스 해시에 결속된 원장이 어긋나므로, [SAST 예외 원장](../../config/security/false-positive-review.json)의 `file` 경로와 `sourceSha256` 을 재검토한다. 이 스크립트는 원본 저장소를 복제한 경로용이다. 재사용 생성물에서는 `-DryRun` 밖에서 멈춘다 — 치환이 생성물 하네스가 결속한 구성 표지(`config/modules/presets.json`)와 원본 검증 이력 스냅숏까지 바꿔, [원본 결속 해제](generated-project-additions.md#원본-결속-해제) 뒤에도 하네스가 시작하지 못하기 때문이다([ADR-0066](../02-architecture/decisions/ADR-0066-adopter-detach-and-upstream-upgrade.md)). 이름만 다른 새 제품이 목적이면 이 스크립트 대신 [재사용 Base 생성기](./reusable-base-guide.md)로 새 소스를 만드는 경로도 있다.

---

## 3. 환경 부트스트랩 (시크릿 · DB)
 
### 3.1 원클릭 부트스트랩
이 저장소는 환경변수 복제, 로컬 DB 구동, 패키지 설치를 한 번에 끝내주는 원클릭 부트스트랩을 지원합니다.
```bash
make bootstrap
# 또는 (Windows PowerShell)
powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap.ps1
```

### 3.2 필수 시크릿 (미설정 시 운영 기동 실패 = fail-fast)
 
| 환경변수 | 용도 | 비고 |
|---|---|---|
| `DB_URL` / `DB_USERNAME` / `DB_PASSWORD` | PostgreSQL 접속 | 운영은 기본값 없음(강제 주입) |
| `JWT_SIGNING_ACTIVE_KID` / `JWT_SIGNING_KEYS_JSON` | 접근·재발급 토큰의 ES256 서명 개인키 키링(API 만 받는다) | 생성·교체는 [키 교체 런북 8절](../04-operations/crypto-key-rotation.md) |
| `JWT_VERIFY_KEYS_JSON` | Next 프록시가 토큰을 검증하는 공개키 | 개인키는 Next 에 두지 않는다 |
| `ALGORITHM_KEY` | PII(주민번호 등) 암복호화 마스터키 | **운영 필수**, 로테이션 시 재암호화 선행 |
| `OLD_ALGORITHM_KEY` | PII 키 회전 중 구키 복호화 폴백 | 평상시 미설정, 회전 창에서만 임시 주입 후 폐기 |
| `RRNO_ACTIVE_KEY_ID` / `RRNO_KEYS_JSON` | 주민등록번호를 암호화하는 키링(AES-256-GCM) | 운영 오버레이 필수 — 둘 중 하나만 있거나 활성 키가 키링에 없으면 기동하지 않는다. 형식·교체는 [키 교체 런북 7절](../04-operations/crypto-key-rotation.md) |
| `ADMIN_INITIAL_PASSWORD` | 최초 기동에서 관리자 비밀번호를 정한다 | 운영 오버레이와 `deploy.sh` 는 배포할 때마다 이 값이 없으면 기동 전에 중단하며, 앱 최초 설정 때 `AdminPasswordProvisioner` 가 추측 가능한 비밀번호도 `PasswordPolicy.assertNotGuessable` 로 거부한다(이미 설정된 뒤에는 무시) |
| `MAIL_HOST` | SMTP 서버 | 없으면 메일이 로그로만 남으므로 운영 오버레이가 기동을 거부한다 |
| `CORS_ORIGIN_1` | 운영 CORS 허용 기본 오리진 | 운영 오버레이(`:?`), `deploy.sh`, `application-prod.yml`·`ProdRequiredPropertiesGuard` 가 누락·공백·`*` 를 차단한다(`CORS_ORIGIN_2` 는 선택) |
| `MFA_ACTIVE_KEY_ID` / `MFA_KEYS_JSON` | 보호계정 MFA 비밀을 암호화하는 키링 | 운영 오버레이 기본값(`MFA_REQUIRE_PROTECTED=true`)에서 필수 — 준비 절차는 [MFA 운영](../04-operations/mfa-operations.md#키-회전백업운영-적용) |

이 표는 안내이고 정본은 `docker-compose.prod.yml` 의 필수 선언(`${변수:?…}`)과 `scripts/deploy.sh` 의 배포 전 검증이다 — 둘이 이 표와 다르면 그쪽을 따른다.

운영에서 메일 발신자·로그인 잠금·첨부 점검·추가 오리진(`CORS_ORIGIN_2`) 등 선택 조정 변수는 `docker-compose.prod.yml` 에 값 없는 형태로 전달하며, 호스트/`.env` 에 값이 있을 때만 컨테이너에 들어간다(빈 값 `VAR=` 은 앱 기본값을 덮으므로 쓰지 않는다). 전달 목록은 `scripts/deploy-env-forwarding-contract.test.mjs` 가 앱이 읽는 변수와 대조한다.

마감이 내일이거나 오늘인 미완료 업무는 매일 09~12시에 담당자에게 한 번 알린다. 끄려면 `DEPT_JOB_DEADLINE_REMINDER_ENABLED=false` 를 준다([ADR-0069](../02-architecture/decisions/ADR-0069-department-task-status-deadline-and-comments.md)).

일정의 미리 알림은 등록자가 고른 때에 한 번 보낸다. 1분마다 확인하며, 끄려면 `SCHEDULE_REMINDER_ENABLED=false` 를 준다([ADR-0070](../02-architecture/decisions/ADR-0070-schedule-time-attendees-and-reminders.md)). 끈 동안에도 보낼 시각은 쌓이므로, 다시 켜면 아직 시작하지 않은 일정의 지난 알림이 한꺼번에 간다.

문서함의 휴지통은 매일 새벽 3시 30분에 30일이 지난 문서를 모든 버전의 파일까지 지운다. 끄려면 `DOCUMENT_BOX_TRASH_ENABLED=false` 를 준다([ADR-0088](../02-architecture/decisions/ADR-0088-document-box.md)). 끈 동안에는 휴지통이 계속 문서함의 저장 한도를 차지한다.

로그인 정책의 비밀번호 선택 항목은 기본으로 꺼져 있다. `LOGIN_PASSWORD_EXPIRY_DAYS`(사용 기간, 일)를 주면 마지막으로 바꾼 뒤 그 일수가 지난 비밀번호는 바꾸기 전까지 다른 기능을 쓸 수 없다 — 바꾼 시각이 없는 계정(이관·시드)은 가입일부터 세고 가입일도 없으면 지난 것으로 보므로, 켜기 전에 그런 계정이 있는지 확인한다. `LOGIN_PASSWORD_HISTORY_COUNT`(0~10)를 주면 바뀌기 전 비밀번호를 그 개수만큼 남겨 같은 비밀번호로 바꾸지 못하게 한다(켠 뒤 바뀐 비밀번호부터 남는다). 설명은 `application.yml` 의 `nuri.security.login` 주석이 정본이다.

운영 오버레이는 `api`·`frontend`·`edge` 컨테이너의 리눅스 권한을 모두 빼고(`cap_drop: ALL`, `no-new-privileges`) 메모리 상한을 두며, 네 서비스(`db`·`api`·`frontend`·`edge`) 모두 `json-file` 로그 롤링(`50m` × 5)을 적용한다. 메모리 상한은 `DB_MEM_LIMIT`(기본 `1024m`)·`API_MEM_LIMIT`(`1536m`)·`FRONTEND_MEM_LIMIT`(`768m`)·`EDGE_MEM_LIMIT`(`192m`, 받는 중인 요청 본문이 머무는 `/tmp` 128MB 를 포함하며 160MiB 아래로는 `deploy.sh` 가 배포를 멈춘다)로 바꾼다. `api` 힙은 상한에 비례해(시작 35%·최대 70%) 정해지며, JVM 옵션은 호스트 환경으로 받지 않는다(`ConfigSafetyLinterTest` 가 `api`·`frontend`·`edge` 격리와 고정 힙을 고정한다; `cap_drop: ALL`은 번들 `db` 대상이 아니며 `no-new-privileges:true`는 번들 `db`에도 적용한다(`docker-compose.prod.yml`의 `db.security_opt`)). `api`·`frontend`·`edge` 는 루트 파일 시스템도 읽기 전용(`read_only`)이다.
 
> 로컬/개발은 `application.yml`의 개발용 기본값으로 동작하거나, `bootstrap`이 템플릿에서 만드는 루트 `.env`·`frontend/.env.local`로 구동되지만, **운영(`prod`) 프로필은 위 값이 없으면 기동을 거부**한다. 시크릿은 절대 커밋하지 말 것(`.gitignore`가 `*.key`/`*.pem` 차단, `pre-commit`에 gitleaks 훅 — 설치 시 스테이징 시크릿 차단).

선택 환경변수(시크릿 아님): `BRAND_THEME` — 브랜드 프로필 축(`premium`|`krds-aligned`, 미설정 시 premium, allowlist 밖 값은 premium 강등). 새 브랜드 추가는 [design-tokens.md의 "30분 브랜드 프로필"](design-tokens.md#1-30분-브랜드-프로필--새-브랜드-추가-레시피)을 따른다.
 
### 3.3 로컬 DB 기동 (수동 설정 시)
 
```bash
docker compose up -d db     # postgres:17 (docker-compose.yml)
```
 
> **Flyway 자동 구성**: 빈 PostgreSQL 데이터베이스만 기동해두면 백엔드 서버 기동 시 현재 versioned migration과 repeatable seed가 순서대로 적용됩니다. 테이블 수·최신 migration 번호는 계속 변하므로 문서의 과거 수치를 기준으로 삼지 말고 `api-server/src/main/resources/db/migration/`, `flyway_schema_history`, `information_schema`에서 확인합니다. 엔티티·DDL 변경은 `:api-server:schemaValidationTest`로 빈 PostgreSQL 적용과 Hibernate `validate`를 검증합니다.
>
> ⚠ **원본 저장소의 체인은 예외입니다.** 새 빈 DB 에서는 V2_99 까지가 만든 구 인가 테이블을 걷는 Contract(운영자 절차)를 일반 기동이 실행하지 않아 V2_100 이 `Menu reorganization requires authorization Contract after V2_99` 로 멈춥니다. 새 로컬 DB 는 [권한 모델 배포 전환 절차](../04-operations/authorization-cutover-runbook.md#격리-검증과-새-프로젝트-초기화)의 리허설 오버레이(`docker-compose.authz-e2e.yml`, `authz_e2e` DB)로 만듭니다. 재사용 생성물의 DB 번들은 Contract 까지 리허설한 최종 스키마라 이 단계가 없습니다.
>
> ⚠ **관리자 행은 시드되지만 기본 비밀번호는 시드되지 않습니다.** `R__seed_framework.sql` 은 `webmaster`(`USRCNFRM_00000000001`)와 `ROLE_ADMIN` 매핑을 만들되, 비밀번호에는 로그인 불가 sentinel(`{disabled}...`)을 넣습니다. 최초 기동 전에 `ADMIN_INITIAL_PASSWORD` 환경변수를 주면 `AdminPasswordProvisioner`가 sentinel 상태일 때만 BCrypt 비밀번호를 1회 설정합니다. 설정 후에는 즉시 비밀번호를 변경하고 환경변수를 제거하십시오. 환경변수를 주지 않으면 계정은 로그인 불가 상태로 유지되며, 수동 INSERT는 필요하지 않습니다.

---

## 4. 기동 & 검증

```bash
# 개발 서버(백엔드+프론트 동시)
npm run dev              # = node scripts/dev.mjs (루트 .env 로드 후 API bootRun + FE 동시 기동; 같은 환경의 JWT 키링 주입으로 서명검증 비대칭 로그인 루프 방지, API 는 127.0.0.1 바인딩)

# 개별
npm run backend          # gradlew :api-server:bootRun
npm run frontend         # = pnpm -C frontend dev (frontend/scripts/next-cli.mjs: 셸의 서명 비밀 JWT_SIGNING_*·JWT_SECRET 을 걷고 127.0.0.1:3001)
```

> **원격 DB 로 기동할 때**: 루트 `.env` 의 `DB_URL` 이 이 기계(`localhost`·`127.0.0.1`·`::1`)가 아니면 `npm run dev` 는 Flyway 자동 적용을 끄고 띄웁니다. 작업 브랜치의 미병합 마이그레이션이 공유 DB 에 들어가지 않게 하려는 것이며, 엔티티가 쓰는 표·컬럼이 아직 없으면 기동이 스키마 검증(`ddl-auto: validate`)에서 멈춥니다. 공유 DB 적용은 [적용 로그](../04-operations/shared-oci-migration-apply-log.md)의 절차를 따릅니다. 일부러 적용할 때만 `DEV_REMOTE_FLYWAY=migrate` 를 주며, 그때도 개발 시드(`db/seed-dev`)는 넣지 않습니다.

컴파일·타입 게이트([AGENTS 범위별 검증](../../AGENTS.md#verification-by-change-scope)):

```bash
./gradlew compileJava compileTestJava     # 백엔드 컴파일 무결성
pnpm -C frontend run type-check        # 프론트엔드 타입 무결성
```

---

## 5. 커스터마이징

### 5.1 프로젝트 고유 기능 삭제

```powershell
# 기능 파일(config/modules/<기능>.json) 기반으로 도메인 경로를 제거 (여러 도메인은 쉼표 구분)
./scripts/delete-domain.ps1 -DomainName "informalsanction" -DryRun   # 먼저 확인
./scripts/delete-domain.ps1 -DomainName "informalsanction"
```

> `delete-domain.ps1`은 [기능 파일](../../config/modules/)을 SSOT 로 소비한다. 기능 파일이 없는 도메인명은 즉시 에러이고(알려진 기능을 함께 적는다), 지우는 도메인을 요구하는 도메인은 자동 동반 삭제된다. 판정은 생성기와 같은 간선 규칙(코드 참조·지원 파일·생성 묶음 선언)을 지금 트리에서 계산해 거꾸로 따라가는 `scripts/domain-deletion-plan.mjs` 가 하므로 생성물·이미 지운 트리·새 도메인을 스캐폴드한 트리에서도 동작하며, 지우는 도메인이 요구하는 도메인은 남는다(예: `board` 를 지우면 `comment`·`scrap`, 그리고 게시판 목록 API 를 쓰는 `community`; 포상은 결재를 참조하지 않아 `informalsanction` 을 지워도 남는다). 업무 앱 디렉터리 밖의 Java 파일(지우는 타입을 참조하는 api-server 컨트롤러·시험, 지원 파일)은 디렉터리 이름이 아니라 생성기 Java 투영과 같은 판정으로 골라 함께 지운다(행사·포상 컨트롤러는 `controller/business/operation`, 결재 컨트롤러는 `controller/business/approval` 에 있다). 삭제 후에는 지운 Java 타입을 참조하는 잔존 소스와 `tb_menu_info` 잔존 시드 라우트 후보를 경고로 출력하므로, 메뉴 정리는 후속 versioned migration 으로 수행한다. frontend 경로는 지우는 기능의 화면 소유(`owns.frontend`)와, 소유한 기능을 모두 지울 때의 함께 소유한 화면(`owns.frontendAny`)이다 — 생성기 투영의 화면 제외 규칙과 같다(11단계 C5, 종전에는 pack 도메인 전체를 지정할 때만 지웠다). 삭제 대상 후보(`business-app`)와 필수 유지(`business-core`)의 분류는 [ADR-0001](../02-architecture/decisions/ADR-0001-core-app-product-boundary.md)이 정본이며, 수동 삭제 후에는 반드시 `clean compileJava compileTestJava`로 회귀 확인한다.
> FE 라우트는 문자열 URL 참조를 타입 검사만으로 모두 잡을 수 없으므로 [재사용 Base 가이드](./reusable-base-guide.md)의 projection·도달성 검사로 메뉴와 화면의 잔존 참조를 함께 확인한다.
> 화면·탭·도메인을 퇴역시키거나 옮긴 뒤에는 관련 가이드와 결정 기록의 링크를 확인한다. 현행 기능을 가리키는 링크는 현재 정본으로 옮기고, 과거 구현을 보여 주는 링크는 그 구현이 있던 커밋으로 고정한다. 벤더 인증이나 전체 검증을 시작하기 전에 `node --test scripts/docs-link-integrity.test.mjs`로 저장소 문서의 경로와 앵커를 검사한다.

### 5.2 신규 도메인 추가(스캐폴드)

```powershell
./scripts/generate-domain.ps1 -DomainName "product" -FieldName "title"
```

> `business-app`의 `domain/<도메인>`에 Entity(`BaseEntity` 상속, 정적 `create` 빌더)·Repository, `service/<도메인>`에 Service와 `dto`(요청·응답 record)를, `api-server`에 Controller 골격을 생성한다. 기능 선언(`config/modules/<도메인>.json`) 초안·표준 용어 확인 SQL·다음 Flyway 번호는 파일로 쓰지 않고 콘솔에 출력한다. 생성 후 QueryDSL Q타입 재생성을 위해 `./gradlew clean :business-app:compileJava` 권장.

> 빠진 등록 지점(기능 선언·시작 구성·마이그레이션·권한·권한 묶음·미배정 권한 안내·화면 원장·처분·operation 바인딩·쓰기 `endpointPolicies`·서비스 `serviceGuardPolicies`·생성 POST·엔티티 census·`schema-validation` 게이트)은 [등록 점검기](../../scripts/domain-registration-doctor.mjs)(`node scripts/domain-registration-doctor.mjs <도메인> [--draft]`, 읽기 전용)가 원장 경로와 함께 "사람 판정 / 생성기 / 선택 등재"로 나눠 보인다. `--draft`를 붙이면 누락 지점에 붙여넣을 검토 초안만 출력하며(`defaultGroups: []` 유지), 원장 파일은 고치지 않는다. 소유권 축 같은 의미 판단은 [식별자 모델 가이드 §6](identity-model-guide.md#6-신규-도메인-추가-시-체크리스트)을 따른다.

> 스캐폴드는 명시적 CRUD를 생성한다. Service는 클래스레벨 `@Transactional(readOnly = true)`와 쓰기 메서드 트랜잭션을, Controller는 `api-server`에 배치한다. 정확한 handler `@PreAuthorize` 가드를 생성하지만, 실제 기능 카탈로그·operation binding과 기본 그룹 부여는 자동 등록하지 않는다. 도메인 정책을 검토 등록하기 전에는 요청이 거부되고 인가 린터도 red다. Flyway DDL은 버전·표준용어 충돌을 피하려고 파일로 쓰지 않고 검토용 초안만 출력한다.
> 생성 직후에도 도메인별 소유권·인가와 표준 용어는 사람이 확정해야 하며, `./gradlew clean compileJava compileTestJava`로 검증한다.
> 이 스크립트는 원본 저장소용이다. 재사용 생성물에서는 멈춘다 — 생성물 하네스가 생성 때의 Java 모집단·투영 타입에 묶여 있어 새 도메인의 파일과 인가 바인딩을 받지 못하고, [원본 결속 해제](generated-project-additions.md#원본-결속-해제) 뒤에도 그 결속은 풀리지 않는다([ADR-0066](../02-architecture/decisions/ADR-0066-adopter-detach-and-upstream-upgrade.md) 결정 4).

#### 5.2.1 컨트롤러·서비스 작성 관례 (실존 코드 기준)

아래는 실존 코드 관례를 상품 도메인으로 옮긴 예시다. `ProductApiController`와 `PRODUCT_UPDATE_ALL`은 예시이며, 사용할 실제 기능 코드와 각 HTTP method/path/handler를 [인가 원장](../../config/governance/authorization-policies.json)에 등록한 뒤 생성물을 갱신해야 한다. 미등록 경로는 거부된다.

- 참조 컨트롤러: [`DeptJobApiController`](../../api-server/src/main/java/nuri/api/controller/business/smarttoolkit/DeptJobApiController.java)(인가·로그인 주체 주입 포함), [`AddressBookApiController`](../../api-server/src/main/java/nuri/api/controller/business/addressbook/AddressBookApiController.java)(사용자 소유권 CRUD)
- 참조 서비스: [`DeptJobService`](../../business-core/src/main/java/nuri/business/service/deptjob/DeptJobService.java)(채번·소유권 가드), [`AddressBookService`](../../business-app/src/main/java/nuri/business/service/addressbook/AddressBookService.java)(명시 CRUD·소유권)

**Controller** — `api-server` 에 둔다(백엔드 헌법 제1조 4항). 비즈니스 로직은 넣지 않는다.

```java
@Tag(name = "Product", description = "상품 관리 API")           // springdoc
@RestController
@RequestMapping("/api/v1/products")
@RequiredArgsConstructor                                        // 생성자 주입
public class ProductApiController {

    private final ProductService productService;

    @Operation(summary = "상품 목록 조회")
    @GetMapping
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.ProductApiController#getProducts')")
    public ResponseEntity<ApiResponse<PageResponse<ProductResponse>>> getProducts(
            @RequestParam(required = false) String keyword,
            @PageableDefault(size = 10) Pageable pageable) {
        return ResponseEntity.ok(ApiResponse.success(
                PageResponse.of(productService.getProductList(keyword, pageable))));
    }

    @Operation(summary = "상품 등록")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.ProductApiController#createProduct')")
    @ResponseStatus(HttpStatus.CREATED)
    @PostMapping
    public ResponseEntity<ApiResponse<String>> createProduct(
            @LoginUser CustomUserDetails userDetails,           // 로그인 주체 주입
            @Valid @RequestBody ProductCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(
                productService.createProduct(userDetails.getEsntlId(), request)));
    }
}
```

| 규약 | 실체 | 근거 |
|---|---|---|
| 응답은 **항상** `ResponseEntity<ApiResponse<T>>` | `nuri.foundation.core.response.ApiResponse` — `ApiResponse.success(data)` | BE 헌법 제6조 |
| 생성(`POST`) 응답은 `201 Created` | `@ResponseStatus(HttpStatus.CREATED)` + `ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(...))` | BE 헌법 제6조 |
| 페이징 응답은 `PageResponse.of(page)` 로 감싼다 | `nuri.foundation.core.response.PageResponse` | BE 헌법 제6조 |
| 클라이언트 정렬 허용 시 `@SortableBy` 명시 | [`nuri.api.support.SortableBy`](../../api-server/src/main/java/nuri/api/support/SortableBy.java) — 미선언 시 `sort` 요청을 400 으로 거부(걷어 내며 무시하려면 `@UnsortedPageable`) | — |
| Entity 를 반환하지 않는다 (DTO 전용) | `ArchitectureTest.controller_should_not_depend_on_entity`(ArchUnit) | BE 헌법 제3조 |
| 비공개 읽기·쓰기에 명시적 인가 경계 필수 | `@PreAuthorize("@permissionPolicy.allowed(authentication, '정규클래스#메서드')")`와 원장의 정확한 기능 코드 | BE 헌법 제8조 1항 |
| 로그인 주체는 `@LoginUser CustomUserDetails` 로 받는다 | `nuri.business.security.annotation.LoginUser` | — |
| 요청 본문 검증은 `@Valid @RequestBody` | jakarta validation (`ProductCreateRequest`·`ProductUpdateRequest`·`ProductResponse` record 분리) | — |

> `SecurityAuthAnnotationLinterTest`는 실제 MVC method/path/handler 전체 집합과 검토된 `operationBindings`, 각 handler의 정확한 가드를 대조한다. 등록된 서비스 가드의 기능 코드와 helper 인자도 검사한다. `SecurePathsDeclarationSyncLinterTest`는 카탈로그·런타임 생성물과 실제 필터 연결을 확인한다. 검사 범위나 최소 커버리지를 줄여 새 경로를 통과시키지 않는다.
>
> 이 검사는 소유권·참여 관계의 모든 분기를 증명하지 않는다. 사용자 소유 데이터와 커뮤니티 첨부처럼 관계가 중요한 기능은 실제 서비스 부정 테스트를 함께 작성한다. [권한 단순화 설계](../02-architecture/authorization-simplification-design.md)와 [보안 실행 가이드](security-hardening-playbook.md)에 운영 계약과 검증 경계를 정리했다.

**Service** — 재사용 admin 코어면 `business-core`, 프로젝트 고유 도메인이면 `business-app`(BE 헌법 제1조).

```java
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)                 // 클래스 기본값: 읽기 전용
public class ProductService extends BaseAbstractService {

    private final ProductRepository productRepository;
    private final ProductMapper productMapper;  // MapStruct

    public ProductResponse getProduct(String id) {
        return productRepository.findById(id)
                .map(productMapper::toResponse)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional                              // 쓰기 메서드만 오버라이드
    public String createProduct(String userId, ProductCreateRequest request) {
        // 신규 @Entity 의 단일 PK 는 JPA 관리 생성(@GeneratedValue: SEQUENCE/IDENTITY/UUID)을 사용한다(DB 헌법 제5조 5항).
        // IdGenerationUtil 은 이미 영속된 레거시 수동 문자열 PK(@GeneratedValue 없음)에서만 쓰며, 접두사+길이 합이 컬럼 상한 이하여야 한다.
        String id = IdGenerationUtil.generateUniqueId("PROD_", 15, productRepository::existsById);
        productRepository.save(Product.builder().productId(id) /* ... */ .build());
        return id;
    }

    @Transactional
    public void updateProduct(String id, ProductUpdateRequest request) {
        Product entity = productRepository.findById(id)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "PRODUCT_UPDATE_ALL");   // IDOR 방어(서비스 계층 재검증)
        entity.update(request.title() /* ... */);                   // 더티 체킹 — save() 재호출 불필요
    }
}
```

| 규약 | 실체 | 근거 |
|---|---|---|
| 클래스에 `@Transactional(readOnly = true)`, 쓰기 메서드만 `@Transactional` | `ServiceReadOnlyTransactionalLinterTest`(api-server 하네스)가 신규 `@Service` 누락을 빌드 실패 처리 | BE 헌법 제9조 1항 |
| Entity↔DTO 변환은 **MapStruct** `@Mapper(componentModel = "spring")` | 예: `DeptJobMapper` — 수기 `from()` 대체 | README §프로젝트 구조 |
| 미존재 리소스는 `new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND)` → 전역 핸들러가 404 변환 | `GlobalExceptionHandler` | BE 헌법 제7조 |
| 소유권 재검증은 `SecurityUtil.assertOwnerOrPermission(owner, "정확한_우회_기능")` / `assertPermission("정확한_기능")`; owner-only는 `assertOwner` 유지 | `nuri.business.security.util.SecurityUtil` | BE 헌법 제8조 |
| 소유자 축(`loginId` vs `esntlId`)을 **대상 컬럼이 실제 저장하는 축과 일치**시킨다 | `IdentityAxisLinterTest` 가 `getCurrentUserId()` 사용을 차단 | BE 헌법 제8조 2항 · [identity-model-guide.md](identity-model-guide.md) |
| 상태 전이 로직은 엔티티 메서드(`entity.update(...)`)에 캡슐화 | — | BE 헌법 제5조 |
| 공통 가드(`required`/`notBlank`/`toPage`)는 `BaseAbstractService` 상속으로 사용 | `business-core/.../core/service/BaseAbstractService.java` | — |

> ⚠ `required(...)`는 프로그래밍 오류를 잡는 가드다. 물리 스키마상 nullable인 도메인 값에 걸면 정상 데이터 조회도 400으로 바뀔 수 있으므로, null 불가 계약을 실제 스키마·도메인 규칙에서 확인한 경우에만 사용한다.

**DB 테이블** — 스캐폴드는 `@Table(name = "tb_<domain>")`를 찍지만 테이블을 만들지 않는다. `api-server/src/main/resources/db/migration/`의 현재 파일과 `flyway_schema_history`를 확인한 뒤 다음 버전의 migration을 추가한다. 컬럼·객체 명명은 DB 헌법 제1~3조와 `meta_standard_*` 실조회를 따른다. Hibernate `ddl-auto: validate`이므로 테이블이 없으면 기동이 거부된다.

---

## 6. 파생 프로젝트 경계와 선택 기능

### 6.1 빈 DB와 스키마 검증

새 환경은 빈 PostgreSQL에 현재 Flyway 체인을 적용해 만든다(원본 저장소의 전체 체인은 V2_99 와 V2_100 사이에 인가 Contract 가 필요하다 — §3.3). 과거 DB dump를 수동 복원하거나 문서에 적힌 테이블 수를 목표로 삼지 않는다. 엔티티·DDL 변경 전후에는 `:api-server:schemaValidationTest`로 Flyway 전량 적용과 Hibernate `validate`를 확인한다. H2 단위 테스트의 green은 물리 PostgreSQL 정합 증거가 아니다.

### 6.2 RBAC와 소유권

기능 카탈로그·HTTP method/path/handler 원장과 DB의 복수 그룹·typed grant에서 현재 사용자 권한을 계산한다. HTTP와 메서드는 같은 기능 권한을 확인하고, 서비스의 소유자·참여자·개인정보 제한은 계속 적용한다. NAVIGATION 부여는 메뉴 표시만 허용한다. 핵심 3테이블과 원자적 감사 1테이블의 구조는 [설계](../02-architecture/authorization-simplification-design.md), 운영 DB 사전 검증과 전환은 [실행 절차](../04-operations/authorization-cutover-runbook.md)를 따른다. 로컬 검증은 OCI 적용 완료의 증거가 아니다.

### 6.3 단일 테넌트 전제

기본 프레임워크는 단일 테넌트다. 행 수준 다기관 격리가 필요한 파생 프로젝트는 tenant 식별·쿼리 필터·관리 경계·마이그레이션을 별도 설계해야 한다.

### 6.4 디자인 토큰

신규 화면은 [디자인 토큰 가이드](./design-tokens.md)의 시맨틱 토큰을 사용한다. 기존 팔레트 리터럴은 그 줄의 동결 표지(`palette-frozen:`)로 동결되어 있으므로 새 표지나 표지 항목을 임의로 더하지 않는다. 대규모 치환은 라이트·다크 실화면을 함께 검증한다.

### 6.5 레거시 데이터 이관 CLI

`migration-tool`은 소스 DB와 표준 PostgreSQL 타깃 사이에서 discover → plan → validate → load를 수행하는 독립 CLI다. 프로젝트의 일반 런타임에는 필요하지 않으며, 레거시 이관이 있는 파생 프로젝트에서만 포함한다.

```bash
npm run verify:migration
npm run review:migration
```

온라인 모듈 없이 별도 소스로 시작하려면 생산 저장소에서 `npm run migration:export -- --output build/migration-product/<새-디렉터리>`를 실행한다. 생성물에서는 npm 의존성 설치 없이 `npm run verify`와 `npm run review:status`를 사용한다.

첫 명령은 테스트·bootJar 기술 검증이고 둘째는 이관 제품의 검토 상태 보고다. 실제 실행은 [승인형 CLI 예시](../02-architecture/legacy-migration-tool-design.md)와 [복구 런북](../04-operations/migration-recovery-runbook.md)을 따른다. 두 문서는 독립 이관 제품의 같은 경로(`docs/02-architecture/legacy-migration-tool-design.md`·`docs/04-operations/migration-recovery-runbook.md`)에 실리고 재사용 생성물에는 싣지 않는다. mapping과 `--mode`만 넘기는 과거 진입점은 dry-run도 차단한다. `load --mode=commit`은 타깃 DB를 변경하므로 승인 plan, source/target identity, 기관 환경 검토와 백업·복구 근거가 필요하다. 기관 원장은 [검토 수명 가이드](governance-review-lifecycle.md)에 따라 작성하며 도구 자체의 쓰기 승인을 대체하지 않는다.

### 6.6 재사용 프로필과 기관 도입

원본 저장소에서 `npm run base:verify -- --profile core`를 실행하면 새 일회용 DB와 소스 산출물을 만들어 실제 프로필을 검증한다. `collaboration`·`demo`·`survey`·`approval`(시작 구성 선언 `config/modules/presets.json`)도 각각 실행하며 Docker·Java 25·Node·pnpm이 필요하다. 이 명령의 개발 검증 산출물과 공식 릴리스 태그 산출물의 경계는 [재사용 Base 가이드](reusable-base-guide.md)를 따른다.

생성물의 `npm run verify`는 해당 프로필의 계약·하네스·스키마·프런트를 검증한다. 원본 제품의 회귀 테스트는 생산 저장소에서 계속 실행한다. 기술 검증 통과, 일반 검토 일정의 최신성, 실제 기관 운영 승인은 서로 다른 판정이다. 생성물의 온라인·이관 승인 원장은 모두 `pending`에서 시작하고, 원본 운영 메모리는 upstream 이력으로만 보존한다.

생산 저장소의 CI는 기존 6개 required context와 시작 구성 생성 matrix(PR 은 시작 구성 셋을 한 레이아웃씩, main 은 다섯을 두 레이아웃씩)를 유지한다. 온라인 생성물의 CI는 `artifact-verification` 한 job에서 자기 프로필의 산출물 runner와 gitleaks working-tree·incremental 검사를 실행한다. 원본 workflow 전부·required 명세·package·pre-push는 `config/governance/upstream-verification/`의 비활성 이력이다. CodeQL·E2E·mutation·외부 배포·예약 작업은 기관 범위에 맞춰 다시 연결해야 하며, 기본 생성물 CI를 원본과 동등한 검증이나 운영 인증으로 해석하지 않는다.

생성물의 `verify:docs`는 `contracts`, `verify:be`는 `backend`, `verify:fe`는 `frontend`, `verify:adopter`는 `adopter`에 연결된다. `verify`·`verify:full`·`verify:fast`는 생성 당시 결속을 검사하는 `full`을 실행하고, `verify:push`는 생성 CI·pre-push와 같은 현재 프로젝트 검사(결속 해제 기록이 있으면 `independent`, 추가 등록이 있으면 `adopter`, 없으면 `full`)를 실행한다. 추가 등록한 소스나 결속 해제 뒤 바꾼 소스가 있으면 `verify`·`verify:full`이 실패하는 것이 정상이다(해제 자체는 실패 사유가 아니고, 해제 뒤 결과는 통과해도 인증 증거가 아니다 — [추가분 가이드](generated-project-additions.md)). `independent`와 PostgreSQL 외 DB 생성물 전용 `vendor-schema`를 뺀 범위는 공통 활성 계약을 먼저 검사한다. 생산자 전용 `base:*`와 기관 환경이 필요한 `verify:e2e`·`verify:ops` 별칭은 제거된다. 생성물 required-check 템플릿은 `remoteApplied: false`이고 브랜치·App이 미설정이므로 기관의 실제 ruleset과 런타임 검증을 별도로 구성한다. 자세한 명령별 범위는 [재사용 Base 가이드 §4](reusable-base-guide.md#4-산출물-검증)를 따른다.

---

## 7. 품질 게이트 (완료 전 필수)

아래 표는 생산 저장소의 실행 경로다. 온라인 생성물은 §6.6의 명령과 기관에서 구성한 추가 게이트를 사용한다.

| 도메인 | 명령 | 근거 |
|---|---|---|
| Backend 컴파일 | `./gradlew compileJava compileTestJava --warning-mode fail` | AGENTS 범위별 검증 |
| Backend 구조·보안 하네스 | `./gradlew :api-server:harnessTest` | 구조·계약·인가 린터 집합 |
| 실 DB 부트스트랩·스키마 | `./gradlew :api-server:schemaValidationTest` | Docker PostgreSQL 17 + Flyway + Hibernate validate + 쓰기 smoke |
| Backend 전체 로컬 게이트 | `./gradlew localGate` | 하네스·실 DB·전 모듈 테스트·JaCoCo·프런트 unit coverage |
| Full-stack 통합 게이트 | `npm run verify` / `make verify` | Backend·Frontend 핵심 게이트 단일 진입점(실제 PostgreSQL 스키마 검증 포함·Docker 필요, 브라우저 E2E와 원격 ruleset은 별도) |
| Frontend 타입 | `pnpm -C frontend run type-check` | AGENTS 범위별 검증 |
| 재사용 프로필 전체 기술 검증 | `npm run base:verify -- --profile core` | 새 격리 DB·소스 생성과 산출물 계약·Java·스키마·tsc·lint·build; 시작 구성 다섯 각각 실행 |
| 독립 이관 기술 검증 | `npm run verify:migration` | migration-tool 테스트·bootJar; 실제 기관 적재 승인과 구분 |
| 커버리지 | `make coverage` / `pnpm -C frontend test:coverage` | Backend JaCoCo + Frontend Vitest의 현재 설정 래칫 |
| 시크릿 스캔 | `gitleaks protect --staged --verbose`(설치 시) | pre-commit은 로컬 보조, CI `secret-scan`이 required check |
| 브랜치 보호 정합 | `npm run verify:ops` | 저장소 명세·CI·실제 GitHub ruleset 대조(네트워크·관리 읽기 권한 필요) |

---
*파생 제품·이관·검증 진입점 검토: 2026-09-14. 그 밖의 온보딩 내용 검토: 2026-08-19.*
