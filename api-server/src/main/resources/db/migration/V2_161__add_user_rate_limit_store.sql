-- Multi-node PostgreSQL shared backing store for UserRateLimitStore (GAP-MAIL-001).
-- Additive; application enables it opt-in via USER_RATE_LIMIT_STORE=database (default: memory).
-- All meta terms (DMND_SN, SE_NM, MNG_NO, DMND_NOCS, EXPRY_DT, FRST_RGTR_ID, CRT_DT,
-- LAST_MDFR_ID, MDFCN_DT) are pre-registered in meta_standard_terms.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
    expected RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM meta_standard_terms LIMIT 1) THEN
        FOR expected IN SELECT * FROM (VALUES
            ('DMND_SN', '요청일련번호', '일련번호N22'),
            ('SE_NM', '구분명', '명V100'),
            ('MNG_NO', '관리번호', '번호V50'),
            ('DMND_NOCS', '요청건수', '수N10'),
            ('EXPRY_DT', '만료일시', '연월일시분초D'),
            ('FRST_RGTR_ID', '최초등록자아이디', '명V20'),
            ('CRT_DT', '생성일시', '연월일시분초D'),
            ('LAST_MDFR_ID', '최종수정자아이디', '명V20'),
            ('MDFCN_DT', '수정일시', '연월일시분초D')
        ) AS terms(eng_abbr, term_name, domain_name)
        LOOP
            IF (SELECT count(*) FROM meta_standard_terms t
                 WHERE t.eng_abbr = expected.eng_abbr
                   AND t.term_name = expected.term_name
                   AND t.domain_name = expected.domain_name
                   AND t.deprecated_yn = 'N') <> 1 THEN
                RAISE EXCEPTION 'V2_161: 표준 용어 % (% / %) 를 확인할 수 없습니다.',
                    expected.eng_abbr, expected.term_name, expected.domain_name;
            END IF;
        END LOOP;
    END IF;
END $$;

CREATE SEQUENCE IF NOT EXISTS sq_sys_rate_lmt START WITH 1 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS tb_sys_rate_lmt (
    dmnd_sn NUMERIC(22,0) DEFAULT nextval('sq_sys_rate_lmt') NOT NULL,
    se_nm VARCHAR(100) NOT NULL,
    mng_no VARCHAR(50) NOT NULL,
    dmnd_nocs NUMERIC(10,0) NOT NULL,
    expry_dt TIMESTAMP NOT NULL,
    frst_rgtr_id VARCHAR(20),
    crt_dt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_mdfr_id VARCHAR(20),
    mdfcn_dt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT pk_tb_sys_rate_lmt PRIMARY KEY (dmnd_sn),
    CONSTRAINT ck_tb_sys_rate_lmt_dmnd_nocs CHECK (dmnd_nocs > 0)
);

ALTER SEQUENCE sq_sys_rate_lmt OWNED BY tb_sys_rate_lmt.dmnd_sn;

CREATE INDEX IF NOT EXISTS ix_tb_sys_rate_lmt_se_nm_mng_no_expry_dt
    ON tb_sys_rate_lmt (se_nm, mng_no, expry_dt);
CREATE INDEX IF NOT EXISTS ix_tb_sys_rate_lmt_expry_dt
    ON tb_sys_rate_lmt (expry_dt);

COMMENT ON TABLE tb_sys_rate_lmt IS '다중 노드 사용자 단위 발송·요청 한도 공용 원장';
COMMENT ON COLUMN tb_sys_rate_lmt.dmnd_sn IS '요청일련번호';
COMMENT ON COLUMN tb_sys_rate_lmt.se_nm IS '구분명 (한도 네임스페이스: mail, sms 등)';
COMMENT ON COLUMN tb_sys_rate_lmt.mng_no IS '관리번호 (정규화 또는 SHA-256 다이제스트 행위자 키)';
COMMENT ON COLUMN tb_sys_rate_lmt.dmnd_nocs IS '요청건수 (예약된 발송 건수)';
COMMENT ON COLUMN tb_sys_rate_lmt.expry_dt IS '만료일시 (슬라이딩 창 만료 시각)';
COMMENT ON COLUMN tb_sys_rate_lmt.frst_rgtr_id IS '최초등록자아이디';
COMMENT ON COLUMN tb_sys_rate_lmt.crt_dt IS '생성일시';
COMMENT ON COLUMN tb_sys_rate_lmt.last_mdfr_id IS '최종수정자아이디';
COMMENT ON COLUMN tb_sys_rate_lmt.mdfcn_dt IS '수정일시';
