# 횡단관심사 관례 (Cross-Cutting Conventions)

> **목적**: 인가·정체성·트랜잭션 경계·동시성·PK 채번·캐싱을 엔드포인트마다 다르게 구현하지 않도록 현재 관례와 집행 범위를 한곳에 모은다.
> 각 관심사를 `[관례 / 근거 / 집행 게이트 / 미집행 갭]`으로 기록하되 **현실 그대로**(있는 게이트는 있다고, 없으면 없다고) 적는다.
> 규범은 관련 헌법이 우선하며, 게이트의 실제 범위는 링크된 테스트 소스가 정본이다.

---

## 요약 — 관심사별 체계화 현황

| # | 횡단관심사 | 집행 게이트(기계강제) | 관례 문서 | 잔여 갭 |
|:-:|---|---|:-:|---|
| 1 | 인가(Authorization) | `SecurityAuthAnnotationLinterTest`(읽기·쓰기 명시 경계) | 본 §1 + BE헌법 제8조 | 도메인 소유권·참여 관계의 실행 의미 |
| 2 | 정체성(esntlId/loginId) | `IdentityAxisLinterTest`(deprecated API·직접 접근 동결) | [정체성 모델 가이드](./identity-model-guide.md) | 컬럼축 의미는 코드 리뷰·테스트 필요 |
| 3 | 트랜잭션 경계 | `AsyncTransactionalListenerArchTest` + `ServiceReadOnlyTransactionalLinterTest` | 본 §3 | 동결 예외의 적정성은 별도 검토 |
| 4 | 동시성(check-then-act) | `GlobalExceptionHandler`(409 backstop) + `UniqueConstraintMirrorLinterTest` | 본 §4 | 패턴 자체는 시맨틱 → 문서 |
| 5 | PK 채번 | `PkGenerationStandardLinterTest`(신규·동결 엔티티) | 본 §5 | 자연키·복합키·외부키 예외는 테스트 baseline 소유 |
| 6 | 캐싱(Caching) | `CachingInvalidationMatrixLinterTest`(프로덕션 0건 가드) | 본 §6 | Spring Cache 미사용(재도입 시 공유 캐시 설계 선행) |
| 7 | 노드 수(배포 형태) | 없음 — 지원 범위는 API 노드 하나 | 본 §7 | 노드 메모리의 요청·발송 한도, 단순 브로커 실시간 푸시 |

---

## 1. 인가 (Authorization)

| 항목 | 내용 |
|---|---|
| **관례** | ① 코드 카탈로그·정확한 HTTP method/path/handler binding을 원본으로 사용한다. ② 현재 DB 복수 그룹·OPERATION grant로 canonical principal을 만들며, 그룹 이름 자체는 권한이 아니다. ③ HTTP와 각 메서드는 같은 `permissionPolicy`를 사용하고 미등록 경로는 거부한다. ④ 소유자·참여자·비밀글·개인정보 제한은 기능 권한과 별도로 서비스에서 확인한다. 승인된 소유권 우회는 `assertOwnerOrPermission`의 정확한 기능 코드로 표시하며 owner-only에는 적용하지 않는다. ⑤ NAVIGATION은 메뉴 표시이며 API 허용이 아니다. |
| **근거** | 백엔드 헌법 제8조와 [권한 단순화 설계](../02-architecture/authorization-simplification-design.md), [보안 실행 가이드](security-hardening-playbook.md). |
| **집행 게이트(있음)** | `SecurityAuthAnnotationLinterTest`는 실제 MVC 집합·handler 가드·등록된 서비스의 정확한 permission 인자를 검사한다. `SecurePathsDeclarationSyncLinterTest`는 원장과 런타임 생성물 및 HTTP 필터 연결을 대조한다. `generate-permissions.test.mjs`는 생성물 freshness와 의도적 불일치 red를 로컬 verify/pre-push/CI operational 경로에서 실행한다. `generate-screen-registry.test.mjs`는 화면 목록(화면별 진입·쓰기·표시 권한, 화면 표시용이며 인가가 아니다)의 freshness와 별칭 누수·카탈로그 밖 권한 코드 red를 같은 경로에서 실행한다. |
| **미집행 갭** | 원장·소스 일치는 모든 객체 관계와 실행 분기의 올바름을 증명하지 않는다. 소유자 축, 커뮤니티 승인 회수, 비밀글, SYSTEM 혼합 그룹의 개인정보 배제는 서비스·HTTP 부정 테스트가 필요하다. OCI 전환은 [별도 절차와 운영 증거](../04-operations/authorization-cutover-runbook.md)로 확인한다. |

