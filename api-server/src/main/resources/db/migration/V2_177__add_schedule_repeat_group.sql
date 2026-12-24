-- V2_177: 반복 일정의 회차를 묶는 번호.
--
-- 반복을 등록하면 회차마다 일정 행을 만들고, 모두 첫 회차의 번호를 rept_schdl_sn 에 가진다. 한 번짜리 일정과 기존 일정은 비어 있다.
-- 외래키를 두지 않는다. 첫 회차를 지운 뒤에도 남은 회차를 묶어야 하고, 일정 번호는 다시 쓰이지 않는다.
-- 추가만 하는 변경이다(Expand). 옛 서버는 이 열을 읽거나 쓰지 않는다.
-- H1: 새 용어 하나(반복일정일련번호)를 등록하고 아래 DO 블록이 다시 확인한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
    expected RECORD;
BEGIN
    FOR expected IN SELECT * FROM (VALUES
        ('반복','REPT'), ('일정','SCHDL'), ('일련번호','SN')
    ) AS words(word_name,eng_abbr)
    LOOP
        IF NOT EXISTS (SELECT 1 FROM meta_standard_words w
                       WHERE w.word_name=expected.word_name AND w.eng_abbr=expected.eng_abbr
                         AND w.rprs_yn='Y') THEN
            RAISE EXCEPTION 'V2_177: 표준 단어 % 가 없거나 대표 단어가 아닙니다.', expected.eng_abbr;
        END IF;
    END LOOP;
END $$;

INSERT INTO meta_standard_terms (term_name, eng_abbr, description, domain_name) VALUES
    ('반복일정일련번호', 'REPT_SCHDL_SN', '되풀이해 등록한 일정들을 하나로 묶는 첫 일정의 일련번호', '일련번호N19')
ON CONFLICT (eng_abbr) DO NOTHING;

DO $$
BEGIN
    IF (SELECT count(*) FROM meta_standard_terms t
         WHERE t.eng_abbr = 'REPT_SCHDL_SN'
           AND t.term_name = '반복일정일련번호'
           AND t.domain_name = '일련번호N19'
           AND t.deprecated_yn = 'N') <> 1 THEN
        RAISE EXCEPTION 'V2_177: 표준 용어 REPT_SCHDL_SN 을 확인할 수 없습니다.';
    END IF;
END $$;

ALTER TABLE tb_schdl_info ADD COLUMN rept_schdl_sn bigint;

-- 연 일정 다음 회차를 번호 순으로 찾는다.
CREATE INDEX ix_tb_schdl_info_rept_schdl_sn ON tb_schdl_info (rept_schdl_sn, schdl_sn);

COMMENT ON COLUMN tb_schdl_info.rept_schdl_sn IS '반복일정일련번호 (같은 반복의 첫 회차 번호, 비면 한 번짜리 일정. 첫 회차가 지워져도 남는다)';
