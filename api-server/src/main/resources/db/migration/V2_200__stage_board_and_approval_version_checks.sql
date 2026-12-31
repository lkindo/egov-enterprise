-- 두 표 모두 @Version integer DEFAULT 0 을 쓴다. 약식결재는 이미 NOT NULL 이다.
-- 기존 행을 스캔하지 않고 새 INSERT·UPDATE 부터 검사한다. 배타 잠금은 V2_201 전에 놓는다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE tb_bbs_item
    ADD CONSTRAINT ck_tb_bbs_item_version_nn CHECK (version IS NOT NULL) NOT VALID,
    ADD CONSTRAINT ck_tb_bbs_item_version CHECK (version >= 0) NOT VALID;
ALTER TABLE tb_ifml_atrz_info
    ADD CONSTRAINT ck_tb_ifml_atrz_info_version CHECK (version >= 0) NOT VALID;
