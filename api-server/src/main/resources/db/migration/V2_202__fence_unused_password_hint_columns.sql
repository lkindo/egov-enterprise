-- PD-DB-006 ZDM 1단계(Expand/Fence): 앱이 쓰지 않는 tb_user_info.pswd_hint·pswd_crans 의 신규 유입을 막는다.
-- NOT VALID 로 배타 잠금 중 전체 스캔을 피하고, 기존 행 검증(VALIDATE CONSTRAINT)은 V2_203 별도 트랜잭션으로 분리한다.
-- 기존 행에 값이 남아 있으면 자동 삭제하지 않고 중단한다 — 도입 환경은 사전 백업·승인 후 NULL 로 비운 뒤 적용한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- 사전 검사 중에는 일반 쓰기를 허용한다. 검사 이후 잠금 직전에 커밋된 행은 V2_203 에서 검증한다.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM tb_user_info WHERE pswd_hint IS NOT NULL OR pswd_crans IS NOT NULL) THEN
        RAISE EXCEPTION 'tb_user_info.pswd_hint/pswd_crans: 비어 있지 않은 기존 값이 있어 쓰기 차단 제약 추가를 중단합니다.'
            USING ERRCODE = '23514';
    END IF;
END $$;

ALTER TABLE tb_user_info
    ADD CONSTRAINT ck_tb_user_info_pswd_hint_unused
    CHECK (pswd_hint IS NULL AND pswd_crans IS NULL)
    NOT VALID;
