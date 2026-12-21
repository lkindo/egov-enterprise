-- D6(MF-001)·D7(MF-019·MF-041)·D8(MF-064)·D9 1단계(MF-082):
--   ① 비활성(퇴역) 메뉴 9010500(워크플로우)·9030200(결재 양식)의 ROLE_ADMIN NAVIGATION 배정 회수
--      (tb_menu_info 행 자체는 보존하고 use_yn = 'N' 인 경우에만 배정을 회수한다. 사용자 정의 그룹 배정은 유지한다.)
--   ② 메모보고 관리(9030600)가 아직 관리 센터 > 업무 지원(2030000) 아래에 있으면 나의 업무(1000000) 하위로 이동
--      (1000000 배정이 없는 사용자 정의 그룹에는 이동 후 숨겨지며 접근 권한 자체는 유지된다.)
--   ③ 일반 사용자(ROLE_USER)에게 활성 메뉴 9030110(커뮤니티)·2030400(알림 센터)·9030600(메모보고 관리) NAVIGATION 부여
--      (부모 메뉴가 ROLE_USER 에 배정된 경우에만 부여한다. 2030400 은 화면이 NOTI_READ + /api/v1/notifications 로
--       전환되며 V2_36 의 회수 사유가 해소돼 다시 부여한다.)
--   ④ 퇴역 시연 권한 WORKFLOW_READ 의 OPERATION 배정을 모든 그룹에서 회수하고 변경 이력을 남긴다.
--      (공유 OCI DB 호환을 위해 permission-catalog.json 정의는 유지하고 defaultGroups 만 [] 로 비웠다.)
--
-- 데이터만 바꾼다. 구조 변경은 없다. 다시 실행해도 결과가 같다.
-- 시간대 없는 timestamp 컬럼은 접속 세션 시간대와 무관하게 한국 벽시계(Asia/Seoul)로 통일한다.
-- plcy_ver_no 는 WORKFLOW_READ.defaultGroups 를 비운 뒤 재생성한 PermissionCodes.CATALOG_VERSION 이다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- 판정과 반영 사이에 메뉴·배정·변경 이력이 바뀌지 않게 쓰기만 막는다(읽기는 계속된다).
LOCK TABLE tb_menu_info, tb_authrt_grnt_map, tb_authrt_chg_hstry IN SHARE ROW EXCLUSIVE MODE;

-- ① D6(MF-001): 사용 중지 상태(use_yn = 'N')인 퇴역 메뉴의 ROLE_ADMIN NAVIGATION 회수
WITH revoked_inactive_nav AS (
    DELETE FROM tb_authrt_grnt_map grant_row
     USING tb_menu_info menu
     WHERE grant_row.authrt_cd = 'ROLE_ADMIN'
       AND grant_row.authrt_type_cd = 'NAVIGATION'
       AND grant_row.authrt_grnt_cd = menu.menu_sn::text
       AND menu.menu_sn IN (9010500, 9030200)
       AND menu.use_yn = 'N'
    RETURNING grant_row.authrt_cd, grant_row.authrt_grnt_cd
)
INSERT INTO tb_authrt_chg_hstry(dmnd_idntfr, plcy_ver_no, chg_trgt_type_cd, chg_type_cd, authrt_cd,
    authrt_type_cd, authrt_grnt_cd, chg_artcl_nm, chg_bfr_cn, chg_aftr_cn, chg_rsn, frst_rgtr_id, crt_dt)
SELECT 'migration:2.171', '36ec03db2a4dc7d48a391f4affee5c00ba2b5916ea5822d636f252b35ad16362',
       'GROUP_GRANT', 'REMOVE', authrt_cd, 'NAVIGATION', authrt_grnt_cd,
       'grant', authrt_grnt_cd, NULL, 'D6(MF-001): 비활성 메뉴 관리자 표시 배정 회수', 'SYSTEM', (now() AT TIME ZONE 'Asia/Seoul')
  FROM revoked_inactive_nav;

