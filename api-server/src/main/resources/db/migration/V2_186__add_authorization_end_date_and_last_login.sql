-- V2_186: 권한 배정의 종료일과 계정의 마지막 로그인 시각(ADR-0083).
--
-- [종료일] authrt_end_ymd 에 적힌 날까지 배정이 유효하고(한국 날짜) 비어 있으면 끝나는 날이 없다. 기존 배정은 모두 비어 있어 뜻이
--   바뀌지 않는다. 배정을 읽는 조회가 모두 이 열을 보고, 지난 행은 예약 실행이 지운다.
-- [마지막 로그인] last_lgn_dt 는 세션을 여는 순간에만 적는다. 이미 있는 last_lgt_dt 는 마지막 로그아웃 시각이다. 로그인 로그는 빠질 수
--   있어 지난 값을 채우지 않는다.
-- [무중단·호환성] 비어 있을 수 있는 열 추가다(Expand). 요청마다 읽는 표라 CHECK 는 NOT VALID 로 더하고, 기존 행의 확인과 인덱스는 V2_187 이
--   다른 트랜잭션에서 한다. 이 열을 모르는 앱은 끝난 배정도 유효하게 보므로, 앱만 되돌리지 않고 DB 와 함께 되돌린다.
-- H1: 새 용어 둘은 행정안전부 공통표준용어의 이름·약어·도메인 그대로다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

INSERT INTO meta_standard_terms (term_name, eng_abbr, description, domain_name) VALUES
    ('권한종료일자', 'AUTHRT_END_YMD', '어떤 사람이나 기관의 권리나 권력이 미치는 범위가 끝난 날짜', '연월일C8'),
    ('최종로그인일시', 'LAST_LGN_DT', '맨 나중에 컴퓨터의 네트워크, 프로그램 등에 접속한 날짜와 시각', '연월일시분초D')
ON CONFLICT (eng_abbr) DO NOTHING;

DO $$
DECLARE
    expected RECORD;
BEGIN
    FOR expected IN SELECT * FROM (VALUES
        ('AUTHRT_END_YMD', '권한종료일자', '연월일C8'),
        ('LAST_LGN_DT', '최종로그인일시', '연월일시분초D')
    ) AS terms(eng_abbr, term_name, domain_name)
    LOOP
        IF (SELECT count(*) FROM meta_standard_terms t
             WHERE t.eng_abbr = expected.eng_abbr
               AND t.term_name = expected.term_name
               AND t.domain_name = expected.domain_name
               AND t.deprecated_yn = 'N') <> 1 THEN
            RAISE EXCEPTION 'V2_186: 표준 용어 % (% / %) 를 확인할 수 없습니다.',
                expected.eng_abbr, expected.term_name, expected.domain_name;
        END IF;
    END LOOP;
END $$;

ALTER TABLE tb_authrt_user_map ADD COLUMN authrt_end_ymd varchar(8);
ALTER TABLE tb_authrt_user_map ADD CONSTRAINT ck_tb_authrt_user_map_authrt_end_ymd
    CHECK (authrt_end_ymd IS NULL OR authrt_end_ymd ~ '^[0-9]{8}$') NOT VALID;
COMMENT ON COLUMN tb_authrt_user_map.authrt_end_ymd IS '권한종료일자 (yyyyMMdd 한국 날짜, 이 날까지 유효. 비면 끝나는 날이 없다)';

ALTER TABLE tb_user_info ADD COLUMN last_lgn_dt timestamp without time zone;
COMMENT ON COLUMN tb_user_info.last_lgn_dt IS '최종로그인일시 (세션을 연 시각. 비면 기록이 없다)';
