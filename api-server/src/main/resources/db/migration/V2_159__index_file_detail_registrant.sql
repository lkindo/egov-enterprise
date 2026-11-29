-- V2_159: 첨부 상세의 등록자(frst_rgtr_id)에 인덱스를 둔다 — 사람당 첨부 저장 한도(ADR-0064).
--
-- 한도는 업로드마다 그 사람이 올려 남아 있는 첨부 크기의 합을 센다(FileDetailRepository.sumFileSizeByRegistrant). 이 열에는
-- 인덱스가 없어(PK·uk_tb_file_detail_sn·ix_tb_file_detail_strg_file_nm 뿐) 첨부가 쌓일수록 업로드마다 표 전체를 훑는다.
-- 등록자 한 사람의 행만 읽게 한다.
--
-- [잠금] 일반 CREATE INDEX 는 만드는 동안 tb_file_detail 쓰기(업로드·첨부 삭제)를 막는다. 잠금을 5초 안에 얻지 못하거나 5분 안에
--   끝나지 않으면 마이그레이션이 실패하고 다음 배포에서 다시 돈다(인덱스 없이 성공 이력이 남지 않는다).
-- [첨부가 많은 DB — 배포 전 DBA 절차] 쓰기를 막지 않고 미리 만든다. 그러면 아래 문장은 IF NOT EXISTS 로 건너뛴다.
--     CREATE INDEX CONCURRENTLY ix_tb_file_detail_frst_rgtr_id ON tb_file_detail (frst_rgtr_id);
--   CONCURRENTLY 가 중간에 실패하면 INVALID 인덱스가 남고, 이 마이그레이션은 이름이 있으니 건너뛰지만 조회는 그 인덱스를 쓰지 않는다
--   — DROP INDEX CONCURRENTLY ix_tb_file_detail_frst_rgtr_id 뒤 다시 만든다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';

CREATE INDEX IF NOT EXISTS ix_tb_file_detail_frst_rgtr_id ON tb_file_detail (frst_rgtr_id);
