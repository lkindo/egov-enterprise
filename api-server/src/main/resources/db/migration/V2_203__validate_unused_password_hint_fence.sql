-- PD-DB-006 ZDM 1단계(Expand/Fence 검증): V2_202 가 NOT VALID 로 추가한 쓰기 차단 CHECK 제약을 기존 행까지 검증한다.
-- 별도 트랜잭션에서 SHARE UPDATE EXCLUSIVE 잠금만 잡아 동시 DDL 경합을 막으면서 일반 읽기·쓰기는 허용한다.
-- 제약이 누락·오정의됐거나 비어 있지 않은 기존 행이 있으면 자동 보정 없이 멈춘다(fail-closed).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

LOCK TABLE tb_user_info IN SHARE UPDATE EXCLUSIVE MODE;

DO $$
DECLARE
    constraint_type text;
    constraint_expr text;
    is_validated boolean;
BEGIN
    SELECT contype::text, pg_get_expr(conbin, conrelid), convalidated
      INTO constraint_type, constraint_expr, is_validated
      FROM pg_constraint
     WHERE conname = 'ck_tb_user_info_pswd_hint_unused'
       AND conrelid = 'tb_user_info'::regclass;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'V2_203: 스테이징 CHECK 제약 tb_user_info.ck_tb_user_info_pswd_hint_unused 가 없습니다 — V2_202 적용 상태를 확인하세요.';
    END IF;
    IF constraint_type IS DISTINCT FROM 'c'
        OR constraint_expr IS DISTINCT FROM '((pswd_hint IS NULL) AND (pswd_crans IS NULL))' THEN
        RAISE EXCEPTION 'V2_203: 제약 tb_user_info.ck_tb_user_info_pswd_hint_unused 정의가 기대와 다릅니다(contype=%, expr=%) — V2_202 적용 상태를 확인하세요.',
            coalesce(constraint_type, '<null>'), coalesce(constraint_expr, '<null>');
    END IF;
    IF NOT is_validated THEN
        ALTER TABLE tb_user_info VALIDATE CONSTRAINT ck_tb_user_info_pswd_hint_unused;
    END IF;
END $$;
