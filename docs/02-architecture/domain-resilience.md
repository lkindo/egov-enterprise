# 도메인 보안 및 회복탄력성

> **규범**: [백엔드 API 및 아키텍처 헌법](../../.agent/knowledge/backend-api-constitution/artifacts/constitution.md)이 우선한다. 이 문서는 현재 구현 지점과 새 외부 연동을 설계할 때의 판단 순서를 설명한다.

## 현재 제어 흐름

```mermaid
flowchart LR
    request[인증된 요청] --> controller[Controller 인가]
    controller --> service[Service 의미 인가·트랜잭션]
    service --> entity[도메인 상태 전이]
    entity --> database[(PostgreSQL)]
    service --> integration[외부 연동 어댑터]
    integration --> timeout[명시적 timeout]
    timeout --> retry[안전한 경우에만 제한 재시도]
```

컨트롤러 애노테이션은 첫 경계일 뿐이다. 서비스는 owner-only, owner-or-admin, admin-only 등 해당 도메인의 의미를 다시 판정해야 하며, 헬퍼 통일을 이유로 권한 범위를 넓히지 않는다. 감사·소유권 식별자 축은 [사용자 참조 키 규약](user-reference-key-policy.md)을 따른다.

## 현재 구현된 공통 기반

| 관심사 | 현재 구현 | 적용 경계 |
|---|---|---|
| 인증·서비스 인가 | `SecurityUtil`과 서비스별 의미 가드 | 모든 보호된 변경 작업 |
| 생성·수정 감사 | `BaseTimeEntity`의 `crtDt`/`mdfcnDt`, `BaseEntity`의 `frstRgtrId`/`lastMdfrId` | 해당 기반 클래스를 상속하는 엔티티 |
| 낙관적 잠금 | `@Version`을 명시한 엔티티 | 현재 `Board`, `InformalSanction` 등 선택 적용; 기반 클래스가 자동 제공하지 않음 |
| 제한 재시도 | Spring Retry를 사용하는 `MailAsyncProcessor`, `SmsAsyncProcessor` | 멱등성·중복 효과를 검토한 비동기 발송 경로 |
| 비동기 격리 | 전용 executor와 task decorator | 비동기 작업; 보안·MDC·테스트 컨텍스트 전파를 별도 검증 |
| 내구 후속 작업 | `tb_sys_job` 작업 원장과 `DurableWorkDispatcher`(최대 8회 시도, 실패분은 `DWORK_RETRY`로 재처리) | 업무 변경과 같은 트랜잭션에 의도를 저장하는 앱 알림 전달·첨부 삭제 등 후속 처리. 외부 전달의 exactly-once 보장은 아니다 |
| 민감 작업 감사 | `SensitiveAuditService`가 `tb_sys_adt_log`에 응답 전(준비)·완료 기록과, 변경과 같은 트랜잭션의 커밋 기록을 남긴다 | 민감 조회·다운로드·권한 변경 같은 민감 작업. 열람은 `ADT_LOG_READ` |
| 첨부 삭제 | 메타데이터 삭제 전 저장 객체의 식별 정보를 확보하고 커밋 뒤 내구 작업으로 원래 객체만 삭제한다 | 명시적 첨부 삭제. 자동 TTL·고아 일괄 정리는 아니다 |

내구 작업·감사·첨부 삭제의 상태·재개·한계는 [ADR-0025](decisions/ADR-0025-enterprise-completeness-and-durable-operations.md)와 [후속 작업 재처리](../04-operations/durable-work-recovery.md)가 정본이다.

`Resilience4j` 서킷 브레이커, 분산 락, 범용 요청 멱등키는 전역 기반으로 구현되어 있지 않다. 향후 목표를 현재 강제 규칙처럼 서술하거나, 라이브러리 이름만으로 보호가 적용됐다고 판단하지 않는다.

## 외부 연동 설계 순서

1. 호출의 최대 허용 지연과 실패 의미를 정하고 connect/read/overall timeout을 명시한다.
2. 작업이 재시도 안전한지 판단한다. 생성·결제·발송처럼 중복 효과가 있는 작업은 멱등키나 공급자 idempotency 계약 없이 자동 재시도하지 않는다.
3. 재시도 횟수·backoff·대상 예외를 제한한다. 인증·검증 실패 같은 영구 오류는 재시도하지 않는다.
4. 장애가 스레드·커넥션 풀을 고갈시킬 수 있으면 bulkhead나 circuit breaker를 별도 설계한다.
5. 성공률, 지연, 재시도, 최종 실패를 관측 가능하게 만들고 정상·지연·타임아웃·부분 실패 테스트를 둔다.

