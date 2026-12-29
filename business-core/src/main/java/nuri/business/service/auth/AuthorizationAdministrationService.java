package nuri.business.service.auth;

import static nuri.business.service.auth.AuthorizationAdministrationSupport.*;

import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.function.Function;
import nuri.business.domain.auth.AuthorizationTerm;
import nuri.business.security.authorization.PermissionCodes;
import nuri.business.security.authorization.ProtectedPermissions;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.auth.dto.AuthorizationDto.*;
import nuri.business.service.login.ProtectedAccountChangeGuard;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.persistence.VendorSqlDialect.RowLock;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Audited authorization mutations. The reserved ADMIN row serializes last-manager checks across nodes. */
@Service
@Transactional(readOnly = true)
public class AuthorizationAdministrationService implements ProtectedAccountChangeGuard {
    /** 인가 판정 SQL(직렬화 잠금·권한 재확인·활성 권한관리자 수)만 직접 쓴다 — 나머지 자료 접근은 {@link #dao}. */
    private final JdbcTemplate jdbc;
    private final VendorSqlDialect vendorSql;
    /** 그룹·권한·배정·이력 표의 조회와 쓰기 SQL. */
    private final AuthorizationAdministrationDao dao;
    /** 로그인 잠금이 스스로 풀리는 시간 — 인증({@code EgovAuthenticationProvider})과 같은 설정을 읽어 같은 규칙으로 판정한다. */
    private final Duration lockDuration;
    private static final Set<String> RESERVED = Set.of("ROLE_ADMIN", "ROLE_SYSTEM", "ROLE_USER", "ROLE_ANONYMOUS");
    private static final Set<String> PROTECTED_PERMISSIONS = ProtectedPermissions.CODES;
    // Recovery authority needs the same trusted administration boundary without changing D02 account classification.
    // 감사 원장 열람(ADT_LOG_READ)도 같은 경계다 — 권한 배정만 가진 관리자가 자기에게 감사 열람을 붙여 자기 작업의
    //   기록을 보는 것을 막는다(원장을 보는 사람과 기록되는 작업을 하는 사람을 나눈다, SensitiveAuditQueryService).
    //   권한을 점검하는 권한(ACS_CHCK_*)도 같은 까닭이다. 점검받을 사람이 점검을 자기에게 맡기지 못하게 한다.
    //   화면 생성기가 이 Set.of 리터럴을 읽어 권한 작업대의 보호 안내와 대조한다(generate-screen-registry.test.mjs).
    private static final Set<String> SENSITIVE_ADMINISTRATION_PERMISSIONS =
            Set.of("AUTHRT_GRANT", "AUTHRT_ASSIGN", "USER_PASSWORD", "MFA_RECOVER", "ADT_LOG_READ", "ACS_CHCK_READ", "ACS_CHCK_UPDATE");
    private static final int MIN_REASON_LENGTH = 2;
    private static final int MAX_REASON_LENGTH = 200;

    public AuthorizationAdministrationService(JdbcTemplate jdbc, VendorSqlDialect vendorSql,
            @Value("${nuri.security.login.lock-minutes:15}") long lockMinutes) {
        this.jdbc = jdbc;
        this.vendorSql = vendorSql;
        this.dao = new AuthorizationAdministrationDao(jdbc, vendorSql);
        this.lockDuration = Duration.ofMinutes(lockMinutes);
    }

    public List<GroupSummary> groups() {
        SecurityUtil.assertPermission("AUTHRT_READ");
        return readGroups().stream()
                .map(g -> new GroupSummary(g.code(), g.name(), g.description(), g.version())).toList();
    }

    public GroupSnapshot group(String code) {
        SecurityUtil.assertPermission("AUTHRT_READ");
        return readGroup(code);
    }

    private GroupSnapshot readGroup(String code) {
        var rows = dao.findGroup(code);
        if (rows.isEmpty()) throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        var g = rows.getFirst();
        var grants = readGrants(code);
        return groupSnapshot(code,g.name(),g.description(),grants,groupLastChange(code));
    }

