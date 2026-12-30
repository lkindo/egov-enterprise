-- V2_193: 부서업무 등록자·결재 기안자·보고함 정렬·문서함 용량 합계 B-tree 인덱스와 비게시판 검색용 pg_trgm GIN 인덱스를 둔다.
--
-- [대상]
--   B-tree (6건):
--     - ix_tb_dept_task_info_frst_rgtr_id: 비관리자 부서업무 목록·통합 검색의 OR frst_rgtr_id = :loginId
--     - ix_tb_ifml_atrz_info_aplcnt_id: 결재 상신함·통합 검색(aplcnt_id = :userId ORDER BY req_ymd DESC, ifml_atrz_sn DESC)
--     - ix_tb_memo_rpt_info_rptr_crt_dt: 보고함 받은 메모 보고 정렬(rptr_id, crt_dt DESC, memo_rpt_sn DESC)
--     - ix_tb_memo_rpt_info_user_crt_dt: 보고함 보낸 메모 보고 정렬(user_id, crt_dt DESC, memo_rpt_sn DESC)
--     - ix_tb_rpt_info_rgtr_crt_dt: 보고함 보낸 업무 보고 정렬(frst_rgtr_id, crt_dt DESC, rptp_sn DESC)
--     - ix_tb_kpng_doc_ver_kpng_doc_sn_sz: 문서함 저장 용량 SUM(file_sz) 커버링 인덱스(kpng_doc_sn, file_sz)
--   pg_trgm GIN (13건, 일반 열 기준 — 프로젝트 생성기 벤더 모델이 method='trigram' 으로 이식 가능하게 lower() 식 인덱스는 쓰지 않는다):
--     - tb_kpng_doc_info.doc_ttl, tb_mtg_info.mtg_nm, tb_schdl_info.schdl_nm,
--       tb_ifml_atrz_info.doc_ttl, tb_ifml_atrz_hstry.doc_ttl,
--       tb_dept_task_info.dept_task_nm, tb_dept_task_info.dept_task_cn,
--       tb_admdst_cd.admdst_zone_nm, tb_admdst_cd.admdst_cd,
--       tb_inst_cd.all_inst_nm, tb_inst_cd.inst_cd,
--       tb_memo_rpt_info.rpt_ttl, tb_rpt_info.rpt_ttl
--
-- [잠금] 일반 CREATE INDEX 는 표 쓰기를 막고 커밋까지 유지한다. 표마다 5초 대기·전체 300초 상한이며,
--   추정 50,000행을 넘는 표에 인덱스가 없으면 멈추고 배포 전 CONCURRENTLY 사전 생성을 요구한다(V2_157·V2_174 관례).
--   유효한 같은 인덱스가 이미 있으면 생성문을 내지 않고 잠금 없이 건너뛰며, INVALID 이거나 정의가 다르면 멈춘다.
-- [pg_trgm] 확장이 없으면 설치를 시도하되 insufficient_privilege·feature_not_supported·undefined_file 만 건너뛴다.
--   연산자 클래스는 pg_extension 으로 찾은 확장 스키마로 한정하고, 정의 비교는 무스키마·스키마 한정 형태를 모두 인정한다.
--
-- [행이 많은 DB — 배포 전 DBA 절차] 트랜잭션 밖에서 쓰기 차단 없이 미리 만든다.
--   (확장이 public 이 아닌 스키마에 있으면 gin_trgm_ops 를 그 스키마로 한정한다.)
--     CREATE INDEX CONCURRENTLY ix_tb_dept_task_info_frst_rgtr_id ON tb_dept_task_info (frst_rgtr_id);
--     CREATE INDEX CONCURRENTLY ix_tb_ifml_atrz_info_aplcnt_id ON tb_ifml_atrz_info (aplcnt_id, req_ymd DESC, ifml_atrz_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_memo_rpt_info_rptr_crt_dt ON tb_memo_rpt_info (rptr_id, crt_dt DESC, memo_rpt_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_memo_rpt_info_user_crt_dt ON tb_memo_rpt_info (user_id, crt_dt DESC, memo_rpt_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_rpt_info_rgtr_crt_dt ON tb_rpt_info (frst_rgtr_id, crt_dt DESC, rptp_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_kpng_doc_ver_kpng_doc_sn_sz ON tb_kpng_doc_ver (kpng_doc_sn, file_sz);
--     CREATE EXTENSION IF NOT EXISTS pg_trgm;
--     CREATE INDEX CONCURRENTLY ix_tb_kpng_doc_info_doc_ttl_trgm ON tb_kpng_doc_info USING gin (doc_ttl gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_mtg_info_mtg_nm_trgm ON tb_mtg_info USING gin (mtg_nm gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_schdl_info_schdl_nm_trgm ON tb_schdl_info USING gin (schdl_nm gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_ifml_atrz_info_doc_ttl_trgm ON tb_ifml_atrz_info USING gin (doc_ttl gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_ifml_atrz_hstry_doc_ttl_trgm ON tb_ifml_atrz_hstry USING gin (doc_ttl gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_dept_task_info_dept_task_nm_trgm ON tb_dept_task_info USING gin (dept_task_nm gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_dept_task_info_dept_task_cn_trgm ON tb_dept_task_info USING gin (dept_task_cn gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_admdst_cd_admdst_zone_nm_trgm ON tb_admdst_cd USING gin (admdst_zone_nm gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_admdst_cd_admdst_cd_trgm ON tb_admdst_cd USING gin (admdst_cd gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_inst_cd_all_inst_nm_trgm ON tb_inst_cd USING gin (all_inst_nm gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_inst_cd_inst_cd_trgm ON tb_inst_cd USING gin (inst_cd gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_memo_rpt_info_rpt_ttl_trgm ON tb_memo_rpt_info USING gin (rpt_ttl gin_trgm_ops);
--     CREATE INDEX CONCURRENTLY ix_tb_rpt_info_rpt_ttl_trgm ON tb_rpt_info USING gin (rpt_ttl gin_trgm_ops);
--   CONCURRENTLY 실패로 INVALID 인덱스가 남으면 DROP INDEX CONCURRENTLY <이름> 뒤 다시 만든다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';
SET LOCAL quote_all_identifiers = off;

DO $$
DECLARE
    trgm_schema text;
    trgm_tail_plain text;
    trgm_tail_qualified text;
    estimated_rows double precision;
    wanted record;
    found_index record;
BEGIN
    -- 생성문은 리터럴로 둔다 — 명명 린터(SchemaNamingLinterTest)가 줄에서 인덱스 이름을 읽는다.
    FOR wanted IN SELECT * FROM (VALUES
        ('ix_tb_dept_task_info_frst_rgtr_id', 'tb_dept_task_info',
            ' USING btree (frst_rgtr_id)',
            'CREATE INDEX ix_tb_dept_task_info_frst_rgtr_id ON tb_dept_task_info (frst_rgtr_id)'),
        ('ix_tb_ifml_atrz_info_aplcnt_id', 'tb_ifml_atrz_info',
            ' USING btree (aplcnt_id, req_ymd DESC, ifml_atrz_sn DESC)',
            'CREATE INDEX ix_tb_ifml_atrz_info_aplcnt_id ON tb_ifml_atrz_info (aplcnt_id, req_ymd DESC, ifml_atrz_sn DESC)'),
        ('ix_tb_memo_rpt_info_rptr_crt_dt', 'tb_memo_rpt_info',
            ' USING btree (rptr_id, crt_dt DESC, memo_rpt_sn DESC)',
            'CREATE INDEX ix_tb_memo_rpt_info_rptr_crt_dt ON tb_memo_rpt_info (rptr_id, crt_dt DESC, memo_rpt_sn DESC)'),
        ('ix_tb_memo_rpt_info_user_crt_dt', 'tb_memo_rpt_info',
            ' USING btree (user_id, crt_dt DESC, memo_rpt_sn DESC)',
            'CREATE INDEX ix_tb_memo_rpt_info_user_crt_dt ON tb_memo_rpt_info (user_id, crt_dt DESC, memo_rpt_sn DESC)'),
        ('ix_tb_rpt_info_rgtr_crt_dt', 'tb_rpt_info',
            ' USING btree (frst_rgtr_id, crt_dt DESC, rptp_sn DESC)',
            'CREATE INDEX ix_tb_rpt_info_rgtr_crt_dt ON tb_rpt_info (frst_rgtr_id, crt_dt DESC, rptp_sn DESC)'),
        ('ix_tb_kpng_doc_ver_kpng_doc_sn_sz', 'tb_kpng_doc_ver',
            ' USING btree (kpng_doc_sn, file_sz)',
            'CREATE INDEX ix_tb_kpng_doc_ver_kpng_doc_sn_sz ON tb_kpng_doc_ver (kpng_doc_sn, file_sz)')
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

        SELECT c.reltuples INTO estimated_rows FROM pg_class c WHERE c.oid = wanted.table_name::regclass;
        IF estimated_rows < 0 OR estimated_rows <= 50000 THEN
            EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM %I LIMIT 50001) s', wanted.table_name) INTO estimated_rows;
        END IF;
        IF estimated_rows > 50000 THEN
            RAISE EXCEPTION '% 행이 많아(약 % 행) 인덱스 % 를 마이그레이션 안에서 만들지 않습니다 — 배포 전에 V2_193 머리 주석의 CONCURRENTLY 절차로 만드세요.',
                wanted.table_name, estimated_rows::bigint, wanted.index_name;
        END IF;
        EXECUTE wanted.create_statement;
    END LOOP;

    SELECT n.nspname INTO trgm_schema
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'pg_trgm';
    IF trgm_schema IS NULL THEN
        BEGIN
            EXECUTE 'CREATE EXTENSION IF NOT EXISTS pg_trgm';
        EXCEPTION
            WHEN insufficient_privilege OR feature_not_supported OR undefined_file THEN
                RAISE NOTICE 'pg_trgm 확장을 자동 설치할 수 없어 비게시판 검색 GIN 인덱스 생성을 건너뜁니다. DBA가 CREATE EXTENSION pg_trgm 후 머리 주석의 CONCURRENTLY 절차를 적용하세요.';
        END;
        SELECT n.nspname INTO trgm_schema
          FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
         WHERE e.extname = 'pg_trgm';
    END IF;

    IF trgm_schema IS NULL THEN
        RETURN;
    END IF;

    FOR wanted IN SELECT * FROM (VALUES
        ('ix_tb_kpng_doc_info_doc_ttl_trgm', 'tb_kpng_doc_info', 'doc_ttl',
            'CREATE INDEX ix_tb_kpng_doc_info_doc_ttl_trgm ON tb_kpng_doc_info USING gin (doc_ttl %I.gin_trgm_ops)'),
        ('ix_tb_mtg_info_mtg_nm_trgm', 'tb_mtg_info', 'mtg_nm',
            'CREATE INDEX ix_tb_mtg_info_mtg_nm_trgm ON tb_mtg_info USING gin (mtg_nm %I.gin_trgm_ops)'),
        ('ix_tb_schdl_info_schdl_nm_trgm', 'tb_schdl_info', 'schdl_nm',
            'CREATE INDEX ix_tb_schdl_info_schdl_nm_trgm ON tb_schdl_info USING gin (schdl_nm %I.gin_trgm_ops)'),
        ('ix_tb_ifml_atrz_info_doc_ttl_trgm', 'tb_ifml_atrz_info', 'doc_ttl',
            'CREATE INDEX ix_tb_ifml_atrz_info_doc_ttl_trgm ON tb_ifml_atrz_info USING gin (doc_ttl %I.gin_trgm_ops)'),
        ('ix_tb_ifml_atrz_hstry_doc_ttl_trgm', 'tb_ifml_atrz_hstry', 'doc_ttl',
            'CREATE INDEX ix_tb_ifml_atrz_hstry_doc_ttl_trgm ON tb_ifml_atrz_hstry USING gin (doc_ttl %I.gin_trgm_ops)'),
        ('ix_tb_dept_task_info_dept_task_nm_trgm', 'tb_dept_task_info', 'dept_task_nm',
            'CREATE INDEX ix_tb_dept_task_info_dept_task_nm_trgm ON tb_dept_task_info USING gin (dept_task_nm %I.gin_trgm_ops)'),
        ('ix_tb_dept_task_info_dept_task_cn_trgm', 'tb_dept_task_info', 'dept_task_cn',
            'CREATE INDEX ix_tb_dept_task_info_dept_task_cn_trgm ON tb_dept_task_info USING gin (dept_task_cn %I.gin_trgm_ops)'),
        ('ix_tb_admdst_cd_admdst_zone_nm_trgm', 'tb_admdst_cd', 'admdst_zone_nm',
            'CREATE INDEX ix_tb_admdst_cd_admdst_zone_nm_trgm ON tb_admdst_cd USING gin (admdst_zone_nm %I.gin_trgm_ops)'),
        ('ix_tb_admdst_cd_admdst_cd_trgm', 'tb_admdst_cd', 'admdst_cd',
            'CREATE INDEX ix_tb_admdst_cd_admdst_cd_trgm ON tb_admdst_cd USING gin (admdst_cd %I.gin_trgm_ops)'),
        ('ix_tb_inst_cd_all_inst_nm_trgm', 'tb_inst_cd', 'all_inst_nm',
            'CREATE INDEX ix_tb_inst_cd_all_inst_nm_trgm ON tb_inst_cd USING gin (all_inst_nm %I.gin_trgm_ops)'),
        ('ix_tb_inst_cd_inst_cd_trgm', 'tb_inst_cd', 'inst_cd',
            'CREATE INDEX ix_tb_inst_cd_inst_cd_trgm ON tb_inst_cd USING gin (inst_cd %I.gin_trgm_ops)'),
        ('ix_tb_memo_rpt_info_rpt_ttl_trgm', 'tb_memo_rpt_info', 'rpt_ttl',
            'CREATE INDEX ix_tb_memo_rpt_info_rpt_ttl_trgm ON tb_memo_rpt_info USING gin (rpt_ttl %I.gin_trgm_ops)'),
        ('ix_tb_rpt_info_rpt_ttl_trgm', 'tb_rpt_info', 'rpt_ttl',
            'CREATE INDEX ix_tb_rpt_info_rpt_ttl_trgm ON tb_rpt_info USING gin (rpt_ttl %I.gin_trgm_ops)')
    ) AS indexes(index_name, table_name, column_name, create_fmt)
    LOOP
        trgm_tail_plain := format(' USING gin (%I gin_trgm_ops)', wanted.column_name);
        trgm_tail_qualified := format(' USING gin (%I %I.gin_trgm_ops)', wanted.column_name, trgm_schema);
        SELECT i.indrelid, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition INTO found_index
          FROM pg_class ic JOIN pg_index i ON i.indexrelid = ic.oid
         WHERE ic.relname = wanted.index_name
           AND ic.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = wanted.table_name::regclass);
        IF FOUND THEN
            IF found_index.indrelid <> wanted.table_name::regclass OR NOT found_index.indisvalid OR NOT found_index.indisready
                    OR found_index.definition NOT LIKE 'CREATE INDEX %'
                    OR (right(found_index.definition, length(trgm_tail_plain)) <> trgm_tail_plain
                        AND right(found_index.definition, length(trgm_tail_qualified)) <> trgm_tail_qualified) THEN
                RAISE EXCEPTION '인덱스 % 가 이미 있지만 쓸 수 없거나(INVALID) 정의가 다릅니다: % — DROP INDEX CONCURRENTLY % 뒤 다시 만드세요.',
                    wanted.index_name, found_index.definition, wanted.index_name;
            END IF;
            CONTINUE;
        END IF;

        SELECT c.reltuples INTO estimated_rows FROM pg_class c WHERE c.oid = wanted.table_name::regclass;
        IF estimated_rows < 0 OR estimated_rows <= 50000 THEN
            EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM %I LIMIT 50001) s', wanted.table_name) INTO estimated_rows;
        END IF;
        IF estimated_rows > 50000 THEN
            RAISE EXCEPTION '% 행이 많아(약 % 행) 인덱스 % 를 마이그레이션 안에서 만들지 않습니다 — 배포 전에 V2_193 머리 주석의 CONCURRENTLY 절차로 만드세요.',
                wanted.table_name, estimated_rows::bigint, wanted.index_name;
        END IF;
        EXECUTE format(wanted.create_fmt, trgm_schema);
    END LOOP;
END $$;
