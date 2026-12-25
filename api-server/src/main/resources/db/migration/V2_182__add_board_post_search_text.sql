-- V2_182: 게시글 본문에서 태그를 걷은 검색용 열과 그 색인(ADR-0076).
--
-- 저장된 본문은 편집기 HTML 이라 원문을 그대로 찾으면 태그 이름에 모든 글이 걸리고, 서식이 가른 낱말은 찾지 못한다. 그래서 태그를 걷은
-- 글자를 생성 열(pst_srch_cn)로 두고 찾는다. DB 가 pst_cn 에서 계산하므로 앱이 쓰지 않고 본문과 어긋나지 않는다. 열에는 소문자로 바꿔
-- 담는다. 찾을 때마다 긴 본문을 소문자로 바꾸면(ILIKE) 글 10만 건에서 7초가 걸린다.
--
-- [함수가 태그를 걷는 규칙] 저장 때 정제기(BoardHtmlSanitizer)가 허용하는 태그 전부를 놓고 정했다.
--   ① 그림·영상의 설명(figcaption)은 내용까지 지운다. 편집기가 설명의 기본값으로 원래 파일 이름을 넣는다.
--   ② 글 안에 섞이는 태그(a·b·code·del·em·i·mark·s·span·strike·strong·sub·sup·u)는 흔적 없이 지운다. 낱말 가운데에 있어도 이어진다.
--   ③ 나머지 태그(문단·줄바꿈·목록·표의 칸 등)는 빈칸으로 바꾼다. 화면에서 나뉜 말이 붙지 않는다.
--      따옴표 안의 '>' 는 태그의 끝이 아니다(<img alt="1 > 0">).
--   ④ 특수문자 표기는 태그를 걷은 뒤 한 번만 되돌린다. &amp; 를 맨 뒤에 되돌려야 글로 쓴 '&lt;' 가 태그 모양으로 두 번 풀리지 않는다.
--   ⑤ 줄바꿈 없는 공백과 이어진 공백은 빈칸 하나로 줄인다.
--
-- [잠금] 생성 열을 더하면 표를 다시 쓰고 그동안 게시글 읽기·쓰기가 막힌다. 글 10만 건(본문 평균 1천 자)에서 열 44초·색인 18초였다.
--   글이 많은 곳은 점검 시간에 적용한다. 저장된 제목과 본문은 바뀌지 않는다.
-- [색인] pg_trgm 확장이 없으면 색인만 건너뛴다(V2_157 과 같다). 검색은 느려질 뿐 결과는 같다.
-- [다른 DB] 이 열과 함수는 PostgreSQL 에만 있다. 프로젝트 생성기는 정의와 함수 본문의 해시를 검토 목록과 대조한 뒤 번역에서 뺀다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30min';

DO $$
DECLARE
    expected RECORD;
BEGIN
    FOR expected IN SELECT * FROM (VALUES
        ('게시물','PST'), ('검색','SRCH'), ('내용','CN')
    ) AS words(word_name,eng_abbr)
    LOOP
        IF NOT EXISTS (SELECT 1 FROM meta_standard_words w
                       WHERE w.word_name=expected.word_name AND w.eng_abbr=expected.eng_abbr
                         AND w.rprs_yn='Y') THEN
            RAISE EXCEPTION 'V2_182: 표준 단어 % 가 없거나 대표 단어가 아닙니다.', expected.eng_abbr;
        END IF;
    END LOOP;
END $$;

INSERT INTO meta_standard_terms (term_name, eng_abbr, description, domain_name) VALUES
    ('게시물검색내용', 'PST_SRCH_CN', '게시물의 내용에서 서식 태그를 걷고 소문자로 바꿔 검색에 쓰는 글자', '내용T')
ON CONFLICT (eng_abbr) DO NOTHING;

DO $$
BEGIN
    IF (SELECT count(*) FROM meta_standard_terms t
         WHERE t.eng_abbr = 'PST_SRCH_CN' AND t.term_name = '게시물검색내용'
           AND t.domain_name = '내용T' AND t.deprecated_yn = 'N') <> 1 THEN
        RAISE EXCEPTION 'V2_182: 표준 용어 PST_SRCH_CN(게시물검색내용 / 내용T)을 확인할 수 없습니다.';
    END IF;
END $$;

CREATE FUNCTION fn_bbs_pst_srch_cn(p_pst_cn text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $fn$
    SELECT btrim(regexp_replace(
        replace(replace(replace(replace(replace(
            regexp_replace(
                regexp_replace(
                    regexp_replace(p_pst_cn, '<figcaption(\s("[^"]*"|''[^'']*''|[^>"''])*)?>([^<]|<(?!/figcaption>))*</figcaption>', ' ', 'gi'),
                    '</?(a|b|code|del|em|i|mark|s|span|strike|strong|sub|sup|u)(\s("[^"]*"|''[^'']*''|[^>"''])*)?>', '', 'gi'),
                '<("[^"]*"|''[^'']*''|[^>"''])*>', ' ', 'g'),
            '&nbsp;', ' '), '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&amp;', '&'),
        '[\s\u00A0]+', ' ', 'g'))
$fn$;

ALTER TABLE tb_bbs_item ADD COLUMN pst_srch_cn text GENERATED ALWAYS AS (lower(fn_bbs_pst_srch_cn(pst_cn))) STORED;

COMMENT ON COLUMN tb_bbs_item.pst_srch_cn IS '게시물검색내용 (pst_cn 에서 서식 태그를 걷고 소문자로 바꾼 글자. DB 가 계산하며 앱은 쓰지 않는다)';

DO $$
DECLARE
    trgm_schema text;
BEGIN
    SELECT n.nspname INTO trgm_schema
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'pg_trgm';
    IF trgm_schema IS NULL THEN
        RAISE NOTICE 'pg_trgm 확장이 없어 게시글 본문 검색 인덱스를 건너뜁니다. 확장을 설치한 뒤 이 파일의 색인을 따로 만드세요.';
        RETURN;
    END IF;
    EXECUTE format('CREATE INDEX ix_tb_bbs_item_pst_srch_cn_trgm ON tb_bbs_item USING gin (pst_srch_cn %I.gin_trgm_ops)', trgm_schema);
END $$;
