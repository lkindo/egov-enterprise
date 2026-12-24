-- V2_181: 알림의 종류와 사람마다의 수신 설정(ADR-0075).
--
-- [알림] tb_user_noti 에 종류(noti_se_cd)를 둔다. 비면 종류를 저장하지 않던 때의 알림이다. 제목으로 짐작해 채우지 않는다.
-- [설정] 새 표 tb_user_noti_stng 는 받는 사람과 종류마다 한 행이다. 행이 없거나 N 이면 받고 Y 면 받지 않는다. 표준의 알림수신여부는 이미
--   받았는지를 뜻하므로 수신거부여부를 쓴다. 본인만의 설정이라 계정을 삭제하면 함께 지운다.
-- - 종류의 값은 제약으로 묶지 않는다. 기능 구성과 도입 기관의 업무에 따라 달라진다.
-- [무중단·호환성] 비어 있을 수 있는 열과 새 표 추가다(Expand). 기존 행은 채우지 않는다.
-- H1: 새 용어 하나를 등록하고 쓰는 모든 용어를 아래 DO 블록이 다시 확인한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
    expected RECORD;
BEGIN
    FOR expected IN SELECT * FROM (VALUES
        ('알림','NOTI'), ('구분','SE'), ('코드','CD'), ('설정','STNG'), ('사용자','USER')
    ) AS words(word_name,eng_abbr)
    LOOP
        IF NOT EXISTS (SELECT 1 FROM meta_standard_words w
                       WHERE w.word_name=expected.word_name AND w.eng_abbr=expected.eng_abbr
                         AND w.rprs_yn='Y') THEN
            RAISE EXCEPTION 'V2_181: 표준 단어 % 가 없거나 대표 단어가 아닙니다.', expected.eng_abbr;
        END IF;
    END LOOP;
END $$;

INSERT INTO meta_standard_terms (term_name, eng_abbr, description, domain_name) VALUES
    ('알림구분코드', 'NOTI_SE_CD', '다른 사람에게 알리는 정보나 사실의 종류를 구분하는 코드', '코드C12')
ON CONFLICT (eng_abbr) DO NOTHING;

DO $$
DECLARE
    expected RECORD;
BEGIN
    FOR expected IN SELECT * FROM (VALUES
        ('NOTI_SE_CD', '알림구분코드', '코드C12'),
        ('RCVR_ID', '수신자아이디', '명V20'),
        ('RCPTN_RJT_YN', '수신거부여부', '여부C1'),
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
            RAISE EXCEPTION 'V2_181: 표준 용어 % (% / %) 를 확인할 수 없습니다.',
                expected.eng_abbr, expected.term_name, expected.domain_name;
        END IF;
    END LOOP;
END $$;

ALTER TABLE tb_user_noti ADD COLUMN noti_se_cd varchar(12);

COMMENT ON COLUMN tb_user_noti.noti_se_cd IS '알림구분코드 (보낸 업무가 선언한 종류. 비면 종류를 저장하지 않던 때의 알림)';

CREATE TABLE tb_user_noti_stng (
    rcvr_id varchar(20) NOT NULL,
    noti_se_cd varchar(12) NOT NULL,
    rcptn_rjt_yn varchar(1) NOT NULL,
    frst_rgtr_id varchar(20),
    crt_dt timestamp without time zone NOT NULL,
    last_mdfr_id varchar(20),
    mdfcn_dt timestamp without time zone NOT NULL,
    CONSTRAINT pk_tb_user_noti_stng PRIMARY KEY (rcvr_id, noti_se_cd),
    CONSTRAINT fk_tb_user_noti_stng_tb_user_info FOREIGN KEY (rcvr_id) REFERENCES tb_user_info (esntl_id) ON DELETE CASCADE,
    CONSTRAINT ck_tb_user_noti_stng_rcptn_rjt_yn CHECK (rcptn_rjt_yn IN ('Y', 'N'))
);

COMMENT ON TABLE tb_user_noti_stng IS '사용자알림설정 (받는 사람이 종류마다 알림을 받을지 정한 것. 행이 없으면 받는다)';
COMMENT ON COLUMN tb_user_noti_stng.rcvr_id IS '수신자아이디 (esntlId)';
COMMENT ON COLUMN tb_user_noti_stng.noti_se_cd IS '알림구분코드';
COMMENT ON COLUMN tb_user_noti_stng.rcptn_rjt_yn IS '수신거부여부 (Y 면 이 종류의 알림을 만들지 않는다)';
COMMENT ON COLUMN tb_user_noti_stng.frst_rgtr_id IS '최초등록자ID (공통 감사 loginId)';
COMMENT ON COLUMN tb_user_noti_stng.crt_dt IS '생성일시';
COMMENT ON COLUMN tb_user_noti_stng.last_mdfr_id IS '최종수정자ID (공통 감사 loginId)';
COMMENT ON COLUMN tb_user_noti_stng.mdfcn_dt IS '수정일시';
