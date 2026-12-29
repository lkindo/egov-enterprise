-- V2_187: V2_186 이 더한 종료일 제약을 확인하고 끝난 배정을 찾는 인덱스를 둔다(ADR-0083). 개인정보 조회 기록에 내려받기 구분을 더한다(ADR-0084).
-- V2_186 은 열을 더하는 강한 잠금을 쥔 트랜잭션이라 기존 행을 여기서 확인한다. VALIDATE 는 읽기와 쓰기를 막지 않는다. 인덱스는 종료일이 있는
-- 행만 담아 작지만, 만드는 동안 배정의 저장을 막는다. 배정 행이 많은 DB 는 배포 전에 미리 만들어 두면 이 문장이 건너뛴다.
--     CREATE INDEX CONCURRENTLY ix_tb_authrt_user_map_authrt_end_ymd ON tb_authrt_user_map (authrt_end_ymd) WHERE authrt_end_ymd IS NOT NULL;
--   (열이 있어야 하므로 V2_186 을 적용한 뒤에 만든다. 실패해 INVALID 로 남았으면 지우고 다시 만든다.)
-- tb_privacy_log.dwnld_yn 은 비어 있을 수 있는 열이고 지난 기록은 비워 둔다(감사 표라 고치지 못하고, 추정한 값을 적으면 증적이 아니다).
--   쓰기를 막는 잠금이 새 표를 만드는 V2_188 이 끝날 때까지 이어지지 않도록 여기서 마지막에 더한다. 기존 행의 확인은 V2_189 가 한다.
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

ALTER TABLE tb_privacy_log ADD COLUMN dwnld_yn varchar(1);
ALTER TABLE tb_privacy_log ADD CONSTRAINT ck_tb_privacy_log_dwnld_yn CHECK (dwnld_yn IN ('Y', 'N')) NOT VALID;
COMMENT ON COLUMN tb_privacy_log.dwnld_yn IS '다운로드여부 (Y 파일로 내려받음·N 화면 조회. 비면 구분을 적기 전의 기록)';