-- ② D8(MF-064): 메모보고 관리(9030600)를 나의 업무(1000000) 하위로 이동(기본 위치 2030000 인 활성 행만)
UPDATE tb_menu_info menu
   SET up_menu_sn = 1000000,
       menu_ordr = COALESCE((
           SELECT MAX(sibling.menu_ordr) + 1
             FROM tb_menu_info sibling
            WHERE sibling.up_menu_sn = 1000000
              AND sibling.menu_sn <> 9030600
       ), 8),
       version = version + 1,
       last_mdfr_id = 'SYSTEM',
       mdfcn_dt = (now() AT TIME ZONE 'Asia/Seoul')
 WHERE menu.menu_sn = 9030600
   AND menu.up_menu_sn = 2030000
   AND menu.use_yn = 'Y'
   AND menu.del_yn = 'N'
   AND EXISTS (
       SELECT 1 FROM tb_menu_info parent
        WHERE parent.menu_sn = 1000000
          AND parent.use_yn = 'Y'
          AND parent.del_yn = 'N'
   );

-- ③ D7(MF-019·MF-041)·D8(MF-064): ROLE_USER 에 활성 메뉴 NAVIGATION 부여(부모 배정 보유 확인)
WITH added_user_nav AS (
    INSERT INTO tb_authrt_grnt_map(authrt_cd, authrt_type_cd, authrt_grnt_cd,
        frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)
    SELECT 'ROLE_USER', 'NAVIGATION', target.menu_sn::text,
           'SYSTEM', (now() AT TIME ZONE 'Asia/Seoul'), 'SYSTEM', (now() AT TIME ZONE 'Asia/Seoul')
      FROM (VALUES (9030110, 2000000), (2030400, 1000000), (9030600, 1000000)) AS target(menu_sn, parent_sn)
      JOIN tb_authrt_info auth
        ON auth.authrt_cd = 'ROLE_USER'
      JOIN tb_menu_info menu
        ON menu.menu_sn = target.menu_sn
       AND menu.up_menu_sn = target.parent_sn
       AND menu.use_yn = 'Y'
       AND menu.del_yn = 'N'
     WHERE EXISTS (
         SELECT 1 FROM tb_authrt_grnt_map parent_grant
          WHERE parent_grant.authrt_cd = 'ROLE_USER'
            AND parent_grant.authrt_type_cd = 'NAVIGATION'
            AND parent_grant.authrt_grnt_cd = target.parent_sn::text
     )
    ON CONFLICT (authrt_cd, authrt_type_cd, authrt_grnt_cd) DO NOTHING
    RETURNING authrt_cd, authrt_grnt_cd
)
INSERT INTO tb_authrt_chg_hstry(dmnd_idntfr, plcy_ver_no, chg_trgt_type_cd, chg_type_cd, authrt_cd,
    authrt_type_cd, authrt_grnt_cd, chg_artcl_nm, chg_bfr_cn, chg_aftr_cn, chg_rsn, frst_rgtr_id, crt_dt)
SELECT 'migration:2.171', '36ec03db2a4dc7d48a391f4affee5c00ba2b5916ea5822d636f252b35ad16362',
       'GROUP_GRANT', 'ADD', authrt_cd, 'NAVIGATION', authrt_grnt_cd,
       'grant', NULL, authrt_grnt_cd, 'D7/D8: 일반 사용자 활성 메뉴 표시 배정 정합화', 'SYSTEM', (now() AT TIME ZONE 'Asia/Seoul')
  FROM added_user_nav;

-- ④ D9 1단계(MF-082): WORKFLOW_READ 기능 권한 배정을 모든 그룹에서 회수
WITH revoked_workflow_op AS (
    DELETE FROM tb_authrt_grnt_map
     WHERE authrt_type_cd = 'OPERATION'
       AND authrt_grnt_cd = 'WORKFLOW_READ'
    RETURNING authrt_cd, authrt_grnt_cd
)
INSERT INTO tb_authrt_chg_hstry(dmnd_idntfr, plcy_ver_no, chg_trgt_type_cd, chg_type_cd, authrt_cd,
    authrt_type_cd, authrt_grnt_cd, chg_artcl_nm, chg_bfr_cn, chg_aftr_cn, chg_rsn, frst_rgtr_id, crt_dt)
SELECT 'migration:2.171', '36ec03db2a4dc7d48a391f4affee5c00ba2b5916ea5822d636f252b35ad16362',
       'GROUP_GRANT', 'REMOVE', authrt_cd, 'OPERATION', authrt_grnt_cd,
       'grant', authrt_grnt_cd, NULL, 'D9 1단계(MF-082): 퇴역 시연 권한 WORKFLOW_READ 배정 회수', 'SYSTEM', (now() AT TIME ZONE 'Asia/Seoul')
  FROM revoked_workflow_op;
