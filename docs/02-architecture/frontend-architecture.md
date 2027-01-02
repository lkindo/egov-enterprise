# Frontend Architecture: Nuri SDLC

> **상위 헌법**: 본 아키텍처는 [프론트엔드 디자인 및 UX 헌법](../../.agent/knowledge/frontend-ux-constitution/artifacts/constitution.md)(17조)의 논리적 지배를 받는다.
> **시각 규범**: 디자인 토큰 및 컬러 시스템은 [frontend-design-system.md](./frontend-design-system.md)를 참조한다.
> **현대화 결정**: 사용자 과업·프로필·접근성·데이터 소유권은 [ADR-0003](./decisions/ADR-0003-frontend-ux-modernization-principles.md)을 따른다.
> **URL 검색 상태 결정**: 개인정보성 업무 검색어의 제한적 URL 허용은 [ADR-0009](./decisions/ADR-0009-controlled-url-search-state.md)를 따른다.

## 🚀 Overview
본 프로젝트의 프론트엔드는 **Next.js App Router**와 **React**를 사용한다. 의존성 버전 범위는 [frontend/package.json](../../frontend/package.json), 정확한 설치 버전은 [pnpm lockfile](../../frontend/pnpm-lock.yaml)을 기준으로 판단한다.

## 🗺️ Data Flow Architecture

```mermaid
flowchart LR
    A["Browser (User)"] --> B["Next.js Proxy<br/>(Auth / RBAC)"]
    B --> C["App Router / Server Component"]
    C --> D{"누가 데이터를<br/>계속 소유하는가?"}
    D -->|"server-only 표시"| E["Server Service"]
    D -->|"client interaction/cache"| F["Domain Query Options<br/>TanStack Query"]
    D -->|"초기 핵심 + client cache"| G["Measured Prefetch<br/>Dehydrate/Hydrate"]
    E -->|"서버에서 직접 호출"| I["Spring Boot API"]
    G -->|"서버에서 미리 조회"| I
    G -->|"브라우저에서 캐시 복원"| F
    F -->|"동일 출처 /api/v1"| H{"전용 Route Handler가 있는가?"}
    H -->|"예"| J["Route Handler"]
    H -->|"아니요"| K["Next.js fallback rewrite"]
    J --> I
    K --> I
```

[공통 API 클라이언트](../../frontend/src/lib/api/client.ts)는 브라우저에서 `/api/v1`을 사용한다. [Next.js 설정](../../frontend/next.config.ts)은 전용 Route Handler가 먼저 요청을 처리하도록 나머지 경로에만 fallback rewrite를 적용한다. 서버에서 실행하면 `BACKEND_API_URL`, `NEXT_PUBLIC_API_URL`, 로컬 기본값 순으로 목적지를 정해 백엔드에 직접 요청한다.

## 🏗️ Core Architecture

### 1. Server Component First (RSC)
- **기본 구조**: 모든 컴포넌트는 기본적으로 **Server Component**로 설계한다.
- **Client Boundary**: 상호작용·브라우저 API·클라이언트 상태가 필요한 최소 실용 단위에만 `'use client'`를 적용한다.
- **비용 증거**: 직접 client 파일 LOC가 아니라 route별 client JS, hydration boundary, 실제 사용자 성능으로 판단한다.

### 2. Hub & Spoke Pattern (Orchestration)
복잡한 비즈니스 모듈은 단일 진입점인 `HubClient`를 통해 하위 기능을 오케스트레이션합니다.
- **URL State**: 헌법에 따라 `?tab=...` 등 쿼리 스트링을 사용하여 현재 활성화된 기능을 식별하고 SSR과의 연동성을 확보합니다.
- **URL Privacy**: page/sort/tab뿐 아니라 성명·사번·계정명 등이 포함될 수 있는 일반 업무 검색어도 화면별 route/query key allowlist 안에서는 URL에 둘 수 있다. 선언하지 않은 query는 재전파하지 않고 같은 화면의 조건 변경은 `replace`를 우선하며, 해당 값을 client log·analytics·오류 로그 payload에 복제하지 않는다. 이 허용은 URL 동기화 의무가 아니며 파생 제품은 범위를 더 좁힐 수 있다.
- **URL 금지 경계**: 앱은 자격증명, cookie·session 비밀, 인증·복구 token, 주민등록번호 등 고유식별정보, 금융·건강·생체 등 고위험 개인정보, 응답 데이터와 업무 본문을 의미하는 전용 URL field/state를 설계하거나 일반 검색창에서 입력을 요구·유도하지 않는다. 자유 검색어에 사용자가 예상 밖 값을 직접 넣는 경우를 클라이언트가 완전 판별할 수 없다는 점과 URL·browser history·외부 proxy/WAF/CDN log 잔존 가능성은 ADR-0009의 accepted residual risk이며, 고위험 용도 승인이나 인가 증거가 아니다.
- **Lazy Loading**: route JavaScript, 최초 표시, CLS, 접근 가능한 대체 표현을 측정해 지연 로딩 여부와 SSR 사용을 결정한다. `ssr: false`를 고중량 컴포넌트의 무조건적 기본값으로 두지 않는다.

