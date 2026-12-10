-- 2026-12-10 사용자 결정(메뉴 이름 규칙) — 메뉴 이름에 이모지와 영문 괄호 병기를 두지 않고 화면 제목과 같은 이름을 쓴다.
-- 데이터만 바꾼다. 구조 변경은 없다. 다시 실행해도 결과가 같다.
--
-- 시드 이름에서 이모지·영문 괄호만 떼면 화면 제목과 같아지는 두 메뉴를 바꾼다.
--   1000001 '🔍 통합 검색'        → '통합 검색'      (화면 /search 의 제목)
--   2060000 '자주 묻는 질문(FAQ)' → '자주 묻는 질문' (화면 /admin/help/faq?tab=FAQ 의 탭 이름)
-- 메뉴 번호와 이름이 모두 시드 값 그대로인 행만 바꾸고, 관리자가 이미 다른 이름으로 바꾼 메뉴는 건드리지 않는다.
-- 경로·순서·사용 여부·메뉴 배정은 그대로다. 메뉴 행에는 변경 이력 표가 없어 수정자와 수정일시만 남긴다.
-- 즐겨찾기 표(tb_bkmk_menu_mng_rslt)의 이름 사본은 고치지 않는다 — 화면은 그 사본이 아니라 이 표의 이름을 보인다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

UPDATE tb_menu_info
   SET menu_nm = '통합 검색',
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = CURRENT_TIMESTAMP
 WHERE menu_sn = 1000001
   AND menu_nm = '🔍 통합 검색';

UPDATE tb_menu_info
   SET menu_nm = '자주 묻는 질문',
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = CURRENT_TIMESTAMP
 WHERE menu_sn = 2060000
   AND menu_nm = '자주 묻는 질문(FAQ)';