인가 실행 경로 대조: 2026-09-10.

---

## 2. 정체성 (Identity: esntlId vs loginId)

| 항목 | 내용 |
|---|---|
| **관례** | `getCurrentEsntlId()`=시스템 PK(=`getUsername`), `getCurrentLoginId()`=**감사/소유권 기본축**, `getCurrentUserId()`는 **@Deprecated**(호출 금지). 감사컬럼(`frstRgtrId` 등) 비교·저장에는 loginId축 사용. esntlId축 소유권 도메인은 명시적 예외(`InformalSanction.aplcntId`, `Board.userId`). |
| **근거** | [정체성 모델 가이드](./identity-model-guide.md), [사용자 참조 키 정책](../02-architecture/user-reference-key-policy.md). |
| **집행 게이트(있음): `IdentityAxisLinterTest`** | deprecated `getCurrentUserId`의 프로덕션 호출과 도메인 코드의 `SecurityContextHolder` 직접 접근이 동결 범위를 벗어나면 실패한다. |
| **미집행 갭** | `getCurrentEsntlId`를 감사컬럼 비교에 오용하거나 `authentication.getName()`을 소유자 필드에 저장하는 의미 오류는 정적으로 완전 판정할 수 없다. 어느 컬럼이 어느 축인지 채움 지점에서 확인해야 한다. |

---

## 3. 트랜잭션 경계 (Transaction Boundary)

| 항목 | 내용 |
|---|---|
| **관례** | ① @Service는 **클래스레벨 `@Transactional(readOnly=true)`**, 쓰기 메서드만 메서드레벨 `@Transactional` 오버라이드. ② 커밋-후 부수효과(async 이벤트 발행·알림)는 발행부에서 **`TransactionUtils.runAfterCommit(...)`**로 감싼다 — 부모 커밋 전 async 기동으로 인한 컨텍스트 파손 방지. ③ 별도 tx 결과기록은 짧은 `Propagation.REQUIRES_NEW` 즉시커밋(`SmsAsyncProcessor`·`MailAsyncProcessor`). ④ 동기 필수 리스너는 `@EventListener`+`Propagation.MANDATORY`(`UserDeletionCleanupListener`). |
| **근거** | [백엔드 헌법 제9·10조](../../.agent/knowledge/backend-api-constitution/artifacts/constitution.md), `TransactionUtils` javadoc. |
| **집행 게이트(있음)** | `AsyncTransactionalListenerArchTest`는 한 메서드의 `@Async`+`@TransactionalEventListener` 동시 선언을 금지한다. `ServiceReadOnlyTransactionalLinterTest`는 신규 `@Service`의 클래스레벨 `@Transactional(readOnly=true)`를 요구하고 명시된 기존 예외를 동결한다. |
| **미집행 갭** | 발행부가 `runAfterCommit`로 감쌌는지는 호출 그래프와 커밋 타이밍의 의미라 정적 린트로 완전 판정할 수 없다. 동결 서비스의 예외 사유도 변경 시 재검토한다. |

---

## 4. 동시성 (Concurrency / check-then-act)

| 항목 | 내용 |
|---|---|
| **관례** | ① 유니크 충돌은 "check-then-act(`existsById`→throw)" 대신 **DB UNIQUE 제약 + `DataIntegrityViolationException` catch**로 유도. 즉시 검출 필요 시 `saveAndFlush`+catch(`OnlinePollService`). ② 카운터·MAX+1 채번 등 read-modify-write 레이스는 `@Lock(PESSIMISTIC_WRITE)` `findByIdForUpdate`(`BoardRepository`·`BoardMasterRepository`·`NoteTrnsmitDomainRepository`). ③ 모든 제약위반/낙관적락 실패는 전역 핸들러가 409로 정규화. |
| **근거** | DB 헌법 유니크 미러 원칙과 실제 서비스의 락·제약 처리 패턴. |
| **집행 게이트(부분)** | ① `GlobalExceptionHandler`(`DataIntegrityViolation`→409, `ObjectOptimisticLockingFailure`→409) — check-then-act 잔존분의 **암묵 backstop**. ② `UniqueConstraintMirrorLinterTest` — DB UNIQUE↔엔티티 미러 강제. |
| **미집행 갭** | check-then-act 패턴 자체를 금지하는 전용 게이트 **없음**(잔존: `InstitutionCodeService`·`CommonCodeService`·`UserService`). 전부 PK/유니크 기반이라 DB제약이 backstop하나 패턴은 재발. **시맨틱 판정이라 정적 린트 난이** → 관례 문서화가 적합, 게이트는 과함. |

