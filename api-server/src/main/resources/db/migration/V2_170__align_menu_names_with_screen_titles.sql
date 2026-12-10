-- 2026-12-10 사용자 결정(메뉴 이름 규칙) — 메뉴 이름에 이모지와 영문 괄호 병기를 두지 않고 화면 제목과 같은 이름을 쓴다.
-- 데이터만 바꾼다. 구조 변경은 없다. 다시 실행해도 결과가 같다.
--
-- 이모지·영문 괄호만 떼면 화면 제목과 달라지는 여섯 메뉴를 화면 제목에 맞춘다(같은 날 사용자 결정 — 메뉴를 화면에 맞춘다).
--   1020400 '💌 업무 쪽지함'            → '쪽지함'      (화면 /note 의 제목)
--   2070000 '질의응답(Q&A)'             → '질의응답'    (화면 /admin/help/faq?tab=QNA 의 탭 이름)
--   9040340 '상세 접속 로그 (Login)'    → '로그인 로그' (화면 /admin/system/logs/login 의 제목)
--   9040350 '상세 시스템 로그 (System)' → '시스템 로그' (화면 /admin/system/logs/system 의 제목)
--   9040370 '상세 웹 로그 (Web)'        → '웹 로그'     (화면 /admin/system/logs/web 의 제목)
--   9040380 '상세 사용자 로그 (User)'   → '사용자 로그' (화면 /admin/system/logs/user 의 제목)
-- 메뉴 번호와 이름이 모두 시드 값 그대로인 행만 바꾸고, 관리자가 이미 다른 이름으로 바꾼 메뉴는 건드리지 않는다.
-- 경로·순서·사용 여부·메뉴 배정은 그대로다. 메뉴 행에는 변경 이력 표가 없어 수정자와 수정일시만 남긴다.
-- 즐겨찾기 표(tb_bkmk_menu_mng_rslt)의 이름 사본은 고치지 않는다 — 화면은 그 사본이 아니라 이 표의 이름을 보인다.
-- 수정일시는 시간대 없는 컬럼이라 한국 벽시계로 적는다. 적용하는 세션의 시간대가 달라도 같은 값이 되도록 시간대를 명시한다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

UPDATE tb_menu_info
   SET menu_nm = '쪽지함',
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = (now() AT TIME ZONE 'Asia/Seoul')
 WHERE menu_sn = 1020400
   AND menu_nm = '💌 업무 쪽지함';

UPDATE tb_menu_info
   SET menu_nm = '질의응답',
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = (now() AT TIME ZONE 'Asia/Seoul')
 WHERE menu_sn = 2070000
   AND menu_nm = '질의응답(Q&A)';

UPDATE tb_menu_info
   SET menu_nm = '로그인 로그',
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = (now() AT TIME ZONE 'Asia/Seoul')
 WHERE menu_sn = 9040340
   AND menu_nm = '상세 접속 로그 (Login)';

UPDATE tb_menu_info
   SET menu_nm = '시스템 로그',
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = (now() AT TIME ZONE 'Asia/Seoul')
 WHERE menu_sn = 9040350
   AND menu_nm = '상세 시스템 로그 (System)';

UPDATE tb_menu_info
   SET menu_nm = '웹 로그',
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = (now() AT TIME ZONE 'Asia/Seoul')
 WHERE menu_sn = 9040370
   AND menu_nm = '상세 웹 로그 (Web)';

UPDATE tb_menu_info
   SET menu_nm = '사용자 로그',
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = (now() AT TIME ZONE 'Asia/Seoul')
 WHERE menu_sn = 9040380
   AND menu_nm = '상세 사용자 로그 (User)';
