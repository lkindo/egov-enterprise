-- V2_167: 게시판 목록의 기본 정렬(지금 고정 중인 글 → 게시 기준일 내림차순)을 인덱스로 받는다.
--
-- 기본 정렬의 키는 '작성일자와 게시 시작일 중 늦은 값'(ADR-0040 결정 4)이라 질의가 행마다 계산했고, 인덱스로 받을 수 없어 게시판의 글을
-- 모두 읽고 정렬했다. 일회용 PostgreSQL 17 에 한 게시판 글 50만 건(고정 20건, 게시 기간 섞음 — 예약 5%)을 넣고 일반 사용자 목록 질의의 실행
-- 계획을 다섯 번씩 잰 가운데값(밀리초, 지금 → 이 인덱스와 바꾼 질의): 첫 쪽 608 → 0.5, 100쪽 662 → 3.9. 같은 쪽에 같은 글이 나오는 것을 대조했다.
-- 건수(254~314)는 바뀌지 않는다.
--
-- [함수] fn_bbs_pst_base_ymd 는 질의가 쓰던 CASE 식을 그대로 옮긴 것이다 — 시작일이 작성일자(yyyyMMdd 문자열)보다 뒤면 시작일, 아니면
--   작성일자. 문자열 비교도 그대로라 형식이 틀린 시작일이 있어도 순서가 같다. 작성일시가 없으면 빈 문자열을 돌려줘 내림차순 맨 뒤에
--   둔다(질의의 NULLS LAST 와 같은 자리). to_char(timestamp, 'YYYYMMDD') 는 DateStyle·로캘을 보지 않아 같은 입력에 같은 값이므로
--   IMMUTABLE 로 선언해 식 인덱스에 쓴다. 앱의 정렬과 인덱스가 이 한 정의를 같이 쓴다(BoardPredicate.postingBaseKey).
--   PostgreSQL 전용이다 — 다른 벤더를 다시 인증할 때 같은 이름의 함수를 벤더 마이그레이션에 둔다.
--   이미 같은 이름의 함수가 있으면 덮어쓰지 않고 본문·인자·성질을 대조해 다르면 멈춘다 — 다른 본문으로 미리 만든 식 인덱스는 키가 다시
--   계산되지 않아, 덮어쓰면 인덱스 순서와 질의 결과가 어긋난다.
-- [동률] 정렬 키의 마지막에 글 번호(pst_sn, 기본 키)를 둔다. sort_ordr·ans_sn 은 비어 있을 수 있어(유일 제약이 NULL 을 막지 않는다) 그것만으로는
--   쪽 경계의 순서가 정해지지 않는다.
-- [고정 글] 지금 고정 중인지는 오늘 날짜로 정해져 인덱스 키에 넣을 수 없다. 고정 표시가 있는 글만 담는 부분 인덱스로 따로 읽는다.
-- [잠금·이미 있으면·DBA 절차] V2_164 와 같다 — 표 잠금을 5초 안에 얻지 못하거나 전체가 5분을 넘기면 실패하고 다음 배포에서 다시 돈다.
--   유효한 같은 인덱스는 건너뛰고, 이름이 같은데 쓸 수 없거나 정의가 다르면 멈춘다. 글이 많은 DB 는 배포 전에 쓰기를 막지 않고 만든다:
--     (함수는 먼저 BEGIN; SET LOCAL quote_all_identifiers = off; 아래 첫 DO 블록; COMMIT; 으로 만든다 — 없으면 만들고, 있으면
--      대조한다. 인덱스는 그 커밋 뒤에 트랜잭션 밖에서 만든다)
--     CREATE INDEX CONCURRENTLY ix_tb_bbs_item_posting_order ON tb_bbs_item
--         (bbs_id, fn_bbs_pst_base_ymd(crt_dt, pst_bgng_ymd) DESC, crt_dt DESC, sort_ordr DESC, ans_sn, pst_sn);
--     CREATE INDEX CONCURRENTLY ix_tb_bbs_item_upend_fix ON tb_bbs_item (bbs_id, upend_fix_end_ymd) WHERE upend_fix_yn = 'Y';
--   CONCURRENTLY 가 중간에 실패하면 INVALID 인덱스가 남는다 — DROP INDEX CONCURRENTLY <이름> 뒤 다시 만든다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';
-- 함수 인자·인덱스 정의 비교는 기본 출력 형식(따옴표 없는 식별자)을 전제한다 — V2_164 와 같은 이유로 이 트랜잭션에서만 끈다.
SET LOCAL quote_all_identifiers = off;

