-- V2_195: V2_194 에서 스테이징한 NOT VALID CHECK 8건을 검증하고 NOT NULL 로 승격한 뒤 임시 CHECK 를 정리한다.
--
-- VALIDATE CONSTRAINT(SHARE UPDATE EXCLUSIVE, 읽기·쓰기 비차단)를 모두 먼저 끝낸 뒤,
-- 검증된 CHECK 를 근거로 O(1) 메타 승격(ALTER COLUMN ... SET NOT NULL)과 임시 CHECK 제거를 수행한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
    spec record;
    is_validated boolean;
BEGIN
    FOR spec IN SELECT * FROM (VALUES
        ('tb_schdl_info', 'ck_tb_schdl_info_schdl_nm_nn'),
        ('tb_bbs_master', 'ck_tb_bbs_master_ans_yn_nn'),
        ('tb_bbs_master', 'ck_tb_bbs_master_stsfdg_yn_nn'),
        ('tb_bbs_master_optn', 'ck_tb_bbs_master_optn_ans_yn_nn'),
        ('tb_bbs_master_optn', 'ck_tb_bbs_master_optn_stsfdg_yn_nn'),
        ('tb_onln_mnl_info', 'ck_tb_onln_mnl_info_nm_nn'),
        ('tb_onln_mnl_info', 'ck_tb_onln_mnl_info_se_cd_nn'),
        ('tb_bbs_item', 'ck_tb_bbs_item_version_nn')
    ) AS checks(table_name, constraint_name)
    LOOP
        SELECT convalidated INTO is_validated
          FROM pg_constraint
         WHERE conname = spec.constraint_name
           AND conrelid = spec.table_name::regclass;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'V2_195: 스테이징 CHECK 제약 %.% 가 없습니다 — V2_194 적용 상태를 확인하세요.',
                spec.table_name, spec.constraint_name;
        END IF;
        IF NOT is_validated THEN
            EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', spec.table_name, spec.constraint_name);
        END IF;
    END LOOP;
END $$;

ALTER TABLE tb_schdl_info ALTER COLUMN schdl_nm SET NOT NULL;
ALTER TABLE tb_bbs_master ALTER COLUMN ans_yn SET NOT NULL;
ALTER TABLE tb_bbs_master ALTER COLUMN stsfdg_yn SET NOT NULL;
ALTER TABLE tb_bbs_master_optn ALTER COLUMN ans_yn SET NOT NULL;
ALTER TABLE tb_bbs_master_optn ALTER COLUMN stsfdg_yn SET NOT NULL;
ALTER TABLE tb_onln_mnl_info ALTER COLUMN onln_mnl_nm SET NOT NULL;
ALTER TABLE tb_onln_mnl_info ALTER COLUMN onln_mnl_se_cd SET NOT NULL;
ALTER TABLE tb_bbs_item ALTER COLUMN version SET NOT NULL;

ALTER TABLE tb_schdl_info DROP CONSTRAINT IF EXISTS ck_tb_schdl_info_schdl_nm_nn;
ALTER TABLE tb_bbs_master DROP CONSTRAINT IF EXISTS ck_tb_bbs_master_ans_yn_nn;
ALTER TABLE tb_bbs_master DROP CONSTRAINT IF EXISTS ck_tb_bbs_master_stsfdg_yn_nn;
ALTER TABLE tb_bbs_master_optn DROP CONSTRAINT IF EXISTS ck_tb_bbs_master_optn_ans_yn_nn;
ALTER TABLE tb_bbs_master_optn DROP CONSTRAINT IF EXISTS ck_tb_bbs_master_optn_stsfdg_yn_nn;
ALTER TABLE tb_onln_mnl_info DROP CONSTRAINT IF EXISTS ck_tb_onln_mnl_info_nm_nn;
ALTER TABLE tb_onln_mnl_info DROP CONSTRAINT IF EXISTS ck_tb_onln_mnl_info_se_cd_nn;
ALTER TABLE tb_bbs_item DROP CONSTRAINT IF EXISTS ck_tb_bbs_item_version_nn;
