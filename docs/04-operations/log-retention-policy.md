# 로그 보존·파기 운영 정책

이 문서는 저장소가 구현한 보존 기본값과 운영 절차를 설명한다. 최종 법적 분류·보존기간은 인수처의 개인정보
처리 규모, 데이터 성격, 산업별 규정, 내부 관리계획에 따라 개인정보 보호책임자와 법무 담당자가 확정한다.

## 법적 기준과 프로젝트 선택

2026-08-19 확인 기준 [개인정보의 안전성 확보조치 기준 제8조](https://www.law.go.kr/LSW/admRulSideInfoP.do?admRulSeq=2100000281400&chrClsCd=010201&dashNo=&docCls=jo&joBrNo=00&joNo=0008&urlMode=admRulScJoRltInfoR)는
개인정보처리시스템 접속기록을 원칙적으로 1년 이상 보관하도록 하고, 다음 중 하나면 2년 이상을 요구한다.

- 5만명 이상의 정보주체 개인정보를 처리하는 시스템
- 고유식별정보 또는 민감정보를 처리하는 시스템
- 해당 고시가 정한 기간통신사업자

또한 접속기록 점검 절차와 위·변조·도난·분실 방지 조치를 내부 관리계획으로 운영해야 한다. 이 저장소는
고유식별정보인 rrno 처리 가능성을 포함하므로 web/sys/login 로그의 제품 기본값을 **24개월**로 둔다.
이는 모든 인수처에 대한 법률 자문이나 모든 로그가 법정 접속기록이라는 단정을 뜻하지 않는다. 법령·처리 범위가
바뀌면 이 문서와 설정·코드 가드를 함께 재검토한다.

## 현재 구현

| 데이터 | 현재 처리 | 설정·제약 | 운영 확인 사항 |
|---|---|---|---|
| `tb_web_log` | 만료 배치 파기 | `web-months: 24`; 요청 URL·행위자·IP를 포함 | 실제 수집 필드가 법정 접속기록 요건을 충족하는지 확인 |
| `tb_sys_log` | 만료 배치 파기 | `sys-months: 24` | 시스템 처리 로그의 개인정보·감사 범위를 인수처가 분류 |
| `tb_login_log` | 성공과 실패 로그인 비동기 기록(실패는 `err_cd`에 사유 코드) + 관리자·통계 조회 + 만료 배치 파기 | `login-months: 24` | 실패 사유(비밀번호 불일치·잠금·정책 거부·OTP 등)는 이 기록에만 남고 응답은 같은 401이다. 비동기 기록이라 저장 실패가 로그인 결과를 바꾸지 않는다 |
| `tb_user_log` | 사용자 삭제 시 정리 + 만료 백스톱 | `user-months: 24` | 접속기록이 아닌 개인 사용통계로 취급. 참조 무결성 확인 |
| `tb_privacy_log` | `@PrivacyAccess` 선언 핸들러의 응답 전 준비를 동기 기록 + 만료 배치 파기 | `privacy-months: 24` | 기록 저장 실패 시 응답 본문을 내보내지 않는다. 준비 기록은 클라이언트 수신 완료의 증거가 아니다 |
| `tb_sys_adt_log` | 민감 요청 시도·응답 전 준비·처리 결과 및 트랜잭션에 결속한 변경 기록 | `sensitive-months: 24` | 요청 ID로 상태를 연결한다. 응답 중단·거부·실패를 성공과 구분하며 OTP·복구코드·요청 본문을 저장하지 않는다 |
| `tb_acs_chck_info`·`tb_acs_chck_trgt` | 권한·개인정보 조회 기록의 정기 점검([ADR-0084](../02-architecture/decisions/ADR-0084-periodic-access-review.md)). 완료하거나 취소한 날부터 센 만료 배치 파기, 시작하고 180일 동안 끝내지 않은 점검은 자동 취소 | `review-months: 36`(36보다 작으면 지우지 않는다) | 증적을 더 오래 보관해야 하면 지우기 전에 엑셀로 받아 둔다. 개인정보 조회 점검은 `tb_privacy_log`가 남아 있는 기간만 시작할 수 있다 |
| `tb_inst_cd_rcptn_log` | 이 정책 대상 아님 | 기관코드 수신 로그 | 개인정보가 유입되면 분류를 재검토 |

정본 구현:

- [`LogRetentionScheduler`](../../business-core/src/main/java/nuri/business/service/log/LogRetentionScheduler.java)
- [`AuthServiceImpl`](../../business-core/src/main/java/nuri/business/service/auth/impl/AuthServiceImpl.java)의 성공·실패 로그인 기록과
  [`LogService`](../../business-core/src/main/java/nuri/business/service/log/LogService.java)의 비동기 저장
- [`application.yml`](../../api-server/src/main/resources/application.yml)의 `nuri.log.retention.*`
- [`SensitiveAuditService`](../../business-core/src/main/java/nuri/business/service/log/SensitiveAuditService.java)의 독립 기록 트랜잭션과 업무 트랜잭션 결속 기록
- 사용자 삭제 경로의 종속 데이터 정리

## scheduler 계약

- base 설정은 `LOG_RETENTION_ENABLED` 기본값을 `true`로 두며 test profile은 비활성화한다.
- 기본 cron은 매일 04:00 Asia/Seoul이고 `nuri.log.retention.cron`으로 바꿀 수 있다.
- web/sys/login/user/privacy/sensitive 각각 24개월 기본값을 사용한다.
- 어느 보존월이든 12 미만이면 해당 삭제를 건너뛰고 WARN을 남긴다. 이 하한은 오설정에 의한 대량 파기를
  줄이는 안전장치이지, 인수처가 12개월만 설정해도 항상 적법하다는 판정기가 아니다.
- 민감 작업 원장(`sensitive-months`)은 이번 승인 범위의 24개월을 하한으로 지키며, 그보다 작으면 삭제하지 않는다.
- **청크 단위 독립 트랜잭션 정리**: 6개 테이블 모두 만료 기준 컬럼 인덱스·PK 순서를 따라 한 번에 최대 `1,000`건(`BATCH_SIZE`)씩 지우고 청크마다 독립 트랜잭션으로 커밋한다. 테이블당 회차 상한은 기본 `1,000`묶음(최대 100만 건, `nuri.log.retention.max-batches-per-run`·`LOG_RETENTION_MAX_BATCHES_PER_RUN`)이며, 상한에 도달하거나 분산 잠금 세션·배리어(`LockLease#acquireTransactionBarrier`)를 잃으면 남은 분량은 다음 회차에 이어 정리한다. 상한은 한 회차의 실행 시간을 묶어 두려는 것이라, 하루 유입(`/api/**` 요청마다 `tb_web_log` 1행)이 상한보다 많으면 밀린 양이 계속 늘어난다. 상한 도달은 WARN 으로 남기므로, 매 회차 도달하면 상한을 하루 유입 건수 / 1,000 보다 크게 올린다.
- **PostgreSQL 분산 자문 잠금(다중 인스턴스 중복 실행 차단)**: [`DistributedSchedulerLock`](../../foundation/src/main/java/nuri/foundation/core/persistence/DistributedSchedulerLock.java)이 DDL/별도 잠금 테이블 없이 2계층 자문 잠금으로 DB 보존 삭제 배치 6종(`LogRetentionScheduler`·`AccessReviewRetentionScheduler`·`NotificationRetentionScheduler`·`SmsRetentionScheduler`·`MailRetentionScheduler`·`DurableJobRetentionScheduler`)과 첨부 정합성 점검 [`AttachmentIntegrityScheduler`](../../business-core/src/main/java/nuri/business/service/file/AttachmentIntegrityScheduler.java)의 동시 중복 실행을 막는다. 먼저 `SCHD` 네임스페이스에서 세션 범위 비차단 잠금(`pg_try_advisory_lock`/`pg_advisory_unlock`)을 획득해 대기 노드를 즉시 건너뛰고, 각 배치 트랜잭션 내부에서는 DML·발행 직전에 `LockLease#acquireTransactionBarrier(TransactionStatus)`로 `SCHW` 네임스페이스 트랜잭션 배리어(`pg_advisory_xact_lock`, 대기 상한 5초 적용 후 이전 `lock_timeout` 즉시 복원)와 `SCHD` 세션 임대 유지를 함께 검증한다. 따라서 작업 중 `SCHD` 세션이 끊겨 다른 노드가 잠금을 잡더라도 진행 중인 배치 트랜잭션이 끝날 때까지 후속 노드의 배리어가 대기해 두 노드의 DML·점검 발행이 동시에 겹치지 않으며, 후속 작업이 배리어용 5초 `lock_timeout` 에 묶이지 않는다. `AttachmentIntegrityScheduler`는 여기에 `REQUIRES_NEW` 배리어 검증, `startedAt` 구버전 보고서 거부, 공유 진단 디렉터리(`nuri.attachment.integrity.report-directory`, 하드링크 기반 원자적 초기화 지원 파일시스템 필요) 기반의 주기적 `health.json`(`schemaVersion: 2` — 구 4필드 `schemaVersion: 1` 자동 업그레이드 지원, 직전 버전 롤백 변환 절차는 [관측성 기준선](observability-baseline.md#3-경보-규칙-적재) 참조) 동기화(`refreshFromStore`)를 결합하며, 다중 인스턴스 배포에서는 모든 노드가 같은 공유 진단 볼륨을 마운트해야 팔로워 노드의 게이지가 최신 실행으로 수렴하고 Prometheus `EgovAttachmentIntegrityNoHealthyRun` 경보는 `nuri_attachment_integrity_enabled == 1` 이면서 `nuri_attachment_integrity_observation_healthy == 1` 인 인스턴스만 대상으로 `min by (application)` 집계를 사용한다. 다른 노드가 보유 중이거나 미지원 운영 벤더·`DB_POOL_MAX_SIZE < 2`·잠금 연결 확보 실패에서는 fail-closed로 건너뛰며(`nuri.scheduler.lock.allow-local-test-fallback=true`로 켠 테스트 프로파일의 임베디드 인메모리 H2(`jdbc:h2:mem:`, `AUTO_SERVER=TRUE` 제외)만 프로세스 내 잠금 폴백 허용, H2 TCP/SSL/file 모드는 거부), 해제 실패 시 연결을 폐기한다. 시계 오차로 인한 순차 재실행과 이전 구버전 노드 혼재 롤링 배포 과도기는 현 경계로 남긴다.
- 삭제 술어와 index는 현재 repository·Flyway가 정본이다. 문서에 복사한 SQL을 임의 실행하지 않는다.

## 감사 원장의 수정·삭제 차단 (2026-10-18, V2_132)

`tb_privacy_log`·`tb_sys_adt_log`·`tb_authrt_chg_hstry` 는 DB 트리거(`fn_adt_log_chg_prhb`)가 지킨다. 위·변조 방지 조치의
DB 계층이며, 앱과 같은 DB 계정의 실수·주입을 막는다.

- **UPDATE 는 언제나 거부한다.** 잘못 남긴 행은 고치지 않고 정정 행을 새로 남긴다.
- **DELETE 는 같은 트랜잭션이 보존 정리를 선언했을 때만 받는다** — `SET LOCAL app.audit_retention = 'on'`(또는
  `set_config('app.audit_retention', 'on', true)`). 위 scheduler 의 개인정보·민감 작업 정리만 그 삭제 트랜잭션 안에서 선언한다.
  권한 변경 이력(`tb_authrt_chg_hstry`)에는 보존 정리 경로가 없다.
- 시스템 정책의 개정 이력(`tb_plcy_rvsn`, V2_165)도 같은 트리거로 지킨다. 이전 방침을 보여 주는 기록이라 보존 정리 경로가 없고,
  판이 남은 정책 행은 외래 키 때문에 지울 수 없다.
- 운영자가 승인된 정정·파기를 손으로 해야 하면 한 트랜잭션 안에서 선언한 뒤 지운다. 선언 없는 `DELETE` 가 거부되는 것은
  정상 동작이다. 수정이 꼭 필요하면 트리거를 끄는 별도 migration·승인으로 하고 사유를 같은 파일에 남긴다.
- 경계: 표 소유 계정은 트리거를 끄거나 지울 수 있고, 행 트리거는 표를 통째로 비우는 문장을 거치지 않는다. 이 권한은 운영 DB 계정
  분리(앱 계정에서 소유·비우기 권한 회수)로 막아야 하며 이 변경에 포함되지 않는다. 문장 단위 비우기를 막는 TRUNCATE 트리거는 두지 않았다 — 무중단 린터가 트리거 정의 속 `TRUNCATE` 문자열을 파괴적 DDL 로 읽어 막는다.
- `tb_privacy_log.trpr_id`(V2_131)는 한 사람을 대상으로 한 조회(사용자 상세, 수신자가 한 사람인 SMS 수신자 조회)의 정보주체
  내부 키(esntlId)다. 목록 조회는 비운다. 사용자를 지워도 기록은 보존 기간 동안 남는다(외래 키 없음).

## 알림 보존 (2026-09-06)

`tb_user_noti`(앱 내 알림)는 로그가 아니라 사용자 통지이며 법정 보존 의무가 없다. 종전에는 사용자 탈퇴 때만 일괄 정리돼
읽은 알림도 영구 누적됐다(감사 D09-06). 로그와 같은 모양의 파기 경로를 두되 **기본 비활성**이다.

| 데이터 | 현재 처리 | 설정·제약 | 운영 확인 사항 |
|---|---|---|---|
| `tb_user_noti` (`read_yn='Y'`) | 만료 배치 파기(선택) | `nuri.notification.retention.enabled` 기본 `false`, `read-months` 기본 `6` — 1 미만이면 켜져 있어도 삭제하지 않는다 | 보존 기간 6개월은 2026-09-24 사용자 위임 결정으로 정했다. 켜기는 운영자 판단이며 읽지 않은 알림은 대상이 아니다 |

정본 구현: [`NotificationRetentionScheduler`](../../business-app/src/main/java/nuri/business/service/notification/NotificationRetentionScheduler.java),
[`NotificationRepository`](../../business-app/src/main/java/nuri/business/domain/notification/NotificationRepository.java),
[`application.yml`](../../api-server/src/main/resources/application.yml)의 `nuri.notification.retention.*`.
기본 cron 은 매일 04:30 Asia/Seoul(로그 파기 04:00 뒤)이고 `nuri.notification.retention.cron` 으로 바꿀 수 있다.
한 회차는 알림 번호 순으로 최대 500건씩 기본 20묶음(`nuri.notification.retention.max-batches-per-run`)을 정리하고 묶음마다 따로 커밋한다. 상한에 닿으면 WARN 으로 알리므로, 매 회차 닿으면 상한을 올린다. 분산 잠금 임대와
트랜잭션 배리어를 확보한 묶음만 정리한다. 남은 만료 행은 다음 회차에 정리한다.

켜는 방법(2026-09-24 결정): 운영 배포는 `docker-compose.prod.yml` 이
`NOTIFICATION_RETENTION_ENABLED` 와 `NOTIFICATION_RETENTION_READ_MONTHS` 를 컨테이너에 전달한다. 보존 기간은
앱 기본값 6개월이므로 `NOTIFICATION_RETENTION_ENABLED=true` 하나로 켜진다. 기간을 바꿀 때만
`NOTIFICATION_RETENTION_READ_MONTHS` 를 준다(1 미만이면 켜져 있어도 삭제하지 않는다). 종전 운영 compose 는
개월 수를 `:-0` 으로 넘겨 앱 기본값을 0 으로 덮었다.

삭제 건수에는 상한을 적용한다. `tb_user_noti` 에는 대상 판정(`read_yn='Y' AND crt_dt < :cutoff`)에 맞는 인덱스가
없어 대상이 드물면 한 묶음을 찾기 위해 많은 행을 읽을 수 있다. 첫 정리 전에 운영 규모의 격리 데이터로 묶음 조회
계획과 소요 시간, 회차당 적체 감소량을 확인한다.

## SMS 발송 이력 보존 (2026-11-21)

`tb_sms_info`(발송 건: 발신 번호·본문 최대 4000자)와 `tb_sms_rcptn`(수신자: 수신 번호가 기본 키)은 개인정보가 담긴
업무 이력인데 지우거나 보존 기간으로 파기하는 경로가 앱에 없었다. 알림 보존과 같은 모양의 파기 경로를 두되
**기본 비활성**이다 — 보존 기간은 도입 기관이 개인정보 처리방침으로 정한다.

| 데이터 | 현재 처리 | 설정·제약 | 운영 확인 사항 |
|---|---|---|---|
| `tb_sms_info`·`tb_sms_rcptn` | 만료 배치 파기(선택) — 발송 건의 `crt_dt` 가 기준이고 수신자를 먼저 지운다 | `nuri.sms.retention.enabled` 기본 `false`, `months` 기본 `6` — 1 미만이면 켜져 있어도 삭제하지 않는다. 한 번에 500건씩 기본 20묶음(`max-batches-per-run`)까지 따로 커밋하고, 상한에 닿으면 WARN 으로 알린다 | 켜기 전에 보존 기간을 처리방침과 맞춘다. 결과가 확정되지 않은(`P`) 수신자도 기간이 지나면 지운다 — 내구 작업은 발송 건이 없으면 아무것도 하지 않는다 |

정본 구현: [`SmsRetentionScheduler`](../../business-app/src/main/java/nuri/business/service/sms/SmsRetentionScheduler.java),
[`SmsRepository`](../../business-app/src/main/java/nuri/business/domain/sms/SmsRepository.java)·[`SmsRecptnRepository`](../../business-app/src/main/java/nuri/business/domain/sms/SmsRecptnRepository.java),
[`application.yml`](../../api-server/src/main/resources/application.yml)의 `nuri.sms.retention.*`.
기본 cron 은 매일 04:45 Asia/Seoul(읽은 알림 정리 04:30 뒤)이다. 운영 배포는 `docker-compose.prod.yml` 이
`SMS_RETENTION_ENABLED` 와 `SMS_RETENTION_MONTHS` 를 컨테이너에 전달하므로 `SMS_RETENTION_ENABLED=true` 하나로 켜진다.
`tb_sms_info.crt_dt` 에도 술어용 인덱스가 없다 — 이력이 많아지면 인덱스 신설을 보존 기간 결정과 함께 판단한다(DB 스키마 변경).

## 메일 발송 이력 보존

`tb_email_dsptch_manage`(발송 건: 수신자 이름·사용자 키·본문 최대 4000자)도 SMS 이력과 같은 이유로 개인정보가 담긴
업무 이력이다. 같은 모양의 파기 경로를 두되 **기본 비활성**이다 — 보존 기간은 도입 기관이 개인정보 처리방침으로 정한다.

| 데이터 | 현재 처리 | 설정·제약 | 운영 확인 사항 |
|---|---|---|---|
| `tb_email_dsptch_manage` | 만료 배치 파기(선택) — 결과가 확정된(`S`·`F`) 첨부 없는 발송만, 마지막 시도 시각 `dsptch_dt`(없으면 `crt_dt`)가 기준이다 | `nuri.mail.retention.enabled` 기본 `false`, `months` 기본 `6` — 1 미만이면 켜져 있어도 삭제하지 않는다. 한 번에 500건씩 기본 20묶음(`max-batches-per-run`)까지 따로 커밋하고, 상한에 닿으면 WARN 으로 알린다 | 켜기 전에 보존 기간을 처리방침과 맞춘다. 대기(`Q`)·결과 미확정(`P`·`U`) 발송은 내구 작업·재발송이 아직 쓸 수 있어 남기고, 재발송으로 결과가 확정되면 그 마지막 시도로부터 보존 기간이 지난 뒤 지운다. 읽은 뒤 재발송된 행은 지우는 쿼리가 조건을 다시 보아 남긴다. 첨부가 있는 발송은 남긴다 — 이 행이 첨부를 보낸 사람만 열게 하는 개인 참조라서, 지우면 전체 파일 열람 권한 관리자가 그 첨부를 열 수 있게 된다. 첨부와 그 발송 이력은 기관 `attachment-operations` 통제에서 함께 처분한다(GAP-FILE-001). 발신자나 관리자가 이력을 직접 지우면 다른 참조가 남지 않은 첨부도 함께 거둔다 |

정본 구현: [`MailRetentionScheduler`](../../business-app/src/main/java/nuri/business/service/mail/MailRetentionScheduler.java),
[`SentMailRepository`](../../business-app/src/main/java/nuri/business/domain/mail/SentMailRepository.java),
[`application.yml`](../../api-server/src/main/resources/application.yml)의 `nuri.mail.retention.*`.
기본 cron 은 매일 05:15 Asia/Seoul(내구 작업 정리 05:00 뒤)이다. 운영 배포는 `docker-compose.prod.yml` 이
`MAIL_RETENTION_ENABLED` 와 `MAIL_RETENTION_MONTHS` 를 컨테이너에 전달하므로 `MAIL_RETENTION_ENABLED=true` 하나로 켜진다.
`dsptch_dt` 에는 술어용 인덱스가 없다 — 이력이 많아지면 인덱스 신설을 보존 기간 결정과 함께 판단한다(DB 스키마 변경).

## 운영 적용·점검

### 보존 결정 전 읽기 전용 실측

[`retention-readiness-census.sql`](../../scripts/sql/retention-readiness-census.sql)은 읽은 알림 6개월 경과,
모든 발신·수신 사본이 삭제된 쪽지, 논리 삭제 게시글·첨부 참조 건수만 반환한다.
알림 6개월은 `read-months` 기본값이며 자동 파기 스위치는 기본 꺼짐이다. 이 SQL은 운영 파기 설정을 변경하지 않는다. 쪽지는 모든 사본의 삭제 상태를 확인하고,
상태가 null인 사본도 보존한다. 첨부 참조가 있다는 사실만으로 실물 삭제 대상으로 삼지 않는다.
PD-NOTE-003(읽은 알림 6개월)과 PD-STORAGE-001(원본은 삭제 게시글·첨부를 파기하지 않고 기관 `attachment-operations` 통제에서 정한다)은 2026-09-24 사용자 위임 결정으로 닫혔다.

2026-12-19 사용자 결정에 따라 [쪽지](../../business-app/src/main/java/nuri/business/service/note/NoteService.java)·접속기록·첨부의 현행 보존 방식을 유지한다. 쪽지는 발신자와 해당 발신 건의 수신자 전원이 삭제하면 그 관계를 즉시 수거한다. 본문은 발신·수신 참조가 모두 없어야 삭제하며, 연결된 첨부도 다른 참조가 없는지 확인한다. 위 집계 SQL과 서비스의 삭제 처리는 별개다. 수거 시점 변경(`PD-NOTE-001`), 탈퇴 시 접속기록 가명화(`PD-LOG-001`), 논리 삭제 게시글의 첨부 파기 시점([GAP-FILE-001](../../.agent/memory/known-gaps.md))은 별도 결정에 맡긴다.

### 로그 날짜 인덱스

[`V2_97`](../../api-server/src/main/resources/db/migration/V2_97__index_log_search_dates.sql)은
로그인 `crt_dt`, 시스템 `ocrn_ymd` 및 기존 검색의 `btrim(ocrn_ymd)`, 개인정보 `inq_dt`에 인덱스 4개를 추가한다.
2026-09-09 OCI에서 기존 날짜 인덱스 부재를 확인했다. 저장 데이터와 인가·보존 기간은 변경하지 않는다.
트랜잭션 안에서 실행하며 잠금 대기는 5초, 문장 실행은 60초로 제한한다. 실패 시 전체 롤백 후 원인을 조사한다.
대규모 복제본에서는 소요 시간과 쓰기 차단 영향을 먼저 측정하고 유지보수 창을 확보한다.
실제 OCI 적용은 대상·영향 승인 후 수행하며, 테스트 통과와 운영 적용을 구분한다.
2026-09-09 사용자 승인 후 OCI 적용을 완료했다. Flyway 2.97 성공과 인덱스 4개의 valid/ready 상태를
독립적인 읽기 전용 조회로 재확인했다. 직전 백업의 암호화·복원 검증을 마쳤고, 복원본과 OCI 각각에서
업무 테이블 81개(이력 제외)의 행 수·전체 행 해시가 적용 전후 같았다.
[`LogSearchIndexMigrationIntegrationTest`](../../api-server/src/test/java/nuri/api/schema/LogSearchIndexMigrationIntegrationTest.java)는
잠금 충돌 시 롤백, 기존 행 수 보존, PostgreSQL 조회 계획의 인덱스 사용을 검사한다.

### 1. 배포 전

1. 각 테이블이 어떤 데이터와 행위자를 기록하는지 표본 값 자체가 아닌 schema·코드로 확인한다.
2. 개인정보 보호책임자가 법적 분류, 24개월 정책, 점검 주기, 접근권한, 위·변조 방지를 승인한다.
3. 현재 데이터의 최고령·대상 건수를 read-only query로 측정한다.
4. 기간 단축 또는 최초 대량 파기가 예상되면 백업·dry-run·복구 계획과 별도 사용자 승인을 확보한다.

예시 census:

```sql
SELECT min(occr_ymd), max(occr_ymd), count(*) FROM tb_web_log;
SELECT min(crt_dt), max(crt_dt), count(*) FROM tb_login_log;
```

실제 컬럼과 timezone을 live schema에서 다시 확인한다.

### 2. 배포 후

- `[log-retention]` 시작·완료·하한 skip 로그를 확인한다.
- 배치 전후 대상 건수가 cutoff와 일치하는지 확인한다.
- 다중 인스턴스 배포에서는 [`DistributedSchedulerLock`](../../foundation/src/main/java/nuri/foundation/core/persistence/DistributedSchedulerLock.java)(`nuri.scheduler.lock.attempts` 메트릭 `lock`/`outcome` 태그)으로 동시 중복 실행이 건너뛰어졌는지 확인한다.
- 보존 대상에 대한 관리자 임의 삭제 API를 만들지 않는다.
- 로그 저장소 접근권한, 백업, 위·변조 방지, 점검 결과를 내부 관리계획에 따라 별도 보관한다.

## 변경 안전 절차

보존기간, 대상 테이블, 삭제 술어, schedule을 바꾸면 다음을 한 변경으로 처리한다.

1. 법적·제품 근거와 데이터 census
2. repository·설정·index 변경
3. 하한·cutoff·0건·대량 대상 단위 테스트
4. 실제 PostgreSQL에서 dry-run 또는 격리된 검증
5. rollback과 운영 관측 항목
6. 이 정책과 [pending-decisions.md](pending-decisions.md) 갱신

미결인 원형보존 대 가명화와 외부 로그 수집 스택은 각각 `PD-LOG-001`, `PD-OPS-001`에서 결정한다.
로그인 실패는 2026-09-25부터 사유 코드와 함께 기록한다([AuthServiceImpl](../../business-core/src/main/java/nuri/business/service/auth/impl/AuthServiceImpl.java)의 `recordLoginFailure`, [사유 코드](../../business-core/src/main/java/nuri/business/service/auth/LoginFailureReason.java)).
비동기 기록 실패의 관측 계약은 아직 없다.
