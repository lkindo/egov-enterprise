# Backend Architecture Blueprint

이 문서는 **Nuri SDLC** 백엔드의 현재 모듈 경계와 구현 관례를 설명하는 아키텍처 지도다. 규범은 [백엔드 API 및 아키텍처 헌법](../../.agent/knowledge/backend-api-constitution/artifacts/constitution.md), 실제 상태는 현재 코드와 빌드 설정이 우선하며 이 문서 자체는 별도의 SSOT가 아니다.

---

## 1. 멀티 모듈 아키텍처 & 단방향 의존성 흐름

[원본의 다섯 Gradle 모듈](../../settings.gradle) 중 온라인 앱은 네 모듈로 구성한다. 화살표는 운영 코드의 직접 프로젝트 의존성을 가리킨다. [`api-server`](../../api-server/build.gradle)는 세 라이브러리를 직접 참조한다. [`business-app`](../../business-app/build.gradle)과 [`business-core`](../../business-core/build.gradle)는 각각 한 단계 아래 라이브러리를 `api`로 노출한다.

```mermaid
graph TD
    api["📦 api-server<br>(Web Controller & REST API Layer)"]
    app["📦 business-app<br>(Project Domain Service Layer)"]
    core["📦 business-core<br>(Reusable Admin Core Domain & Service)"]
    fnd["📦 foundation<br>(Common Contracts, Security Backbone & Utilities)"]
    mig["📦 migration-tool<br>(Legacy → 표준 스키마 이관 ETL CLI · foundation 미의존 독립)"]

    api --> app
    api --> core
    api --> fnd
    app --> core
    core --> fnd

    style api fill:#1e293b,stroke:#0f172a,stroke-width:2px,color:#f8fafc
    style app fill:#293548,stroke:#1e293b,stroke-width:2px,color:#f8fafc
    style core fill:#334155,stroke:#1e293b,stroke-width:2px,color:#f8fafc
    style fnd fill:#475569,stroke:#334155,stroke-width:2px,color:#f8fafc
    style mig fill:#334155,stroke:#1e293b,stroke-width:2px,color:#f8fafc,stroke-dasharray: 4 3
```

[Gradle 9.7.1](../../gradle/wrapper/gradle-wrapper.properties)과 [JDK 25 툴체인·Spring Boot 4.2.1](../../build.gradle)을 사용한다. 실행 파일과 배포 경계는 다음과 같다.

| 실행 대상 | 조립과 실행 | 직렬화 |
|---|---|---|
| 온라인 `api-server` | [컨테이너](../../api-server/Dockerfile)는 Temurin JDK 25에서 빌드하고 JRE 25에서 실행한다. Flyway는 온라인 스키마를 관리한다. | [공통 JSON 처리](../../foundation/build.gradle)는 Jackson 3(`tools.jackson`)을 사용한다. |
| 오프라인 `migration-tool` | 온라인 모듈에 의존하지 않는 [독립 실행 JAR](../../migration-tool/build.gradle)다. CLI로 실행하거나 [로컬 이관 작업공간](../03-guides/migration-workspace-guide.md)에서 Java 25로 호출한다. | 승인 산출물의 호환성을 위해 [Jackson 2 유지 결정](decisions/ADR-0024-spring-boot-4-two-phase-migration.md)을 따른다. |

[프로젝트 생성기](project-composer-design.md)는 선택한 업무를 온라인 멀티모듈 또는 단일모듈로 내보낸다. 두 형태 모두 이관 도구를 제외한다. 독립 이관 제품은 원본의 `npm run migration:export`로 내보낸다([ADR-0062](decisions/ADR-0062-exclude-migration-tool-from-generated-projects.md)).

### 1.1 모듈별 격리 경계 및 책임 명세