    /** 버전이 필요 없는 경로의 그룹 존재 확인. 없으면 {@link #readGroup} 과 같은 404 다. */
    private void requireGroup(String code) {
        if (dao.countGroup(code) == 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }

    private List<Grant> readGrants(String code) {
        return dao.findGrants(code);
    }

    /** Read the same ordered grants and audit version as readGroup without one query set per group. */
    private List<GroupSnapshot> readGroups() {
        var groups = dao.findAllGroups();
        if (groups.isEmpty()) return List.of();

        Map<String,List<Grant>> grantsByGroup = new HashMap<>();
        dao.findAllGrants()
                .forEach(row -> grantsByGroup.computeIfAbsent(row.getKey(), ignored -> new ArrayList<>()).add(row.getValue()));
        Map<String,Long> lastByGroup = new HashMap<>();
        dao.findGroupLastChanges()
                .forEach(row -> lastByGroup.put(row.getKey(),row.getValue()));

        return groups.stream().map(group -> groupSnapshot(group.code(),group.name(),group.description(),
                grantsByGroup.getOrDefault(group.code(),List.of()),lastByGroup.getOrDefault(group.code(),0L))).toList();
    }

    /** 배정과 마지막 이력 번호를 한 시점으로 읽는다. 따로 읽으면 옛 종료일이 최신 버전과 함께 나가, 그대로 저장한 화면이 새 종료일을 지운다. */
    @Transactional(isolation=Isolation.REPEATABLE_READ, readOnly=true)
    public MembershipSnapshot memberships(String userId) {
        SecurityUtil.assertPermission("AUTHRT_READ");
        return readMemberships(userId);
    }

    private MembershipSnapshot readMemberships(String userId) {
        var assignments = memberAssignments(userId);
        var groups = List.copyOf(assignments.keySet());
        return new MembershipSnapshot(userId,groups,
                assignments.entrySet().stream().map(entry -> new AssignedGroup(entry.getKey(),entry.getValue())).toList(),
                membershipVersion(userId,assignments,membershipLastChange(userId)),true);
    }

    /** 사용자의 끝나지 않은 배정(그룹 → 종료일, 코드 순). 버전이 필요 없는 경로는 이력을 읽지 않는다. 없는 사용자는 404 다. */
    private SortedMap<String,String> memberAssignments(String userId) {
        if (dao.countUser(userId) == 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        return dao.findUserAssignments(userId);
    }

    /**
     * 그룹에 배정된 사용자를 그룹 쪽에서 본다 — 그 그룹을 가진 사람과, 구성원이 있는 그룹을 지우기 전에 해제할 대상을
     * 보는 경로다. 이름·로그인 ID 순이며 연락처는 싣지 않는다.
     */
    public Page<GroupMember> groupMembers(String code, int page, int size) {
        SecurityUtil.assertPermission("AUTHRT_READ");
        requireGroup(code);
        var pageable = pagination(page,size);
        var rows = dao.findGroupMembers(code,pageable);
        Long total = dao.countGroupMembersWithUser(code);
        return new PageImpl<>(rows,pageable,Objects.requireNonNull(total));
    }

    public List<DepartmentChoice> departments() {
        SecurityUtil.assertPermission("AUTHRT_READ");
        return dao.findDepartments();
    }

    @Transactional(isolation=Isolation.REPEATABLE_READ, readOnly=true)
    public DepartmentSnapshot departmentMemberships(String departmentId) {
        SecurityUtil.assertPermission("AUTHRT_READ");
        return readDepartment(departmentId).snapshot();
    }

    /** 부서 명부와 사람마다의 배정(그룹 → 종료일). 바꾸는 저장이 이 배정을 다시 쓴다. */
    private record DepartmentRoster(DepartmentSnapshot snapshot, Map<String,SortedMap<String,String>> assignments) {}

    private DepartmentRoster readDepartment(String departmentId) {
        if (dao.countDepartment(departmentId)==0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        var users=dao.findDepartmentUsers(departmentId);
        Map<String,SortedMap<String,String>> assignmentsByUser = new HashMap<>();
        Map<String,Long> lastByUser = new HashMap<>();
        if (!users.isEmpty()) {
            dao.findDepartmentMemberships(departmentId)
                    .forEach(row -> assignmentsByUser.computeIfAbsent(row.userId(), ignored -> new TreeMap<>()).put(row.group(),row.endYmd()));
            dao.findDepartmentLastChanges(departmentId)
                    .forEach(row -> lastByUser.put(row.getKey(),row.getValue()));
        }
        return new DepartmentRoster(buildDepartmentSnapshot(departmentId,users,assignmentsByUser,lastByUser),assignmentsByUser);
    }

    /** A complete roster version protects a selected-user delta; other groups are preserved. */
    @Transactional
    public DepartmentSnapshot changeDepartmentGroups(String departmentId, ChangeDepartmentGroups request) {
        SecurityUtil.assertPermission("AUTHRT_ASSIGN");
        if (!request.complete() || request.userIds()==null || request.userIds().isEmpty()
                || !Set.of("ADD","REMOVE").contains(Objects.toString(request.action(),""))) invalid("전체 부서 배정을 조회한 뒤 대상을 선택해 주세요.");
        String reason=requireReason(request.reason());
        lockAndAuthorize("AUTHRT_ASSIGN");
        String endYmd=requireEndDate(request.endYmd());
        if (endYmd!=null && "REMOVE".equals(request.action())) invalid("회수할 때는 종료일을 정할 수 없습니다.");
        var before=readDepartment(departmentId); requireVersion(before.snapshot().version(),request.version());
        requireGroup(request.groupCode());
        if ("ADD".equals(request.action()) && "ROLE_ANONYMOUS".equals(request.groupCode())) invalid("공개 메뉴용 그룹은 로그인 사용자에게 배정할 수 없습니다.");
        var selected=new TreeSet<>(request.userIds());
        if (selected.size()!=request.userIds().size()) invalid("중복된 사용자입니다.");
        var roster=new HashSet<String>(); before.snapshot().users().forEach(member -> roster.add(member.userId()));
        if (!roster.containsAll(selected)) invalid("선택 사용자가 현재 부서에 속하지 않습니다.");
        var expired=dao.findExpiredOf(selected);
        var ended=removeExpired(expired);
        // 명부를 읽은 뒤 자정을 넘겼으면 방금 정리한 배정이 명부에 남아 있다. 남겨 두면 추가를 건너뛰고 회수를 두 번 적는다.
        expired.forEach(row -> before.assignments().getOrDefault(row.userId(),new TreeMap<>()).remove(row.group()));
        ManagerCounts managers=managerCounts(); String requestId=UUID.randomUUID().toString();
        for (String userId: selected) {
            var assigned=before.assignments().getOrDefault(userId,Collections.emptySortedMap());
            var desired=new TreeMap<>(assigned);
            // 이미 배정된 사람의 종료일은 바꾸지 않는다 — 여러 사람을 한 번에 더하는 화면은 저마다의 종료일을 보여 주지 않는다.
            if ("REMOVE".equals(request.action())) desired.remove(request.groupCode());
            else if (!desired.containsKey(request.groupCode())) desired.put(request.groupCode(),endYmd);
            applyMemberships(requestId,userId,assigned,desired,reason,ended);
        }
        protectLastManager(managers);
        return readDepartment(departmentId).snapshot();
    }

    /** 그룹 자신의 마지막 이력 번호 — 조건은 {@link AuthorizationAdministrationDao#GROUP_HISTORY} 다. */
    private Long groupLastChange(String code) {
        return dao.groupLastChange(code);
    }

    /** 사용자를 대상으로 한 마지막 이력 번호(USER_GROUP 행)만 본다. */
    private Long membershipLastChange(String userId) {
        return dao.membershipLastChange(userId);
    }

    public Catalog catalog() {
        SecurityUtil.assertPermission("AUTHRT_READ");
        // 사용 여부는 사이드바와 같은 판정(값이 'Y' 일 때만 사용)으로 정규화한다(DAO) — NULL 을 사용 중으로 보이지 않게 한다.
        var navigation = dao.findNavigation();
        return new Catalog(loadCatalogOperations(),navigation,PermissionCodes.CATALOG_VERSION);
    }

    public Page<UserChoice> users(String keyword, int page, int size) {
        SecurityUtil.assertPermission("AUTHRT_READ");
        var pageable = pagination(page,size);
        String term = "%" + Objects.toString(keyword, "").replace("!","!!").replace("%","!%").replace("_","!_") + "%";
        var rows = dao.searchUsers(term,pageable);
        Long total = dao.countUsers(term);
        return new PageImpl<>(rows,pageable,Objects.requireNonNull(total));
    }

    /** 저장 뒤 스냅샷을 돌려준다 — 화면이 새 버전을 알아 다른 탭의 초안을 이어받게 하기 위해서다. */
    @Transactional
    public GroupSnapshot createGroup(CreateGroup request) {
        SecurityUtil.assertPermission("AUTHRT_CREATE");
        lockAndAuthorize("AUTHRT_CREATE");
        if (RESERVED.contains(request.code())) invalid("예약된 그룹 코드는 생성할 수 없습니다.");
        if (dao.countGroup(request.code()) != 0) invalid("이미 존재하는 그룹입니다.");
        insertGroup(UUID.randomUUID().toString(),request.code(),request.name(),request.description(),"그룹 만들기");
        return readGroup(request.code());
    }

    private void insertGroup(String id, String code, String name, String description, String reason) {
        String actor = auditLogin();
        dao.insertGroup(code,name,description,LocalDate.now().format(DateTimeFormatter.BASIC_ISO_DATE),actor);
        audit(id,"GROUP","ADD",code,null,null,"authrt_nm",null,name,reason);
        if (description!=null) audit(id,"GROUP","ADD",code,null,null,"authrt_expln",null,description,reason);
    }

    @Transactional
    public GroupSnapshot updateGroup(String code, UpdateGroup request) {
        SecurityUtil.assertPermission("AUTHRT_UPDATE");
        lockAndAuthorize("AUTHRT_UPDATE");
        var before = readGroup(code); requireVersion(before.version(),request.version());
        String id = UUID.randomUUID().toString();
        dao.updateGroup(code,request.name(),request.description(),auditLogin());
        audit(id,"GROUP","UPDATE",code,null,null,"authrt_nm",before.name(),request.name(),"그룹 이름·설명 변경");
        audit(id,"GROUP","UPDATE",code,null,null,"authrt_expln",before.description(),request.description(),"그룹 이름·설명 변경");
        return readGroup(code);
    }

    /**
     * 그룹 복제. 원본의 기능권한·메뉴 표시를 새 그룹에 그대로 옮기고 구성원은 옮기지 않는다. 새 그룹에
     * 권한을 주는 일이므로 생성(AUTHRT_CREATE)과 함께 권한 부여(AUTHRT_GRANT)를 요구하고, 보호 권한이 옮겨 가면
     * {@link #applyGrants} 가 AUTHRT_GRANT·AUTHRT_ASSIGN 둘 다를 요구한다. 이력은 같은 요청 번호로 GROUP·GROUP_GRANT 행을
     * 남기고 사유 칸에 원본을 적는다 — 이력 표의 변경 유형 CHECK 를 넓히지 않기 위해 새 유형(COPY)을 만들지 않는다.
     */
    @Transactional
    public GroupSnapshot copyGroup(String source, CopyGroup request) {
        SecurityUtil.assertPermission("AUTHRT_CREATE");
        SecurityUtil.assertPermission("AUTHRT_GRANT");
        var parents = lockMenuParents();
        lockAndAuthorize("AUTHRT_CREATE");
        lockAndAuthorize("AUTHRT_GRANT");
        var original = readGroup(source); requireVersion(original.version(),request.sourceVersion());
        if (RESERVED.contains(request.code())) invalid("예약된 그룹 코드는 생성할 수 없습니다.");
        if (dao.countGroup(request.code()) != 0) invalid("이미 존재하는 그룹입니다.");
        if ("ROLE_ANONYMOUS".equals(source)) invalid("공개 메뉴용 그룹은 복제할 수 없습니다.");
        var desired = new TreeSet<>(original.grants());
        var orphans = navigationWithoutSelectedAncestor(desired,parents);
        if (!orphans.isEmpty()) invalid("원본 그룹에 상위 메뉴가 선택되지 않은 메뉴 표시가 있습니다: " + menuNames(orphans)
                + ". 원본 그룹의 메뉴 표시를 먼저 정리해 주세요.");
        // 다른 쓰기 경로처럼 기능 권한은 카탈로그로 검증한다. 퇴역한 코드가 원본에 남아 있으면 복제본에 배정된 사용자의
        // 권한 스냅샷 로딩이 실패하므로(AuthorizationSnapshotService fail-closed) 원본을 먼저 정리하게 한다.
        var unknown = desired.stream().filter(grant -> "OPERATION".equals(grant.type()) && !PermissionCodes.ALL.contains(grant.code()))
                .map(Grant::code).toList();
        if (!unknown.isEmpty()) invalid("원본 그룹에 알 수 없는 기능 권한이 있습니다: "
                + summarizeOverflow(unknown, Function.identity(), "개")
                + ". 원본 그룹의 기능 권한을 먼저 정리해 주세요.");
        String id = UUID.randomUUID().toString();
        String reason = "복제 원본: " + source;
        insertGroup(id,request.code(),request.name(),request.description(),reason);
        normalizeNavigationGrants(List.of(),desired,parents);
        applyGrants(id,request.code(),List.of(),desired,reason);
        return readGroup(request.code());
    }

    /** 메시지용 메뉴 이름. 지워진 메뉴는 번호로 남는다. */
    private String menuNames(List<String> codes) {
        var names = dao.findMenuNames();
        return summarizeOverflow(codes, code -> "'" + names.getOrDefault(code, code) + "'", "개");
    }

    /** 전체 그룹의 권한을 한 스냅샷으로 읽는다(코드 순). */
    @Transactional(isolation=Isolation.REPEATABLE_READ, readOnly=true)
    public GrantMatrix grantMatrix() {
        SecurityUtil.assertPermission("AUTHRT_READ");
        return new GrantMatrix(PermissionCodes.CATALOG_VERSION,readGroups());
    }

    @Transactional
    public void deleteGroup(String code, String expectedVersion) {
        SecurityUtil.assertPermission("AUTHRT_DELETE");
        lockAndAuthorize("AUTHRT_DELETE");
        if (RESERVED.contains(code)) invalid("예약된 그룹은 삭제할 수 없습니다.");
        var before = readGroup(code); requireVersion(before.version(),expectedVersion);
        removeExpired(dao.findExpiredInGroup(code));
        // 거부 사유에 배정 인원을 실어 몇 명을 해제해야 하는지 알린다.
        long assigned = Objects.requireNonNull(dao.countGroupAssignments(code));
        if (assigned != 0) throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                "이 그룹에 배정된 사용자 " + assigned + "명이 있어 삭제할 수 없습니다. 구성원 목록에서 배정을 먼저 해제하세요.");
        if (before.grants().stream().anyMatch(AuthorizationAdministrationService::isSensitiveAdministrationGrant)) authorizeProtectedAdministration();
        String id = UUID.randomUUID().toString();
        for (var grant: before.grants()) removeGrant(id,code,grant,"그룹 삭제");
        dao.deleteGroup(code);
        audit(id,"GROUP","REMOVE",code,null,null,"authrt_nm",before.name(),null,"그룹 삭제");
        if (before.description()!=null) audit(id,"GROUP","REMOVE",code,null,null,"authrt_expln",before.description(),null,"그룹 삭제");
    }

    @Transactional
    public GroupSnapshot replaceGrants(String code, ReplaceGrants request) {
        SecurityUtil.assertPermission("AUTHRT_GRANT");
        if (!request.complete() || request.grants()==null) invalid("전체 권한을 조회한 뒤 저장해 주세요.");
        String reason = requireReason(request.reason());
        TreeSet<Grant> desired = validateGrants(request.grants());
        var parents = lockMenuParents();
        lockAndAuthorize("AUTHRT_GRANT");
        var before = readGroup(code); requireVersion(before.version(),request.version());
        normalizeNavigationGrants(before.grants(),desired,parents);
        ManagerCounts managers = managerCounts();
        applyGrants(UUID.randomUUID().toString(),code,before.grants(),desired,reason);
        protectLastManager(managers);
        return readGroup(code);
    }

    private void lockMenus(List<Long> ids) {
        ids.stream().distinct().sorted().forEach(id -> {
            var found = dao.lockMenu(id);
            if (found.isEmpty()) invalid("존재하지 않는 메뉴입니다.");
        });
    }

    /** Stabilize parent links before ADMIN; allow the deferred self-FK's KEY SHARE during a move. */
    private Map<String,String> lockMenuParents() {
        return dao.lockMenuParents();
    }

    private void applyGrants(String request, String group, List<Grant> before, Set<Grant> desired, String reason) {
        boolean changesSensitiveGrant = before.stream().anyMatch(grant -> isSensitiveAdministrationGrant(grant) && !desired.contains(grant))
                || desired.stream().anyMatch(grant -> isSensitiveAdministrationGrant(grant) && !before.contains(grant));
        if (changesSensitiveGrant) authorizeProtectedAdministration();
        for (Grant old: before) if (!desired.contains(old)) removeGrant(request,group,old,reason);
        for (Grant grant: desired) if (!before.contains(grant)) addGrant(request,group,grant,reason);
    }

    private void addGrant(String request, String group, Grant grant, String reason) {
        dao.insertGrant(group,grant,auditLogin(),auditLogin());
        audit(request,"GROUP_GRANT","ADD",group,null,grant,"grant",null,grant.code(),reason);
    }

    private void removeGrant(String request, String group, Grant grant, String reason) {
        dao.deleteGrant(group,grant);
        // [V2_153] 그룹에서 권한을 회수하면 그 그룹 구성원의 세션을 끊는다(세션차수 증가 → 옛 토큰 401). 권한은 요청마다 다시 읽지만,
        //   회수 전에 받아 둔 세션·연결이 회수된 권한으로 일하던 화면을 이어 가지 않게 다시 로그인하게 한다.
        //   메뉴 표시(NAVIGATION)는 권한이 아니라 끊지 않는다 — 메뉴를 지울 때마다 그룹 전원이 로그아웃되지 않게.
        if (!"NAVIGATION".equals(grant.type())) {
            dao.bumpGroupMemberSessions(group);
        }
        audit(request,"GROUP_GRANT","REMOVE",group,null,grant,"grant",grant.code(),null,reason);
    }

    @Transactional
    public void replaceMemberships(String userId, ReplaceGroups request) {
        SecurityUtil.assertPermission("AUTHRT_ASSIGN");
        if (!request.complete() || request.assignments()==null) invalid("전체 그룹 배정을 조회한 뒤 저장해 주세요.");
        String reason = requireReason(request.reason());
        lockAndAuthorize("AUTHRT_ASSIGN");
        requireVersion(readMemberships(userId).version(),request.version());
        var ended = removeExpired(dao.findExpiredOf(List.of(userId)));
        var before = memberAssignments(userId);
        var desired = new TreeMap<String,String>();
        for (var assignment: request.assignments()) {
            if (desired.containsKey(assignment.code())) invalid("중복된 그룹입니다.");
            desired.put(assignment.code(),requireEndDate(assignment.endYmd()));
        }
        if (desired.containsKey("ROLE_ANONYMOUS")) invalid("공개 메뉴용 그룹은 로그인 사용자에게 배정할 수 없습니다.");
        for (String group: desired.keySet()) requireGroup(group);
        ManagerCounts managers = managerCounts();
        applyMemberships(UUID.randomUUID().toString(),userId,before,desired,reason,ended);
        protectLastManager(managers);
    }

    /** 사람이 적은 변경 사유. 앞뒤 공백을 뺀 글로 본다. */
    private static String requireReason(String reason) {
        String text = reason == null ? "" : reason.strip();
        if (text.length() < MIN_REASON_LENGTH || text.length() > MAX_REASON_LENGTH) {
            invalid("바꾸는 사유를 " + MIN_REASON_LENGTH + "자에서 " + MAX_REASON_LENGTH + "자까지 적어 주세요.");
        }
        return text;
    }

    /**
     * 새로 적는 종료일. 비었으면 null(끝나는 날 없음)이다. 이미 지난 날은 저장하자마자 끝난 배정이 되므로 받지 않는다. 권한 잠금을 얻은 뒤에 부른다 —
     * 기다리는 사이 자정을 넘길 수 있다.
     */
    private static String requireEndDate(String endYmd) {
        String date = Ymd.compact(endYmd);
        if (date == null || date.isEmpty()) return null;
        if (date.compareTo(AuthorizationTerm.today()) < 0) invalid("종료일은 오늘이거나 그 뒤여야 합니다.");
        return date;
    }

    /**
     * 끝난 배정을 지우고 회수와 같이 세션을 끊는다. 지난 행이 남아 있으면 다시 추가하려는 사람이 '이미 구성원' 이 되고, 아무도 없는 그룹을
     * 지우지 못한다. 처리자가 아니라 정해 둔 날이 거둔 것이라 이력에 사람을 남기지 않는다.
     *
     * @return 세션을 끊은 사람. 같은 저장에서 이어 회수할 때 다시 끊지 않게 넘긴다
     */
    private Set<String> removeExpired(List<AuthorizationAdministrationDao.ExpiredAssignment> expired) {
        String request = UUID.randomUUID().toString();
        var ended = new HashSet<String>();
        for (var row: expired) {
            dao.deleteMembership(row.userId(),row.group());
            endSession(row.userId(),ended);
            dao.insertHistory(request,PermissionCodes.CATALOG_VERSION,"USER_GROUP","REMOVE",row.group(),row.userId(),null,null,
                    "membership",row.group(),null,null,"SYSTEM","권한 종료일 지남: " + LocalDate.parse(row.endYmd(),DateTimeFormatter.BASIC_ISO_DATE) + "까지");
        }
        return ended;
    }

    /** 한 저장에서 같은 사람의 세션은 한 번만 끊는다. */
    private void endSession(String userId, Set<String> ended) {
        if (ended.add(userId)) dao.bumpUserSession(userId);
    }

    /**
     * 예약 실행이 끝난 배정을 한 묶음 정리한다. 판정은 이미 종료일을 보므로 이 일이 늦어도 끝난 권한으로 일할 수 없다. 마지막 관리자 보호는
     * 종료일 없는 관리자를 늘 남기므로 여기서 다시 볼 것이 없다.
     *
     * @return 지운 배정 수. {@code limit} 과 같으면 더 남아 있을 수 있다
     */
    @Transactional
    public int removeExpiredMemberships(int limit) {
        if (dao.findExpired(1).isEmpty()) return 0;
        lockAdministration();
        var expired = dao.findExpired(limit);
        removeExpired(expired);
        return expired.size();
    }

    private void applyMemberships(String request, String userId, Map<String,String> before, Map<String,String> desired, String reason, Set<String> ended) {
        // Sensitive membership changes must not bypass protected-account or MFA recovery administration.
        // Inspect changed groups themselves, even if another group currently supplies the same grant.
        var changedGroups = new TreeSet<>(before.keySet());
        changedGroups.addAll(desired.keySet());
        changedGroups.removeIf(group -> before.containsKey(group) && desired.containsKey(group)
                && Objects.equals(before.get(group),desired.get(group)));
        if (changedGroups.stream().anyMatch(group -> readGrants(group).stream()
                .anyMatch(AuthorizationAdministrationService::isSensitiveAdministrationGrant))) authorizeProtectedAdministration();
        removeMemberships(request,userId,before.keySet().stream().filter(group -> !desired.containsKey(group)).toList(),reason,ended);
        for (var assignment: desired.entrySet()) {
            String group = assignment.getKey(), endYmd = assignment.getValue();
            if (!before.containsKey(group)) addMembership(request,userId,group,endYmd,reason);
            else if (!Objects.equals(before.get(group),endYmd)) {
                dao.updateMembershipEnd(userId,group,endYmd,auditLogin());
                audit(request,"USER_GROUP","UPDATE",group,userId,null,"authrt_end_ymd",before.get(group),endYmd,reason);
            }
        }
    }

    /** @param ended 이 저장에서 이미 세션을 끊은 사람 */
    private void removeMemberships(String request, String userId, Collection<String> groups, String reason, Set<String> ended) {
        if (groups.isEmpty()) return;
        for (String group: groups) {
            dao.deleteMembership(userId,group);
            audit(request,"USER_GROUP","REMOVE",group,userId,null,"membership",group,null,reason);
        }
        // [V2_153] 그룹 회수는 그 전에 발급된 세션을 끊는다(세션차수 증가 → 옛 토큰 401). 권한은 요청마다 다시 읽지만, 회수 전에
        //   받아 둔 화면·연결이 회수된 권한으로 계속 일하지 않게 다시 로그인하게 한다.
        endSession(userId,ended);
    }

    private void addMembership(String request, String userId, String group, String endYmd, String reason) {
        dao.insertMembership(userId,group,endYmd,auditLogin());
        audit(request,"USER_GROUP","ADD",group,userId,null,"membership",null,group,reason);
        audit(request,"USER_GROUP","UPDATE",group,userId,null,"authrt_end_ymd",null,endYmd,reason);
    }

    /**
     * 그룹 쪽에서 구성원을 한꺼번에 추가·회수한다. 각 사용자의 다른 그룹 배정은 그대로다.
     * <p>버전 대신 변경의 전제(추가 대상은 아직 구성원이 아니고 회수 대상은 지금 구성원이다)로 동시성을 본다 — 다른
     * 관리자가 먼저 바꾼 사람이 있으면 그 사람을 이름으로 밝혀 409 로 전부 거부한다. 그룹 전체 버전으로 막으면 서로 다른
     * 사람을 고친 두 관리자도 충돌하고, 사람별 버전을 받으면 화면이 고른 사람마다 다시 읽어야 한다.
     * <p>그룹이 보호 권한({@link #SENSITIVE_ADMINISTRATION_PERMISSIONS})을 가지면 사용자별 배정 변경과 같은 이유로
     * AUTHRT_GRANT·AUTHRT_ASSIGN 둘 다를 요구하며, 마지막 활성 권한관리자를 회수할 수 없다.
     * <p>거부 사유와 응답이 대상의 이름·로그인 ID·구성원 여부를 담으므로 배정 권한(AUTHRT_ASSIGN)과 함께 조회 권한
     * (AUTHRT_READ)도 요구한다.
     */
    @Transactional
    public GroupMembersChange changeGroupMembers(String code, ChangeGroupMembers request) {
        SecurityUtil.assertPermission("AUTHRT_ASSIGN");
        // 거부 사유와 응답에 대상의 이름·로그인 ID·구성원 여부가 실린다 — 그룹 구성원 조회(AUTHRT_READ)가 주는 정보다.
        // 버전을 받지 않으므로 다른 배정 경로처럼 조회 권한이 묵시로 요구되지 않는다. 그래서 명시로 요구한다(H3).
        SecurityUtil.assertPermission("AUTHRT_READ");
        if (!request.complete() || request.add()==null || request.remove()==null) invalid("구성원 목록을 다시 조회한 뒤 저장해 주세요.");
        var add = distinctUsers(request.add());
        var remove = distinctUsers(request.remove());
        if (add.isEmpty() && remove.isEmpty()) invalid("추가하거나 회수할 사용자를 선택해 주세요.");
        if (add.stream().anyMatch(remove::contains)) invalid("같은 사용자를 추가와 회수에 함께 지정할 수 없습니다.");
        String reason = requireReason(request.reason());
        lockAndAuthorize("AUTHRT_ASSIGN");
        String endYmd = requireEndDate(request.endYmd());
        if (endYmd != null && add.isEmpty()) invalid("종료일은 구성원을 추가할 때만 정할 수 있습니다.");
        var group = readGroup(code);
        if (!add.isEmpty() && "ROLE_ANONYMOUS".equals(code)) invalid("공개 메뉴용 그룹은 로그인 사용자에게 배정할 수 없습니다.");
        var targets = new TreeSet<String>(add); targets.addAll(remove);
        var users = usersById(targets);
        var missing = targets.stream().filter(id -> !users.containsKey(id)).limit(5).toList();
        if (!missing.isEmpty()) invalid("존재하지 않는 사용자가 있습니다: " + String.join(", ", missing));
        var ended = removeExpired(dao.findExpiredOf(targets));
        var members = new HashSet<>(dao.findMembersAmong(code,targets));
        var alreadyMembers = add.stream().filter(members::contains).map(users::get).toList();
        var notMembers = remove.stream().filter(id -> !members.contains(id)).map(users::get).toList();
        if (!alreadyMembers.isEmpty() || !notMembers.isEmpty()) {
            var reasons = new ArrayList<String>();
            if (!alreadyMembers.isEmpty()) reasons.add("이미 구성원인 사용자 " + describeUsers(alreadyMembers));
            if (!notMembers.isEmpty()) reasons.add("구성원이 아닌 사용자 " + describeUsers(notMembers));
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION, "다른 곳에서 구성원이 바뀌었습니다("
                    + String.join(", ", reasons) + "). 구성원 목록을 다시 불러온 뒤 저장해 주세요.");
        }
        if (group.grants().stream().anyMatch(AuthorizationAdministrationService::isSensitiveAdministrationGrant)) authorizeProtectedAdministration();
        ManagerCounts managers = managerCounts();
        String requestId = UUID.randomUUID().toString();
        var added = new ArrayList<UserChoice>();
        var removed = new ArrayList<UserChoice>();
        for (String userId: targets) {
            if (add.contains(userId)) { addMembership(requestId,userId,code,endYmd,reason); added.add(users.get(userId)); }
            else { removeMemberships(requestId,userId,List.of(code),reason,ended); removed.add(users.get(userId)); }
        }
        protectLastManager(managers);
        long memberCount = Objects.requireNonNull(dao.countGroupAssignments(code));
        return new GroupMembersChange(code,List.copyOf(added),List.copyOf(removed),memberCount);
    }

    /** 정기 점검이 담아 둔 배정 하나. {@code historySn} 은 담은 때 그 배정의 마지막 변경 이력 번호다. */
    public record ReviewedAssignment(String userId, String group, long historySn) {}

    /** 민감 관리 권한. 정기 점검이 처음에 고를 그룹을 정하는 데 쓴다. */
    static Set<String> sensitiveAdministrationPermissions() {
        return SENSITIVE_ADMINISTRATION_PERMISSIONS;
    }

    /** 담은 뒤 달라진 배정. 회수됐거나, 다시 배정됐거나, 종료일이 바뀌었거나 지났다. */
    @Transactional(propagation=Propagation.MANDATORY)
    public Set<ReviewedAssignment> changedAssignments(Collection<ReviewedAssignment> reviewed) {
        SecurityUtil.assertPermission("ACS_CHCK_UPDATE");
        var changed = new HashSet<>(reviewed);
        dao.findCurrentAssignments(reviewed.stream().map(ReviewedAssignment::userId).distinct().toList()).forEach(changed::remove);
        return changed;
    }

    /**
     * 정기 점검이 회수로 판정한 배정을 거둔다(ADR-0084). 담은 뒤 다시 배정했거나 종료일을 바꾼 배정은 다른 관리자가 새 이유로 준 권한이라 거두지
     * 않고 409 로 전부 거절한다.
     *
     * @return 이미 배정이 없어 거둘 것이 없던 줄
     */
    @Transactional(propagation=Propagation.MANDATORY)
    public Set<ReviewedAssignment> revokeReviewed(long reviewSn, Collection<ReviewedAssignment> reviewed, String writtenReason) {
        // 거절 사유에 대상의 이름과 로그인 ID 가 실린다. 구성원 변경과 같이 조회 권한도 본다.
        SecurityUtil.assertPermission("AUTHRT_READ");
        String reason = "정기 점검 " + reviewSn + ": " + requireReason(writtenReason);
        lockAndAuthorize("AUTHRT_ASSIGN");
        var userIds = new TreeSet<String>();
        reviewed.forEach(row -> userIds.add(row.userId()));
        var ended = removeExpired(dao.findExpiredOf(userIds));
        var historyByAssignment = new HashMap<Map.Entry<String,String>,Long>();
        dao.findCurrentAssignments(userIds).forEach(row -> historyByAssignment.put(Map.entry(row.userId(),row.group()),row.historySn()));
        var absent = new HashSet<ReviewedAssignment>();
        var reassigned = new TreeSet<String>();
        var revokedByUser = new TreeMap<String,Set<String>>();
        for (var row: reviewed) {
            Long history = historyByAssignment.get(Map.entry(row.userId(),row.group()));
            if (history == null) absent.add(row);
            else if (history != row.historySn()) reassigned.add(row.userId());
            else revokedByUser.computeIfAbsent(row.userId(),ignored -> new TreeSet<>()).add(row.group());
        }
        if (!reassigned.isEmpty()) {
            var users = usersById(reassigned);
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION, "점검을 시작한 뒤 배정이 바뀌어 거두지 않은 사람이 있습니다("
                    + describeUsers(reassigned.stream().map(users::get).toList()) + "). 이 사람은 유지로 판정하고 새 점검에서 확인해 주세요.");
        }
        // 거둘 사람에 점검하는 사람 자신이 들 수 있다. 거두는 도중에 물으면 이미 사라진 자기 권한 때문에 거절되므로 먼저 한 번만 묻는다.
        if (revokedByUser.values().stream().flatMap(Set::stream).distinct().anyMatch(group -> readGrants(group).stream()
                .anyMatch(AuthorizationAdministrationService::isSensitiveAdministrationGrant))) authorizeProtectedAdministration();
        ManagerCounts managers = managerCounts();
        String requestId = UUID.randomUUID().toString();
        revokedByUser.forEach((userId,groups) -> removeMemberships(requestId,userId,groups,reason,ended));
        protectLastManager(managers);
        return absent;
    }

