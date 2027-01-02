# Nuri SDLC (누리 SDLC)

> **Agent-Native Enterprise SDLC Framework**
>
> 전자정부 표준프레임워크 5.0(eGovFrame 5.0) 공통 컴포넌트를 **Next.js 16 (App Router)**와 **Spring Boot 4.2 + JPA** 기반의 현대적인 Full-stack 아키텍처로 전환하고, AI 에이전트 거버넌스·자동 검증 하네스·재사용 베이스 체계를 결합한 엔터프라이즈 SDLC 프레임워크입니다.

---

## 📑 프로젝트 개요 (Overview)

Nuri SDLC는 전자정부 표준프레임워크의 공통 컴포넌트를 최신 기술 스택으로 재구축하여, 엔터프라이즈 환경에서의 확장성·유연성·사용자 경험(UX)과 검증된 개발 생명주기(SDLC)를 극대화하는 것을 목표로 합니다.

- **Frontend**: 차세대 React 프레임워크인 Next.js 16을 활용한 고성능 UI/UX 구현.
- **Backend**: Spring Boot 4.2 및 JPA를 통한 비즈니스 로직의 현대화 및 도메인 중심 설계.
- **Visual Analytics**: 자체 SVG 차트 컴포넌트로 통계 대시보드 제공(외부 차트 라이브러리 없음).
<!-- upstream-only:start -->
- **재사용 베이스 프레임워크**: 이 저장소는 **신규 SI 구축·레거시 재개발을 위한 참조 구현과 재사용 베이스**다. 프로필 기반 추출과 레거시 이관 경계는 구현되어 있으나, 운영 투입 전에는 [활성 gap](./.agent/memory/known-gaps.md)과 환경별 검증을 확인한다. 시작은 [온보딩 런북](./docs/03-guides/getting-started.md)을 참조한다.
<!-- upstream-only:end -->

---

## 🛠 기술 스택 (Modern Tech Stack)

### Frontend
- **Framework**: Next.js 16.x (App Router)
- **Language**: TypeScript 5.x (Strict Mode)
- **Styling**: Tailwind CSS 4.x, Shadcn/UI (Modern Component System)
- **State/Data**: Axios, TanStack Query 5.x, Client/Server Components
- **Visualization**: 자체 차트 컴포넌트(`observability-charts`·`standard-chart-area`)
- **Communication**: WebSocket (STOMP/SockJS)
- **Icons**: Lucide React

### Backend
- **Core**: Spring Boot 4.2(Spring Framework 7), Java 25 (LTS)
- **Database**: PostgreSQL (JPA/Hibernate)
- **Architecture**: 멀티 모듈 (`foundation` / `business-core` / `business-app` / `api-server`). 단방향 의존·도메인 격리(ArchUnit)
- **Mapping**: MapStruct (엔티티↔DTO 컴파일타임 매핑 표준)
- **DB Migration**: Flyway (표준 베이스라인)
- **Security**: Spring Security 7.x, JWT (Json Web Token)
- **API**: RESTful API with OpenAPI 3.1 (springdoc 3.x)
- **Build**: Gradle 9.7.1 (Version Catalog)
<!-- upstream-only:start -->
- **Legacy migration**: 온라인 모듈과 분리된 오프라인 이관 CLI `migration-tool`(이관할 때만 선택 실행)
- **Flyway 기준선**: 원본 저장소의 버전 체인은 `V2_0` Postgres 표준 베이스라인에서 시작한다(생성 프로젝트는 DB 번들의 기준선을 쓴다). 이 체인은 새 빈 DB 에서 한 번에 끝까지 가지 않는다 — 「환경 설정 및 데이터베이스 자동 부트스트랩」의 원본 저장소 안내를 본다
<!-- upstream-only:end -->

---

## 📂 프로젝트 구조 (Project Structure — 멀티 모듈)

본 프로젝트는 **재사용 가능한 코어(`foundation`·`business-core`)와 프로젝트 고유 도메인을 물리적으로 분리**한 멀티 모듈 구조를 채택한다. 현재 제품 경계의 정본은 [ADR-0001](./docs/02-architecture/decisions/ADR-0001-core-app-product-boundary.md)이다.

