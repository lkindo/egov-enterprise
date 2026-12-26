-- 메뉴 번호는 설치마다 다르다. 상위 경로와 활성 형제 전체가 기본 배치인 구역만 옮긴다.
-- 비활성 메뉴는 그대로 두고 콘텐츠 운영의 숨긴 결재 양식 자리(5)도 비워 둔다.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
LOCK TABLE tb_menu_info IN SHARE ROW EXCLUSIVE MODE NOWAIT;

WITH sections(section_nm, section_ordr, section_route, area_nm, area_ordr) AS (
    VALUES
        ('나의 업무', 1, '/admin/work-hub', NULL, NULL),
        ('소통·지식', 2, NULL, NULL, NULL),
        ('메시지·연락처', 1, NULL, '소통·지식', 2),
        ('콘텐츠 운영', 3, NULL, '관리 센터', 4),
        ('업무 지원', 4, NULL, '관리 센터', 4),
        ('로그·모니터링', 7, NULL, '관리 센터', 4)
), layout(section_nm, old_ordr, new_ordr, menu_nm, route) AS (
    VALUES
        ('나의 업무', 1, 1, '업무 관리', '/smart-toolkit/dept-job'),
        ('나의 업무', 2, 3, '일정', '/smart-toolkit/schedule'),
        ('나의 업무', 3, 6, '업무 보고', '/smart-toolkit/work-report'),
        ('나의 업무', 4, 5, '내 결재함', '/approvals'),
        ('나의 업무', 5, 10, '내 스크랩', '/admin/collaboration/scraps'),
        ('나의 업무', 6, 9, '알림 센터', '/admin/notifications'),
        ('나의 업무', 7, 11, '통합 검색', '/search'),
        ('나의 업무', 8, 7, '메모보고 관리', '/admin/operation/memo-reports'),
        ('나의 업무', 9, 4, '회의실·차량 예약', '/reservations'),
        ('나의 업무', 10, 8, '보고함', '/reports'),
        ('나의 업무', 11, 2, '업무 요청', '/requests'),
        ('메시지·연락처', 1, 4, '문자메시지', '/admin/uss/ion/sms'),
        ('메시지·연락처', 2, 2, '메일발송', '/admin/collaboration/mail-send'),
        ('메시지·연락처', 3, 3, '메일 발송 이력', '/admin/collaboration/mail-history'),
        ('메시지·연락처', 4, 1, '쪽지함', '/note'),
        ('메시지·연락처', 5, 5, '주소록', '/admin/collaboration/address-book'),
        ('소통·지식', 1, 1, '메시지·연락처', NULL),
        ('소통·지식', 2, 2, '커뮤니티', '/admin/help?tab=COMMUNITY'),
        ('소통·지식', 3, 3, '엔터프라이즈 위키', '/admin/help/faq?tab=WIKI'),
        ('소통·지식', 4, 6, '온라인 매뉴얼 관리', '/admin/uss/olh/online-manual'),
        ('소통·지식', 5, 4, '자주 묻는 질문', '/admin/help/faq?tab=FAQ'),
        ('소통·지식', 6, 5, '질의응답', '/admin/help/faq?tab=QNA'),
        ('콘텐츠 운영', 1, 1, '게시판 관리', '/admin/community/boards/master'),
        ('콘텐츠 운영', 2, 2, '템플릿관리', '/admin/community/templates'),
        ('콘텐츠 운영', 3, 3, '댓글 및 평가 관리', '/admin/system/comments'),
        ('콘텐츠 운영', 4, 6, '도움말 콘텐츠 관리', '/admin/system/hpcm'),
        ('콘텐츠 운영', 6, 4, '콘텐츠 페이지', '/admin/system/content-pages'),
        ('업무 지원', 1, 2, '행사 외부인사 관리', '/admin/operation/external-hr'),
        ('업무 지원', 2, 5, '포상 기록 관리', '/admin/operation/rewards'),
        ('업무 지원', 3, 1, '행사 정보 관리', '/admin/operation/events'),
        ('업무 지원', 4, 3, '예약 자원 관리', '/admin/operation/resources'),
        ('업무 지원', 5, 4, '요청 창구 관리', '/admin/operation/request-desks'),
        ('로그·모니터링', 1, 3, '보안 감사 로그', '/admin/system/monitoring/hub?tab=security'),
        ('로그·모니터링', 2, 6, '시스템 감사 로그', '/admin/system/monitoring/hub?tab=system'),
        ('로그·모니터링', 3, 2, '시스템 상태 모니터링', '/admin/system/monitoring/hub?tab=observability'),
        ('로그·모니터링', 4, 4, '로그인 로그', '/admin/system/logs/login'),
        ('로그·모니터링', 5, 9, '시스템 로그', '/admin/system/logs/system'),
        ('로그·모니터링', 6, 1, '로그 통합 대시보드', '/admin/system/logs'),
        ('로그·모니터링', 7, 8, '웹 로그', '/admin/system/logs/web'),
        ('로그·모니터링', 8, 7, '사용자 로그', '/admin/system/logs/user'),
        ('로그·모니터링', 9, 5, '개인정보 조회 로그', '/admin/system/logs/privacy')
), parents AS (
    SELECT p.menu_sn, s.section_nm, count(*) OVER (PARTITION BY s.section_nm) AS matches
      FROM sections s
      JOIN tb_menu_info p ON p.menu_nm = s.section_nm AND p.menu_ordr = s.section_ordr
          AND p.modern_route IS NOT DISTINCT FROM s.section_route AND p.use_yn = 'Y' AND p.del_yn = 'N'
      LEFT JOIN tb_menu_info a ON a.menu_sn = p.up_menu_sn
     WHERE (s.area_nm IS NULL AND p.up_menu_sn IS NULL)
        OR (a.menu_nm = s.area_nm AND a.menu_ordr = s.area_ordr AND a.up_menu_sn IS NULL
            AND a.modern_route IS NULL AND a.use_yn = 'Y' AND a.del_yn = 'N')
), siblings AS (
    SELECT m.menu_sn, m.up_menu_sn, p.section_nm, m.menu_ordr, l.old_ordr, l.new_ordr
      FROM parents p
      JOIN tb_menu_info m ON m.up_menu_sn = p.menu_sn AND m.use_yn = 'Y' AND m.del_yn = 'N'
      LEFT JOIN layout l ON l.section_nm = p.section_nm AND l.old_ordr = m.menu_ordr
          AND l.menu_nm = m.menu_nm AND l.route IS NOT DISTINCT FROM m.modern_route
     WHERE p.matches = 1
), unchanged AS (
    SELECT up_menu_sn
      FROM siblings s
     GROUP BY up_menu_sn, section_nm
    HAVING count(*) = count(DISTINCT old_ordr)
       AND count(*) = (SELECT count(*) FROM layout l WHERE l.section_nm = s.section_nm)
)
UPDATE tb_menu_info m
   SET menu_ordr = s.new_ordr, last_mdfr_id = 'SYSTEM', mdfcn_dt = CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Seoul'
  FROM siblings s JOIN unchanged u ON u.up_menu_sn = s.up_menu_sn
 WHERE m.menu_sn = s.menu_sn AND s.menu_ordr <> s.new_ordr;