    /** 대상 사용자를 한 번에 읽는다. 상태와 무관하게 존재만 본다 — 비활성 계정의 배정 회수도 막지 않는다. */
    private Map<String,UserChoice> usersById(Set<String> ids) {
        var users = new HashMap<String,UserChoice>();
        dao.findUsersByIds(ids)
                .forEach(user -> users.put(user.id(),user));
        return users;
    }

    /** Signup's only default. This is called from the user-creation transaction after flush. */
    @Transactional(propagation=Propagation.MANDATORY)
    public void assignNewUser(String userId) {
        lockAdministration();
        if (!memberAssignments(userId).isEmpty()) invalid("이미 배정된 사용자의 가입 기본 그룹을 다시 설정할 수 없습니다.");
        var defaultGroup = new TreeMap<String,String>(); defaultGroup.put("ROLE_USER",null);
        applyMemberships(UUID.randomUUID().toString(),userId,Map.of(),defaultGroup,"사용자 등록",new HashSet<>());
    }

    /** User deletion already has USER_DELETE; it must still retain the last active authorization manager. */
    @Transactional(propagation=Propagation.MANDATORY)
    public void removeDeletedUsers(List<String> userIds) {
        SecurityUtil.assertPermission("USER_DELETE");
        lockAndAuthorize("USER_DELETE"); ManagerCounts managers=managerCounts(); String request=UUID.randomUUID().toString();
        // 사용자 행을 지우려면 끝난 배정도 남아 있으면 안 된다(외래 키).
        var ended = removeExpired(dao.findExpiredOf(new TreeSet<>(userIds)));
        for (String userId: new TreeSet<>(userIds)) applyMemberships(request,userId,memberAssignments(userId),Map.of(),"사용자 삭제",ended);
        protectLastManager(managers);
    }