```bash
egov-enterprise/
├── foundation/        # 최하위 코어: 공통 응답(ApiResponse·PageResponse)·ErrorCode·BaseEntity·보안 백본(JWT/IAM)·auto-config
├── business-core/     # 재사용 필수 코어: user·auth·menu·code·organization·policy + 공용 테스트 하네스
├── business-app/      # 선택/참조 도메인: board·survey·community·docbox·meeting·reservation·event·reward·schedule·note·mail·sms 등 (business-core 확장)
├── api-server/        # 진입점(Presentation Layer): Controller·API DTO. business-app/core 서비스 호출 (bootJar 실행 모듈)
└── frontend/          # Next.js 16 (App Router) 프런트엔드
```
- **의존 방향**: `api-server → business-app → business-core → foundation` (단방향·비순환). `DomainIsolationTest`는 엔티티의 도메인 격리를, `CrossDomainCouplingLinterTest`는 서비스의 교차 도메인 참조를 검사한다. 잔여 결합과 도메인 제거 시 확인할 경계는 [활성 gap](.agent/memory/known-gaps.md)에서 추적한다.
- **엔티티↔DTO 매핑**: MapStruct `@Mapper` 표준(수기 `from()` 대체). 신규 도메인은 스캐폴드 제너레이터(`scripts/generate-domain.ps1`)로 골격을 뽑되, Service·Controller 는 [getting-started §5.2.1](docs/03-guides/getting-started.md) 의 실존 관례(`ApiResponse` 래퍼·`@PreAuthorize`·`@Transactional(readOnly=true)`·MapStruct)대로 작성한다. 제네릭 `BaseCrudController`/`BaseCrudService`는 존재하지 않으므로 상속 대상으로 가정하지 않는다.
<!-- upstream-only:start -->
- **이관 도구**: `migration-tool/` 은 레거시→표준 스키마 데이터 이관 ETL CLI 다(독립 실행, foundation 미의존, 이관할 때만 선택 실행).
<!-- upstream-only:end -->

---

<!-- upstream-only:start -->
## 📊 현재 제공 범위 (Current Capability Boundary)

완료율이나 과거 Phase 번호 대신 현재 모듈과 실행 가능한 기능을 기준으로 범위를 설명한다. 미해결 위험과 운영 결정은 [.agent/memory/known-gaps.md](./.agent/memory/known-gaps.md) 및 [pending-decisions.md](./docs/04-operations/pending-decisions.md)에서 확인한다.

### 핵심 기능군
- **Administrative Tools**: 공통코드, 메뉴 관리, 화면 관리(앱 화면 목록·진입 권한·연결 메뉴), 로그(시스템/웹/개인정보 등) 관리.
- **Security & IAM**: 권한 그룹 관리, 사용자별 그룹 배정 등 정교한 RBAC 시스템.
- **Collaboration Suite**: 공지사항, 갤러리 게시판, 동호회 관리, 주소록.
- **Operational Support**: 부서/개인 일정 관리, 업무 보고(수신자 없이 개인 기록으로 저장하거나 수신자를 지정해 보고함에서 의견 교환), 온라인 설문 참여 및 결과 조회.
- **Analytics Dashboard**: User/Screen 방문 정보 시각화(자체 차트 컴포넌트).
- **CI/CD & DevOps**: GitHub Actions 통합 파이프라인, Docker Compose 개발/운영 환경.

---

## 🎨 UI/UX 특장점

1. **Dashboard First**: 대시보드 중심의 UI로 최근 공지, 설문 현황, 주요 통계를 한눈에 확인 가능.
2. **Glassmorphism Design**: 로그인 페이지 등 주요 진입점에 현대적인 디자인 트렌드 반영.
3. **Advanced Filtering**: Shadcn/UI 기반의 고성능 데이터 테이블과 필터링 시스템.
4. **Standalone Admin Pages**: 댓글 전역 관리 화면과 모니터링 허브의 첨부 무결성 점검.

---
<!-- upstream-only:end -->

