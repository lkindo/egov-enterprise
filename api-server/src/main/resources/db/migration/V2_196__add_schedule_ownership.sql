-- 기존 공유 일정은 개인 주관이다. NULL은 구버전에서 등록한 개인 일정을 포함한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM meta_standard_terms t
        JOIN meta_standard_domains d ON d.domain_name = t.domain_name
        WHERE t.term_name = '소유구분코드' AND t.eng_abbr = 'PSN_SE_CD'
          AND d.data_type = 'VARCHAR' AND d.data_length = 1
    ) THEN
        RAISE EXCEPTION 'V2_196: 소유구분코드 표준을 확인해 주세요.';
    END IF;
END $$;

ALTER TABLE tb_schdl_info ADD COLUMN psn_se_cd VARCHAR(1);
COMMENT ON COLUMN tb_schdl_info.psn_se_cd IS '소유구분코드 (1 또는 미지정 개인 주관, 2 부서 주관, 3 전사 주관)';