    @Transactional
    public void replaceNavigationGrants(String group, List<Long> ids, String expectedVersion) {
        SecurityUtil.assertPermission("AUTHRT_GRANT");
        var parents=lockMenuParents(); lockAndAuthorize("AUTHRT_GRANT"); var before=readGroup(group); requireVersion(before.version(),expectedVersion);
        var desired=new TreeSet<Grant>();
        before.grants().stream().filter(g -> "OPERATION".equals(g.type())).forEach(desired::add);
        ids.forEach(id -> desired.add(new Grant("NAVIGATION",id.toString())));
        normalizeNavigationGrants(before.grants(),desired,parents);
        applyGrants(UUID.randomUUID().toString(),group,before.grants(),desired,"메뉴 표시 저장");
    }

    @Transactional(propagation=Propagation.MANDATORY)
    public void grantNewMenuToCompatibilityAdmin(Long menuId) {
        SecurityUtil.assertPermission("MENU_CREATE");
        var parents=lockMenuParents(); lockAndAuthorize("MENU_CREATE");
        var grant=new Grant("NAVIGATION",menuId.toString());
        var before=readGrants("ROLE_ADMIN");
        if (before.contains(grant)) return;
        if (!ancestorsShown(grant.code(),new TreeSet<>(before),parents)) return;
        addGrant(UUID.randomUUID().toString(),"ROLE_ADMIN",grant,"메뉴 만들기");
    }

