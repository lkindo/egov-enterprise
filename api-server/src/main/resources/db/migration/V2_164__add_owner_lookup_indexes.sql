-- V2_164: 일정·업무보고·쪽지 수신함의 '내 것' 조회 열에 인덱스를 둔다.
--
-- 네 표 모두 목록·건수 조회가 거르는 열(담당자·부서·구분·작성자·수신자)에 인덱스가 없어(PK 뿐) 행이 쌓일수록 화면을 열 때마다 표 전체를
-- 훑는다. 일회용 PostgreSQL 17 에 일정 50만·업무보고 125만·쪽지 수신 200만·결재 25만 행을 넣고 화면과 같은 질의(검색어 없음, 첫 쪽 20건과
-- 건수)의 실행 계획을 다섯 번씩 잰 가운데값(밀리초, 인덱스 없음 → 있음):
--   일정 내 담당 목록 56 → 0.1, 건수 55 → 0.1, 기간 90 → 0.6 / 부서 목록 58 → 0.2, 건수 56 → 1.4 / 월 달력 122 → 44, 볼 수 있는 일정 136 → 82
--   업무보고 내 목록 4.9 → 0.1, 건수 198 → 0.2
--   쪽지 받은 목록 2.2 → 2.1, 건수 153 → 0.3, 안 읽은 수 177 → 6.7
-- 결재 신청자(aplcnt_id)는 인덱스를 두지 않는다 — 목록은 PK 역순 스캔으로 3.5 ms, 건수는 47 ms 로 위 표들의 절반 아래였다.
--
-- [잠금] 일반 CREATE INDEX 는 만드는 동안 그 표의 쓰기(새 일정·보고·쪽지)를 막는다. 잠금을 5초 안에 얻지 못하거나 5분 안에 끝나지 않으면
--   마이그레이션이 실패하고 다음 배포에서 다시 돈다(인덱스 없이 성공 이력이 남지 않는다).
-- [이미 있으면] 카탈로그를 먼저 본다 — 유효한 같은 인덱스면 생성문을 내지 않고(잠금 없음), 같은 이름이 쓸 수 없거나(INVALID —
--   CONCURRENTLY 실패 잔여) 정의가 다르면 멈춘다. IF NOT EXISTS 는 INVALID 인덱스를 성공으로 건너뛰어 조회가 인덱스 없이 돈다.
-- [행이 많은 DB — 배포 전 DBA 절차] 쓰기를 막지 않고 미리 만든다. 그러면 이 마이그레이션은 잠금 없이 건너뛴다.
--     CREATE INDEX CONCURRENTLY ix_tb_schdl_info_schdl_pic_id ON tb_schdl_info (schdl_pic_id, schdl_bgng_ymd, schdl_sn);
--     CREATE INDEX CONCURRENTLY ix_tb_schdl_info_schdl_dept_id ON tb_schdl_info (schdl_dept_id, schdl_bgng_ymd, schdl_sn);
--     CREATE INDEX CONCURRENTLY ix_tb_schdl_info_schdl_se_cd ON tb_schdl_info (schdl_se_cd, schdl_bgng_ymd);
--     CREATE INDEX CONCURRENTLY ix_tb_rpt_info_user_id ON tb_rpt_info (user_id, rptp_sn);
--     CREATE INDEX CONCURRENTLY ix_tb_note_rcptn_rcvr_id ON tb_note_rcptn (rcvr_id, del_yn, note_rcptn_sn);
--   CONCURRENTLY 가 중간에 실패하면 INVALID 인덱스가 남는다 — DROP INDEX CONCURRENTLY <이름> 뒤 다시 만든다.
-- 선택 기능(일정·업무보고·쪽지)을 고르지 않은 생성 프로젝트는 마이그레이션을 모두 재생한 뒤 그 기능의 표를 지우므로 인덱스도 함께 사라진다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';

DO $$
DECLARE
    wanted record;
    found_index record;
BEGIN
    -- 생성문은 리터럴로 둔다 — 명명 린터(SchemaNamingLinterTest)가 줄에서 인덱스 이름을 읽는다.
    FOR wanted IN SELECT * FROM (VALUES
        ('ix_tb_schdl_info_schdl_pic_id', 'tb_schdl_info', 'schdl_pic_id, schdl_bgng_ymd, schdl_sn',
            'CREATE INDEX ix_tb_schdl_info_schdl_pic_id ON tb_schdl_info (schdl_pic_id, schdl_bgng_ymd, schdl_sn)'),
        ('ix_tb_schdl_info_schdl_dept_id', 'tb_schdl_info', 'schdl_dept_id, schdl_bgng_ymd, schdl_sn',
            'CREATE INDEX ix_tb_schdl_info_schdl_dept_id ON tb_schdl_info (schdl_dept_id, schdl_bgng_ymd, schdl_sn)'),
        ('ix_tb_schdl_info_schdl_se_cd', 'tb_schdl_info', 'schdl_se_cd, schdl_bgng_ymd',
            'CREATE INDEX ix_tb_schdl_info_schdl_se_cd ON tb_schdl_info (schdl_se_cd, schdl_bgng_ymd)'),
        ('ix_tb_rpt_info_user_id', 'tb_rpt_info', 'user_id, rptp_sn',
            'CREATE INDEX ix_tb_rpt_info_user_id ON tb_rpt_info (user_id, rptp_sn)'),
        ('ix_tb_note_rcptn_rcvr_id', 'tb_note_rcptn', 'rcvr_id, del_yn, note_rcptn_sn',
            'CREATE INDEX ix_tb_note_rcptn_rcvr_id ON tb_note_rcptn (rcvr_id, del_yn, note_rcptn_sn)')
    ) AS indexes(index_name, table_name, columns, create_statement)
    LOOP
        SELECT i.indrelid, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition INTO found_index
          FROM pg_class ic JOIN pg_index i ON i.indexrelid = ic.oid
         WHERE ic.relname = wanted.index_name
           AND ic.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = wanted.table_name::regclass);
        IF FOUND THEN
            IF found_index.indrelid <> wanted.table_name::regclass OR NOT found_index.indisvalid OR NOT found_index.indisready
                    OR found_index.definition NOT LIKE 'CREATE INDEX % USING btree (' || wanted.columns || ')' THEN
                RAISE EXCEPTION '인덱스 % 가 이미 있지만 쓸 수 없거나(INVALID) 정의가 다릅니다: % — DROP INDEX CONCURRENTLY % 뒤 다시 만드세요.',
                    wanted.index_name, found_index.definition, wanted.index_name;
            END IF;
            CONTINUE; -- 유효한 같은 인덱스가 있다 — 생성문을 내지 않으므로 표 잠금도 없다.
        END IF;
        EXECUTE wanted.create_statement;
    END LOOP;
END $$;
