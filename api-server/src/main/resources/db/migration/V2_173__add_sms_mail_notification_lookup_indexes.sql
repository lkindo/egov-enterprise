-- V2_173: SMS 수신 대사·발송 메일 보낸 목록·사용자 알림 미읽음/수신함 정렬 조회에 인덱스를 둔다.
--
-- 세 표 모두 운영 조회 조건·정렬 열을 받는 인덱스가 없어(PK 또는 단일 외래키 인덱스뿐) 행이 쌓일수록 전체 스캔 또는 정렬이 커진다.
--   - tb_sms_rcptn: SmsRecptnRepository.findPendingDeliveryReceipts (rslt_cd = 'P' ORDER BY mdfcn_dt, sms_trsm_sn, rcptn_telno)
--   - tb_email_dsptch_manage: SentMailRepositoryImpl.searchSentMails (frst_rgtr_id = ? ORDER BY eml_dsptch_sn DESC)
--   - tb_user_noti: NotificationRepository.countByRcvrIdAndReadYn (rcvr_id = ? AND read_yn = 'N') 및
--     searchNotificationsByReceiver (rcvr_id = ? ORDER BY crt_dt DESC, noti_sn DESC)
--
-- [잠금] 일반 CREATE INDEX 는 그 표의 쓰기를 막고, 그 잠금은 이 마이그레이션이 커밋할 때까지 이어진다.
--   표마다 잠금을 5초 안에 얻지 못하거나 아래 DO 블록 전체가 5분 안에 끝나지 않으면 실패하고 다음 배포에서 다시 돈다.
--   행이 많은 DB 는 배포 전에 아래 DBA 절차로 쓰기 차단 없이 미리 만든다.
-- [이미 있으면] 카탈로그를 먼저 본다 — 유효한 같은 인덱스면 생성문을 내지 않고(잠금 없음), 같은 이름이 쓸 수 없거나(INVALID)
--   정의가 다르면 멈춘다. IF NOT EXISTS 는 INVALID 인덱스를 성공으로 건너뛰므로 쓰지 않는다.
-- [행이 많은 DB — 배포 전 DBA 절차] 쓰기를 막지 않고 미리 만든다. 그러면 이 마이그레이션은 잠금 없이 건너뛴다.
--     CREATE INDEX CONCURRENTLY ix_tb_sms_rcptn_pending_reconcile ON tb_sms_rcptn (mdfcn_dt, sms_trsm_sn, rcptn_telno) WHERE rslt_cd = 'P';
--     CREATE INDEX CONCURRENTLY ix_tb_email_dsptch_manage_frst_rgtr_id ON tb_email_dsptch_manage (frst_rgtr_id, eml_dsptch_sn DESC);
--     CREATE INDEX CONCURRENTLY ix_tb_user_noti_rcvr_unread ON tb_user_noti (rcvr_id) WHERE read_yn = 'N';
--     CREATE INDEX CONCURRENTLY ix_tb_user_noti_rcvr_crt_dt ON tb_user_noti (rcvr_id, crt_dt DESC, noti_sn DESC);
--   CONCURRENTLY 가 중간에 실패하면 INVALID 인덱스가 남는다 — DROP INDEX CONCURRENTLY <이름> 뒤 다시 만든다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';
-- 정의 비교는 기본 출력 형식(따옴표 없는 식별자)을 전제한다 — 이 트랜잭션에서만 끈다.
SET LOCAL quote_all_identifiers = off;

DO $$
DECLARE
    wanted record;
    found_index record;
BEGIN
    -- 생성문은 리터럴로 둔다 — 명명 린터(SchemaNamingLinterTest)가 줄에서 인덱스 이름을 읽는다.
    FOR wanted IN SELECT * FROM (VALUES
        ('ix_tb_sms_rcptn_pending_reconcile', 'tb_sms_rcptn',
            ' USING btree (mdfcn_dt, sms_trsm_sn, rcptn_telno) WHERE ((rslt_cd)::text = ''P''::text)',
            'CREATE INDEX ix_tb_sms_rcptn_pending_reconcile ON tb_sms_rcptn (mdfcn_dt, sms_trsm_sn, rcptn_telno) WHERE rslt_cd = ''P'''),
        ('ix_tb_email_dsptch_manage_frst_rgtr_id', 'tb_email_dsptch_manage',
            ' USING btree (frst_rgtr_id, eml_dsptch_sn DESC)',
            'CREATE INDEX ix_tb_email_dsptch_manage_frst_rgtr_id ON tb_email_dsptch_manage (frst_rgtr_id, eml_dsptch_sn DESC)'),
        ('ix_tb_user_noti_rcvr_unread', 'tb_user_noti',
            ' USING btree (rcvr_id) WHERE ((read_yn)::text = ''N''::text)',
            'CREATE INDEX ix_tb_user_noti_rcvr_unread ON tb_user_noti (rcvr_id) WHERE read_yn = ''N'''),
        ('ix_tb_user_noti_rcvr_crt_dt', 'tb_user_noti',
            ' USING btree (rcvr_id, crt_dt DESC, noti_sn DESC)',
            'CREATE INDEX ix_tb_user_noti_rcvr_crt_dt ON tb_user_noti (rcvr_id, crt_dt DESC, noti_sn DESC)')
    ) AS indexes(index_name, table_name, definition_tail, create_statement)
    LOOP
        SELECT i.indrelid, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition INTO found_index
          FROM pg_class ic JOIN pg_index i ON i.indexrelid = ic.oid
         WHERE ic.relname = wanted.index_name
           AND ic.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = wanted.table_name::regclass);
        IF FOUND THEN
            -- ' USING btree (' 부터 끝까지 그대로 대조한다 — 열·정렬 방향·WHERE 가 하나라도 다르면 다른 인덱스다.
            IF found_index.indrelid <> wanted.table_name::regclass OR NOT found_index.indisvalid OR NOT found_index.indisready
                    OR found_index.definition NOT LIKE 'CREATE INDEX %'
                    OR right(found_index.definition, length(wanted.definition_tail)) <> wanted.definition_tail THEN
                RAISE EXCEPTION '인덱스 % 가 이미 있지만 쓸 수 없거나(INVALID) 정의가 다릅니다: % — DROP INDEX CONCURRENTLY % 뒤 다시 만드세요.',
                    wanted.index_name, found_index.definition, wanted.index_name;
            END IF;
            CONTINUE; -- 유효한 같은 인덱스가 있다 — 생성문을 내지 않으므로 표 잠금도 없다.
        END IF;
        EXECUTE wanted.create_statement;
    END LOOP;
END $$;