    @Transactional(propagation=Propagation.MANDATORY)
    public void removeNavigationGrantsForMenus(List<Long> ids) {
        SecurityUtil.assertPermission("MENU_DELETE");
        lockMenus(ids); lockAndAuthorize("MENU_DELETE"); String request=UUID.randomUUID().toString();
        for (Long id: ids) {
            var groups=dao.findNavigationGroups(id);
            for (String group: groups) removeGrant(request,group,new Grant("NAVIGATION",id.toString()),"메뉴 삭제");
        }
    }

    /**
     * 메뉴 구조 저장이 메뉴를 바꾸기 전에 함께 바꿀 그룹들의 버전을 확인한다. 메뉴 행 → ADMIN 잠금 순서는
     * 권한 저장과 같다. 하나라도 낡았으면 409 로 메뉴 변경까지 전부 되돌린다.
     */
    @Transactional(propagation=Propagation.MANDATORY)
    public void assertGroupVersions(List<GroupVersion> groups) {
        SecurityUtil.assertPermission("AUTHRT_GRANT");
        lockMenuParents();
        lockAndAuthorize("AUTHRT_GRANT");
        for (var expected: groups.stream().sorted(Comparator.comparing(GroupVersion::code)).toList()) {
            // 그룹 권한 행을 읽은 뒤 그 그룹이 지워졌으면 초안이 낡은 것이다 — 404 가 아니라 다시 불러오라는 409 다.
            if (dao.countGroup(expected.code()) == 0) {
                throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,"'" + expected.code()
                        + "' 그룹이 다른 곳에서 삭제되었습니다. 다시 불러온 뒤 저장해 주세요.");
            }
            var current = readGroup(expected.code());
            if (!current.version().equals(expected.version())) {
                throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,"'" + current.name()
                        + "' 그룹의 권한이 다른 곳에서 바뀌었습니다. 다시 불러온 뒤 저장해 주세요.");
            }
        }
    }

    /**
     * 메뉴를 옮겼을 때 사이드바에서 숨겨질 그룹을 찾는다. 사이드바는 상위 메뉴 표시가 없는 하위 메뉴를
     * 조용히 버리므로(MenuService#buildMenuTree), 옮긴 메뉴 m 의 표시를 가진 그룹 중 새 상위 p 의 표시가 없는 그룹이 그
     * 대상이다. 요청이 함께 바꾸는 그룹은 저장 뒤 상태(현재 ∪ 추가 − 회수)로 판정한다. 새 메뉴는 음수 임시 번호로 온다.
     * <p>{@code compatibilityCandidates} 는 저장 뒤 호환 관리자 배정을 받을 수 있는 새 메뉴 → 최종 상위(가까운 것부터)이며
     * 부모 먼저 순서다. 관리자 그룹(ROLE_ADMIN)은 상위를 모두 보는 새 메뉴의 표시를 저장 뒤 받으므로 판정에 미리 반영한다
     * ({@link #grantNewMenuToCompatibilityAdmin} 과 같은 조건). 반영하지 않으면 새 폴더를 만들고 관리자 그룹이 보던 메뉴를
     * 그 아래로 옮기는 저장이 '관리자 그룹에서 숨겨진다' 는 거짓 사유로 거부된다.
     */
    @Transactional(propagation=Propagation.MANDATORY)
    public List<NavigationConflict> navigationVisibilityConflicts(Map<Long,Long> movedParents,
            Map<String,Set<Long>> added, Map<String,Set<Long>> removed, Map<Long,List<Long>> compatibilityCandidates) {
        SecurityUtil.assertPermission("MENU_UPDATE");
        if (movedParents.isEmpty()) return List.of();
        var navigation = new TreeMap<String,Set<Long>>();
        dao.findAllNavigationGrants()
                .forEach(row -> navigation.computeIfAbsent(row.getKey(),ignored -> new HashSet<>()).add(Long.valueOf(row.getValue())));
        var names = dao.findGroupNames();
        return findNavigationConflicts(navigation,movedParents,added,removed,compatibilityCandidates,names);
    }

    /**
     * 메뉴 구조 저장의 그룹별 메뉴 표시·기능권한 변경. 메뉴를 옮기고 저장(flush)한 뒤 부른다 — 상위 메뉴
     * 검사는 지금 DB 의 부모로 한다. 버전은 메뉴를 바꾸기 전에 {@link #assertGroupVersions} 가 확인했고, 그 사이 이 요청의
     * 메뉴 삭제가 회수한 표시는 여기서 다시 읽은 상태에 반영돼 있다. 상위 메뉴를 묵시로 주지 않는다.
     * <p>{@code compatibilityCandidates} 는 이 요청이 만든 새 메뉴 중 호환 관리자 배정을 받을 수 있는 것(부모 먼저)이다.
     * 관리자 그룹을 함께 바꾸면, 상위를 모두 보는 후보의 표시를 정리 전에 더한다 — 저장 뒤 호환 배정이 줄 표시이므로,
     * 그 아래 새 메뉴를 명시로 준 요청이 '상위 메뉴를 함께 선택' 으로 거부되지 않게 한다. 상위 조건은
     * {@link #grantNewMenuToCompatibilityAdmin} 과 같다.
     * <p>기능권한을 함께 주면 권한 화면의 저장과 같이 사유가 있어야 한다. 메뉴 표시만 바뀌고 사유가 없으면 메뉴 구조 저장이라고 남긴다.
     */
    @Transactional(propagation=Propagation.MANDATORY)
    public void applyMenuStructureGrants(List<ResolvedGrantChange> changes, List<Long> compatibilityCandidates, String writtenReason) {
        SecurityUtil.assertPermission("AUTHRT_GRANT");
        boolean grantsOperation = changes.stream().anyMatch(change -> !change.operationAdd().isEmpty());
        String reason = grantsOperation || (writtenReason != null && !writtenReason.isBlank()) ? requireReason(writtenReason) : "메뉴 구조 저장";
        var parents = lockMenuParents();
        lockAndAuthorize("AUTHRT_GRANT");
        ManagerCounts managers = managerCounts();
        String requestId = UUID.randomUUID().toString();
        for (var change: changes.stream().sorted(Comparator.comparing(ResolvedGrantChange::groupCode)).toList()) {
            var before = readGroup(change.groupCode());
            if ("ROLE_ANONYMOUS".equals(change.groupCode()) && !change.operationAdd().isEmpty()) {
                invalid("공개 메뉴용 그룹에는 기능 권한을 줄 수 없습니다.");
            }
            var desired = new TreeSet<>(before.grants());
            for (String operation: change.operationAdd()) {
                if (!PermissionCodes.ALL.contains(operation)) invalid("알 수 없는 기능 권한입니다: " + operation);
                desired.add(new Grant("OPERATION",operation));
            }
            change.navigationAdd().forEach(id -> desired.add(new Grant("NAVIGATION",id.toString())));
            change.navigationRemove().forEach(id -> desired.remove(new Grant("NAVIGATION",id.toString())));
            if ("ROLE_ADMIN".equals(change.groupCode())) {
                for (Long candidate: compatibilityCandidates) {
                    if (ancestorsShown(candidate.toString(),desired,parents)) desired.add(new Grant("NAVIGATION",candidate.toString()));
                }
            }
            normalizeNavigationGrants(before.grants(),desired,parents);
            applyGrants(requestId,change.groupCode(),before.grants(),desired,reason);
        }
        protectLastManager(managers);
    }

    public Page<Change> history(int page, int size, String groupCode, String userId, String actorId,
                                LocalDate fromDate, LocalDate toDate) {
        SecurityUtil.assertPermission("AUTHRT_AUDIT"); var pageable=pagination(page,size);
        var parameters=new MapSqlParameterSource();
        String where=buildHistoryWhereClause(groupCode,userId,actorId,fromDate,toDate,parameters);
        return dao.history(where,parameters,pageable);
    }

    /**
     * {@code reason} 은 이력의 사유 칸(chg_rsn)이며 비우지 않는다. 사람이 적지 않는 변경은 무엇 때문에 바뀌었는지를 부르는 쪽이 적는다. 복제는
     * 원본 그룹을 남긴다 — 변경 유형 CHECK 를 넓히지 않는다.
     */
    private void audit(String request, String target, String change, String group, String userId, Grant grant, String field, String before, String after, String reason) {
        if (Objects.equals(before,after)) return;
        dao.insertHistory(request,PermissionCodes.CATALOG_VERSION,target,change,group,userId,grant==null?null:grant.type(),grant==null?null:grant.code(),field,before,after,
                SecurityUtil.getCurrentLoginId().isPresent()?SecurityUtil.getCurrentEsntlId().orElse(null):null,auditLogin(),reason);
    }

    public void lockAdministration() {
        if (jdbc.queryForList(vendorSql.selectForLock("authrt_cd","tb_authrt_info","WHERE authrt_cd='ROLE_ADMIN'",RowLock.FOR_UPDATE),String.class).isEmpty()) {
            throw new IllegalStateException("Reserved authorization lock row missing");
        }
    }

    /** Recheck current account status and permission after serialization. Login-only lockout preserves an active session. */
    @Transactional(propagation=Propagation.MANDATORY)
    public void lockAndAuthorize(String permission) {
        SecurityUtil.assertPermission(permission);
        lockAdministration();
        String actor = SecurityUtil.getCurrentEsntlId().orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        Boolean allowed = jdbc.queryForObject(vendorSql.existsQuery("""
                  SELECT 1 FROM tb_user_info u
                  JOIN tb_authrt_user_map m ON m.scrty_dcsn_trgt_id=u.esntl_id
                  JOIN tb_authrt_grnt_map g ON g.authrt_cd=m.authrt_cd
                  WHERE u.esntl_id=? AND u.user_stts_cd='P'
                    AND g.authrt_type_cd='OPERATION' AND g.authrt_grnt_cd=?
                    AND (m.authrt_end_ymd IS NULL OR m.authrt_end_ymd>=?)
                """), Boolean.class, actor, permission, AuthorizationTerm.today());
        if (!Boolean.TRUE.equals(allowed)) throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
    }

    /**
     * Caller retains its own operation permission. Protected targets additionally need the two
     * trusted administration permissions, read from the DB after the shared serialization lock.
     * Inactive or locked targets retain protection: their grants, not ability to log in, classify them.
     */
    @Transactional(propagation=Propagation.MANDATORY)
    @Override
    public void authorizeProtectedAccountChange(String esntlId) {
        lockAdministration();
        boolean protectedAccount = memberAssignments(esntlId).keySet().stream()
                .anyMatch(group -> readGrants(group).stream().anyMatch(AuthorizationAdministrationService::isProtectedGrant));
        if (protectedAccount) authorizeProtectedAdministration();
    }

    private void authorizeProtectedAdministration() {
        lockAndAuthorize("AUTHRT_GRANT");
        lockAndAuthorize("AUTHRT_ASSIGN");
    }

    private static boolean isProtectedGrant(Grant grant) {
        return "OPERATION".equals(grant.type()) && PROTECTED_PERMISSIONS.contains(grant.code());
    }

    private static boolean isSensitiveAdministrationGrant(Grant grant) {
        return "OPERATION".equals(grant.type()) && SENSITIVE_ADMINISTRATION_PERMISSIONS.contains(grant.code());
    }

    /**
     * Active managers are those who administer grants and are not shut out of sign-in permanently. A login-policy
     * restriction (lmt_yn='Y', GAP-SEC-006) blocks sign-in exactly like deactivation, so it does not count; IP and
     * time-window restrictions still allow sign-in under their condition and do. A failed-password lock (lck_yn)
     * keeps the manager in {@code managers}; {@code unlocked} drops them until the lock expires by the sign-in rule
     * (User#hasLockExpired: lock time plus lock minutes has passed, or no lock time) — see {@link ManagerCounts}.
     * Expired memberships never count. {@code permanent} needs all three permissions from memberships without an end date.
     */
    @Override
    public ManagerCounts managerCounts() {
        LocalDateTime lockedBefore = ServiceTime.now().minus(lockDuration);
        return Objects.requireNonNull(jdbc.query("""
                  SELECT u.esntl_id, MAX(CASE WHEN coalesce(u.lck_yn,'N')<>'Y' OR u.lck_last_pnttm IS NULL
                    OR u.lck_last_pnttm<=? THEN 1 ELSE 0 END) AS unlocked,
                    MAX(CASE WHEN g.authrt_grnt_cd='AUTHRT_READ' AND m.authrt_end_ymd IS NULL THEN 1 ELSE 0 END)
                    * MAX(CASE WHEN g.authrt_grnt_cd='AUTHRT_GRANT' AND m.authrt_end_ymd IS NULL THEN 1 ELSE 0 END)
                    * MAX(CASE WHEN g.authrt_grnt_cd='AUTHRT_ASSIGN' AND m.authrt_end_ymd IS NULL THEN 1 ELSE 0 END) AS permanent
                  FROM tb_user_info u
                  JOIN tb_authrt_user_map m ON m.scrty_dcsn_trgt_id=u.esntl_id
                  JOIN tb_authrt_grnt_map g ON g.authrt_cd=m.authrt_cd AND g.authrt_type_cd='OPERATION'
                  WHERE u.user_stts_cd='P'
                    AND (m.authrt_end_ymd IS NULL OR m.authrt_end_ymd>=?)
                    AND NOT EXISTS (SELECT 1 FROM tb_login_policy p WHERE p.user_id=u.user_id AND p.lmt_yn='Y')
                  GROUP BY u.esntl_id HAVING MAX(CASE WHEN g.authrt_grnt_cd='AUTHRT_READ' THEN 1 ELSE 0 END)=1
                    AND MAX(CASE WHEN g.authrt_grnt_cd='AUTHRT_GRANT' THEN 1 ELSE 0 END)=1
                    AND MAX(CASE WHEN g.authrt_grnt_cd='AUTHRT_ASSIGN' THEN 1 ELSE 0 END)=1
                """, rs -> {
                    Set<String> managers = new HashSet<>();
                    Set<String> unlocked = new HashSet<>();
                    Set<String> permanent = new HashSet<>();
                    while (rs.next()) {
                        managers.add(rs.getString("esntl_id"));
                        if (rs.getInt("unlocked") == 1) unlocked.add(rs.getString("esntl_id"));
                        if (rs.getInt("permanent") == 1) permanent.add(rs.getString("esntl_id"));
                    }
                    return new ManagerCounts(managers, unlocked, permanent);
                }, lockedBefore, AuthorizationTerm.today()));
    }

    @Override
    public void protectLastManager(ManagerCounts previous) {
        // 앞서 관리자가 하나도 없었으면 지킬 것이 없다 — 이 가드가 관리자를 만들어 내지는 않는다.
        if (previous.managers().isEmpty()) return;
        ManagerCounts now = managerCounts();
        if (now.managers().isEmpty()) {
            invalid("마지막 활성 권한관리자의 기능 권한 또는 그룹을 회수할 수 없습니다.");
        }
        if (!previous.permanent().isEmpty() && now.permanent().isEmpty()) {
            invalid("종료일 없는 권한관리자가 한 명은 남아야 합니다. 다른 사람을 종료일 없이 권한관리자로 배정한 뒤 다시 시도해 주세요.");
        }
        if (!now.unlocked().isEmpty()) return;
        // 로그인할 수 있는 관리자가 남지 않았다. 이 변경이 자격을 거둔 사람 가운데 자격을 지켰다면 지금 로그인할 수 있었을 사람이
        //   있을 때만 이 변경 탓이다. 판정은 지금 시각의 잠금으로 한다 — 처음 읽은 뒤 다른 트랜잭션의 로그인 실패로 잠기거나
        //   잠금이 풀린 것은 이 변경과 무관하다.
        Set<String> revoked = new HashSet<>(previous.managers());
        revoked.removeAll(now.managers());
        if (revoked.stream().anyMatch(this::canSignInByLock)) {
            invalid("마지막 활성 권한관리자의 기능 권한 또는 그룹을 회수할 수 없습니다.");
        }
    }

    /** 잠금만 보아 지금 로그인할 수 있는가 — {@link #managerCounts} 의 unlocked 와 같은 판정이다. 자격·상태는 보지 않는다. */
    private boolean canSignInByLock(String esntlId) {
        LocalDateTime lockedBefore = ServiceTime.now().minus(lockDuration);
        Long rows = jdbc.queryForObject("""
                  SELECT count(*) FROM tb_user_info u WHERE u.esntl_id=?
                    AND (coalesce(u.lck_yn,'N')<>'Y' OR u.lck_last_pnttm IS NULL OR u.lck_last_pnttm<=?)
                """, Long.class, esntlId, lockedBefore);
        return rows != null && rows > 0;
    }
}
