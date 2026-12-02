-- V2_160: 게시글 본문(tb_bbs_item.pst_cn)을 길이 비적용 text 로 넓힌다.
--
-- 본문은 편집기 HTML 이라 표·목록 같은 서식 태그도 글자 수에 든다. varchar(4000) 은 표가 든 공지 한 편을 담지 못한다.
-- 상한은 앱이 지킨다 — Board.PST_CN_MAX_LENGTH 를 엔티티 길이·요청 검증(@Size)·서비스 정제 후 검사가 함께 쓴다(응답 계약에는 싣지 않는다).
--
-- [표준] 공통표준용어 게시물내용(PST_CN)의 도메인 내용V4000 을 기관 도메인 내용T(TEXT, 길이 비적용 0)로 바꾼다
--   (승인 기록: docs/04-operations/standard-metadata-disposition.md). 비공개게시물내용(PRVT_PST_CN)은 쓰는 컬럼이 없어 그대로 둔다.
--   varchar(20000) 대신 text 를 고른 이유: 다중 DB 어댑터가 text 를 모두 옮기고(LONGTEXT·CLOB·NVARCHAR(MAX)·STRING),
--   MySQL 의 VARCHAR(20000) 은 utf8mb4 행 크기(65,535바이트)를 넘는다. 상한을 바꿀 때 DDL 이 필요 없다.
--
-- [무중단] PostgreSQL 에서 varchar(n)→text 는 바이너리 호환이라 힙을 다시 쓰지 않고 trigram 인덱스(V2_157)도 다시 만들지 않는다.
--   그래도 ACCESS EXCLUSIVE 를 잠깐 잡으므로 NOWAIT 로 선점해 다른 쓰기 뒤에 대기 줄을 만들지 않는다. 기존 값은 그대로 남는다.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
LOCK TABLE public.tb_bbs_item IN ACCESS EXCLUSIVE MODE NOWAIT;

INSERT INTO public.meta_standard_domains (domain_group, domain_name, data_type, data_length)
VALUES ('내용', '내용T', 'TEXT', 0)
ON CONFLICT (domain_name) DO NOTHING;

UPDATE public.meta_standard_terms
   SET domain_name = '내용T'
 WHERE eng_abbr = 'PST_CN'
   AND domain_name = '내용V4000';

DO $$
BEGIN
    IF (SELECT count(*) FROM public.meta_standard_domains d
        WHERE d.domain_name = '내용T' AND d.domain_group = '내용' AND upper(d.data_type) = 'TEXT' AND d.data_length = 0) <> 1 THEN
        RAISE EXCEPTION 'Standard domain conflict: 내용T';
    END IF;
    IF (SELECT count(*) FROM public.meta_standard_terms t
        WHERE t.eng_abbr = 'PST_CN' AND t.domain_name = '내용T' AND t.deprecated_yn = 'N') <> 1 THEN
        RAISE EXCEPTION 'Standard term PST_CN is not mapped to 내용T';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name = 'tb_bbs_item' AND c.column_name = 'pst_cn'
          AND c.data_type = 'character varying' AND c.character_maximum_length = 4000) THEN
        RAISE EXCEPTION 'Unexpected physical type for tb_bbs_item.pst_cn';
    END IF;
END $$;

ALTER TABLE public.tb_bbs_item ALTER COLUMN pst_cn TYPE text; -- linter:ignore ZDM-2026-0047 tb_bbs_item.pst_cn 본문 text 확장: 기존 값 보존·바이너리 호환(힙·인덱스 재작성 없음); NOWAIT 선점 및 표준 메타 검사