| 모듈명 | 패키지 루트 | 핵심 책임 (Responsibility) | 허용 의존 모듈 |
|:---|:---|:---|:---|
| **api-server** | `nuri.api` | REST·WebSocket 진입점, OpenAPI 명세 생성, 요청 검증, 온라인 앱 조립 | `business-app`, `business-core`, `foundation` |
| **business-app** | `nuri.business` | 선택 업무의 도메인 서비스(board·schedule·notification·workrequest·meeting·docbox 등) | `business-core` |
| **business-core** | `nuri.business` | 재사용 admin 코어 도메인(user·auth·menu·code·department·system 등), 보안 유틸(`SecurityUtil`), 테스트 하네스 | `foundation` |
| **foundation** | `nuri.foundation` | 공통 계약(`ApiResponse`·`PageResponse`·`ErrorCode`·`GlobalExceptionHandler`), 글로벌 공통 Entity(`BaseEntity`/`BaseTimeEntity`), 보안 백본(JWT/IAM/filter), `DashboardItemProvider` 포트, auto-configuration | 없음 (독립 모듈) |
| **migration-tool** | `nuri.migration` | 레거시→표준 스키마 이관 ETL CLI(mapping.yml DSL·SourceIntrospector·EtlExecutor·MigrationVerifier) | 없음 (foundation 미의존 독립) |

> [!WARNING]
> **순환 의존성과 역참조 차단**
> `api-server`는 `business-app`/`business-core`의 공개 service·port를 통해 도메인 로직에 접근하고, 공통 계약(`ApiResponse`·`ErrorCode`·`PageResponse`)은 `foundation`에서 취한다. port/interface와 event를 우선하지만 현재 `business-app` 안에는 구체 서비스 주입과 타 도메인 repository 참조가 일부 남아 있다. `DomainIsolationTest`·`ServiceLayerIsolationTest`가 검사하는 정확한 금지 방향과 예외 범위를 넘어 “모든 결합이 인터페이스화됐다”고 주장하지 않는다.

---

## 2. 영속성 데이터 레이어 격리 (Entity 가두기)

백엔드 헌법 제3조에 의거하여, **JPA Entity 객체는 영속성 레이어(`business-core`/`business-app` 내부)에 완전히 갇혀 있어야 하며, API 프레젠테이션 레이어로 직접 흘러가서는 안 된다.**

```mermaid
sequenceDiagram
    autonumber
    actor Client as Client Component
    participant Ctrl as api-server Controller
    participant Svc as BoardService
    participant Query as BoardQuerySupport
    participant Repo as BoardRepository
    participant DB as PostgreSQL 17

    Client->>Ctrl: GET /api/v1/boards/{bbsId}
    Ctrl->>Svc: getBoardPosts(bbsId, 검색 조건, pageable)
    Svc->>Query: listPosts(검색 조건, pageable, 필터)
    Query->>Repo: searchArticles(condition, pageable)
    Repo->>DB: SELECT ... FROM tb_bbs_item ...
    DB-->>Repo: Return Result
    Repo-->>Query: BoardSearchResult 페이지
    Note over Query: BoardMapper.toDto로 조회 결과를 변환
    Query-->>Svc: BoardDto 페이지
    Svc-->>Ctrl: BoardDto 페이지
    Ctrl-->>Client: ApiResponse로 감싼 PageResponse (JSON)
```

[게시글 목록 저장소](../../business-app/src/main/java/nuri/business/domain/board/BoardRepositoryCustom.java)는 조회 전용 `BoardSearchResult`를 반환한다. [BoardQuerySupport](../../business-app/src/main/java/nuri/business/service/board/BoardQuerySupport.java)가 이를 `BoardDto`로 변환하고 [컨트롤러](../../api-server/src/main/java/nuri/api/controller/business/board/BoardApiController.java)가 페이지 응답으로 감싼다.

### 2.1 레이어 간 격리 규칙