### 로컬 개발 환경 초기화 (최초 1회 필수)
프로젝트 복제(clone) 후, 로컬 개발을 시작하기 전에 환경변수 설정, 로컬 Docker DB 실행, 그리고 의존성 패키지 설치를 한 번에 완료하기 위해 아래 명령을 실행합니다.
```bash
make bootstrap
# 또는 (Windows PowerShell)
powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap.ps1
```

부트스트랩은 루트 `.env`와 `frontend/.env.local`을 템플릿에서 만든다.

<!-- upstream-only:start -->
격리 E2E runner(`npm run verify:e2e`)는 환경 파일이 있는 클론에서 시작하지 않으므로, 브라우저 E2E는 `.env`가 없는 별도 격리 worktree에서 실행한다.

> ⚠ 부트스트랩이 만든 새 빈 DB 에 아래 `npm run dev` 를 바로 올리면 원본 저장소에서는 V2_100 이 권한 Contract 를 요구하며 멈춘다. 먼저 아래 「2. 환경 설정 및 데이터베이스 자동 부트스트랩」의 ⚠ 안내대로 DB 를 준비한다.
<!-- upstream-only:end -->

### 로컬 개발 통합 실행
아래 통합 실행 명령은 루트 `.env`를 읽어 같은 환경으로 백엔드와 프론트엔드를 실행합니다. DB는 앞 단계의 부트스트랩 또는 별도 구성으로 먼저 준비합니다.
```bash
npm run dev
# 또는 (Windows PowerShell)
.\start-dev.ps1
```

### 개별 실행 방식
#### 1. Backend (Java/Spring)
```bash
# 루트 디렉토리에서 실행
./gradlew :api-server:bootRun
```
- API Endpoint: `http://localhost:8080/api/v1`

#### 2. Frontend (Next.js)
```bash
cd frontend
pnpm install
pnpm dev
```
- Web Interface: `http://localhost:3001` — `pnpm dev`(`frontend/scripts/next-cli.mjs`)는 `127.0.0.1` 에만 바인딩하고 셸의 서명 비밀(`JWT_SIGNING_*`·`JWT_SECRET`)을 Next 에 넘기지 않는다. 다른 기기에서 열려면 자체 키쌍을 준 뒤 `pnpm dev -H 0.0.0.0` 으로 띄운다.

---

<!-- upstream-only:start -->
## ✅ 검증 진입점 (Verification Entry Points)

