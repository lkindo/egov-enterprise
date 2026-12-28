-- V2_187: V2_186 이 더한 종료일 제약을 확인하고, 끝난 배정을 찾는 인덱스를 둔다(ADR-0083).
-- V2_186 은 열을 더하는 강한 잠금을 쥔 트랜잭션이라 기존 행을 여기서 확인한다. VALIDATE 는 읽기와 쓰기를 막지 않는다. 인덱스는 종료일이 있는
-- 행만 담아 작다. 이미 확인했거나 인덱스가 있으면 건너뛴다(멱등).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint
               WHERE conname = 'ck_tb_authrt_user_map_authrt_end_ymd'
                 AND conrelid = 'tb_authrt_user_map'::regclass AND NOT convalidated) THEN
        EXECUTE 'ALTER TABLE tb_authrt_user_map VALIDATE CONSTRAINT ck_tb_authrt_user_map_authrt_end_ymd';
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_tb_authrt_user_map_authrt_end_ymd
    ON tb_authrt_user_map (authrt_end_ymd) WHERE authrt_end_ymd IS NOT NULL;
