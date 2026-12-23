-- V2_174: 웹 로그 IP 부분 검색·쪽지 발신함·메모 보고·감사 로그·SMS 발송 이력·완료 내구 작업 정리에 인덱스를 둔다.
--
-- 여섯 표 모두 운영 조회 조건·정렬·보존 삭제 열을 받는 인덱스가 없어(PK 또는 단일 외래키 인덱스뿐) 행이 쌓일수록 전체 스캔 또는 정렬이 커진다.
--   - tb_web_log: WebLogRepositoryImpl (dmnd_user_ip_addr LIKE '%...%' 부분 일치 검색 → pg_trgm GIN)
--   - tb_note_sndng: NoteTrnsmitDomainRepository (sndr_id = ? AND del_yn = ? ORDER BY note_sndng_sn DESC)
--   - tb_memo_rpt_info: MemoReportRepository.findByUserId / findByRptrId (ORDER BY memo_rpt_sn DESC)
--   - tb_sys_adt_log: SensitiveAuditLogRepository (findDistinctOperations·job_nm = ? ORDER BY log_sn DESC·frst_rgtr_id = ? ORDER BY log_sn DESC)
--   - tb_sms_info: SmsRepositoryImpl (frst_rgtr_id = ? ORDER BY sms_trsm_sn DESC·보존 삭제 crt_dt < ? ORDER BY crt_dt, sms_trsm_sn)
--   - tb_sys_job: DurableJobRepository (완료 작업 보존 삭제 prcs_stts_nm = 'SUCCEEDED' AND job_cmptn_dt < ?)
--
-- [잠금] 일반 CREATE INDEX 는 그 표의 쓰기를 막고, 그 잠금은 이 마이그레이션이 커밋할 때까지 이어진다.
--   표마다 잠금을 5초 안에 얻지 못하거나 아래 DO 블록 전체가 5분 안에 끝나지 않으면 실패하고 다음 배포에서 다시 돈다.
--   행이 많은 DB 는 배포 전에 아래 DBA 절차로 쓰기 차단 없이 미리 만든다.
-- [pg_trgm] 확장이 없으면 설치를 시도하되 insufficient_privilege·feature_not_supported·undefined_file 만 건너뛴다
--   (lock_timeout·query_canceled 는 삼키지 않는다). 연산자 클래스는 pg_extension 으로 찾은 확장 스키마로 한정해
--   search_path 밖 스키마(예: extensions)에 설치된 DB 에서도 실패하지 않게 하고, 정의 비교도 무스키마·스키마 한정 형태를 모두 인정한다.
--   tb_web_log 추정 행 수가 50,000행을 넘으면 쓰기 차단을 피하기 위해 멈추고 배포 전 CONCURRENTLY 사전 생성을 요구한다(V2_157 관례).
-- [이미 있으면] 카탈로그를 먼저 본다 — 유효한 같은 인덱스면 생성문을 내지 않고(잠금 없음), 같은 이름이 쓸 수 없거나(INVALID)
--   정의가 다르면 멈춘다. IF NOT EXISTS 는 INVALID 인덱스를 성공으로 건너뛰므로 쓰지 않는다.
-- [행이 많은 DB — 배포 전 DBA 절차] 쓰기를 막지 않고 미리 만든다. 그러면 이 마이그레이션은 잠금 없이 건너뛴다.
--   (확장이 public 이 아닌 스키마에 있으면 gin_trgm_ops 를 그 스키마로 한정한다.)
--     CREATE EXTENSION IF NOT EXISTS pg_trgm;
--     CREATE INDEX CONCURRENTLY ix_tb_web_log_dmnd_user_ip_addr_trgm ON tb_web_log USING gin (dmnd_user_ip_addr gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_note_sndng_sndr_id ON tb_note_sndng (sndr_id, del_yn, note_sndng_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_memo_rpt_info_user_id ON tb_memo_rpt_info (user_id, memo_rpt_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_memo_rpt_info_rptr_id ON tb_memo_rpt_info (rptr_id, memo_rpt_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_sys_adt_log_job_nm ON tb_sys_adt_log (job_nm, log_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_sys_adt_log_frst_rgtr_id ON tb_sys_adt_log (frst_rgtr_id, log_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_sms_info_frst_rgtr_id ON tb_sms_info (frst_rgtr_id, sms_trsm_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_sms_info_crt_dt ON tb_sms_info (crt_dt, sms_trsm_sn);
--     CREATE INDEX CONCURRENTLY ix_tb_sys_job_succeeded_cmptn_dt ON tb_sys_job (job_cmptn_dt, job_sn) WHERE prcs_stts_nm = 'SUCCEEDED' AND job_cmptn_dt IS NOT NULL;
--   CONCURRENTLY 가 중간에 실패하면 INVALID 인덱스가 남는다 — DROP INDEX CONCURRENTLY <이름> 뒤 다시 만든다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';
-- 정의 비교는 기본 출력 형식(따옴표 없는 식별자)을 전제한다 — 이 트랜잭션에서만 끈다.
SET LOCAL quote_all_identifiers = off;

DO $$
DECLARE
    trgm_schema text;
    trgm_tail_plain text := ' USING gin (dmnd_user_ip_addr gin_trgm_ops)';
    trgm_tail_qualified text;
    estimated_rows double precision;
    wanted record;
    found_index record;
BEGIN
    SELECT n.nspname INTO trgm_schema
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'pg_trgm';
    IF trgm_schema IS NULL THEN
        BEGIN
            EXECUTE 'CREATE EXTENSION IF NOT EXISTS pg_trgm';
        EXCEPTION
            WHEN insufficient_privilege OR feature_not_supported OR undefined_file THEN
                RAISE NOTICE 'pg_trgm 확장을 자동 설치할 수 없어 ix_tb_web_log_dmnd_user_ip_addr_trgm 생성을 건너뜁니다. DBA가 CREATE EXTENSION pg_trgm 후 머리 주석의 CONCURRENTLY 절차를 적용하세요.';
        END;
        SELECT n.nspname INTO trgm_schema
          FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
         WHERE e.extname = 'pg_trgm';
    END IF;

    IF trgm_schema IS NOT NULL THEN
        trgm_tail_qualified := format(' USING gin (dmnd_user_ip_addr %I.gin_trgm_ops)', trgm_schema);
        SELECT i.indrelid, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition INTO found_index
          FROM pg_class ic JOIN pg_index i ON i.indexrelid = ic.oid
         WHERE ic.relname = 'ix_tb_web_log_dmnd_user_ip_addr_trgm'
           AND ic.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = 'tb_web_log'::regclass);
        IF FOUND THEN
            IF found_index.indrelid <> 'tb_web_log'::regclass OR NOT found_index.indisvalid OR NOT found_index.indisready
                    OR found_index.definition NOT LIKE 'CREATE INDEX %'
                    OR (right(found_index.definition, length(trgm_tail_plain)) <> trgm_tail_plain
                        AND right(found_index.definition, length(trgm_tail_qualified)) <> trgm_tail_qualified) THEN
                RAISE EXCEPTION '인덱스 ix_tb_web_log_dmnd_user_ip_addr_trgm 가 이미 있지만 쓸 수 없거나(INVALID) 정의가 다릅니다: % — DROP INDEX CONCURRENTLY ix_tb_web_log_dmnd_user_ip_addr_trgm 뒤 다시 만드세요.',
                    found_index.definition;
            END IF;
        ELSE
            SELECT c.reltuples INTO estimated_rows FROM pg_class c WHERE c.oid = 'tb_web_log'::regclass;
            IF estimated_rows < 0 THEN
                SELECT count(*) INTO estimated_rows FROM tb_web_log;
            END IF;
            IF estimated_rows > 50000 THEN
                RAISE EXCEPTION 'tb_web_log 행이 많아(약 % 행) 인덱스 ix_tb_web_log_dmnd_user_ip_addr_trgm 를 마이그레이션 안에서 만들지 않습니다 — 배포 전에 V2_174 머리 주석의 CONCURRENTLY 절차로 만드세요.',
                    estimated_rows::bigint;
            END IF;
            -- 인덱스 이름은 명명 린터(SchemaNamingLinterTest)가 줄에서 읽으므로 리터럴로 둔다.
            EXECUTE format('CREATE INDEX ix_tb_web_log_dmnd_user_ip_addr_trgm ON tb_web_log USING gin (dmnd_user_ip_addr %I.gin_trgm_ops)', trgm_schema);
        END IF;
    END IF;

    -- 생성문은 리터럴로 둔다 — 명명 린터(SchemaNamingLinterTest)가 줄에서 인덱스 이름을 읽는다.
    FOR wanted IN SELECT * FROM (VALUES
        ('ix_tb_note_sndng_sndr_id', 'tb_note_sndng',
            ' USING btree (sndr_id, del_yn, note_sndng_sn DESC)',
            'CREATE INDEX ix_tb_note_sndng_sndr_id ON tb_note_sndng (sndr_id, del_yn, note_sndng_sn DESC)'),
        ('ix_tb_memo_rpt_info_user_id', 'tb_memo_rpt_info',
            ' USING btree (user_id, memo_rpt_sn DESC)',
            'CREATE INDEX ix_tb_memo_rpt_info_user_id ON tb_memo_rpt_info (user_id, memo_rpt_sn DESC)'),
        ('ix_tb_memo_rpt_info_rptr_id', 'tb_memo_rpt_info',
            ' USING btree (rptr_id, memo_rpt_sn DESC)',
            'CREATE INDEX ix_tb_memo_rpt_info_rptr_id ON tb_memo_rpt_info (rptr_id, memo_rpt_sn DESC)'),
        ('ix_tb_sys_adt_log_job_nm', 'tb_sys_adt_log',
            ' USING btree (job_nm, log_sn DESC)',
            'CREATE INDEX ix_tb_sys_adt_log_job_nm ON tb_sys_adt_log (job_nm, log_sn DESC)'),
        ('ix_tb_sys_adt_log_frst_rgtr_id', 'tb_sys_adt_log',
            ' USING btree (frst_rgtr_id, log_sn DESC)',
            'CREATE INDEX ix_tb_sys_adt_log_frst_rgtr_id ON tb_sys_adt_log (frst_rgtr_id, log_sn DESC)'),
        ('ix_tb_sms_info_frst_rgtr_id', 'tb_sms_info',
            ' USING btree (frst_rgtr_id, sms_trsm_sn DESC)',
            'CREATE INDEX ix_tb_sms_info_frst_rgtr_id ON tb_sms_info (frst_rgtr_id, sms_trsm_sn DESC)'),
        ('ix_tb_sms_info_crt_dt', 'tb_sms_info',
            ' USING btree (crt_dt, sms_trsm_sn)',
            'CREATE INDEX ix_tb_sms_info_crt_dt ON tb_sms_info (crt_dt, sms_trsm_sn)'),
        ('ix_tb_sys_job_succeeded_cmptn_dt', 'tb_sys_job',
            ' USING btree (job_cmptn_dt, job_sn) WHERE (((prcs_stts_nm)::text = ''SUCCEEDED''::text) AND (job_cmptn_dt IS NOT NULL))',
            'CREATE INDEX ix_tb_sys_job_succeeded_cmptn_dt ON tb_sys_job (job_cmptn_dt, job_sn) WHERE prcs_stts_nm = ''SUCCEEDED'' AND job_cmptn_dt IS NOT NULL')
    ) AS indexes(index_name, table_name, definition_tail, create_statement)
    LOOP
        SELECT i.indrelid, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition INTO found_index
          FROM pg_class ic JOIN pg_index i ON i.indexrelid = ic.oid
         WHERE ic.relname = wanted.index_name
           AND ic.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = wanted.table_name::regclass);
        IF FOUND THEN
            IF found_index.indrelid <> wanted.table_name::regclass OR NOT found_index.indisvalid OR NOT found_index.indisready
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