다음은 생산 저장소의 명령이다. 온라인 생성물의 명령·CI 범위는 아래 별도 설명과 [재사용 Base 가이드 §4](./docs/03-guides/reusable-base-guide.md#4-산출물-검증)를 따른다.

- `npm run verify:docs` / `verify:fast` / `verify:push` / `verify:full`: 비용 순으로 중첩된 로컬 프로파일. 넓은 검증이 필요할 때 변경 범위에 맞는 가장 가벼운 프로파일을 고른다 — 작업 중 검사는 영향 테스트이고, pre-push 가 곧 돌릴 묶음은 같은 커밋에서 미리 돌리지 않는다([SOP §6.2](./docs/03-guides/orchestration-protocol.md#62-검증은-한-커밋에-한-번)). `verify:full`은 실 PostgreSQL 스키마 검증을 포함해 Docker가 필요하다.
- `npm run verify:e2e`: 브라우저 E2E. runner가 새 격리 DB와 자신이 소유한 앱 프로세스를 만들며, 저장소 루트나 `frontend/`에 `.env`·`.env.local`이 있으면 시작하지 않는다. `make bootstrap`을 실행한 개발 클론이 아니라 `.env`가 없는 격리 worktree에서 실행한다([E2E 운영 Runbook](./docs/03-guides/e2e-test-guide.md)).
- `npm run base:verify -- --profile core`: 새 격리 PostgreSQL과 소스 산출물을 만들고 산출물의 계약·Java 하네스·실 DB 스키마·프런트 타입·lint·build를 검증한다. [시작 구성](./config/modules/presets.json) 다섯(`core`·`collaboration`·`demo`·`survey`·`approval`)이 같은 경로를 사용한다. [재사용 Base 가이드](./docs/03-guides/reusable-base-guide.md)를 따른다.
- `npm run verify:migration`: 온라인 UI 없이 독립 이관 모듈의 테스트·bootJar를 검증한다.
- `npm run migration:export`: 프런트·온라인 모듈 없이 이관 CLI의 독립 소스 제품을 새 디렉터리에 생성한다. 생성 후 해당 제품에서 기술 검증과 기관 검토를 수행한다.
- `node tools/requirements-workspace/server.mjs --workspace <Git 밖 경로>`: [요구사항 로컬 UI](./docs/03-guides/requirements-workspace-guide.md)에서 산출물 등록·로컬 OCR·설치 CLI의 AI 요구사항/쟁점/에픽 생성 후 개발 패키지·검수/감리 자료로 이어간다.
- `npm run review:status` / `review:migration`: 일반 검토 기한 경과와 미검토 상태를 별도 보고한다. 기관 배포·이관 승인은 [검토 수명 가이드](./docs/03-guides/governance-review-lifecycle.md)의 제품·환경별 원장으로 따로 확인한다.
- `.\gradlew.bat localGate`: Docker 기반 PostgreSQL 스키마 검증, 전 모듈 테스트, JaCoCo, 프론트 단위 검증을 묶은 Gradle 전수 lane. 생성물 신선도·운영 계약·정적 검사·프런트 build 까지 보는 넓은 로컬 검증은 `npm run verify` 다.
- `npm run verify:ops`: 원격 ruleset 등 네트워크·관리 권한이 필요한 운영 점검.
- 최종 병합 권위는 [.github/required-checks.json](./.github/required-checks.json)에 결속된 required CI다.

변경 범위별 최소 검증과 문서-only fast path는 [AGENTS.md](./AGENTS.md#verification-by-change-scope)와 [.githooks/README.md](./.githooks/README.md)를 따른다.

생산 저장소 CI는 6개 required context와 시작 구성 생성 matrix를 유지한다. 바뀐 파일의 소유 기능을 담은 시작 구성만 고르며, PR은 그중 `ci.pr`이 있는 `core`·`collaboration`·`demo`를 한 레이아웃씩, main은 최대 다섯을 두 레이아웃씩 생성·검증한다(`survey`·`approval`은 `ci.pr`이 null이라 main에서만 돈다). 온라인 생성물의 CI 범위, 명령 별칭과 기관이 다시 결속해야 할 검증은 [시작 가이드 §6.6](./docs/03-guides/getting-started.md#66-재사용-프로필과-기관-도입)과 [재사용 Base 가이드 §4](./docs/03-guides/reusable-base-guide.md#4-산출물-검증)를 따른다.

---
<!-- upstream-only:end -->

## 🛠 모듈러 모놀리스 & 이벤트 중심 설계

본 프로젝트는 단순한 계층형 구조를 넘어, 모듈 간 결합도를 낮추기 위해 다음 원칙을 준수합니다.

1. **의존 방향 유지**: 상위 모듈이 하위 모듈을 호출하고, 재사용 경계는 port/interface 또는 event를 우선한다. 현재 일부 구체 서비스·타 도메인 repository 결합은 예외로 남아 있으므로 “전부 인터페이스”라고 간주하지 않으며, [활성 gap](./.agent/memory/known-gaps.md)과 격리 테스트로 축소한다.
2. **이벤트 기반 동기화**: 사용자 삭제(`UserDeletionEvent`) 뒤 각 도메인의 정리, 메일·문자·알림 발송 요청처럼 후속 효과가 적합한 경로는 event를 사용해 결합을 줄인다. 모든 도메인 호출이 event 기반이라는 의미는 아니다.
3. **독립적 빌드 구성**: 라이브러리 성격의 모듈(`foundation`·`business-core`·`business-app`)은 `bootJar`를 생성하지 않으며, 온라인 실행 파일은 진입점 모듈(`api-server`)만 생성합니다.
<!-- upstream-only:start -->

이관 CLI(`migration-tool`)는 온라인 모듈과 별도의 실행 파일(bootJar)을 만듭니다.
<!-- upstream-only:end -->

---

## 🚀 개발 가이드

### 로컬 개발 환경 설정

#### 1. 필수 요구사항
- **Java**: 25 (LTS)
- **Node.js**: 22+ (`.nvmrc` = 22, 루트·`frontend` `package.json` 의 `engines.node` = `>=22.13.0`)
- **Package Manager**: 루트 npm(`package-lock.json`), 프런트엔드 pnpm 9(`frontend/pnpm-lock.yaml`)
- **Database**: Docker 또는 PostgreSQL 17
<!-- upstream-only:start -->
- **요구사항 도구**: npm(`tools/requirements-workspace/package-lock.json`)
<!-- upstream-only:end -->

#### 2. 환경 설정 및 데이터베이스 자동 부트스트랩 (Flyway 표준 베이스라인)
빈 PostgreSQL 데이터베이스를 준비하면 **Flyway가 스키마와 표준 참조 데이터(메타표준·공통코드·역할/권한·메뉴)를 구성**합니다. 현재 테이블·엔티티·컬럼 수는 migration에 따라 바뀌므로 README에 고정하지 않으며, CI의 PostgreSQL schema validation과 [getting-started.md](./docs/03-guides/getting-started.md) §6.1을 기준으로 확인합니다.

> ⚠ **관리자 계정 자격증명 정책**
>
> 빈 DB 부팅 시 repeatable 마이그레이션 `R__seed_framework`가 관리자 역할 계정을 만들지만 **로그인 가능한 비밀번호는 시드하지 않습니다**. 입력과 매칭되지 않는 sentinel 상태로 시작합니다.
>
> - **dev / e2e 프로필**: `spring.flyway.locations`가 `classpath:db/seed-dev`를 함께 적재하여 개발 전용 계정을 넣습니다(PostgreSQL 기준 — 다른 DB 로 생성한 프로젝트는 이 seed 를 적용하지 않으며 README 끝의 「데이터베이스」 절을 따릅니다). 공개 배포나 운영에 이 seed를 포함하지 않습니다.
> - **운영**: `ADMIN_INITIAL_PASSWORD` 환경변수를 주고 기동하면 `AdminPasswordProvisioner` 가 최초 1회 비밀번호를 설정합니다. 이미 설정된 비밀번호는 절대 덮어쓰지 않으며(재기동마다 되돌아가면 그 자체가 백도어), 로그인 후 즉시 변경하고 환경변수를 제거하십시오. 미설정 시 이 계정은 로그인 불가 상태로 남고 기동 로그에 경고가 남습니다.

<!-- upstream-only:start -->
원본 저장소의 버전 체인에서는 V2_2 가 `ROLE_ADMIN` 등 권한/메뉴 구조를 시드합니다.

> ⚠ **원본 저장소의 체인은 새 빈 DB 에서 한 번에 끝나지 않습니다.** V2_99 까지가 구 인가 테이블을 만들고, 그 테이블을 걷는 Contract 는 운영자 절차라 일반 기동이 실행하지 않습니다. 그래서 부트스트랩이 만든 새 `egovdb` 에 `npm run dev`·`bootRun` 을 그대로 올리면 V2_100 이 `Menu reorganization requires authorization Contract after V2_99` 로 멈춥니다. 새 로컬 DB 는 [권한 모델 배포 전환 절차 — 격리 검증과 새 프로젝트 초기화](./docs/04-operations/authorization-cutover-runbook.md#격리-검증과-새-프로젝트-초기화)의 리허설 오버레이(`docker-compose.authz-e2e.yml`, 별도 볼륨의 `authz_e2e` DB)로 만들거나, 폐기해도 되는 DB 임을 확인한 뒤 같은 문서의 Expand → Contract 순서를 밟습니다. 브라우저 검증만 필요하면 격리 실행기(`npm run verify:e2e`)가 DB 를 스스로 만듭니다. 생성 프로젝트의 DB 번들은 Contract 까지 리허설한 최종 스키마라 이 단계가 없습니다.
<!-- upstream-only:end -->

아래 원클릭 부트스트랩 명령을 실행하면 필요한 환경 파일 준비와 로컬 개발 환경 구성이 자동 수행됩니다.
```bash
# 원클릭 부트스트랩 (환경 복사 -> Docker DB 기동 -> 의존성 패키지 pnpm 설치)
make bootstrap
```

수동 구성을 원하는 경우 다음 단계를 거칩니다:
1. 환경 파일 복사(`scripts/bootstrap.ps1`·`bootstrap.sh`와 같은 동작, 이미 있으면 건너뛴다)
   - `.env.example` -> `.env` (docker compose 변수치환과 `npm run dev`가 읽는다. 백엔드 DB 접속 기본값은 `application.yml`에 있어 없어도 기동된다)
   - `frontend/.env.example` -> `frontend/.env.local`
2. 로컬 Docker PostgreSQL 17 구동 (`docker compose up -d db`)
3. 의존성 패키지 설치 (`npm ci --ignore-scripts` 및 `pnpm -C frontend install --frozen-lockfile`)
4. `:api-server:bootRun` 실행 시 자동으로 Flyway 마이그레이션 및 JPA 검증이 수행됩니다.

---

## 📚 문서 (Documentation)

> 📑 **전체 문서 인덱스: [docs/README.md](./docs/README.md)** — 추적 문서의 단일 진입점이다.
> 아래 표는 **자주 쓰는 문서만 추린 발췌**이며 전량이 아니다. 찾는 문서가 없으면 위 인덱스를 볼 것.

에이전트의 프로젝트 공통 운영 규칙 SSOT는 [AGENTS.md](./AGENTS.md)다. [GEMINI.md](./GEMINI.md)와 [CLAUDE.md](./CLAUDE.md)는 각 도구의 자동 탐색을 위한 얇은 어댑터이며 별도 정책 원본이 아니다. 사용자 홈 글로벌 규칙도 도구별 네이티브 경로를 통해 로드되므로 다른 도구가 자동 상속한다고 가정하지 않는다. 아래는 목적별 기술 문서 지도다. (문서는 `docs/` 이하 번호형 폴더로 분류되며 파일명은 kebab-case를 준수한다.)

### 🏛 아키텍처 (`docs/02-architecture/`)
| 문서 | 설명 |
|------|------|
| [백엔드 아키텍처](./docs/02-architecture/backend-architecture.md) | 계층 구조·모듈 경계 단일 참조점 |
| [프론트엔드 아키텍처](./docs/02-architecture/frontend-architecture.md) | App Router·서버 컴포넌트 전략 |
| [프론트엔드 디자인 시스템](./docs/02-architecture/frontend-design-system.md) | 디자인 토큰·컴포넌트 시스템 |
| [도메인 보안 & 회복탄력성](./docs/02-architecture/domain-resilience.md) | 고가용성 로직 설계 |
| [JPA 성능 가드레일](./docs/02-architecture/jpa-performance-guardrail.md) | N+1·페치 전략 |
| [Zero-Downtime 마이그레이션](./docs/02-architecture/zero-downtime-migration.md) | Expand-and-Contract 패턴 |
| [Pitest 뮤테이션 테스트](./docs/02-architecture/pitest-mutation-testing.md) | 테스트 방어력 검증 |
| [레거시 이관 도구 설계](./docs/02-architecture/legacy-migration-tool-design.md) | 다중 source→PostgreSQL 승인형 offline ETL(discover·plan·validate·load). 독립 이관 제품(`npm run migration:export`)의 `docs/` 에 함께 실리고 재사용 생성물에는 싣지 않는다 |

<!-- upstream-only:start -->
프레임워크 추출(재사용 생성물 만들기)은 [재사용 Base 생성 가이드](./docs/03-guides/reusable-base-guide.md)의 절차를 따른다.
<!-- upstream-only:end -->

### 📗 개발 지침 (`docs/03-guides/`)
| 문서 | 설명 |
|------|------|
| [온보딩 런북 (Getting Started)](./docs/03-guides/getting-started.md) | 복제→리브랜딩→부트스트랩→커스터마이징 실무 절차 |
| [오케스트레이션 프로토콜](./docs/03-guides/orchestration-protocol.md) | 태스크 등급·파이프라인 SSOT |
| [테스트 종합 가이드](./docs/03-guides/testing-guide.md) | 단위/통합/E2E 전략 SSOT |
| [E2E 운영 Runbook](./docs/03-guides/e2e-test-guide.md) | Playwright 환경·CI 최적화 |
| [API 문서화 가이드](./docs/03-guides/api-documentation-guide.md) | OpenAPI/Swagger |
| [DB 표준화 매뉴얼](./docs/03-guides/db-standardization-manual.md) | 물리 스키마 설계 실무 |
| [보안 하드닝 플레이북](./docs/03-guides/security-hardening-playbook.md) | 인증·필터·JWT |
| [CI/CD 파이프라인](./docs/03-guides/cicd-pipeline.md) | GitHub Actions |

### ⚙️ 운영 (`docs/04-operations/`)
| 문서 | 설명 |
|------|------|
| [성능 최적화 가이드](./docs/04-operations/performance-optimization-guide.md) | N+1·캐싱·FE 최적화 |
| [데이터베이스 최적화 가이드](./docs/04-operations/database-optimization-guide.md) | 인덱스·쿼리 튜닝 |
| [부하 테스트 가이드](./docs/04-operations/load-test-guide.md) | k6 부하 테스트 |
| [암호화 키 로테이션 런북](./docs/04-operations/crypto-key-rotation.md) | 운영 암호화 키 교체 절차 |
| [로그 보존/파기 정책](./docs/04-operations/log-retention-policy.md) | 로그 보존 기간·개인정보 파기 정책 |
| [결정 대기 백로그](./docs/04-operations/pending-decisions.md) | 제품·운영 결정 대기 항목 트래커 |
| [프로젝트 안전 삭제 가이드](./docs/04-operations/project-safe-deletion-analysis.md) | 프레임워크 간접 소비까지 포함한 안전 삭제 절차 |

---

<!-- upstream-only:start -->
## 🤝 기여 가이드

### Pull Request 전 확인사항

1. **빌드 검증**
   ```bash
   # 변경 범위에 맞춰 비용 순으로 고른다: docs < fast < push < full
   npm run verify:fast   # 컴파일·계약·타입·불변식 (가장 흔한 선택)
   npm run verify:push   # verify:fast + 거버넌스 하네스
   make verify           # == npm run verify:full — 실 PostgreSQL 스키마 검증 포함(Docker 필요)

   # Docker 사용 가능 시 넓은 로컬 검증(Gradle 부분만 보려면 .\gradlew.bat localGate)
   npm run verify
   ```

2. **코드 포맷**
   - Java: 자동 포매터는 두지 않는다 — `.editorconfig` 와 주변 코드의 형식을 따르고, 컴파일은 경고를 오류로 다룬다(`-Werror`)
   - TypeScript: ESLint(경고 0 허용, `frontend` 의 `lint` 스크립트) — Prettier 는 쓰지 않는다

3. **커밋 메시지 컨벤션**
   ```
   feat: 새로운 기능
   fix: 버그 수정
   refactor: 코드 리팩토링 (기능 변경 없음)
   docs: 문서 수정
   chore: 빌드/설정 관련 변경
   ```

---

## 📞 문의 및 지원

- **이슈 트래커**: GitHub Issues
- **기술 문의**: 프로젝트 Discussions

---
<!-- upstream-only:end -->

## 📄 라이선스 (License)

- 이 저장소의 자체 작성 코드·문서·거버넌스 자산은 평가·참조 및 사전 서면 승인된 프로젝트 활용으로 제한하는 비공개/전용 조건([LICENSE](./LICENSE))을 따른다.
- 전자정부 표준프레임워크(Apache-2.0) 및 서드파티 오픈소스·외부 스킬·DB 벤더 자산의 라이선스 경계는 [서드파티 오픈소스 고지](./docs/04-operations/third-party-notices.md)를 따른다.

---
