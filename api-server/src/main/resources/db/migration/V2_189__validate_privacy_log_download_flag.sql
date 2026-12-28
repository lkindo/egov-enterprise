-- V2_189: V2_188 이 더한 개인정보 조회 기록의 다운로드여부 제약을 확인한다(ADR-0084).
-- V2_188 은 열을 더하는 강한 잠금을 쥔 트랜잭션이라 쌓인 기록을 여기서 확인한다. VALIDATE 는 읽기와 쓰기를 막지 않는다. 이미 확인했으면
-- 건너뛴다(멱등).
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint
               WHERE conname = 'ck_tb_privacy_log_dwnld_yn'
                 AND conrelid = 'tb_privacy_log'::regclass AND NOT convalidated) THEN
        EXECUTE 'ALTER TABLE tb_privacy_log VALIDATE CONSTRAINT ck_tb_privacy_log_dwnld_yn';
    END IF;
END $$;