---

## 5. PK 채번 (Primary Key Generation)

| 항목 | 내용 |
|---|---|
| **관례** | ① 신규 엔티티와 의미 없는 내부 기술키는 `BIGINT` 일련번호 + `@GeneratedValue`(DB 시퀀스/IDENTITY) 우선. ② 외부 코드·보안 주체 등 문자열 자연키의 수동채번은 **`IdGenerationUtil.generateUniqueId(prefix, length, existsPredicate)`**로 충돌을 재확인한다. ③ `currentTimeMillis()` 등 충돌 취약 채번 금지. |
| **근거** | §2.A egov IdGnr 갈래 소멸 확인, PK 표준 census. |
| **집행 게이트(부분)** | `PkGenerationStandardLinterTest`는 신규 `@Entity`의 단일 `@Id`에 `@GeneratedValue`가 없으면 실패시키고, 명시된 기존 자연키·복합키·외부키 예외만 동결한다. 어떤 엔티티가 예외인지는 테스트 소스의 현재 baseline이 정본이다. |
| **미집행 갭** | 게이트는 "신규 엔티티 선언"만 커버. 수동채번 write가 반드시 `generateUniqueId`를 쓰도록 강제하는 게이트 없음(5전략 공존, "어느 save가 수동PK인가"는 시맨틱) → 신규 수동채번은 `generateUniqueId` 사용을 본 문서로 유도. |

---

## 6. 캐싱 (Caching)

| 항목 | 내용 |
|---|---|
| **관례(현재 Spring Cache 미사용)** | ① 다중 노드 환경에서 로컬 `@CacheEvict` 가 쓴 인스턴스만 비우는 문제를 막기 위해 공통코드(`CommonCodeService`)·정책(`PolicyService`)·메뉴(`MenuService`)에 이어 미사용 로컬 `CacheConfig` / `TestCacheConfig` 까지 제거해 현재 프로덕션 `@EnableCaching`/`@Cacheable`/`@CacheEvict` 는 0건이다. ② 향후 공유 캐시·버전 키와 함께 Spring Cache 를 다시 도입할 때는 캐시 의미·무효화 전파 전략과 소유자, 중앙 상수(SSOT) 규칙을 먼저 확정한 뒤 게이트를 함께 확장한다. |
| **근거** | `CommonCodeService`·`PolicyService`·`MenuService` 직접 DB 조회 전환 및 `CacheConfig` 제거. |
| **집행 게이트** | `CachingInvalidationMatrixLinterTest`(pre-push `harnessTest`)가 프로덕션 4개 모듈의 전 클래스를 반사(하한 50클래스 검증 포함)해 `@EnableCaching`·`@Cacheable`·`@CachePut`·`@CacheEvict`·`@Caching`·`@CacheConfig`(메타 애노테이션 포함) 유입을 fail-closed 로 차단하고, 합성 위반 fixture red 증거를 함께 검증한다. |
| **잔여 갭** | Spring `@Cacheable` 기반 로컬 캐시는 0건으로 정리됐다(Caffeine 직접 사용은 `RateLimitFilter` 버킷과, 내용 자체가 키라 노드마다 어긋날 값이 없는 매뉴얼 도우미의 색인뿐이다). 다중 노드 공유 캐시 도입 시에만 별도 설계가 필요하다. |

### 6.1 캐시명 SSOT / 무효화 매트릭스 (재도입 시 권장 규칙)

현재 `MenuService`(`ALL_MENUS`, `MENU_PARENT_MAP`, `ALL_MENU_DTOS`)를 포함한 로컬 Caffeine `@Cacheable`/`@CacheEvict` 사용처는 모두 DB 직접 조회로 전환되어 0건이다. 다중 노드 무효화가 보장된 캐시를 새로 둘 때는 아래 규칙을 따른다.

> **실행 지침**: 캐시명은 단일 `CacheNames` 상수 클래스에서 관리하고 모든 `@Cacheable/@CacheEvict(value=...)`를 상수 참조로 둔다.
> 교차서비스 evict 가 다시 생기면 소유 서비스가 노출한 상수만 인용해 rename-무음미스를 막는다.