DO $$
DECLARE
    body CONSTANT text := '
    SELECT COALESCE(CASE WHEN p_pst_bgng_ymd IS NOT NULL AND p_pst_bgng_ymd > to_char(p_crt_dt, ''YYYYMMDD'')
                         THEN p_pst_bgng_ymd ELSE to_char(p_crt_dt, ''YYYYMMDD'') END, '''')
';
    found_function record;
    found_count integer;
BEGIN
    SELECT count(*) INTO found_count FROM pg_proc
     WHERE proname = 'fn_bbs_pst_base_ymd' AND pronamespace = (SELECT relnamespace FROM pg_class WHERE oid = 'tb_bbs_item'::regclass);
    IF found_count = 0 THEN
        EXECUTE 'CREATE FUNCTION fn_bbs_pst_base_ymd(p_crt_dt timestamp, p_pst_bgng_ymd varchar) RETURNS varchar'
            || ' LANGUAGE sql IMMUTABLE PARALLEL SAFE AS ' || quote_literal(body);
        RETURN;
    END IF;
    SELECT p.prosrc, p.provolatile, p.proparallel, p.proisstrict, p.prokind, pg_get_function_identity_arguments(p.oid) AS arguments,
           pg_get_function_result(p.oid) AS result, l.lanname INTO found_function
      FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
     WHERE p.proname = 'fn_bbs_pst_base_ymd' AND p.pronamespace = (SELECT relnamespace FROM pg_class WHERE oid = 'tb_bbs_item'::regclass);
    -- 공백만 다른 본문(DBA 가 손으로 만든 경우)은 같은 함수로 본다. STRICT 면 시작일이 빈 글의 키가 NULL 이 되어 목록 구간에서 빠진다.
    IF found_count <> 1 OR found_function.prokind <> 'f' OR found_function.lanname <> 'sql' OR found_function.proisstrict
            OR found_function.provolatile <> 'i' OR found_function.proparallel <> 's'
            OR found_function.arguments <> 'p_crt_dt timestamp without time zone, p_pst_bgng_ymd character varying'
            OR found_function.result <> 'character varying'
            OR btrim(regexp_replace(found_function.prosrc, '\s+', ' ', 'g')) <> btrim(regexp_replace(body, '\s+', ' ', 'g')) THEN
        RAISE EXCEPTION '함수 fn_bbs_pst_base_ymd 가 이미 있지만 정의가 다릅니다(%개, %) — 그 함수로 만든 식 인덱스와 함께 지운 뒤 다시 적용하세요.',
            found_count, found_function.arguments;
    END IF;
END $$;

DO $$
DECLARE
    wanted record;
    found_index record;
BEGIN
    -- 생성문은 리터럴로 둔다 — 명명 린터(SchemaNamingLinterTest)가 줄에서 인덱스 이름을 읽는다.
    FOR wanted IN SELECT * FROM (VALUES
        ('ix_tb_bbs_item_posting_order',
            ' USING btree (bbs_id, fn_bbs_pst_base_ymd(crt_dt, pst_bgng_ymd) DESC, crt_dt DESC, sort_ordr DESC, ans_sn, pst_sn)',
            'CREATE INDEX ix_tb_bbs_item_posting_order ON tb_bbs_item (bbs_id, fn_bbs_pst_base_ymd(crt_dt, pst_bgng_ymd) DESC, crt_dt DESC, sort_ordr DESC, ans_sn, pst_sn)'),
        ('ix_tb_bbs_item_upend_fix',
            ' USING btree (bbs_id, upend_fix_end_ymd) WHERE ((upend_fix_yn)::text = ''Y''::text)',
            'CREATE INDEX ix_tb_bbs_item_upend_fix ON tb_bbs_item (bbs_id, upend_fix_end_ymd) WHERE upend_fix_yn = ''Y''')
    ) AS indexes(index_name, definition_tail, create_statement)
    LOOP
        SELECT i.indrelid, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition INTO found_index
          FROM pg_class ic JOIN pg_index i ON i.indexrelid = ic.oid
         WHERE ic.relname = wanted.index_name
           AND ic.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = 'tb_bbs_item'::regclass);
        IF FOUND THEN
            -- ' USING btree (' 부터 끝까지 그대로 대조한다(V2_164 와 같다) — 열·식·정렬 방향·WHERE 가 하나라도 다르면 다른 인덱스다.
            IF found_index.indrelid <> 'tb_bbs_item'::regclass OR NOT found_index.indisvalid OR NOT found_index.indisready
                    OR found_index.definition NOT LIKE 'CREATE INDEX %'
                    OR right(found_index.definition, length(wanted.definition_tail)) <> wanted.definition_tail THEN
                RAISE EXCEPTION '인덱스 % 가 이미 있지만 쓸 수 없거나(INVALID) 정의가 다릅니다: % — DROP INDEX CONCURRENTLY % 뒤 다시 만드세요.',
                    wanted.index_name, found_index.definition, wanted.index_name;
            END IF;
            CONTINUE;
        END IF;
        EXECUTE wanted.create_statement;
    END LOOP;
END $$;
