package nuri.business.service.file;

import lombok.extern.slf4j.Slf4j;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.community.CommunityBoardAccessPort;
import org.jspecify.annotations.Nullable;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * {@link AttachmentReferenceResolver} 의 JDBC 구현. 기능별 {@link AttachmentSourceContributor}가
 * 제공한 참조 규칙만 순회하며 참조 행의 존재와 열람 근거를 집계한다.
 *
 * <p>[네이티브 SQL 인 이유] 참조원은 business-core/business-app의 여러 기능에 흩어져 있다.
 * JPA 로 묶으려면 core 가 app 엔티티를 알아야 해 모듈 방향성이 역전된다. 인가 판정 한 곳을 위해
 * 의존 방향을 뒤집는 대신 물리 테이블을 직접 조회한다. 규칙 소유권은 각 기능 contributor에 두고,
 * 그 매핑은 {@code AttachmentSourceRegistryLinterTest} 로 검증한다. 따라서 base projection에서 기능이
 * 빠지면 해당 참조원도 함께 빠져 존재하지 않는 테이블을 조회하지 않는다.
 *
 * <p><b>[fail-closed]</b> 조회 실패(테이블 부재·권한 등)는 별도 실패 상태로 집계한다.
 * 이미 다른 참조원에서 소유·공유 근거를 확인했더라도 실패 상태가 그 근거보다 우선한다 —
 * 인가 판정에서 모르는 것은 허용이 아니다.
 */
@Slf4j
@Component
public class JdbcAttachmentReferenceResolver implements AttachmentReferenceResolver {

    private final JdbcTemplate jdbcTemplate;
    private final List<AttachmentSource> sources;
    private final CommunityBoardAccessPort communityAccess;

    /** 게시 기간 판정의 시간대 — 본문 판정(BoardPolicySupport)과 같은 Asia/Seoul 이다. */
    private static final ZoneId SERVICE_ZONE = ZoneId.of("Asia/Seoul");

    /**
     * 게시 기간 판정의 시계(ADR-0040 결정 3). 생성자 인자가 아니다 — Clock 빈이 없다. 본문·첨부 대조 시험이 같은 고정 시계를
     * 두 판정에 건다.
     */
    private Clock clock = Clock.system(SERVICE_ZONE);

    /** 날짜 경계 대조 시험에서 본문 판정과 같은 고정 시계를 건다. */
    void useClock(Clock clock) {
        this.clock = java.util.Objects.requireNonNull(clock, "clock");
    }

