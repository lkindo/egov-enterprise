-- V2_168: 부서업무함(tb_dept_job_bx)에 낙관적 잠금 version 컬럼을 더한다(2026-12-08 사용자 승인).
--
-- 두 관리자가 같은 업무함을 열고 차례로 저장하면 늦은 저장이 앞 저장(업무함 이름·담당 부서)을 알림 없이 덮어썼다 — 행 잠금은
-- 같은 순간의 저장만 줄 세운다. V2_155 와 같은 방식이다: JPA @Version(정수형 기술 컬럼 예외)과 EntityVersions.assertCurrent 로
-- 읽은 버전과 다르면 409(CONCURRENT_MODIFICATION), 버전을 보내지 않으면 400 이다.
--
-- [무중단·호환성]
--   Expand 전용이다. PostgreSQL 11+ 의 상수 DEFAULT 0 추가는 테이블 재작성 없이 메타데이터로 즉시 반영되며,
--   이전 앱의 INSERT 도 기본값 0 으로 정상 동작한다. 이전 앱은 이 컬럼을 읽지도 쓰지도 않는다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE tb_dept_job_bx ADD COLUMN version integer NOT NULL DEFAULT 0;
ALTER TABLE tb_dept_job_bx ADD CONSTRAINT ck_tb_dept_job_bx_version CHECK (version >= 0);
COMMENT ON COLUMN tb_dept_job_bx.version IS '버전 (낙관적 잠금, 저장할 때마다 오른다)';