1. **JPA Entity 은닉**: 
   - `nuri.business.domain.*` 패키지에 위치한 모든 JPA Entity 클래스는 Controller의 메서드 파라미터나 반환 타입으로 절대 사용할 수 없다.
   - 외부 JSON 계약은 전용 DTO를 사용한다. dashboard·menu·health·satisfaction은 각각 `DashboardResponse`·`MenuListResponse`·`HealthStatusResponse`·`SatisfactionAverageResponse`로 응답하며, [ResponseContractLinterTest](../../api-server/src/test/java/nuri/api/harness/ResponseContractLinterTest.java)의 외부 `Map`/`Object` payload census는 0건이다. 내부 대시보드 SPI의 `Map`은 응답 전에 DTO로 변환한다. 파일·스트림은 헌법 제6조의 승인된 별도 전송 계약을 따른다.
   - DTO는 불변성과 가독성을 위해 Java **Record** 클래스 사용을 권장한다. [백엔드 헌법 제12조]
2. **DTO 매퍼(Mapper) 적용**:
   - Entity ➔ DTO 변환은 서비스 레이어의 종결 시점(Service Method return 직전)에 수행한다.
   - 엔티티↔DTO 매핑 표준은 **`MapStruct`**(`@Mapper(componentModel = "spring")`)이며, 매퍼 대부분이 컴파일타임 `@Mapper`로 생성된다. 복잡하거나 외부 호출을 수반하는 일부 DTO에 한해 수동 static `from()` 메서드를 점진적으로 보존한다.
3. **도메인 캡슐화 원칙**:
   - 비즈니스 규칙과 상태 전이 로직은 Entity 내부 메서드에 캡슐화하여 도메인 모델의 자율성을 보장한다. Service는 트랜잭션 경계 관리와 흐름 제어에 집중한다. [백엔드 헌법 제5조]
4. **N+1 쿼리 방어**:
   - 일괄 조회는 [백엔드 헌법 제14조](../../.agent/knowledge/backend-api-constitution/artifacts/constitution.md)에 따라 단건 연관과 컬렉션을 구분한다. [쿼리 수 검사](jpa-performance-guardrail.md)와 함께 페이지 경계의 누락·중복과 총건수를 확인한다.

---

## 3. PostgreSQL 트랜잭션 전파 및 격리 전략

현재 런타임과 실 PostgreSQL 계약 테스트의 기준은 **PostgreSQL 17**이다. 배포 사업자나 특정 클라우드는 이 아키텍처의 고정 전제가 아니며, 접속 대상은 외부화된 datasource 설정으로 결정한다.