    public JdbcAttachmentReferenceResolver(
            JdbcTemplate jdbcTemplate,
            List<AttachmentSourceContributor> contributors) {
        this(jdbcTemplate, contributors, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public JdbcAttachmentReferenceResolver(JdbcTemplate jdbcTemplate,
            List<AttachmentSourceContributor> contributors,
            @Nullable CommunityBoardAccessPort communityAccess) {
        this.jdbcTemplate = jdbcTemplate;
        this.communityAccess = communityAccess;
        this.sources = contributors.stream()
                .flatMap(contributor -> contributor.sources().stream())
                .sorted(Comparator.comparing(AttachmentSource::table))
                .toList();
        if (sources.isEmpty()) {
            throw new IllegalStateException("첨부 참조원 contributor가 하나도 등록되지 않았다.");
        }
        Set<String> distinctTables = sources.stream()
                .map(AttachmentSource::table)
                .collect(Collectors.toSet());
        if (distinctTables.size() != sources.size()) {
            throw new IllegalStateException("첨부 참조원 table이 중복 등록됐다.");
        }
    }

    @Override
    public Grants resolve(Long atchFileSn, String loginId, String esntlId) {
        boolean shared = false;
        boolean owner = false;
        boolean personal = false;
        boolean personalOwner = false;
        boolean personalReader = false;
        boolean resolutionFailed = false;
        boolean readDenied = false;
        boolean adminDeleteDenied = false;
        boolean referenced = false;
        boolean personalRead = false;
        boolean nonPersonalRead = false;
        boolean fileAdmin = SecurityUtil.hasPermission("FILE_READ_ALL");

        for (AttachmentSource source : sources) {
            if (source.sensitivity() == AttachmentSource.Sensitivity.DERIVED) {
                // 파생 로그는 어떤 근거도 만들지 않는다 — 조회 자체를 생략한다.
                continue;
            }
            try {
                SourceHit hit = query(source, atchFileSn, loginId, esntlId);
                referenced |= hit.referenced();
                // 일정 본문·결재 임시저장을 읽지 못하면 다른 공유 참조나 FILE_READ_ALL로 첨부만 열 수 없다.
                // 삭제에는 이 제한을 적용하지 않으므로 owner와 별도로 집계한다.
                readDenied |= (source == AttachmentSource.SCHEDULE || source == AttachmentSource.APPROVAL_DRAFT)
                        && hit.referenced() && !hit.shared() && !hit.owner();
                // 결재 임시저장의 첨부는 기안자만 하나씩 뺀다 — 관리자 삭제 근거도 되지 않는다(V2_151, H3).
                adminDeleteDenied |= source == AttachmentSource.APPROVAL_DRAFT && hit.referenced() && !hit.owner();
                shared |= hit.shared();
                owner |= hit.owner();
                boolean personalSource = source.sensitivity() == AttachmentSource.Sensitivity.PERSONAL;
                personal |= hit.referenced() && personalSource;
                personalOwner |= hit.owner() && personalSource;
                personalReader |= hit.reader() && personalSource;
                // 서로 다른 참조원의 당사자 근거와 기능 권한을 조합하지 않는다. 원래 소유 근거는 삭제 판정에 남긴다.
                if (hit.referenced() && hasBodyReadPermission(source, hit)) {
                    if (personalSource) {
                        personalRead |= hit.owner() || hit.reader();
                    } else {
                        nonPersonalRead |= hit.owner() || hit.shared() || fileAdmin;
                    }
                }
            } catch (DataAccessException ex) {
                log.error("[FileAccess] 참조원 조회 실패 — fail-closed 로 처리한다. source={} table={} atchFileSn={}",
                        source, source.table(), atchFileSn, ex);
                resolutionFailed = true;
                referenced = true; // 판정하지 못한 참조원은 가리키는 것으로 본다 — referenced(Long) 와 같다.
            }
        }
        return new Grants(shared, owner, personal, personalOwner, resolutionFailed, personalReader, readDenied,
                adminDeleteDenied, referenced, referenced && !(personal ? personalRead : nonPersonalRead));
    }

    /** 본문 상세 진입 권한. 조회 대행은 행 범위만 넓히며 기본 조회 권한을 대신하지 않는다. */
    private static boolean hasBodyReadPermission(AttachmentSource source, SourceHit hit) {
        return switch (source) {
            case BOARD -> SecurityUtil.hasPermission("BOARD_READ");
            case SCHEDULE -> SecurityUtil.hasPermission("SCHEDULE_READ");
            case DEPT_TASK -> SecurityUtil.hasPermission("DEPT_JOB_READ");
            case WORK_REPORT -> SecurityUtil.hasPermission("WORK_RPT_READ");
            case WORK_REQUEST -> SecurityUtil.hasPermission("TASK_DMND_READ");
            case MEETING -> SecurityUtil.hasPermission("MTG_READ");
            case DOCUMENT -> SecurityUtil.hasPermission("DOC_READ");
            case MEMO_REPORT -> SecurityUtil.hasPermission("MEMO_RPT_READ");
            case REWARD -> SecurityUtil.hasPermission("REWARD_READ");
            case APPROVAL, APPROVAL_REVISION -> SecurityUtil.hasPermission("APPROVAL_READ");
            case APPROVAL_DRAFT -> SecurityUtil.hasPermission("APPROVAL_CREATE");
            case SENT_MAIL -> SecurityUtil.hasPermission("MAIL_READ");
            case NOTE -> SecurityUtil.hasPermission("NOTE_READ");
            case POPUP -> SecurityUtil.hasPermission("POPUP_ADMIN_READ")
                    || (hit.shared() && SecurityUtil.hasPermission("POPUP_READ"));
            case BANNER -> SecurityUtil.hasPermission("BANNER_ADMIN_READ")
                    || (hit.shared() && SecurityUtil.hasPermission("BANNER_READ"));
            // 발행한 CMS 본문은 인증 사용자에게 공개한다. 일지에는 본문 조회 경로가 없다.
            case CMS_PAGE -> hit.shared();
            case DIARY, DATA_USE_STATS -> false;
        };
    }

    @Override
    public Set<Long> unreferenced(Set<Long> ids) {
        if (ids.isEmpty()) return Set.of();
        // 사용자 입력은 모두 바인딩한다. 참조원이 하나라도 실패하면 목록 전체가 실패한다.
        StringBuilder sql = new StringBuilder("SELECT m.atch_file_sn FROM tb_file_master m WHERE m.atch_file_sn IN (")
                .append(String.join(",", java.util.Collections.nCopies(ids.size(), "?"))).append(")");
        for (AttachmentSource source : sources) {
            if (source.sensitivity() != AttachmentSource.Sensitivity.DERIVED) {
                sql.append(" AND NOT EXISTS (SELECT 1 FROM ").append(source.table())
                        .append(" r WHERE ").append(source.masterLinkage()).append(")");
            }
        }
        return Set.copyOf(jdbcTemplate.queryForList(sql.toString(), Long.class, ids.toArray()));
    }

    @Override
    public boolean referenced(Long atchFileSn) {
        for (AttachmentSource source : sources) {
            if (source.sensitivity() == AttachmentSource.Sensitivity.DERIVED) {
                continue;
            }
            try {
                if (query(source, atchFileSn, null, null).referenced()) {
                    return true;
                }
            } catch (DataAccessException ex) {
                log.error("[FileAccess] 참조원 조회 실패 — 참조가 있는 것으로 본다. source={} table={} atchFileSn={}",
                        source, source.table(), atchFileSn, ex);
                return true;
            }
        }
        return false;
    }

    @Override
    public boolean frozen(Long atchFileSn) {
        for (AttachmentSource source : sources) {
            try {
                if (source == AttachmentSource.MEMO_REPORT) {
                    // 지시 시점의 본문과 첨부를 함께 보존한다. 공백 판정은 MemoReportService.hasInstruction과 같다.
                    if (jdbcTemplate.query("SELECT drctn_mttr FROM tb_memo_rpt_info WHERE atch_file_sn = ?",
                            (rs, row) -> StringUtils.hasText(rs.getString(1)), atchFileSn).contains(true)) {
                        return true;
                    }
                } else if (source == AttachmentSource.WORK_REPORT) {
                    // 묶음에 파일을 더하면 보고를 고치는 절차 없이 받은 사람에게 열리고, 의견이 가리키던 첨부도 달라진다.
                    if (sentWorkReport(atchFileSn)) {
                        return true;
                    }
                } else if ((source == AttachmentSource.APPROVAL || source == AttachmentSource.APPROVAL_REVISION
                        || source == AttachmentSource.WORK_REQUEST || source == AttachmentSource.MEETING || source == AttachmentSource.DOCUMENT)
                        && query(source, atchFileSn, null, null).referenced()) {
                    return true;
                }
            } catch (DataAccessException ex) {
                log.error("[FileAccess] 참조원 조회 실패 — 묶음을 바꿀 수 없는 것으로 본다. source={} table={} atchFileSn={}",
                        source, source.table(), atchFileSn, ex);
                return true;
            }
        }
        return false;
    }

    @Override
    public boolean exclusive(Long atchFileSn) {
        try {
            // 저마다 다른 선택 기능이라 일부만 있는 구성에서도 저마다 판정한다.
            if (sources.contains(AttachmentSource.WORK_REPORT) && sentWorkReport(atchFileSn)) return true;
            for (AttachmentSource source : List.of(AttachmentSource.WORK_REQUEST, AttachmentSource.MEETING, AttachmentSource.DOCUMENT)) {
                if (sources.contains(source) && query(source, atchFileSn, null, null).referenced()) return true;
            }
            return false;
        } catch (DataAccessException ex) {
            log.error("[FileAccess] 참조원 조회 실패 — 다른 업무에 붙일 수 없는 묶음으로 본다. atchFileSn={}", atchFileSn, ex);
            return true;
        }
    }

    /** 받는 사람이 있는 보고의 묶음인가. 받은 사람의 계정이 지워져도 보낸 보고다. */
    private boolean sentWorkReport(Long atchFileSn) {
        return !jdbcTemplate.queryForList("SELECT r.rcvr_sn FROM tb_rpt_info i JOIN tb_rpt_rcvr r ON r.rptp_sn = i.rptp_sn"
                + " WHERE i.atch_file_sn = ?", Long.class, atchFileSn).isEmpty();
    }

    private SourceHit query(AttachmentSource source, Long atchFileSn, String loginId, String esntlId) {
        if (source == AttachmentSource.BOARD) return queryBoard(atchFileSn, loginId, esntlId);
        if (source == AttachmentSource.SCHEDULE) return querySchedule(atchFileSn, loginId, esntlId);
        if (source == AttachmentSource.CMS_PAGE) return queryCmsPage(atchFileSn);
        if (source == AttachmentSource.DEPT_TASK) return queryDeptTask(atchFileSn, loginId, esntlId);
        if (source == AttachmentSource.POPUP) return queryPopup(atchFileSn, loginId);
        if (source == AttachmentSource.BANNER) return queryBanner(atchFileSn, loginId);
        if (source == AttachmentSource.APPROVAL) return queryApproval(atchFileSn, esntlId);
        if (source == AttachmentSource.APPROVAL_REVISION) return queryApprovalRevision(atchFileSn, esntlId);
        if (source == AttachmentSource.APPROVAL_DRAFT) return queryApprovalDraft(atchFileSn, esntlId);
        List<Object> params = new ArrayList<>();

        String sharedExpr = source.sharedPredicate() != null ? source.sharedPredicate() : "1 = 0";

        StringBuilder ownerExpr = new StringBuilder();
        if (source.ownerByLoginIdPredicate() != null && loginId != null) {
            ownerExpr.append('(').append(source.ownerByLoginIdPredicate()).append(')');
            for (int i = 0; i < countPlaceholders(source.ownerByLoginIdPredicate()); i++) {
                params.add(loginId);
            }
        }
        if (source.ownerByEsntlIdPredicate() != null && esntlId != null) {
            if (ownerExpr.length() > 0) {
                ownerExpr.append(" OR ");
            }
            ownerExpr.append('(').append(source.ownerByEsntlIdPredicate()).append(')');
            // NOTE 의 esntlId 술어는 발신/수신 두 EXISTS 로 이뤄져 파라미터를 2개 요구한다.
            for (int i = 0; i < countPlaceholders(source.ownerByEsntlIdPredicate()); i++) {
                params.add(esntlId);
            }
        }
        if (ownerExpr.length() == 0) {
            ownerExpr.append("1 = 0");
        }

        // 열람 전용 당사자(메모보고 수신자 등). SELECT 절 순서대로 소유 술어 뒤에 바인딩한다.
        String readerExpr = "1 = 0";
        if (source.readerByEsntlIdPredicate() != null && esntlId != null) {
            readerExpr = "(" + source.readerByEsntlIdPredicate() + ")";
            for (int i = 0; i < countPlaceholders(source.readerByEsntlIdPredicate()); i++) {
                params.add(esntlId);
            }
        }

        // SELECT 절의 ? 가 WHERE 절보다 앞서므로 연결 값은 마지막에 바인딩한다.
        // 연결 술어는 참조원마다 다르다(POPUP 은 URL 비교라 값이 2개이고 저장 형태로 완성해 넘긴다).
        params.addAll(source.linkageParameters(atchFileSn));

        // 행마다 근거를 먼저 표시하고 바깥에서 센다. 술어에 EXISTS 가 들어 있고, SQL Server 는 집계 함수 안의 하위 조회를 받지 않는다(130).
        // 자리표시자 순서(공유·소유·열람 술어, 연결 술어)는 그대로다.
        String sql = "SELECT COUNT(*) AS ref_cnt, SUM(r.shared_flag) AS shared_cnt, SUM(r.owner_flag) AS owner_cnt,"
                + " SUM(r.reader_flag) AS reader_cnt FROM (SELECT"
                + " CASE WHEN " + sharedExpr + " THEN 1 ELSE 0 END AS shared_flag,"
                + " CASE WHEN " + ownerExpr + " THEN 1 ELSE 0 END AS owner_flag,"
                + " CASE WHEN " + readerExpr + " THEN 1 ELSE 0 END AS reader_flag"
                + " FROM " + source.table()
                + " WHERE " + source.linkagePredicate() + ") r";

        return jdbcTemplate.queryForObject(sql, (rs, rowNum) -> new SourceHit(
                rs.getLong("ref_cnt") > 0,
                rs.getLong("shared_cnt") > 0,
                rs.getLong("owner_cnt") > 0,
                rs.getLong("reader_cnt") > 0), params.toArray());
    }

    /**
     * The referenced board's community gate applies before either owner or public-post reachability.
     *
     * <p>공유 근거는 <b>게시글과 게시판이 모두 사용 중일 때만</b> 생긴다(GAP-DOMAIN-001 ②). 게시글·게시판 삭제는
     * {@code use_yn='N'} 논리 삭제라 참조 행이 남으므로, 이 조건이 없으면 화면에서 사라진 공개 글의 첨부를 번호만 알면 인증 사용자
     * 누구나 내려받는다. 판정할 수 없는 값({@code NULL})은 사용 중으로 보지 않는다. 글이 삭제돼도 작성자의 소유 근거는 남는다.
     *
     * <p>게시 종료일이 지난 글, 게시 시작일 전인 예약 글, 사용 안 함 게시판의 글은 본문처럼 조회 대행 권한({@code BOARD_READ_ALL})
     * 보유자에게만 공유 근거가 된다(ADR-0040 — 사용 안 함은 결정 1, 예약 글은 결정 3). 이 권한은 비밀글·글의 논리 삭제를 면제하지
     * 않는다 — 그 관리자 경로는 {@code FILE_READ_ALL} 하나다. 기준일은 본문({@code BoardPolicySupport})과 같은 Asia/Seoul 오늘을
     * 이 조회에서 한 번 계산하며, 두 판정의 일치는 {@code BoardAttachmentAccessTest} 가 대조한다.
     *
     * <p>사용 안 함 게시판에서는 {@code BOARD_READ_ALL} 이 없는 작성자의 소유 근거도 닫는다 — 이용자에게 읽기·쓰기를 모두 닫고
     * 작성자 본인의 정리도 허용하지 않는다(ADR-0040 결정 1, D1 기각 ②). 이 권한을 가진 작성자는 소유 근거가 남는다. 예약 글은 소유 근거가 그대로라 작성자가 자기 첨부를 받는다(본문과 같다). 소유 근거는
     * 첨부 열람과 삭제(FileAccessPolicy) 양쪽의 근거다.
     */
    private SourceHit queryBoard(Long fileId, String loginId, String esntlId) {
        String today = LocalDate.ofInstant(clock.instant(), SERVICE_ZONE).format(DateTimeFormatter.BASIC_ISO_DATE);
        boolean readAll = SecurityUtil.hasPermission("BOARD_READ_ALL");
        var references = jdbcTemplate.query("""
                SELECT b.frst_rgtr_id,b.user_id,b.scrt_yn,b.use_yn AS post_use_yn,b.pst_bgng_ymd,b.pst_end_ymd,
                       m.bbs_id AS master_id,m.cmnty_sn,m.use_yn AS master_use_yn
                  FROM tb_bbs_item b LEFT JOIN tb_bbs_master m ON m.bbs_id=b.bbs_id
                 WHERE b.atch_file_sn=?
                """, (rs,n) -> new BoardReference(rs.getString("frst_rgtr_id"),rs.getString("user_id"),
                    rs.getString("scrt_yn"),rs.getString("master_id"),rs.getObject("cmnty_sn",Long.class),
                    "Y".equals(rs.getString("post_use_yn")), "Y".equals(rs.getString("master_use_yn")),
                    postingOpen(rs.getString("pst_end_ymd"), today),
                    postingStarted(rs.getString("pst_bgng_ymd"), today)),fileId);
        boolean shared=false, owner=false;
        for (var reference: references) {
            if (reference.masterId()==null) throw new org.springframework.dao.DataRetrievalFailureException("Referenced board master missing");
            boolean communityAllowed=reference.communityId()==null
                    || readAll
                    || (communityAccess!=null && esntlId!=null && communityAccess.isApprovedMember(reference.communityId(),esntlId));
            if (communityAllowed) {
                shared |= reference.postActive() && (reference.boardInUse() || readAll)
                        && (reference.postingOpen() || readAll)
                        && (reference.postingStarted() || readAll)
                        && !"Y".equals(reference.secret());
                owner |= (reference.boardInUse() || readAll)
                        && ((loginId!=null && loginId.equals(reference.registrar())) || (esntlId!=null && esntlId.equals(reference.userId())));
            }
        }
        return new SourceHit(!references.isEmpty(),shared,owner,false);
    }

    /** 게시 종료일(yyyyMMdd)이 비었거나 기준일 이후인가. 사전순 비교가 날짜 비교와 같다(BoardPredicate 와 같은 규칙). */
    private static boolean postingOpen(String pstEndYmd, String today) {
        return pstEndYmd == null || pstEndYmd.isEmpty() || pstEndYmd.compareTo(today) >= 0;
    }

    /** 게시 시작일(yyyyMMdd)이 비었거나 기준일 이전·당일인가(시작일 전이면 예약 글). BoardPredicate 와 같은 사전순 규칙이다. */
    private static boolean postingStarted(String pstBgngYmd, String today) {
        return pstBgngYmd == null || pstBgngYmd.isEmpty() || pstBgngYmd.compareTo(today) <= 0;
    }

    private record BoardReference(String registrar,String userId,String secret,String masterId,Long communityId,
            boolean postActive, boolean boardInUse, boolean postingOpen, boolean postingStarted) {}

    /**
     * ScheduleService#getSchedule와 같은 열람 조건. core가 선택 기능의 엔티티에 의존하지 않도록
     * 등록된 참조원만 SQL로 읽고, 본문/첨부의 일치는 ScheduleAttachmentAccessTest로 대조한다.
     * 같은 부서·전체 열람 권한·참석자는 공유 근거이며 소유(삭제) 근거로 승격하지 않는다.
     */
    private SourceHit querySchedule(Long fileId, String loginId, String esntlId) {
        var references = jdbcTemplate.query("""
                SELECT CASE WHEN s.psn_se_cd IS NULL OR s.psn_se_cd = '1' THEN s.frst_rgtr_id END AS frst_rgtr_id,
                       s.schdl_se_cd, s.schdl_dept_id, u.ognz_id, a.user_insd_idntfr
                  FROM tb_schdl_info s LEFT JOIN tb_user_info u ON u.user_id = ?
                  LEFT JOIN tb_schdl_atd a ON a.schdl_sn = s.schdl_sn AND a.user_insd_idntfr = ?
                 WHERE s.atch_file_sn = ?
                """, (rs, rowNum) -> new ScheduleReference(rs.getString("frst_rgtr_id"),
                    rs.getString("schdl_se_cd"), rs.getString("schdl_dept_id"), rs.getString("ognz_id"),
                    rs.getString("user_insd_idntfr") != null),
                loginId, esntlId, fileId);
        boolean readAll = SecurityUtil.hasPermission("SCHEDULE_READ_ALL");
        boolean shared = false, owner = false;
        for (var reference : references) {
            // 기존 본문 정책은 사용자 없음·소속 미배정(null/blank)을 기본조직으로 취급한다.
            String department = reference.userDepartment();
            if (department == null || department.isBlank()) department = "ORGNZT_0000000000000";
            shared |= readAll || (loginId != null && !loginId.isBlank()
                    && "1".equals(reference.sharing()) && department.equals(reference.department()));
            // [V2_152] 전사 일정은 로그인 사용자 모두에게 공유된다(ScheduleService#getSchedule 과 같다).
            shared |= loginId != null && !loginId.isBlank() && "3".equals(reference.sharing());
            // 참석자는 개인 일정이라도 본문을 보므로 첨부도 연다.
            shared |= reference.attends();
            owner |= loginId != null && loginId.equals(reference.registrar());
        }
        return new SourceHit(!references.isEmpty(), shared, owner, false);
    }

    /**
     * 콘텐츠 페이지 이미지(ADR-0039). 페이지의 현재 게시본이 이 첨부를 쓰면 로그인 사용자에게 공유하고, 그 밖에는 콘텐츠 관리 조회
     * 권한자에게만 공유한다(다른 편집자의 초안 미리보기). 소유·열람 거부 근거는 만들지 않는다.
     *
     * <p>열람 판정은 묶음 단위인데 페이지가 쓰는 것은 그 묶음의 파일 한 건이다. 업로더가 일반 파일 API 로 같은 묶음에 파일을
     * 덧붙이면 그 묶음은 로그인 사용자 공유를 잃는다 — 이미지 검사를 거치지 않은 파일을 모두에게 열지 않는다(fail-closed).
     */
    private SourceHit queryCmsPage(Long fileId) {
        List<Boolean> published = jdbcTemplate.query("""
                SELECT CASE WHEN EXISTS (SELECT 1 FROM tb_cms_conts c
                                 JOIN tb_cms_conts_rvsn_file rf ON rf.conts_rvsn_sn = c.conts_rvsn_sn
                                WHERE c.conts_sn = f.conts_sn AND c.kpng_yn = 'N' AND rf.conts_file_sn = f.conts_file_sn)
                       AND NOT EXISTS (SELECT 1 FROM tb_file_detail d
                                        WHERE d.atch_file_sn = f.atch_file_sn AND d.atch_file_seq <> f.atch_file_seq)
                       THEN 1 ELSE 0 END AS published
                  FROM tb_cms_conts_file f
                 WHERE f.atch_file_sn = ?
                """, (rs, rowNum) -> rs.getBoolean("published"), fileId);
        if (published.isEmpty()) {
            return new SourceHit(false, false, false, false);
        }
        boolean shared = Boolean.TRUE.equals(published.get(0))
                || SecurityUtil.hasPermission("CMS_ADMIN_READ");
        return new SourceHit(true, shared, false, false);
    }

    private record ScheduleReference(String registrar, String sharing, String department, String userDepartment,
            boolean attends) {}

    private record DeptTaskReference(String registrar, String assignee, String boxDepartment, String userDepartment) {}

    private record PopupReference(String registrar, String notice, LocalDate start, LocalDate end) {}

    private record BannerReference(String registrar, String reflected) {}

    /**
     * DeptJobService 의 상세 열람·수정과 같은 조건이다. 공유는 등록자·담당자·업무함과 같은 부서·전체 수정 권한자이고, 업무함이 없는
     * 업무는 부서를 알 수 없어 같은 부서 근거가 없다. 소유(삭제 근거)는 담당자이고 공석이면 등록자다 — 담당자를 둔 뒤의 등록자는
     * 내용을 고칠 수 없으므로 열람만 한다. FILE_READ_ALL 우회는 그대로 둔다(readDenied 를 만들지 않는다).
     */
    private SourceHit queryDeptTask(Long fileId, String loginId, String esntlId) {
        var references = jdbcTemplate.query("""
                SELECT t.frst_rgtr_id, t.pic_id, b.dept_id, u.ognz_id
                  FROM tb_dept_task_info t
                  LEFT JOIN tb_dept_job_bx b ON b.dept_task_box_sn = t.dept_task_box_sn
                  LEFT JOIN tb_user_info u ON u.esntl_id = ?
                 WHERE t.atch_file_sn = ?
                """, (rs, rowNum) -> new DeptTaskReference(rs.getString("frst_rgtr_id"), rs.getString("pic_id"),
                    rs.getString("dept_id"), rs.getString("ognz_id")), esntlId, fileId);
        boolean admin = SecurityUtil.hasPermission("DEPT_JOB_UPDATE_ALL");
        boolean shared = false, owner = false;
        for (var reference : references) {
            boolean registrar = loginId != null && loginId.equals(reference.registrar());
            boolean unassigned = reference.assignee() == null || reference.assignee().isBlank();
            boolean assignee = unassigned ? registrar : esntlId != null && esntlId.equals(reference.assignee());
            boolean sameDepartment = reference.boxDepartment() != null
                    && reference.boxDepartment().equals(reference.userDepartment());
            shared |= admin || registrar || assignee || sameDepartment;
            owner |= assignee;
        }
        return new SourceHit(!references.isEmpty(), shared, owner, false);
    }

    /**
     * 사용자 화면이 보는 범위(Popup#isPublishedOn)와 같다. 게시 중이 아니면 등록자와 관리 조회 권한자만 연다. POPUP_READ 는 일반
     * 사용자 기본 권한이라 이 근거로 쓰면 초안이 그대로 열린다. core 는 선택 기능의 엔티티에 의존하지 않으므로 SQL 로 읽는다.
     */
    private SourceHit queryPopup(Long fileId, String loginId) {
        var references = jdbcTemplate.query(
                "SELECT frst_rgtr_id, ntce_yn, ntce_bgnde, ntce_endde FROM tb_popup_info WHERE "
                        + AttachmentSource.POPUP.linkagePredicate(),
                (rs, rowNum) -> new PopupReference(rs.getString("frst_rgtr_id"), rs.getString("ntce_yn"),
                        rs.getObject("ntce_bgnde", LocalDate.class), rs.getObject("ntce_endde", LocalDate.class)),
                AttachmentSource.POPUP.linkageParameters(fileId).toArray());
        LocalDate today = LocalDate.ofInstant(clock.instant(), SERVICE_ZONE);
        boolean manager = SecurityUtil.hasPermission("POPUP_ADMIN_READ");
        boolean shared = false, owner = false;
        for (var reference : references) {
            shared |= manager || ("Y".equals(reference.notice()) && reference.start() != null && reference.end() != null
                    && !today.isBefore(reference.start()) && !today.isAfter(reference.end()));
            owner |= loginId != null && loginId.equals(reference.registrar());
        }
        return new SourceHit(!references.isEmpty(), shared, owner, false);
    }

    /** 사용자 화면이 보는 범위(반영한 배너)와 같다. BANNER_READ 는 일반 사용자 기본 권한이라 근거로 쓰지 않는다. */
    private SourceHit queryBanner(Long fileId, String loginId) {
        var references = jdbcTemplate.query("SELECT frst_rgtr_id, rflt_yn FROM tb_bnr_info WHERE atch_file_sn = ?",
                (rs, rowNum) -> new BannerReference(rs.getString("frst_rgtr_id"), rs.getString("rflt_yn")), fileId);
        boolean manager = SecurityUtil.hasPermission("BANNER_ADMIN_READ");
        boolean shared = false, owner = false;
        for (var reference : references) {
            shared |= manager || "Y".equals(reference.reflected());
            owner |= loginId != null && loginId.equals(reference.registrar());
        }
        return new SourceHit(!references.isEmpty(), shared, owner, false);
    }

    /**
     * 약식결재 문서의 지금 차수 첨부(V2_151). InformalSanctionService#getInformalSanction 의 상세 관문과 같은 조건이다 — 기안자는 소유,
     * 지금 차수 결재선의 원결재자·그 줄을 대신 결정한 대리결재자·참조자(모든 차수)·지금 유효한 대리결재자(진행 중 문서의 차례인 줄의
     * 원결재자가 오늘 부재 기간에 이 사람에게 결재를 맡겼다)는 열람 전용 당사자다. core 는 결재 엔티티에 의존하지 않으므로 SQL 로 읽고,
     * 본문/첨부의 일치는 결재 첨부 접근 시험이 대조한다. 오늘은 본문 판정과 같은 한국 날짜다.
     */
    private SourceHit queryApproval(Long fileId, String esntlId) {
        if (esntlId == null) {
            return referenceOnly("SELECT COUNT(*) FROM tb_ifml_atrz_info WHERE atch_file_sn = ?", fileId);
        }
        String today = LocalDate.ofInstant(clock.instant(), SERVICE_ZONE).format(DateTimeFormatter.BASIC_ISO_DATE);
        var references = jdbcTemplate.query("""
                SELECT s.aplcnt_id,
                       CASE WHEN EXISTS (SELECT 1 FROM tb_ifml_atrz_dtl d
                                          WHERE d.ifml_atrz_sn = s.ifml_atrz_sn AND d.atrz_cycl = s.atrz_cycl
                                            AND (d.user_id = ? OR d.sbt_aprvr_id = ?)) THEN 1 ELSE 0 END AS line_flag,
                       CASE WHEN EXISTS (SELECT 1 FROM tb_ifml_atrz_rfpr r
                                          WHERE r.ifml_atrz_sn = s.ifml_atrz_sn AND r.user_id = ?) THEN 1 ELSE 0 END AS reference_flag,
                       CASE WHEN s.aprv_yn = 'A' AND EXISTS (SELECT 1 FROM tb_ifml_atrz_dtl d
                                          JOIN tb_user_absn a ON a.user_id = d.user_id
                                          WHERE d.ifml_atrz_sn = s.ifml_atrz_sn AND d.atrz_cycl = s.atrz_cycl AND d.aprv_yn = 'A'
                                            AND a.user_absn_yn = 'Y' AND a.sbt_aprvr_id = ?
                                            AND a.absn_bgng_ymd <= ? AND a.absn_end_ymd >= ?) THEN 1 ELSE 0 END AS delegate_flag
                  FROM tb_ifml_atrz_info s
                 WHERE s.atch_file_sn = ?
                """, (rs, rowNum) -> new ApprovalReference(rs.getString("aplcnt_id"),
                    rs.getInt("line_flag") == 1 || rs.getInt("reference_flag") == 1 || rs.getInt("delegate_flag") == 1),
                esntlId, esntlId, esntlId, esntlId, today, today, fileId);
        return approvalHit(references, esntlId);
    }

    /**
     * 약식결재 차수 이력의 첨부(V2_151). 본문의 차수 공개와 같다 — 기안자는 소유, 그 차수의 결재선(원결재자·대리결재자)과 참조자는
     * 열람 전용 당사자다. 지금 차수의 대리결재 근거는 문서 머리({@link #queryApproval})가 같은 묶음으로 만든다.
     */
    private SourceHit queryApprovalRevision(Long fileId, String esntlId) {
        if (esntlId == null) {
            return referenceOnly("SELECT COUNT(*) FROM tb_ifml_atrz_hstry WHERE atch_file_sn = ?", fileId);
        }
        var references = jdbcTemplate.query("""
                SELECT s.aplcnt_id,
                       CASE WHEN EXISTS (SELECT 1 FROM tb_ifml_atrz_dtl d
                                          WHERE d.ifml_atrz_sn = h.ifml_atrz_sn AND d.atrz_cycl = h.atrz_cycl
                                            AND (d.user_id = ? OR d.sbt_aprvr_id = ?)) THEN 1 ELSE 0 END AS line_flag,
                       CASE WHEN EXISTS (SELECT 1 FROM tb_ifml_atrz_rfpr r
                                          WHERE r.ifml_atrz_sn = h.ifml_atrz_sn AND r.user_id = ?) THEN 1 ELSE 0 END AS reference_flag
                  FROM tb_ifml_atrz_hstry h
                  JOIN tb_ifml_atrz_info s ON s.ifml_atrz_sn = h.ifml_atrz_sn
                 WHERE h.atch_file_sn = ?
                """, (rs, rowNum) -> new ApprovalReference(rs.getString("aplcnt_id"),
                    rs.getInt("line_flag") == 1 || rs.getInt("reference_flag") == 1),
                esntlId, esntlId, esntlId, fileId);
        return approvalHit(references, esntlId);
    }

    /** 상신 전 임시저장의 첨부(V2_151). 기안자 본인만 소유하며 공유 근거는 없다 — 본인이 아니면 resolve 가 열람 거부를 만든다. */
    private SourceHit queryApprovalDraft(Long fileId, String esntlId) {
        List<String> applicants = jdbcTemplate.query(
                "SELECT aplcnt_id FROM tb_ifml_atrz_tmpr_strg WHERE atch_file_sn = ?",
                (rs, rowNum) -> rs.getString("aplcnt_id"), fileId);
        boolean owner = esntlId != null && applicants.stream().anyMatch(esntlId::equals);
        return new SourceHit(!applicants.isEmpty(), false, owner, false);
    }

    private SourceHit referenceOnly(String countSql, Long fileId) {
        Long count = jdbcTemplate.queryForObject(countSql, Long.class, fileId);
        return new SourceHit(count != null && count > 0, false, false, false);
    }

    private static SourceHit approvalHit(List<ApprovalReference> references, String esntlId) {
        boolean owner = references.stream().anyMatch(reference -> esntlId.equals(reference.applicant()));
        boolean reader = references.stream().anyMatch(ApprovalReference::participant);
        return new SourceHit(!references.isEmpty(), false, owner, reader);
    }

    private record ApprovalReference(String applicant, boolean participant) {}

    /**
     * 술어에 들어 있는 <b>바인드 자리표시자</b> 개수를 센다.
     *
     * <p><b>작은따옴표 문자열 리터럴 안의 {@code ?} 는 세지 않는다</b> — JDBC 드라이버가 리터럴 안의 {@code ?} 를 자리표시자로
     * 보지 않으므로 같은 규칙을 따른다. 이 구분이 없으면 {@code file_url = '/api/v1/files/download?fileId=1'} 같은 술어에서
     * URL 안의 {@code ?} 까지 세어 파라미터를 하나 더 바인딩하고, JDBC 는 자리표시자 개수 불일치로 실패한다.
     *
     * <p>SQL 표준의 이스케이프({@code ''})는 따옴표 상태를 두 번 토글해 자연히 처리된다.
     */
    private static int countPlaceholders(String predicate) {
        int count = 0;
        boolean inLiteral = false;
        for (int i = 0; i < predicate.length(); i++) {
            char c = predicate.charAt(i);
            if (c == '\'') {
                inLiteral = !inLiteral;
            } else if (c == '?' && !inLiteral) {
                count++;
            }
        }
        return count;
    }

    private record SourceHit(boolean referenced, boolean shared, boolean owner, boolean reader) {
    }
}