## 동시성과 데이터 무결성

- 단일 세션은 [로그인 발급](../../business-core/src/main/java/nuri/business/service/auth/impl/AuthServiceImpl.java)에서 확정한다. 비밀번호 확인과 필요한 MFA가 끝나면 인증 때 읽은 세션차수를 조건으로 1 올리고 새 차수의 재발급 토큰을 같은 트랜잭션에 저장한다. 커밋 뒤에는 이전 접근·재발급 토큰이 같은 초에 발급됐어도 다음 인증에서 거부된다. 이미 인증을 통과한 요청은 소급해 취소하지 않는다.
- MFA 도전 발급·인증 실패·저장 롤백은 기존 차수를 유지한다. 같은 차수의 두 로그인이 경합하면 한쪽만 새 차수를 얻고 다른 쪽은 다시 로그인해야 한다. 정상 재발급은 차수를 유지한다. 차수가 다르면 재발급은 `INVALID_TOKEN`으로 종료한다. 검증은 [세션·MFA 통합 시험](../../api-server/src/test/java/nuri/api/schema/MfaFlowIntegrationTest.java)과 [세션 저장 시험](../../business-core/src/test/java/nuri/business/service/auth/impl/AuthServiceImplTest.java)에서 한다.

- 상태 전이는 엔티티 또는 서비스의 한 경계에서 검증하고 트랜잭션 안에서 갱신한다.
- 충돌 가능성이 있고 재시도 가능한 편집에는 낙관적 잠금을 우선 검토한다. 재고·금전처럼 직렬화가 필요한 경우에는 실제 경합과 DB 쿼리를 근거로 비관적 잠금 또는 별도 조정 방식을 선택한다.
- 관리자가 편집하는 마스터 표(정책·메뉴·부서·행정코드·업무 그룹·로그인 정책)에서 한 행을 고치거나 지우는 경로는 화면이 읽은 버전을 보내고 서버가 대조한다(누락 400, 다르면 409). 설문·투표·커뮤니티·배너·팝업·도움말·템플릿도 같고, 주소록은 구성원까지 담은 편집 토큰을 대조한다. 메뉴 구조 저장은 구조 전체의 요약 버전으로 대조하고, 조직도 일괄 편집은 행을 잠근 뒤 항목마다 화면이 읽은 행 버전을 대조한다 — 바뀐 행의 버전은 오르므로 조직도 이동만으로도 열어 둔 부서 편집은 409 가 된다. 정책은 upsert 라 없는 유형의 첫 PUT은 버전을 생략하고 값이 있으면 409로 거부한다. 받아들인 한계가 둘 있다(2026-11-24 사용자 승인): 같은 키로 지운 뒤 다시 등록하면(로그인 정책·그룹·행정코드) 버전이 0 부터 다시 시작해 그 사이 열어 둔 편집 창이 새 행을 고칠 수 있고, 구·신 앱이 함께 쓰는 배포 동안에는 구 앱의 수정이 버전을 올리지 않아 409 를 보장하지 않는다 — 배포는 구 앱의 쓰기를 멈춘 뒤 새 앱으로 바꾼다.
- 생성 ID는 표준 PK 전략과 `IdGenerationUtil`을 따른다. 시간값이나 `MAX + 1`을 고유성 근거로 사용하지 않는다.
- 감사 기반 클래스는 변경 시각과 행위자를 기록할 뿐, 중요한 비즈니스 상태 변경의 별도 이력 요구를 자동 충족하지 않는다.

## 검증

- 서비스 인가 테스트는 허용 사례뿐 아니라 다른 소유자·일반 사용자·위조된 역할의 거부 사례를 포함한다.
- 재시도 테스트는 성공 횟수만 세지 말고 중복 부작용과 최종 실패를 확인한다.
- 잠금 전략은 동시 요청 테스트로 lost update 또는 중복 처리가 실제로 차단되는지 확인한다.
- 외부 시스템이 없는 검증은 정적 범위로 보고하고 런타임 회복탄력성까지 확인한 것으로 표현하지 않는다.

---
*Verified against current retry, audit, optimistic-lock, durable work and sensitive audit implementations: 2026-10-17*
