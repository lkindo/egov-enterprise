-- V2_194: V2_192 NULL 허용 복합 UNIQUE 공백을 부분 고유 인덱스로 메우고, 엔티티 비-null 역방향 8개 열의 CHECK (... IS NOT NULL) NOT VALID 를 스테이징한다.
--
-- [1. V2_192 부분 고유 인덱스]
--   PostgreSQL 일반 UNIQUE 제약은 NULL 을 서로 다른 값으로 취급하므로 다음 두 중복이 허용됐다.
--     - uk_tb_doc_fldr_root_box: 문서함(doc_box_sn)당 루트 폴더(up_doc_fldr_sn IS NULL) 1행 제한
--     - uk_tb_doc_box_trgt_all_box: 문서함(doc_box_sn)당 전 직원('ALL') 대상 1행 제한
--   행이 많은 DB 는 배포 전에 CONCURRENTLY 로 미리 만든다(추정 50,000행 초과 시 멈춤).
--     CREATE UNIQUE INDEX CONCURRENTLY uk_tb_doc_fldr_root_box ON tb_doc_fldr (doc_box_sn) WHERE up_doc_fldr_sn IS NULL;
--     CREATE UNIQUE INDEX CONCURRENTLY uk_tb_doc_box_trgt_all_box ON tb_doc_box_trgt (doc_box_sn) WHERE trgt_se_cd = 'ALL';
--
-- [2. 역방향 NOT NULL 8개 열 ZDM 스테이징]
--   라이브 DB 실측(2026-12-30)에서 8개 열(tb_bbs_item.version 0/378·DEFAULT 0 포함) 모두 NULL 행 0건임을 확인했으나, 기존 행 전수 스캔 없이 메타만 갱신하도록
--   NOT VALID CHECK 제약을 먼저 건다. 기존 행 검증과 NOT NULL 승격·임시 CHECK 정리는 V2_195 에서 분리 실행한다.
--   tb_bbs_master_optn.ans_yn·stsfdg_yn 은 엔티티 기본값('N') 및 tb_bbs_master 와 맞춰 DEFAULT 'N' 도 설정한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL quote_all_identifiers = off;

DO $$
DECLARE
    estimated_rows double precision;
    wanted record;
    found_index record;
BEGIN
    FOR wanted IN SELECT * FROM (VALUES
        ('uk_tb_doc_fldr_root_box', 'tb_doc_fldr',
            ' USING btree (doc_box_sn) WHERE (up_doc_fldr_sn IS NULL)',
            'CREATE UNIQUE INDEX uk_tb_doc_fldr_root_box ON tb_doc_fldr (doc_box_sn) WHERE up_doc_fldr_sn IS NULL'),
        ('uk_tb_doc_box_trgt_all_box', 'tb_doc_box_trgt',
            ' USING btree (doc_box_sn) WHERE ((trgt_se_cd)::text = ''ALL''::text)',
            'CREATE UNIQUE INDEX uk_tb_doc_box_trgt_all_box ON tb_doc_box_trgt (doc_box_sn) WHERE trgt_se_cd = ''ALL''')
    ) AS indexes(index_name, table_name, definition_tail, create_statement)
    LOOP
        SELECT i.indrelid, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition INTO found_index
          FROM pg_class ic JOIN pg_index i ON i.indexrelid = ic.oid
         WHERE ic.relname = wanted.index_name
           AND ic.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = wanted.table_name::regclass);
        IF FOUND THEN
            IF found_index.indrelid <> wanted.table_name::regclass OR NOT found_index.indisvalid OR NOT found_index.indisready
                    OR found_index.definition NOT LIKE 'CREATE UNIQUE INDEX %'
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
            RAISE EXCEPTION '% 행이 많아(약 % 행) 인덱스 % 를 마이그레이션 안에서 만들지 않습니다 — 배포 전에 V2_194 머리 주석의 CONCURRENTLY 절차로 만드세요.',
                wanted.table_name, estimated_rows::bigint, wanted.index_name;
        END IF;
        EXECUTE wanted.create_statement;
    END LOOP;
END $$;

ALTER TABLE tb_bbs_master_optn ALTER COLUMN ans_yn SET DEFAULT 'N';
ALTER TABLE tb_bbs_master_optn ALTER COLUMN stsfdg_yn SET DEFAULT 'N';

ALTER TABLE tb_schdl_info ADD CONSTRAINT ck_tb_schdl_info_schdl_nm_nn CHECK (schdl_nm IS NOT NULL) NOT VALID;
ALTER TABLE tb_bbs_master ADD CONSTRAINT ck_tb_bbs_master_ans_yn_nn CHECK (ans_yn IS NOT NULL) NOT VALID;
ALTER TABLE tb_bbs_master ADD CONSTRAINT ck_tb_bbs_master_stsfdg_yn_nn CHECK (stsfdg_yn IS NOT NULL) NOT VALID;
ALTER TABLE tb_bbs_master_optn ADD CONSTRAINT ck_tb_bbs_master_optn_ans_yn_nn CHECK (ans_yn IS NOT NULL) NOT VALID;
ALTER TABLE tb_bbs_master_optn ADD CONSTRAINT ck_tb_bbs_master_optn_stsfdg_yn_nn CHECK (stsfdg_yn IS NOT NULL) NOT VALID;
ALTER TABLE tb_onln_mnl_info ADD CONSTRAINT ck_tb_onln_mnl_info_nm_nn CHECK (onln_mnl_nm IS NOT NULL) NOT VALID;
ALTER TABLE tb_onln_mnl_info ADD CONSTRAINT ck_tb_onln_mnl_info_se_cd_nn CHECK (onln_mnl_se_cd IS NOT NULL) NOT VALID;
ALTER TABLE tb_bbs_item ADD CONSTRAINT ck_tb_bbs_item_version_nn CHECK (version IS NOT NULL) NOT VALID;
