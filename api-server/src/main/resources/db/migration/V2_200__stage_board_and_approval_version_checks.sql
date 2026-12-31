-- 두 표 모두 @Version integer DEFAULT 0 을 쓴다. 약식결재는 이미 NOT NULL 이다.
-- NOT VALID 로 배타 잠금 중 스캔을 피한다. 배타 잠금은 V2_201 전에 놓는다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- 사전 검사 중에는 일반 쓰기를 허용한다. 검사 이후 잠금 직전에 커밋된 행은 V2_201에서 검증한다.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM tb_bbs_item WHERE version IS NULL OR version < 0) THEN
        RAISE EXCEPTION 'tb_bbs_item.version: NULL 또는 음수가 있어 제약 추가를 중단합니다.' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM tb_ifml_atrz_info WHERE version < 0) THEN
        RAISE EXCEPTION 'tb_ifml_atrz_info.version: 음수가 있어 제약 추가를 중단합니다.' USING ERRCODE = '23514';
    END IF;
END $$;

ALTER TABLE tb_bbs_item
    ADD CONSTRAINT ck_tb_bbs_item_version_nn CHECK (version IS NOT NULL) NOT VALID,
    ADD CONSTRAINT ck_tb_bbs_item_version CHECK (version >= 0) NOT VALID;
ALTER TABLE tb_ifml_atrz_info
    ADD CONSTRAINT ck_tb_ifml_atrz_info_version CHECK (version >= 0) NOT VALID;