기동 시 [Flyway](../../api-server/src/main/java/nuri/api/config/FlywayConnectionConfig.java)는 앱과 같은 PostgreSQL 풀에서 연결을 빌리되 마이그레이션 동안 소켓 읽기 제한을 해제한다. 풀에 반환하면 앱의 제한이 복원된다. 이관 SQL 실행 시간은 마이그레이션 파일의 `statement_timeout`으로 따로 제어한다. [DB 오류 응답과 timeout](../04-operations/database-optimization-guide.md#db-오류-응답과-timeout)에 장시간 이관 중 상태 점검과 재기동 판단 기준이 있다.

### 3.1 읽기 전용 트랜잭션 디폴트 전술
- 조회 서비스 경계는 `@Transactional(readOnly = true)`를 기본으로 삼아 쓰기 의도가 없음을 명시하고, JPA 공급자의 flush·dirty-checking 최적화가 적용될 수 있게 한다.
- 이 표시는 **읽기 복제본 라우팅을 보장하지 않는다.** 현재 저장소에는 read/write datasource routing 설정이 없으므로 모든 트랜잭션은 구성된 datasource를 사용한다. 복제본 분산이 필요하면 별도 라우팅 구성과 통합 테스트를 먼저 추가해야 한다.

```java
package nuri.business.service;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true) // 모듈 내 모든 메서드 기본 읽기전용 설정
public class BoardService {

    // 조회는 클래스 레벨의 설정을 그대로 상속받음
    public BoardResponseDto getBoard(String bbsId) {
        ...
    }

    // 쓰기 작업이 일어나는 경우에만 명시적으로 쓰기 전용 트랜잭션 선언
    @Transactional
    public BoardResponseDto createBoard(BoardRequestDto request) {
        ...
    }
}
```

### 3.2 격리 수준 및 쓰기 전용 격리
- 트랜잭션 격리 수준은 PostgreSQL의 디폴트인 `READ_COMMITTED`를 표준으로 한다.
- 낙관적 락(Optimistic Lock)이 필요한 경우, 해당 엔티티에 `@Version` 컬럼을 명시하고 동시 갱신 테스트로 충돌 처리를 검증한다. `BaseEntity`는 감사 필드만 제공하며 `@Version`을 자동 제공하지 않는다.

## 4. 테스트 가능한 아키텍처 (Testable Architecture) & 예외 처리

백엔드 헌법 제16조에 따라, Nuri SDLC 백엔드 코드는 테스트 가능한 경계로 작성하고 커버리지·뮤테이션 테스트를 결함 탐지 신호로 사용한다. 이 지표는 테스트 강도를 보조하지만 시스템 무결성 전체를 증명하지는 않는다.

### 4.1 Mutation Score 강제 및 커버리지
- 단위 테스트 및 통합 테스트 작성 시, 코드의 논리적 허점을 파고드는 **Mutation Testing (의도적 버그 주입)**을 통과해야 한다.
- CI의 `mutation-scope` 매트릭스는 각 스코프에 `STRICT_MUTATION=true`를 주입하여 최소 **Mutation Score 75%**를 하드 게이트한다. 전체 결론은 required check인 `mutation-test`가 집계하므로 어느 한 스코프라도 미달하면 병합이 차단된다. 로컬 PIT는 환경변수 미설정 시 `mutationThreshold=0`의 리포트 전용이다.
- 상세: [PITest 연동](pitest-mutation-testing.md) · 테스트 전략: [testing-guide.md](../03-guides/testing-guide.md)

### 4.2 글로벌 예외 처리 (Global Exception Handling)
- 컨트롤러 내에서 `try-catch` 블록 사용을 지양하고, 대신 `@RestControllerAdvice` 기반의 `GlobalExceptionHandler`에 에러 처리를 위임한다. [백엔드 헌법 제7조]
- 비즈니스·검증 예외는 `GlobalExceptionHandler`가 `ApiResponse.error(...)`로 변환한다. 오류 envelope는 `success`, 실제 HTTP 상태와 맞춘 `status`, `code`, `message`, `data`, `timestamp`를 가지며 검증 실패에는 선택적으로 `errors`가 추가된다.

### 4.3 API 응답 래퍼 표준 (ApiResponse)
- JSON 정상 응답은 공통 래퍼 `ApiResponse<T>`를 사용한다. 파일 다운로드·전체 결과 스트림은 [백엔드 헌법 제6조](../../.agent/knowledge/backend-api-constitution/artifacts/constitution.md)의 승인 예외이며, `ResponseContractLinterTest`가 정확한 파일·핸들러 목록과 전송 계약을 검사한다. Entity 직접 반환은 금지한다.

### 4.4 Validation 연쇄 동기화 (DB ➔ BE ➔ FE)
- DTO의 유효성 검증 규칙(`@Size`, `@NotNull` 등)은 실제 저장 경로의 DB 물리 제약조건과 표준 메타에 부합해야 한다. 업무 사양에 따라 더 좁은 길이·논리 검증을 둘 수 있지만 물리 한계를 약화할 수는 없다. 예를 들어 권한명은 물리 길이 100자 안에서 승인된 제품 입력 제한 60자를 유지한다([ADR-0013](decisions/ADR-0013-standard-text-length-alignment.md)). [백엔드 헌법 제16조]
- **동기화 파이프라인**: `PostgreSQL 물리 스키마` ➔ `Spring Boot DTO Validation` ➔ `Next.js Zod Schema`
- 현재 집행 범위는 표적 Entity→DTO→OpenAPI 계약과 생성 타입·Zod 정합 검사, 실제 PostgreSQL 스키마 검증이다. 전체 필드의 업무 의미까지 자동 증명하지 않으며 날짜·기간·기존 데이터 경계는 [입력 계약 검증 범위](../04-operations/readiness-followups.md#날짜입력-계약)를 따른다.

---

## 5. Security Context 및 SecurityUtil 기반 인증 위상

[Spring Security 필터 체인](../../api-server/src/main/java/nuri/api/config/ApiSecurityConfig.java)(`business-core`의 [SecurityConfig](../../business-core/src/main/java/nuri/business/security/config/SecurityConfig.java)는 `@ConditionalOnMissingClass` 폴백)에서 [JWT 인증 필터](../../foundation/src/main/java/nuri/foundation/security/jwt/JwtAuthenticationFilter.java)가 인증 결과를 `SecurityContextHolder`에 설정한다. 서명 방식은 [ES256](decisions/ADR-0060-asymmetric-jwt-signing.md)이고 [JWT 구현](../../foundation/build.gradle)은 Nimbus JOSE + JWT를 쓴다. 서비스는 자원별 권한과 소유 관계를 다시 확인한다.

온라인 앱은 [가상 스레드를 기본으로 활성화](../../api-server/src/main/resources/application.yml)한다. 별도 비동기 작업으로 넘어갈 때는 `SecurityContext`와 MDC가 자동으로 전달된다고 가정하지 않는다. 호출자의 인증 정보가 필요한 작업은 `DelegatingSecurityContextExecutorService` 등으로 위임하고 전파와 정리를 시험한다. Java 25에서 운반 스레드 고정은 [JFR로 측정](../04-operations/load-test-guide.md)하고 JDBC 풀 대기는 별도로 확인한다.

📦 **패키지 경로**: `nuri.business.security.util.SecurityUtil` (business-core)

### 5.1 SecurityUtil을 통한 보안 검증 사용 예시

컨트롤러의 기능 인가와 별개로, 서비스는 해당 자원의 소유권·관계 조건을 다시 검사한다. 예를 들어 [주소록 삭제 서비스](../../business-app/src/main/java/nuri/business/service/addressbook/AddressBookService.java)는 잠금 조회로 가져온 주소록의 작성자(`loginId`)와 `ADBK_DELETE_ALL` 대행 권한을 다음 가드로 확인한다.

```java
SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "ADBK_DELETE_ALL");
```

소유자를 `esntlId`로 저장하는 도메인은 `assertOwnerOrPermissionByEsntlId`를 사용한다. 결재자·수신자·참여자 본인처럼 대행을 허용하지 않는 행위는 `assertOwnerByEsntlId` 또는 해당 관계의 엄격한 검사를 유지한다. 그룹 이름이나 관리자 역할은 우회 근거가 아니다. 기능 자체의 재검증에는 `assertPermission(permissionCode)`를 사용하며, 식별자 축과 도메인별 적용 기준은 [식별자 모델 가이드](../03-guides/identity-model-guide.md)를 따른다.

---

## 6. 외부 연동 및 회복탄력성 (Resilience)

타 기관 연동이나 외부 API 호출 시, 예측 불가능한 지연(Latency)이 우리 시스템 전체의 스레드(Thread) 고갈로 이어지는 것을 방어해야 한다. [백엔드 헌법 제10조]

### 6.1 타임아웃 격리 (Timeout Bulkhead)
- 외부 클라이언트(`RestTemplate`/`WebClient`/`FeignClient`)의 읽기 타임아웃(Read Timeout)은 연동 유형별로 차등 적용한다 — 실시간 OLTP 동기 연동: 최대 3초(Fail-Fast) / 외부 결제·인증 트랜잭션(PG 등): 최대 10초 / 비동기·배치·대용량 파일 연동: 전용 스레드 풀로 격리 후 비즈니스 요건에 맞춰 타임아웃 상향.

### 6.2 재시도 및 서킷 브레이커
- 일시적 네트워크 장애는 멱등성이 확인된 경로에 한해 제한적으로 재시도한다. 현재 Spring Retry 적용은 메일·SMS 비동기 처리 등 개별 경로이며, 서킷 브레이커는 전역 구현이 아니므로 필요한 연동에서 별도 설계·검증한다. 상세 판단 순서는 [domain-resilience.md](domain-resilience.md)를 따른다.

---
*Verified against current module/build structure: 2026-08-19*
*Governed by: Backend API Governance Constitution (18 Articles)*
