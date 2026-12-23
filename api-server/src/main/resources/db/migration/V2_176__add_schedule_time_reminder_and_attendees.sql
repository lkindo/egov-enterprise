-- V2_176: 일정의 시작·종료 시각과 미리 알림, 참석자.
--
-- 일정(tb_schdl_info)에 열 네 개를 더한다. 모두 비울 수 있고 기존 행은 시각이 없는 종일 일정으로 남는다.
--   - 시작·종료 시각은 함께 있거나 함께 없다. 종료일이 비면 하루 일정이므로 시작일과 같은 날로 보고 순서를 검사한다.
--   - bfhd_noti_se_cd 는 미리 알림을 보낼 때다. 종일 일정은 시작 시각이 없어 고를 수 있는 값이 다르다.
--   - noti_prnmnt_dt 는 다음에 보낼 시각이다. 보내면 비우므로 값이 있으면 아직 보내지 않은 것이다.
-- 참석자(tb_schdl_atd)는 일정을 지우면 함께 지운다. 계정 삭제는 사용자 삭제 처리가 참석자 행을 먼저 지우므로 외래키는 NO ACTION 이다.
-- 추가만 하는 변경이다(Expand). 옛 서버는 새 열을 읽거나 쓰지 않으므로 함께 있어도 날짜만 쓰는 일정의 등록·수정이 된다.
-- H1: 새 용어 셋(사전알림구분코드·알림예정일시·참석응답코드)을 등록하고 쓰는 모든 용어를 아래 DO 블록이 다시 확인한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
    expected RECORD;
BEGIN
    FOR expected IN SELECT * FROM (VALUES
        ('사전','BFHD'), ('알림','NOTI'), ('구분','SE'), ('코드','CD'), ('예정','PRNMNT'),
        ('참석','ATND'), ('응답','RSPNS'), ('참석자','ATD'), ('일정','SCHDL')
    ) AS words(word_name,eng_abbr)
    LOOP
        IF NOT EXISTS (SELECT 1 FROM meta_standard_words w
                       WHERE w.word_name=expected.word_name AND w.eng_abbr=expected.eng_abbr
                         AND w.rprs_yn='Y') THEN
            RAISE EXCEPTION 'V2_176: 표준 단어 % 가 없거나 대표 단어가 아닙니다.', expected.eng_abbr;
        END IF;
    END LOOP;
END $$;

INSERT INTO meta_standard_terms (term_name, eng_abbr, description, domain_name) VALUES
    ('사전알림구분코드', 'BFHD_NOTI_SE_CD', '정해 둔 일이 시작하기 전 언제 미리 알릴지 구분하는 코드', '코드C12'),
    ('알림예정일시', 'NOTI_PRNMNT_DT', '알림을 보내기로 미리 정한 날짜와 시각', '연월일시분초D'),
    ('참석응답코드', 'ATND_RSPNS_CD', '모임이나 회의에 참석할지 답한 결과를 나타내는 코드', '코드C12')
ON CONFLICT (eng_abbr) DO NOTHING;

DO $$
DECLARE
    expected RECORD;
