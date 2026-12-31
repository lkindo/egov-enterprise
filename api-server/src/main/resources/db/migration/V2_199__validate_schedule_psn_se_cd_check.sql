-- V2_199: V2_198 이 NOT VALID 로 추가한 일정 소유구분코드 CHECK 제약(ck_tb_schdl_info_psn_se_cd)을 기존 행까지 검증한다(ADR-0090).
--
-- [무중단] V2_198 과 별도 트랜잭션에서 VALIDATE CONSTRAINT 를 실행하므로 SHARE UPDATE EXCLUSIVE 잠금만 잡아 읽기·쓰기를 막지 않는다.
--   스테이징 제약이 없으면 실패하고(fail-closed), 이미 검증됐으면 건너뛴다(멱등).
--   위반 행이 남아 있으면 23514 로 실패하므로 오염 행을 정리한 뒤 재실행한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
    is_validated boolean;
BEGIN
    SELECT convalidated INTO is_validated
      FROM pg_constraint
     WHERE conname = 'ck_tb_schdl_info_psn_se_cd'
       AND conrelid = 'tb_schdl_info'::regclass;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'V2_199: 스테이징 CHECK 제약 tb_schdl_info.ck_tb_schdl_info_psn_se_cd 가 없습니다 — V2_198 적용 상태를 확인하세요.';
    END IF;
    IF NOT is_validated THEN
        ALTER TABLE tb_schdl_info VALIDATE CONSTRAINT ck_tb_schdl_info_psn_se_cd;
    END IF;
END $$;
