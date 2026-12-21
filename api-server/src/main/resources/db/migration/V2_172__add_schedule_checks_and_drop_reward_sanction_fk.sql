-- D10(MF-073)·D11(MF-075): 포상-비공식결재 잔존 FK 제거 및 일정 테이블 CHECK 제약 추가.
--
-- ① tb_rward_manage.fk_tb_rward_manage_tb_ifml_atrz_info 제거:
--    결재 승인 절차는 제품에서 퇴역했고 RewardManage 엔티티도 ifml_atrz_sn·informalSanction 매핑을 제거한다.
--    물리 컬럼(ifml_atrz_sn)과 기존 인덱스는 데이터·하위호환을 위해 보존한다.
-- ② tb_schdl_info CHECK 제약 3건(공유 범위 코드, 8자리 숫자 형식, 시작일<=종료일):
--    정규식은 8자리 숫자 형식만 검사하며 실제 달력 유효성은 앱(Ymd.OPTIONAL_PATTERN)이 검사한다.
--    기존 공유 DB 레거시 행을 깨지 않도록 먼저 NOT VALID 로 멱등 추가해 신규·수정 쓰기만 즉시 차단하고,
--    위반 행이 0건인 제약에 한해 VALIDATE CONSTRAINT 를 실행한다. 위반 행이 남아 있으면 NOTICE 만 남기고
--    NOT VALID 상태를 유지하며, 승인된 데이터 정리 후 별도 VALIDATE CONSTRAINT 를 수행한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE tb_rward_manage
    DROP CONSTRAINT IF EXISTS fk_tb_rward_manage_tb_ifml_atrz_info;

DO $schedule_checks$
DECLARE
    constraint_validated boolean;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'public.tb_schdl_info'::regclass
           AND conname = 'ck_tb_schdl_info_se_cd'
    ) THEN
        ALTER TABLE tb_schdl_info
            ADD CONSTRAINT ck_tb_schdl_info_se_cd
            CHECK (schdl_se_cd IS NULL OR schdl_se_cd IN ('1', '2', '3'))
            NOT VALID;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'public.tb_schdl_info'::regclass
           AND conname = 'ck_tb_schdl_info_ymd_fmt'
    ) THEN
        ALTER TABLE tb_schdl_info
            ADD CONSTRAINT ck_tb_schdl_info_ymd_fmt
            CHECK (
                (schdl_bgng_ymd IS NULL OR schdl_bgng_ymd ~ '^[0-9]{8}$')
                AND (schdl_end_ymd IS NULL OR char_length(schdl_end_ymd) = 0 OR schdl_end_ymd ~ '^[0-9]{8}$')
            )
            NOT VALID;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'public.tb_schdl_info'::regclass
           AND conname = 'ck_tb_schdl_info_ymd_order'
    ) THEN
        ALTER TABLE tb_schdl_info
            ADD CONSTRAINT ck_tb_schdl_info_ymd_order
            CHECK (
                schdl_bgng_ymd IS NULL
                OR schdl_end_ymd IS NULL
                OR char_length(schdl_end_ymd) = 0
                OR schdl_bgng_ymd <= schdl_end_ymd
            )
            NOT VALID;
    END IF;

    SELECT convalidated INTO constraint_validated
      FROM pg_constraint
     WHERE conrelid = 'public.tb_schdl_info'::regclass
       AND conname = 'ck_tb_schdl_info_se_cd';
    IF NOT constraint_validated THEN
        IF NOT EXISTS (
            SELECT 1 FROM tb_schdl_info
             WHERE schdl_se_cd IS NOT NULL AND schdl_se_cd NOT IN ('1', '2', '3')
        ) THEN
            ALTER TABLE tb_schdl_info VALIDATE CONSTRAINT ck_tb_schdl_info_se_cd;
        ELSE
            RAISE NOTICE 'V2_172: ck_tb_schdl_info_se_cd kept NOT VALID due to existing violating rows';
        END IF;
    END IF;

    SELECT convalidated INTO constraint_validated
      FROM pg_constraint
     WHERE conrelid = 'public.tb_schdl_info'::regclass
       AND conname = 'ck_tb_schdl_info_ymd_fmt';
    IF NOT constraint_validated THEN
        IF NOT EXISTS (
            SELECT 1 FROM tb_schdl_info
             WHERE (schdl_bgng_ymd IS NOT NULL AND schdl_bgng_ymd !~ '^[0-9]{8}$')
                OR (schdl_end_ymd IS NOT NULL AND char_length(schdl_end_ymd) > 0 AND schdl_end_ymd !~ '^[0-9]{8}$')
        ) THEN
            ALTER TABLE tb_schdl_info VALIDATE CONSTRAINT ck_tb_schdl_info_ymd_fmt;
        ELSE
            RAISE NOTICE 'V2_172: ck_tb_schdl_info_ymd_fmt kept NOT VALID due to existing violating rows';
        END IF;
    END IF;

    SELECT convalidated INTO constraint_validated
      FROM pg_constraint
     WHERE conrelid = 'public.tb_schdl_info'::regclass
       AND conname = 'ck_tb_schdl_info_ymd_order';
    IF NOT constraint_validated THEN
        IF NOT EXISTS (
            SELECT 1 FROM tb_schdl_info
             WHERE schdl_bgng_ymd IS NOT NULL
               AND schdl_end_ymd IS NOT NULL
               AND char_length(schdl_end_ymd) > 0
               AND schdl_bgng_ymd > schdl_end_ymd
        ) THEN
            ALTER TABLE tb_schdl_info VALIDATE CONSTRAINT ck_tb_schdl_info_ymd_order;
        ELSE
            RAISE NOTICE 'V2_172: ck_tb_schdl_info_ymd_order kept NOT VALID due to existing violating rows';
        END IF;
    END IF;
END
$schedule_checks$;
