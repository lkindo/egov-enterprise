-- 검증 중에는 일반 읽기·쓰기를 허용한다. 위반 행이나 제약 누락이 있으면 보정 없이 멈춘다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE tb_bbs_item
    VALIDATE CONSTRAINT ck_tb_bbs_item_version_nn,
    VALIDATE CONSTRAINT ck_tb_bbs_item_version;
ALTER TABLE tb_ifml_atrz_info VALIDATE CONSTRAINT ck_tb_ifml_atrz_info_version;

-- 검증된 CHECK 가 있어야 배타 잠금 아래 재스캔을 피할 수 있으므로 제거는 다음 문장으로 분리한다.
ALTER TABLE tb_bbs_item ALTER COLUMN version SET NOT NULL;
ALTER TABLE tb_bbs_item DROP CONSTRAINT ck_tb_bbs_item_version_nn;