*Last reviewed against current sources: 2026-08-19.*

---

## 7. 노드 수 (지원하는 배포 형태)

| 항목 | 내용 |
|---|---|
| **지원 범위** | API 노드 **하나**다(`docker-compose.prod.yml` 의 `api` 서비스 하나). 아래 상태가 노드 메모리에 있어 여러 노드로 늘리면 동작이 달라지므로 다중 노드는 지원 범위 밖이다. |
| **노드마다 따로 세는 한도** | 로그인·MFA·비밀번호 변경 요청 한도(`RateLimitFilter` — 앞단 edge 한도는 [ADR-0059](../02-architecture/decisions/ADR-0059-edge-login-rate-limit.md)), 사용자별 메일·문자 발송 한도(`MailUserRateLimiter`·`SmsUserRateLimiter`)와 매뉴얼 AI 채팅 질문 한도(`HelpChatRateLimiter`). 기본값에서는 노드가 N개면 한도도 N배가 된다. 뒤의 세 한도는 `USER_RATE_LIMIT_STORE=database`로 켜면 노드 사이에 함께 센다. |
| **노드 안에서만 가는 실시간 알림** | WebSocket 은 단순 브로커(`WebSocketConfig` 의 `enableSimpleBroker`)라 다른 노드에 붙은 사용자에게는 실시간 푸시가 가지 않는다. 알림 자체는 DB 에 남아 목록에서 보인다. |
| **여러 노드여도 한 번만 도는 작업** | 보존 정리 스케줄러(PostgreSQL advisory lock), 영속 작업(`SKIP LOCKED` 임차와 시도 토큰). |
| **다중 노드로 늘릴 때** | 위 한도와 실시간 푸시를 공유 저장소(DB·Redis)와 브로커 중계로 옮기는 설계를 먼저 하고, 한 묶음으로 바꾼다. |

## 부록 — 신규 코드 체크리스트 (관례 준수 셀프체크)

- [ ] **인가**: 쓰기 엔드포인트에 `@PreAuthorize`/`@Secured`/DB인가 부여했는가? (없으면 `SecurityAuthAnnotationLinterTest` fail)
- [ ] **정체성**: 감사/소유권에 `getCurrentLoginId()`를 썼는가? `getCurrentUserId()`(deprecated)·`authentication.getName()` 직접저장을 피했는가? (`getCurrentUserId` 호출·SecurityContext 직접접근 회귀 시 `IdentityAxisLinterTest` fail)
- [ ] **tx 경계**: @Service에 클래스레벨 `@Transactional(readOnly=true)`를 붙였는가? (없으면 `ServiceReadOnlyTransactionalLinterTest` fail)
- [ ] **tx 경계**: 커밋-후 부수효과를 `TransactionUtils.runAfterCommit`로 감쌌는가? `@Async`+`@TransactionalEventListener` 조합을 피했는가? (조합 시 `AsyncTransactionalListenerArchTest` fail)
- [ ] **동시성**: 유니크 충돌을 `existsById`+throw 대신 DB 제약+catch로 유도했는가?
- [ ] **동시성**: 여러 사람이 고치는 자료의 수정·삭제 요청이 화면이 읽은 버전을 받아 `EntityVersions.assertCurrent`로 대조하는가? (게시판 사용 중지·영구 삭제와 게시글 삭제는 [ADR-0040](../02-architecture/decisions/ADR-0040-board-operations-management.md) 결정 10에 따라 받지 않는다)
- [ ] **목록 검색**: 사람이 읽고 치는 이름·제목·내용·아이디를 대소문자 구분 없이 찾는가? 글자 색인(pg_trgm)이 걸린 열은 `LOWER(열)`이 색인을 타지 못하므로 `ILIKE`로 찾는다. 대량 로그 표에 적힌 값(웹 주소·IP·아이디·서비스명)은 그대로 비교한다.
- [ ] **PK 채번**: 신규 엔티티에 `@GeneratedValue`를, 수동채번엔 `IdGenerationUtil.generateUniqueId`를 썼는가? (없으면 `PkGenerationStandardLinterTest` fail)
- [ ] **캐싱**: 캐시명을 리터럴이 아닌 상수로 참조했는가? 교차서비스 evict가 소유 서비스 상수를 인용하는가?