BEGIN
    FOR expected IN SELECT * FROM (VALUES
        ('BFHD_NOTI_SE_CD', '사전알림구분코드', '코드C12'),
        ('NOTI_PRNMNT_DT', '알림예정일시', '연월일시분초D'),
        ('ATND_RSPNS_CD', '참석응답코드', '코드C12'),
        ('SCHDL_BGNG_HM', '일정시작시분', '시분C4'),
        ('SCHDL_END_HM', '일정종료시분', '시분C4'),
        ('SCHDL_SN', '일정일련번호', '일련번호N19'),
        ('RSPNS_DT', '응답일시', '연월일시분초D'),
        ('USER_INSD_IDNTFR', '사용자내부식별자', '명V20'),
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
            RAISE EXCEPTION 'V2_176: 표준 용어 % (% / %) 를 확인할 수 없습니다.',
                expected.eng_abbr, expected.term_name, expected.domain_name;
        END IF;
    END LOOP;
END $$;

ALTER TABLE tb_schdl_info ADD COLUMN schdl_bgng_hm varchar(4);
ALTER TABLE tb_schdl_info ADD COLUMN schdl_end_hm varchar(4);
ALTER TABLE tb_schdl_info ADD COLUMN bfhd_noti_se_cd varchar(12);
ALTER TABLE tb_schdl_info ADD COLUMN noti_prnmnt_dt timestamp without time zone;

ALTER TABLE tb_schdl_info ADD CONSTRAINT ck_tb_schdl_info_hm_fmt
    CHECK ((schdl_bgng_hm IS NULL OR schdl_bgng_hm ~ '^([01][0-9]|2[0-3])[0-5][0-9]$')
        AND (schdl_end_hm IS NULL OR schdl_end_hm ~ '^([01][0-9]|2[0-3])[0-5][0-9]$'));
ALTER TABLE tb_schdl_info ADD CONSTRAINT ck_tb_schdl_info_hm_pair
    CHECK ((schdl_bgng_hm IS NULL AND schdl_end_hm IS NULL)
        OR (schdl_bgng_hm IS NOT NULL AND schdl_end_hm IS NOT NULL AND schdl_bgng_ymd IS NOT NULL));
-- 종료일이 비었을 때 비교가 NULL 이 되어 통과하지 않게 IS NOT NULL 을 함께 둔다.
ALTER TABLE tb_schdl_info ADD CONSTRAINT ck_tb_schdl_info_hm_order
    CHECK (schdl_bgng_hm IS NULL
        OR (schdl_end_ymd IS NOT NULL AND schdl_end_ymd > schdl_bgng_ymd)
        OR schdl_bgng_hm < schdl_end_hm);
ALTER TABLE tb_schdl_info ADD CONSTRAINT ck_tb_schdl_info_bfhd_noti
    CHECK (bfhd_noti_se_cd IS NULL
        OR (schdl_bgng_hm IS NOT NULL AND bfhd_noti_se_cd IN ('MIN10', 'MIN30', 'HOUR1', 'DAY1'))
        OR (schdl_bgng_hm IS NULL AND bfhd_noti_se_cd IN ('DAY1', 'DAY0')));
ALTER TABLE tb_schdl_info ADD CONSTRAINT ck_tb_schdl_info_noti_prnmnt
    CHECK (noti_prnmnt_dt IS NULL OR bfhd_noti_se_cd IS NOT NULL);

-- 미리 알림 예약 실행이 1분마다 보낼 일정을 찾는다.
CREATE INDEX ix_tb_schdl_info_noti_prnmnt_dt ON tb_schdl_info (noti_prnmnt_dt);

CREATE TABLE tb_schdl_atd (
    schdl_sn bigint NOT NULL,
    user_insd_idntfr varchar(20) NOT NULL,
    atnd_rspns_cd varchar(12) NOT NULL DEFAULT 'WAIT',
    rspns_dt timestamp without time zone,
    frst_rgtr_id varchar(20),
    crt_dt timestamp without time zone NOT NULL,
    last_mdfr_id varchar(20),
    mdfcn_dt timestamp without time zone NOT NULL,
    CONSTRAINT pk_tb_schdl_atd PRIMARY KEY (schdl_sn, user_insd_idntfr),
    CONSTRAINT fk_tb_schdl_atd_tb_schdl_info FOREIGN KEY (schdl_sn)
        REFERENCES tb_schdl_info (schdl_sn) ON DELETE CASCADE,
    CONSTRAINT fk_tb_schdl_atd_tb_user_info FOREIGN KEY (user_insd_idntfr)
        REFERENCES tb_user_info (esntl_id),
    CONSTRAINT ck_tb_schdl_atd_rspns
        CHECK ((atnd_rspns_cd = 'WAIT' AND rspns_dt IS NULL)
            OR (atnd_rspns_cd IN ('ACCEPT', 'DECLINE') AND rspns_dt IS NOT NULL))
);

-- 내가 참석자인 일정을 달력이 찾고, 계정을 지울 때 그 사람의 참석자 행을 찾는다.
CREATE INDEX ix_tb_schdl_atd_user_insd_idntfr ON tb_schdl_atd (user_insd_idntfr, schdl_sn);

COMMENT ON COLUMN tb_schdl_info.schdl_bgng_hm IS '일정시작시분 (HHmm, 비면 종일)';
COMMENT ON COLUMN tb_schdl_info.schdl_end_hm IS '일정종료시분 (HHmm, 비면 종일)';
COMMENT ON COLUMN tb_schdl_info.bfhd_noti_se_cd IS '사전알림구분코드 (MIN10 10분 전, MIN30 30분 전, HOUR1 1시간 전, DAY1 하루 전, DAY0 시작일 오전 9시)';
COMMENT ON COLUMN tb_schdl_info.noti_prnmnt_dt IS '알림예정일시 (미리 알림을 보낼 시각, 보내면 비운다)';
COMMENT ON TABLE tb_schdl_atd IS '일정참석자 (일정을 지우면 함께 지운다)';
COMMENT ON COLUMN tb_schdl_atd.schdl_sn IS '일정일련번호 (tb_schdl_info.schdl_sn)';
COMMENT ON COLUMN tb_schdl_atd.user_insd_idntfr IS '사용자내부식별자 (참석자, tb_user_info.esntl_id)';
COMMENT ON COLUMN tb_schdl_atd.atnd_rspns_cd IS '참석응답코드 (WAIT 미응답, ACCEPT 참석, DECLINE 불참)';
COMMENT ON COLUMN tb_schdl_atd.rspns_dt IS '응답일시 (답한 시각, 일정의 날짜나 시각이 바뀌면 비운다)';
COMMENT ON COLUMN tb_schdl_atd.frst_rgtr_id IS '최초등록자ID (공통 감사 loginId)';
COMMENT ON COLUMN tb_schdl_atd.crt_dt IS '생성일시';
COMMENT ON COLUMN tb_schdl_atd.last_mdfr_id IS '최종수정자ID (공통 감사 loginId)';
COMMENT ON COLUMN tb_schdl_atd.mdfcn_dt IS '수정일시';
