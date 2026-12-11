CREATE TABLE IF NOT EXISTS ecopseq (
    table_name VARCHAR(20) NOT NULL,
    next_id DECIMAL(30,0) NOT NULL,
    PRIMARY KEY (table_name)
);

-- 초기값 설정 (이미 존재하는 경우 무시)
MERGE INTO ecopseq KEY (table_name) VALUES ('ids', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('ADBK_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('ADBKUSER_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('NOTE_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('NOTE_TRNSMIT_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('NOTE_RECPTN_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('EVENT_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('EVENT_CMPGN_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('RWARD_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('ANNVRSRY_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('CTSNN_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('RESTDE_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('SYS_LOG_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('LOGIN_LOG_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('WEB_LOG_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('TRSMRCV_LOG_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('USRCNFRM_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('CMMNTY_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('MENU_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('TROBL_ID', 1);
MERGE INTO ecopseq KEY (table_name) VALUES ('REPRT_STATS_ID', 1);

-- 게시판 목록의 게시 기준일 정렬 함수(PostgreSQL 은 V2_167 의 fn_bbs_pst_base_ymd) — 같은 값을 돌려주는 시험용 구현이다.
-- 이 파일이 가리키는 클래스는 기능 폴더(domain·service/<기능>) 밖에 둔다 — 그 기능을 뺀 구성에서도 이 스크립트는 그대로 실행된다.
CREATE ALIAS IF NOT EXISTS FN_BBS_PST_BASE_YMD FOR 'nuri.business.support.H2BoardPostingBaseKey.of';
