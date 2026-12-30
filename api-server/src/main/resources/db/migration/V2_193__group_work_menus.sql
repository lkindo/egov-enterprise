-- 나의 업무의 메뉴를 업무·일정, 결재·보고, 회의·문서, 알림·찾기 묶음 아래로 옮긴다(ADR-0091).
-- 메뉴 번호와 주소, 기능 권한은 그대로다. 묶음의 번호를 정해 두어 어느 환경에서나 같은 아이콘을 쓴다.
-- 나의 업무가 기본 메뉴 13개의 이름·주소·순서 그대로일 때만 옮긴다. 기관이 더하거나 빼거나 바꾼 배치는 통째로 둔다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
LOCK TABLE tb_menu_info, tb_authrt_grnt_map, tb_authrt_chg_hstry IN SHARE ROW EXCLUSIVE MODE NOWAIT;

DO $work_groups$
DECLARE
    work_area CONSTANT bigint := 1000000;
    layout CONSTANT jsonb := '[
        {"parent": 1070000, "menu": "업무 관리", "route": "/smart-toolkit/dept-job", "prev": 1, "ordr": 1},
        {"parent": 1070000, "menu": "업무 요청", "route": "/requests", "prev": 2, "ordr": 2},
        {"parent": 1070000, "menu": "일정", "route": "/smart-toolkit/schedule", "prev": 3, "ordr": 3},
        {"parent": 1070000, "menu": "회의실·차량 예약", "route": "/reservations", "prev": 4, "ordr": 4},
        {"parent": 1080000, "menu": "내 결재함", "route": "/approvals", "prev": 5, "ordr": 1},
        {"parent": 1080000, "menu": "업무 보고", "route": "/smart-toolkit/work-report", "prev": 6, "ordr": 2},
        {"parent": 1080000, "menu": "메모보고 관리", "route": "/admin/operation/memo-reports", "prev": 7, "ordr": 3},
        {"parent": 1080000, "menu": "보고함", "route": "/reports", "prev": 8, "ordr": 4},
        {"parent": 1090000, "menu": "회의록", "route": "/meetings", "prev": 12, "ordr": 1},
        {"parent": 1090000, "menu": "문서함", "route": "/documents", "prev": 13, "ordr": 2},
        {"parent": 1100000, "menu": "알림 센터", "route": "/admin/notifications", "prev": 9, "ordr": 1},
        {"parent": 1100000, "menu": "내 스크랩", "route": "/admin/collaboration/scraps", "prev": 10, "ordr": 2},
        {"parent": 1100000, "menu": "통합 검색", "route": "/search", "prev": 11, "ordr": 3}
    ]';
    catalog_version text;
BEGIN
    -- 꺼 둔 메뉴도 견준다. 하위가 있는 메뉴를 옮기면 메뉴가 네 단계가 되므로, 켜졌는지와 관계없이 그런 배치는 두고 간다.
    IF NOT EXISTS (
            SELECT 1 FROM tb_menu_info
             WHERE menu_sn = work_area AND menu_nm = '나의 업무' AND up_menu_sn IS NULL AND use_yn = 'Y' AND del_yn = 'N')
       OR EXISTS (SELECT 1 FROM tb_menu_info WHERE menu_sn IN (1070000, 1080000, 1090000, 1100000))
       OR (SELECT count(*) <> 13 OR count(DISTINCT l.menu) <> 13
             FROM tb_menu_info m
             LEFT JOIN jsonb_to_recordset(layout) AS l(menu text, route text, prev int)
               ON l.menu = m.menu_nm AND l.route = m.modern_route AND l.prev = m.menu_ordr
              AND NOT EXISTS (SELECT 1 FROM tb_menu_info child WHERE child.up_menu_sn = m.menu_sn)
            WHERE m.up_menu_sn = work_area AND m.del_yn = 'N')
    THEN
        RAISE NOTICE 'V2_193: 나의 업무의 배치가 기본과 달라 묶음을 만들지 않습니다.';
        RETURN;
    END IF;

    SELECT plcy_ver_no INTO STRICT catalog_version FROM tb_authrt_chg_hstry
     WHERE chg_artcl_nm = 'legacy_authorization_contract' AND chg_type_cd = 'UPDATE';

    INSERT INTO tb_menu_info(menu_sn, menu_nm, menu_ordr, menu_expln, up_menu_sn, modern_route, use_yn, del_yn,
        frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)
    SELECT g.menu_sn, g.menu_nm, g.menu_ordr, g.menu_expln, work_area, NULL, 'Y', 'N',
           'SYSTEM', now() AT TIME ZONE 'Asia/Seoul', 'SYSTEM', now() AT TIME ZONE 'Asia/Seoul'
      FROM (VALUES
        (1070000::bigint, 1, '업무·일정', '부서 업무와 요청, 일정, 예약'),
        (1080000::bigint, 2, '결재·보고', '결재와 업무 보고, 메모 보고'),
        (1090000::bigint, 3, '회의·문서', '회의록과 부서 문서'),
        (1100000::bigint, 4, '알림·찾기', '알림과 스크랩, 통합 검색')
      ) AS g(menu_sn, menu_ordr, menu_nm, menu_expln);

    UPDATE tb_menu_info m
       SET up_menu_sn = l.parent, menu_ordr = l.ordr, version = m.version + 1,
           last_mdfr_id = 'SYSTEM', mdfcn_dt = now() AT TIME ZONE 'Asia/Seoul'
      FROM jsonb_to_recordset(layout) AS l(parent bigint, menu text, route text, ordr int)
     WHERE m.up_menu_sn = work_area AND m.menu_nm = l.menu AND m.modern_route = l.route AND m.del_yn = 'N';

    -- 묶음은 그 아래 메뉴를 하나라도 보는 그룹에 배정한다. 나의 업무를 보는지는 따지지 않는다 — 여러 그룹에 든 사람은
    -- 나의 업무와 메뉴를 서로 다른 그룹에서 받기도 해서, 따지면 보이던 메뉴가 사라진다.
    WITH added AS (
        INSERT INTO tb_authrt_grnt_map(authrt_cd, authrt_type_cd, authrt_grnt_cd, frst_rgtr_id, crt_dt, last_mdfr_id, mdfcn_dt)
        SELECT DISTINCT g.authrt_cd, 'NAVIGATION', m.up_menu_sn::text, 'SYSTEM', now() AT TIME ZONE 'Asia/Seoul',
               'SYSTEM', now() AT TIME ZONE 'Asia/Seoul'
          FROM tb_authrt_grnt_map g
          JOIN tb_menu_info m ON m.menu_sn::text = g.authrt_grnt_cd
         WHERE g.authrt_type_cd = 'NAVIGATION' AND m.up_menu_sn IN (1070000, 1080000, 1090000, 1100000)
        RETURNING authrt_cd, authrt_grnt_cd
    ) INSERT INTO tb_authrt_chg_hstry(dmnd_idntfr, plcy_ver_no, chg_trgt_type_cd, chg_type_cd, authrt_cd,
        authrt_type_cd, authrt_grnt_cd, chg_artcl_nm, chg_bfr_cn, chg_aftr_cn, chg_rsn, frst_rgtr_id, crt_dt)
    SELECT 'migration:2.193', catalog_version, 'GROUP_GRANT', 'ADD', authrt_cd, 'NAVIGATION', authrt_grnt_cd,
        'grant', NULL, authrt_grnt_cd, 'ADR-0091: 나의 업무의 묶음 메뉴', 'SYSTEM',
        now() AT TIME ZONE 'Asia/Seoul' FROM added;
END $work_groups$;
