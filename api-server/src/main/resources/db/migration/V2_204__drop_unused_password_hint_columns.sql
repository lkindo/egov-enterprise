-- PD-DB-006: V2_202·203으로 쓰기가 차단된 미사용 힌트와 정답만 제거한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- 데이터 확인 중 읽기·쓰기는 허용하되 검증된 CHECK를 바꾸는 DDL은 막는다.
LOCK TABLE public.tb_user_info IN SHARE UPDATE EXCLUSIVE MODE;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'public.tb_user_info'::regclass
           AND conname = 'ck_tb_user_info_pswd_hint_unused'
           AND contype = 'c' AND convalidated
           AND pg_get_expr(conbin, conrelid) = '((pswd_hint IS NULL) AND (pswd_crans IS NULL))'
    ) THEN
        RAISE EXCEPTION 'V2_204: V2_203에서 검증한 힌트·정답 제약이 필요합니다.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.tb_user_info WHERE pswd_hint IS NOT NULL OR pswd_crans IS NOT NULL) THEN
        RAISE EXCEPTION 'V2_204: 힌트·정답에 값이 남아 있습니다.' USING ERRCODE = '23514';
    END IF;
END $$;

-- 배타 잠금 승격 시 대기하지 않는다. RESTRICT도 자동으로 지우는 인덱스·제약까지 보호한다.
LOCK TABLE public.tb_user_info IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_attribute a
          JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass
                          AND d.refobjid = a.attrelid AND d.refobjsubid = a.attnum
         WHERE a.attrelid = 'public.tb_user_info'::regclass
           AND a.attname IN ('pswd_hint', 'pswd_crans')
           AND NOT (d.classid = 'pg_constraint'::regclass AND d.objid = (
               SELECT oid FROM pg_constraint WHERE conrelid = a.attrelid
                  AND conname = 'ck_tb_user_info_pswd_hint_unused'
           ))
    ) THEN
        RAISE EXCEPTION 'V2_204: 힌트·정답에 추가 의존성이 있습니다.';
    END IF;
END $$;

ALTER TABLE public.tb_user_info -- linter:ignore ZDM-2027-0001 사용자 승인으로 검증된 빈 힌트·정답 두 컬럼만 즉시 폐기
    DROP CONSTRAINT ck_tb_user_info_pswd_hint_unused,
    DROP COLUMN pswd_hint RESTRICT,
    DROP COLUMN pswd_crans RESTRICT;
