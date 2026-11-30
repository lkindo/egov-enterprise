-- V2_159: 첨부 마스터의 등록자(frst_rgtr_id, 업로더 loginId)에 인덱스를 둔다 — 사람당 첨부 저장 한도(ADR-0064).
--
-- 한도는 업로드마다 그 사람이 올려 남아 있는 첨부 크기의 합을 센다(FileDetailRepository.sumFileSizeByUploader — 마스터 등록자로 묶음을
-- 찾고 상세는 uk_tb_file_detail_sn 으로 잇는다). 이 열에는 인덱스가 없어(PK 뿐) 첨부가 쌓일수록 업로드마다 마스터 전체를 훑는다.
-- 상세가 아니라 마스터의 등록자를 세는 이유: 이관한 첨부는 마스터 등록자만 확인된 loginId 로 채우고 상세 등록자는 빌 수 있다.
--
-- [잠금] 일반 CREATE INDEX 는 만드는 동안 tb_file_master 쓰기(새 업로드·첨부 묶음 삭제)를 막는다. 잠금을 5초 안에 얻지 못하거나 5분 안에
--   끝나지 않으면 마이그레이션이 실패하고 다음 배포에서 다시 돈다(인덱스 없이 성공 이력이 남지 않는다).
-- [이미 있으면] 카탈로그를 먼저 본다 — 유효한 같은 인덱스면 생성문을 내지 않고(잠금 없음), 같은 이름이 쓸 수 없거나(INVALID —
--   CONCURRENTLY 실패 잔여) 정의가 다르면 멈춘다. IF NOT EXISTS 는 INVALID 인덱스를 성공으로 건너뛰어 조회가 인덱스 없이 돈다.
-- [첨부가 많은 DB — 배포 전 DBA 절차] 쓰기를 막지 않고 미리 만든다. 그러면 이 마이그레이션은 잠금 없이 건너뛴다.
--     CREATE INDEX CONCURRENTLY ix_tb_file_master_frst_rgtr_id ON tb_file_master (frst_rgtr_id);
--   CONCURRENTLY 가 중간에 실패하면 INVALID 인덱스가 남는다 — DROP INDEX CONCURRENTLY ix_tb_file_master_frst_rgtr_id 뒤 다시 만든다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';

DO $$
DECLARE
    found_index record;
BEGIN
    SELECT i.indrelid, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition INTO found_index
      FROM pg_class ic JOIN pg_index i ON i.indexrelid = ic.oid
     WHERE ic.relname = 'ix_tb_file_master_frst_rgtr_id'
       AND ic.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = 'tb_file_master'::regclass);
    IF FOUND THEN
        IF found_index.indrelid <> 'tb_file_master'::regclass OR NOT found_index.indisvalid OR NOT found_index.indisready
                OR found_index.definition NOT LIKE 'CREATE INDEX % USING btree (frst_rgtr_id)' THEN
            RAISE EXCEPTION '인덱스 ix_tb_file_master_frst_rgtr_id 가 이미 있지만 쓸 수 없거나(INVALID) 정의가 다릅니다: % — DROP INDEX CONCURRENTLY ix_tb_file_master_frst_rgtr_id 뒤 다시 만드세요.',
                found_index.definition;
        END IF;
        RETURN; -- 유효한 같은 인덱스가 있다 — 생성문을 내지 않으므로 표 잠금도 없다.
    END IF;
    CREATE INDEX ix_tb_file_master_frst_rgtr_id ON tb_file_master (frst_rgtr_id);
END $$;