### 3. Service Layer & Data Fetching
- **생성 operation 경계**: HTTP method·경로·query·응답 검증은 생성 operation descriptor(`types/generated-operations`)가 소유한다. 통신은 `lib/api/generated-api-client.ts` 의 `executeGeneratedOperation` 을 거치며, 서비스 클래스는 `ApiService.executeGenerated`(multipart 는 `executeGeneratedMultipart`)로 이를 위임한다.
    - **페이지 번호**: 화면·URL·서비스·API 가 모두 1 기반 `page`·`size` 하나다([ADR-0036](decisions/ADR-0036-api-paging-and-created-status-conventions.md)). 서비스는 받은 `page`·`size` 를 그대로 생성 operation 에 넘기고 ±1 변환이나 옛 이름(`pageIndex`·`pageUnit`·`pageNo` 등) 별칭을 두지 않는다. 한 번에 100건을 넘겨 받아야 하는 화면은 `lib/api/fetch-all-pages.ts` 로 끝까지 따라간다.
- **Server-owned read**: 클라이언트 캐시가 불필요한 표시 데이터는 server-only service/RSC가 소유할 수 있다.
- **Interactive server state**: mutation, background refresh, client cache가 필요한 데이터는 도메인 가까이에 typed TanStack `queryOptions`와 key hierarchy를 둔다. 중앙 거대 query-key registry를 만들지 않는다.
- **Initial critical data**: prefetch/hydration과 client fetch는 TTFB, 최초 데이터 표시, loading 노출, 중복 요청, route JS와 cache recovery를 representative route에서 비교한 뒤 선택한다. 임의 개수 quota는 없다.
- **Mutation**: optimistic update는 가역적이고 안전한 작업에만 사용한다. 보안·권한·파괴적 작업은 명시적 근거가 없으면 서버 확인 후 반영한다.

### 4. Next.js Proxy와 화면 진입 권한

[Proxy](../../frontend/src/proxy.ts)는 HttpOnly `accessToken`의 ES256 서명·만료·토큰 종류를 검증한다. [화면 진입 판정](../../frontend/src/lib/auth/page-authorization.ts)은 `/admin` 전체와 그 밖의 기능 권한이 지정된 화면에 적용한다. 검증된 사용자와 `GET /api/v1/auth/me`의 현재 권한을 대조하고 `PAGE_PERMISSIONS`를 기준으로 진입을 결정한다. 토큰의 역할이나 브라우저 쿠키만으로 권한을 부여하지 않는다. API와 서비스도 각각 접근 조건을 검사한다.

### 5. 메뉴와 언어 설정

- [나의 업무](decisions/ADR-0091-work-menu-groups.md)의 네 묶음은 주소 없는 메뉴다. [사이드바](../../frontend/src/app/components/layout/sidebar.tsx)는 이 묶음을 처음에 펼치고, 관리 센터의 분류는 접어 둔다. 메뉴 표시와 화면 진입 권한은 별도로 판정한다.
- [화면 언어](../../frontend/src/i18n/locales.ts)는 한국어가 기본이다. `NEXT_PUBLIC_ENABLE_I18N=true`로 빌드한 경우 영어를 선택할 수 있으며 날짜와 시각은 두 언어 모두 `Asia/Seoul`을 기준으로 한다.

## 🎨 Design System & UI Consistency
- **Styling**: **Tailwind CSS 4**와 **디자인 토큰**을 기반으로 한 유틸리티 퍼스트 디자인.
- **Profile-driven**: 공공 KRDS와 premium 같은 brand profile은 같은 시맨틱·상태·접근성 계약을 구현하며 light/dark 색상 모드와 독립적으로 선택한다.
- **Effects are conditional**: motion, gradient, blur는 이해와 피드백에 기여하고 대비·성능·reduced-motion을 해치지 않을 때만 사용한다.
- **Component verification**: 재사용 컴포넌트는 Vitest + Testing Library로 계약을 검증하고, 화면의 실제 사용자 흐름은 required Playwright E2E에서 검증한다. 실행되지 않는 카탈로그를 품질 증거로 간주하지 않는다.

## 📁 Directory Structure
```text
src/
 ├── app/             # App Router (Pages, Layouts)
 │   └── components/  # 앱 셸·layout·archetype 셸(patterns)·공용 ui
 ├── components/      # ui primitives(ui)·공용 composite(common)·도메인 UI(features·business·admin·account)
 ├── services/        # ApiService & 도메인 서비스
 ├── queries/         # TanStack Query 옵션
 ├── lib/             # auth·API client·navigation 등 공용 로직
 ├── hooks/           # Custom Hooks
 ├── contexts/        # React Context(인증·레이아웃·미저장 변경·WebSocket)
 ├── extensions/      # 슬롯 등록·기능 확장 레지스트리
 ├── i18n/            # 다국어(ko/en) 메시지·로케일 유틸
 ├── config/          # 사이트·모듈·게시판 설정
 ├── styles/          # 테마 CSS(brand profile)
 ├── types/           # TypeScript Definitions (Generated API)
 └── proxy.ts         # Next 16 proxy(구 미들웨어): CSP·인증·화면 권한
```

---
*Verified against `frontend/package.json`, current proxy structure, ADR-0003, and ADR-0009: 2026-09-05*
