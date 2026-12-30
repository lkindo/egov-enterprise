package nuri.business.service.deptjob;

import com.querydsl.core.BooleanBuilder;
import com.querydsl.core.types.dsl.Expressions;
import com.querydsl.jpa.JPAExpressions;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.deptjob.DeptJob;
import nuri.business.domain.deptjob.DeptJobBox;
import nuri.business.domain.deptjob.DeptJobBoxRepository;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.deptjob.DeptJobStatus;
import nuri.business.domain.deptjob.QDeptJob;
import nuri.business.domain.organization.OrganizationManageRepository;
import nuri.business.domain.user.entity.QUser;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.business.service.deptjob.dto.DeptJobDto;
import nuri.business.service.deptjob.dto.DeptJobMapper;
import nuri.business.service.deptjob.dto.DeptJobSaveRequest;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.LikePatterns;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
public class DeptJobService extends BaseAbstractService {
    private static final Pattern PRIORITY_PATTERN =
            Pattern.compile(DeptJobSaveRequest.PRIORITY_PATTERN);
    private static final Pattern STATUS_PATTERN = Pattern.compile(DeptJobStatus.PATTERN);

    private final DeptJobRepository deptJobRepository;
    private final DeptJobBoxRepository deptJobBoxRepository;
    private final UserRepository userRepository;
    private final OrganizationManageRepository organizationManageRepository;
    private final DeptJobMapper deptJobMapper;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final DeptJobPeople people;

    public DeptJobService(DeptJobRepository deptJobRepository,
            DeptJobBoxRepository deptJobBoxRepository,
            UserRepository userRepository,
            OrganizationManageRepository organizationManageRepository,
            DeptJobMapper deptJobMapper,
            AttachmentAssignmentPolicy attachmentAssignmentPolicy,
            ApplicationEventPublisher eventPublisher) {
        this.deptJobRepository = required(deptJobRepository, "DeptJobRepository 는 null 일 수 없습니다");
        this.deptJobBoxRepository = required(deptJobBoxRepository, "DeptJobBoxRepository 는 null 일 수 없습니다");
        this.userRepository = required(userRepository, "UserRepository 는 null 일 수 없습니다");
        this.organizationManageRepository = required(organizationManageRepository,
                "OrganizationManageRepository 는 null 일 수 없습니다");
        this.deptJobMapper = required(deptJobMapper, "DeptJobMapper 는 null 일 수 없습니다");
        this.attachmentAssignmentPolicy = required(attachmentAssignmentPolicy,
                "AttachmentAssignmentPolicy 는 null 일 수 없습니다");
        this.people = new DeptJobPeople(this.userRepository,
                required(eventPublisher, "ApplicationEventPublisher 는 null 일 수 없습니다"));
    }

    /** 새로 담당자가 된 사람에게 알린다. 스스로 맡은 업무는 알리지 않는다. */
    private void notifyAssignee(String assigneeEsntlId, String actorEsntlId, DeptJob deptJob) {
        if (assigneeEsntlId == null || assigneeEsntlId.isBlank() || assigneeEsntlId.equals(actorEsntlId)) {
            return;
        }
        people.notify(DeptJobNotificationTopics.CHANGE, assigneeEsntlId, deptJob, "업무가 배정되었습니다", null);
    }

    /**
     * 담당에서 빠진 사람에게 알린다. 등록자가 업무를 자기에게 되돌리면 내용까지 고칠 수 있으므로, 맡았던 사람이 모르는
     * 사이 업무가 바뀌지 않게 한다. 스스로 넘긴 경우는 알리지 않는다.
     */
    private void notifyPreviousAssignee(String previousEsntlId, String actorEsntlId, DeptJob deptJob) {
        if (previousEsntlId == null || previousEsntlId.isBlank() || previousEsntlId.equals(actorEsntlId)) {
            return;
        }
        people.notify(DeptJobNotificationTopics.CHANGE, previousEsntlId, deptJob, "담당자가 변경되었습니다", null);
    }

    /**
     * 부서 업무 목록.
     *
     * <p><b>[소유 스코프]</b> {@code mineOnly=true}(화면 기본값)면 <b>내가 담당자인 업무</b>만 돌려준다.
     * 부서 전체 열람은 호출자가 명시적으로 {@code false} 를 줄 때만 열린다(화면의 스코프 토글).</p>
     *
     * <p><b>⚠ 식별자 축</b> — {@code pic_id} 에 저장되는 값은 <b>esntlId</b> 다
     * ({@link #createDeptJob} 이 {@code CustomUserDetails.getEsntlId()} 를 넣고,
     * {@link #toDtos} 가 {@code userRepository.findByEsntlIdIn(picIds)} 로 이름을 푼다).
     * 반면 감사 컬럼 {@code frstRgtrId} 는 <b>loginId</b> 다({@code LoginUserAuditorAware}).
     * 두 축을 뒤바꿔 비교하면 예외 없이 조용히 0건이 되어 "내 업무가 하나도 안 보이는" 증상이 된다 —
     * 이 저장소에서 반복된 실패 유형이라 축을 각각 명시해 비교한다.</p>
     *
     * <p><b>[담당자 없는 행]</b> {@code pic_id} 는 물리 스키마상 nullable 이라, 예전 등록·직접 INSERT 로 들어온 행은
     * 담당자가 비어 있을 수 있다. 담당자 계정을 삭제해 공석이 된 업무({@code DeptJobRepository#releasePicByPicIdIn})도 그렇다.
     * 그런 행을 {@code picId = 나} 로만 거르면 <b>아무에게도 보이지 않는 유령 데이터</b>가 된다.
     * 그래서 담당자가 비어 있으면 <b>등록자(frstRgtrId, loginId)</b> 를 담당자로 간주해 되살린다.
     * (쓰기 인가의 폴백 규칙과 동일하다 — {@link #assertPicOrAdmin} 참조.)</p>
     */
    public Page<DeptJobDto> getDeptJobList(String deptId, Long deptTaskBoxSn, String searchCondition, String keyword,
            boolean mineOnly, DeptJobListStatus status, Pageable pageable) {
        return getDeptJobList(DeptJobListFilter.of(
                deptId, deptTaskBoxSn, false, searchCondition, keyword, mineOnly, status, null, null, null), pageable);
    }

    public Page<DeptJobDto> getDeptJobList(DeptJobListFilter filter, Pageable pageable) {
        DeptJobListFilter criteria = required(filter, "filter 는 null 일 수 없습니다");
        Pageable requested = required(pageable, "pageable 는 null 일 수 없습니다");
        QDeptJob deptJob = QDeptJob.deptJob;
        BooleanBuilder builder = new BooleanBuilder();

        if (criteria.mineOnly()) {
            BooleanBuilder mine = mineCondition(deptJob);

            // 신원을 확정할 수 없으면 fail-closed. 조건을 붙이지 않으면 "내 업무만" 요청이
            // 전체 목록으로 조용히 승격되어 스코프가 무력화된다(이 엔드포인트는 인증 필수라
            // 정상 경로에서는 도달하지 않는다).
            if (!mine.hasValue()) {
                return Page.empty(requested);
            }
            builder.and(mine);
        } else if (!isDeptJobAdmin()) {
            // '부서 전체' 는 **내 소속 부서**의 업무함에 든 업무다(관리자는 전체). 내가 담당인 업무는 다른 부서 업무함에
            //   있어도 함께 보인다('내 업무' 가 '부서 전체' 의 부분집합으로 남도록). 상세 열람 인가와 같은 범위다.
            BooleanBuilder visible = mineCondition(deptJob);
            // 내가 등록해 남에게 맡긴 업무도 보인다. 업무함을 정하지 않았거나 다른 부서 업무함에 두면 아래 조건에도 들지 않아,
            //   등록자가 상세는 열 수 있는데(assertCanViewDeptJob) 어느 목록에서도 그 업무를 찾을 수 없다.
            SecurityUtil.getCurrentLoginId().ifPresent(myLoginId -> visible.or(deptJob.frstRgtrId.eq(myLoginId)));
            List<Long> myBoxSns = currentDeptId()
                    .map(myDept -> deptJobBoxRepository.findByDeptId(myDept).stream()
                            .map(box -> box.getDeptTaskBoxSn())
                            .collect(Collectors.toList()))
                    .orElse(List.of());
            if (!myBoxSns.isEmpty()) {
                visible.or(deptJob.deptTaskBoxSn.in(myBoxSns));
            }
            if (!visible.hasValue()) {
                return Page.empty(requested);
            }
            builder.and(visible);
        }

        if (criteria.unassignedBox()) {
            builder.and(deptJob.deptTaskBoxSn.isNull());
        } else if (criteria.deptTaskBoxSn() != null) {
            // 부서와 업무함을 함께 지정했을 때 소속이 다르면 조용히 업무함만 보지 않고 빈 결과를 돌려준다.
            if (criteria.deptId() != null) {
                List<String> boxDeptIds = deptJobBoxRepository.findDeptIdByBoxSn(criteria.deptTaskBoxSn());
                if (boxDeptIds.isEmpty() || !criteria.deptId().equals(boxDeptIds.getFirst())) {
                    return Page.empty(requested);
                }
            }
            builder.and(deptJob.deptTaskBoxSn.eq(criteria.deptTaskBoxSn()));
        } else if (criteria.deptId() != null) {
            List<Long> boxSns = deptJobBoxRepository.findByDeptId(criteria.deptId()).stream()
                    .map(box -> box.getDeptTaskBoxSn())
                    .collect(Collectors.toList());
            if (!boxSns.isEmpty()) {
                builder.and(deptJob.deptTaskBoxSn.in(boxSns));
            } else {
                return Page.empty(requested);
            }
        }

        builder.and(criteria.status().condition(deptJob));
        if (criteria.taskStatus() != null) {
            builder.and(deptJob.deptTaskSttsCd.eq(criteria.taskStatus()));
        }
        if (criteria.priority() != null) {
            builder.and(deptJob.prrtyRnk.eq(criteria.priority()));
        }
        if (criteria.dueFilter() != null) {
            builder.and(criteria.dueFilter().condition(deptJob, LocalDate.now(ServiceTime.clock())));
        }

        String keyword = criteria.keyword();
        String searchCondition = criteria.searchCondition();
        if (keyword != null && !keyword.isEmpty()) {
            String pattern = "%" + LikePatterns.literal(keyword) + "%";
            if ("0".equals(searchCondition)) { // 부서업무명
                builder.and(Expressions.booleanTemplate("{0} ilike {1} escape '!'", deptJob.deptTaskNm, pattern));
            } else if ("1".equals(searchCondition)) { // 부서업무내용
                builder.and(Expressions.booleanTemplate("{0} ilike {1} escape '!'", deptJob.deptTaskCn, pattern));
            } else if ("2".equals(searchCondition)) { // 담당자 이름·로그인 ID·고유 ID
                QUser assignee = QUser.user;
                var matchingAssignees = JPAExpressions.select(assignee.esntlId).from(assignee)
                        .where(Expressions.booleanTemplate("{0} ilike {1} escape '!'", assignee.userNm, pattern)
                                .or(Expressions.booleanTemplate("{0} ilike {1} escape '!'", assignee.userId, pattern)));
                builder.and(Expressions.booleanTemplate("{0} ilike {1} escape '!'", deptJob.picId, pattern)
                        .or(deptJob.picId.in(matchingAssignees)));
            }
        }
        // 정렬 없는 페이지 조회는 DB 가 순서를 보장하지 않아 페이지 사이에 같은 업무가 겹치거나 빠질 수 있다.
        //   요청이 정렬을 주지 않으면 상태 구분이 정한 순서로 둔다.
        Pageable ordered = requested.getSort().isSorted() ? requested
                : PageRequest.of(requested.getPageNumber(), requested.getPageSize(), criteria.status().sort());
        // 업무함·부서·담당자 이름은 페이지 단위로 한 번에 읽는다(행마다 조회하면 N+1).
        Page<DeptJob> page = deptJobRepository.findAll(builder, ordered);
        return new PageImpl<>(toDtos(page.getContent()), page.getPageable(),
                page.getTotalElements());
    }

    private DeptJob findDeptJob(Long deptTaskSn) {
        return deptJobRepository.findById(required(deptTaskSn, "deptTaskSn 은 null 일 수 없습니다"))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    public DeptJobDto getDeptJob(Long deptTaskSn) {
        return toDto(findViewable(deptTaskSn));
    }

    /** 현재 사용자가 볼 수 있는 업무. 없으면 404, 볼 수 없으면 403 이다. 댓글도 같은 범위를 쓴다. */
    DeptJob findViewable(Long deptTaskSn) {
        DeptJob deptJob = findDeptJob(deptTaskSn);
        assertCanViewDeptJob(deptJob);
        return deptJob;
    }

    /**
     * 다른 기능이 만든 업무들의 상태. 지금 있는 업무만 담고, 현재 사용자가 볼 수 없는 업무면 상태를 비운다.
     *
     * @return 업무 번호 → 업무 상태 코드
     */
    public Map<Long, Optional<String>> visibleStatuses(Collection<Long> deptTaskSns) {
        Map<Long, Optional<String>> statuses = new HashMap<>();
        if (deptTaskSns.isEmpty()) {
            return statuses;
        }
        List<DeptJob> jobs = deptJobRepository.findAllById(deptTaskSns);
        if (!SecurityUtil.hasPermission("DEPT_JOB_READ")) {
            jobs.forEach(job -> statuses.put(job.getDeptTaskSn(), Optional.empty()));
            return statuses;
        }
        boolean admin = isDeptJobAdmin();
        Set<Long> boxIdsToCheck = new HashSet<>();
        if (!admin) {
            for (DeptJob job : jobs) {
                if (!isAssignee(job) && !isRegistrar(job) && job.getDeptTaskBoxSn() != null) {
                    boxIdsToCheck.add(job.getDeptTaskBoxSn());
                }
            }
        }
        Set<Long> myDeptBoxIds = Set.of();
        if (!boxIdsToCheck.isEmpty()) {
            String myDept = currentDeptId().orElse(null);
            if (myDept != null) {
                myDeptBoxIds = new HashSet<>();
                for (DeptJobBox box : deptJobBoxRepository.findAllById(boxIdsToCheck)) {
                    if (myDept.equals(box.getDeptId())) {
                        myDeptBoxIds.add(box.getDeptTaskBoxSn());
                    }
                }
            }
        }
        for (DeptJob job : jobs) {
            boolean visible = admin || isAssignee(job) || isRegistrar(job)
                    || (job.getDeptTaskBoxSn() != null && myDeptBoxIds.contains(job.getDeptTaskBoxSn()));
            statuses.put(job.getDeptTaskSn(), visible ? Optional.of(job.getDeptTaskSttsCd()) : Optional.empty());
        }
        return statuses;
    }

    /**
     * 부서 업무 상세 열람 권한 — 담당자·등록자·같은 부서 구성원·관리자만 통과한다.
     *
     * <p>번호만 바꿔 다른 부서의 업무를 여는 IDOR 를 막는다. 같은 부서는 업무가 든
     * 업무함의 부서({@code tb_dept_job_bx.dept_id})와 내 소속 부서({@code tb_user_info.ognz_id})로 판정한다.
     * 업무함이 없는 업무는 부서를 알 수 없으므로 담당자·등록자·관리자만 연다.</p>
     */
    private void assertCanViewDeptJob(DeptJob deptJob) {
        if (!canView(deptJob)) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
    }

    private boolean canView(DeptJob deptJob) {
        // 업무를 맡긴 등록자도 연다 — 다른 부서 사람에게 맡겨도 등록자가 자기 업무를 볼 수 있어야 한다.
        if (isDeptJobAdmin() || isAssignee(deptJob) || isRegistrar(deptJob)) {
            return true;
        }
        String myDept = currentDeptId().orElse(null);
        Long boxSn = deptJob.getDeptTaskBoxSn();
        return myDept != null && boxSn != null && deptJobBoxRepository.findById(boxSn)
                .map(box -> myDept.equals(box.getDeptId()))
                .orElse(false);
    }

    /** 담당자 판정 — 목록의 '내 업무' 와 같은 규칙(담당자 esntlId, 공석이면 등록자 loginId). */
    private boolean isAssignee(DeptJob deptJob) {
        String picId = deptJob.getPicId();
        if (picId == null || picId.isBlank()) {
            String myLoginId = SecurityUtil.getCurrentLoginId().orElse(null);
            return myLoginId != null && myLoginId.equals(deptJob.getFrstRgtrId());
        }
        return SecurityUtil.getCurrentEsntlId().map(picId::equals).orElse(false);
    }

    /** 등록자 판정 — 감사 컬럼 frstRgtrId 는 loginId 다. */
    private boolean isRegistrar(DeptJob deptJob) {
        String owner = deptJob.getFrstRgtrId();
        return owner != null && !owner.isBlank()
                && SecurityUtil.getCurrentLoginId().filter(owner::equals).isPresent();
    }

    /**
     * 담당자를 다시 지정한다. 등록자는 맡긴 업무의 담당자만 바꿀 수 있고 내용 수정·삭제는
     * 담당자·관리자에게 남는다. 새 담당자는 사용 중 계정이어야 하고 알림을 받는다.
     */
    @Transactional
    public void reassignDeptJob(Long deptTaskSn, String picId, Integer expectedVersion) {
        DeptJob deptJob = findDeptJob(deptTaskSn);
        assertCanReassign(deptJob);
        EntityVersions.assertCurrent(expectedVersion, deptJob.getVersion());
        if (picId == null || picId.isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "새 담당자를 골라 주세요.");
        }
        if (picId.equals(deptJob.getPicId())) {
            return;
        }
        String previousPicId = deptJob.getPicId();
        LockedUsers lockedUsers = people.lockInOrder(Arrays.asList(previousPicId, picId));
        assertActiveAssignee(picId, lockedUsers);
        deptJob.reassign(picId);
        notifyAssigneeChange(previousPicId, picId, deptJob);
    }

    /**
     * 상태를 바꾼다. 내용을 고칠 수 있는 사람만 할 수 있다 — 남에게 맡긴 등록자는 담당자만 바꿀 수 있고 상태는 바꾸지 못한다.
     * 완료하거나 완료를 취소하면 등록자와 담당자 가운데 바꾼 사람이 아닌 쪽에 알린다.
     */
    @Transactional
    public void changeDeptJobStatus(Long deptTaskSn, String statusCode, Integer expectedVersion) {
        DeptJob deptJob = findDeptJob(deptTaskSn);
        assertPicOrAdmin(deptJob, "DEPT_JOB_UPDATE_ALL");
        EntityVersions.assertCurrent(expectedVersion, deptJob.getVersion());
        if (statusCode == null || !STATUS_PATTERN.matcher(statusCode).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "상태는 할 일, 진행 중, 완료 중 하나를 골라 주세요.");
        }
        if (statusCode.equals(deptJob.getDeptTaskSttsCd())) {
            return;
        }
        boolean completing = DeptJobStatus.DONE.equals(statusCode);
        boolean completionChanged = completing || deptJob.isDone();
        Set<String> receivers = completionChanged
                ? people.counterparts(deptJob.getFrstRgtrId(), deptJob.getPicId(),
                        SecurityUtil.getCurrentEsntlId().orElse(null))
                : Set.of();
        LockedUsers lockedUsers = people.lockInOrder(receivers);
        deptJob.changeStatus(statusCode, ServiceTime.now());
        people.notifyReaders(DeptJobNotificationTopics.CHANGE, receivers, lockedUsers, deptJob,
                completing ? "업무가 완료되었습니다" : "업무 완료가 취소되었습니다", null);
    }

    private void notifyAssigneeChange(String previousPicId, String nextPicId, DeptJob deptJob) {
        String actor = SecurityUtil.getCurrentEsntlId().orElse(null);
        notifyAssignee(nextPicId, actor, deptJob);
        notifyPreviousAssignee(previousPicId, actor, deptJob);
    }

    /** 담당자 재지정 인가 — 담당자(공석이면 등록자)·등록자·전체 수정 권한자. */
    private void assertCanReassign(DeptJob deptJob) {
        if (isDeptJobAdmin() || isAssignee(deptJob) || isRegistrar(deptJob)) {
            return;
        }
        throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
    }

    /** '내 업무' 조건 — 담당자가 나이거나, 담당자가 공석이고 등록자가 나. 신원이 없으면 빈 조건이다. */
    private BooleanBuilder mineCondition(QDeptJob deptJob) {
        String myEsntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
        String myLoginId = SecurityUtil.getCurrentLoginId().orElse(null);
        BooleanBuilder mine = new BooleanBuilder();
        if (myEsntlId != null) {
            mine.or(deptJob.picId.eq(myEsntlId));
        }
        if (myLoginId != null) {
            mine.or(deptJob.picId.isNull().and(deptJob.frstRgtrId.eq(myLoginId)));
        }
        return mine;
    }

    /** 전체 부서의 업무를 보는 관리자 — 전체 수정 권한자를 관리자로 본다(쓰기 가드의 override 와 같은 권한). */
    private static boolean isDeptJobAdmin() {
        return SecurityUtil.hasPermission("DEPT_JOB_UPDATE_ALL");
    }

    /** 현재 사용자의 소속 부서. 신원이나 소속이 없으면 비어 있다. */
    private Optional<String> currentDeptId() {
        return SecurityUtil.getCurrentEsntlId()
                .flatMap(userRepository::findByEsntlId)
                .map(user -> user.getOgnzId())
                .filter(ognzId -> !ognzId.isBlank());
    }

    @Transactional
    public Long createDeptJob(DeptJobDto dto) {
        String creatorEsntlId = currentEsntlIdOrDeny();
        validatePriority(dto.getPrrtyRnk());

        // [담당자 기본값] 등록 폼(DeptJobForm)에는 비동기 검색 담당자 피커가 있고 선택 값이
        //   picId 로 그대로 온다. 다만 담당자는 선택 항목이라 미지정으로 올 수 있으므로,
        //   그때는 등록자를 담당자로 둔다(null 로 두면 목록의 담당자 칸이 비고 검색조건
        //   '담당자ID'가 무의미해진다). 축은 이 서비스의 형제 메서드들과 동일하게 esntlId 다.
        String picId = (dto.getPicId() != null && !dto.getPicId().isBlank())
                ? dto.getPicId()
                : creatorEsntlId;
        // 쓰기 잠금(FileMaster·DeptJobBox·User) 획득 전 저비용 비잠금 선검사로 존재·권한 위반을 먼저 차단한다.
        precheckJobBoxAssignable(dto.getDeptTaskBoxSn());
        assertAttachmentIsAssignable(dto.getAtchFileSn());
        if (dto.getAtchFileSn() != null) {
            // 첨부 추가·교체와 동일한 FileMaster → DeptJobBox → User → DeptJob 잠금 순서를 지킨다.
            attachmentAssignmentPolicy.lockMastersInOrder(dto.getAtchFileSn());
        }
        LockedUsers lockedUsers = assertJobBoxAssignable(dto.getDeptTaskBoxSn(), List.of(picId));
        assertLockedAttachmentIsAssignable(dto.getAtchFileSn());
        assertActiveAssignee(picId, lockedUsers);

        DeptJob deptJob = DeptJob.builder()
                .deptTaskBoxSn(dto.getDeptTaskBoxSn())
                .deptTaskNm(dto.getDeptTaskNm())
                .deptTaskCn(dto.getDeptTaskCn())
                .picId(picId)
                .prrtyRnk(dto.getPrrtyRnk())
                .atchFileSn(dto.getAtchFileSn())
                .ddlnYmd(resolveDeadline(dto.getDdlnYmd(), null))
                .build();
        DeptJob saved = deptJobRepository.save(deptJob);
        notifyAssignee(picId, creatorEsntlId, saved);
        return saved.getDeptTaskSn();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void updateDeptJob(Long deptTaskSn, DeptJobDto dto) {
        java.util.function.Consumer<DeptJob> authorize = target ->
                assertPicOrAdmin(target, "DEPT_JOB_UPDATE_ALL");
        Runnable action = () -> {
            DeptJob deptJob = findDeptJob(deptTaskSn);

            // 소유권 검증(IDOR 방어): 담당자 본인 또는 관리자만 수정 가능.
            // URL 의 id 만으로 남의 업무를 고칠 수 없게 한다.
            authorize.accept(deptJob);
            // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다(인가 판정 뒤).
            //   담당자 재지정(reassignDeptJob)도 버전을 올리므로, 재지정 뒤 옛 화면의 저장은 409 가 된다.
            EntityVersions.assertCurrent(dto.getVersion(), deptJob.getVersion());
            validatePriority(dto.getPrrtyRnk());
            Long previousAtchFileSn = deptJob.getAtchFileSn();
            Long nextAtchFileSn = dto.getAtchFileSn();
            boolean attachmentChanged = !Objects.equals(previousAtchFileSn, nextAtchFileSn);
            boolean releasingPreviousAttachment = previousAtchFileSn != null && attachmentChanged;
            // [담당자 보존] dto.picId 가 비어 오면 기존 담당자를 유지한다.
            //   update() 는 전달값을 그대로 덮어쓰므로, 담당자 필드를 보내지 않는 폼이 저장을 한 번만 해도
            //   pic_id 가 null 로 지워진다. 그러면 그 업무는 소유 스코프에서 이탈하고
            //   (담당자 공석 → 등록자 폴백) 담당자 본인이 되레 수정 권한을 잃는다.
            //   담당자 변경은 값을 실제로 담아 보낼 때만 일어나야 한다.
            String picId = (dto.getPicId() != null && !dto.getPicId().isBlank())
                    ? dto.getPicId()
                    : deptJob.getPicId();
            String previousPicId = deptJob.getPicId();
            boolean assigneeChanged = !Objects.equals(previousPicId, picId);
            String ddlnYmd = resolveDeadline(dto.getDdlnYmd(), deptJob.getDdlnYmd());
            boolean deadlineChanged = !Objects.equals(deptJob.getDdlnYmd(), ddlnYmd);
            boolean boxChanged = !Objects.equals(dto.getDeptTaskBoxSn(), deptJob.getDeptTaskBoxSn());
            // 쓰기 잠금 획득 전 저비용 비잠금 선검사로 존재·권한 위반을 먼저 차단하고, 잠금 아래에서 TOCTOU 를 재검증한다.
            if (boxChanged) {
                precheckJobBoxAssignable(dto.getDeptTaskBoxSn());
            }
            if (attachmentChanged && dto.getAtchFileSn() != null) {
                assertAttachmentIsAssignable(dto.getAtchFileSn());
            }
            if (attachmentChanged) {
                // 두 업무의 역방향 첨부 교체(A→B, B→A) 및 첨부 추가와 동일한 FileMaster(ID 오름차순) → DeptJobBox → User → DeptJob 순서를 지킨다.
                attachmentAssignmentPolicy.lockMastersInOrder(previousAtchFileSn, nextAtchFileSn);
            }
            Set<String> deadlineReceivers = new LinkedHashSet<>();
            if (deadlineChanged) {
                deadlineReceivers.addAll(people.counterparts(deptJob.getFrstRgtrId(), assigneeChanged ? null : picId,
                        SecurityUtil.getCurrentEsntlId().orElse(null)));
            }
            if (assigneeChanged) {
                // 담당자도 함께 바뀌면 새 담당자는 배정 알림만 받는다.
                deadlineReceivers.remove(picId);
            }
            List<String> usersToLock = new ArrayList<>(deadlineReceivers);
            if (assigneeChanged) {
                usersToLock.add(previousPicId);
                usersToLock.add(picId);
            }
            LockedUsers lockedUsers = boxChanged
                    ? assertJobBoxAssignable(dto.getDeptTaskBoxSn(), usersToLock)
                    : people.lockInOrder(usersToLock);

            if (attachmentChanged && dto.getAtchFileSn() != null) {
                assertLockedAttachmentIsAssignable(dto.getAtchFileSn());
            }

            if (assigneeChanged) {
                assertActiveAssignee(picId, lockedUsers);
            }

            deptJob.update(
                    dto.getDeptTaskBoxSn(),
                    dto.getDeptTaskNm(),
                    dto.getDeptTaskCn(),
                    picId,
                    dto.getPrrtyRnk(),
                    dto.getAtchFileSn());
            deptJob.changeDeadline(ddlnYmd);
            if (releasingPreviousAttachment) {
                deptJobRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(previousAtchFileSn);
            }
            if (!Objects.equals(previousPicId, picId)) {
                notifyAssigneeChange(previousPicId, picId, deptJob);
            }
            people.notifyReaders(DeptJobNotificationTopics.CHANGE, deadlineReceivers, lockedUsers, deptJob,
                    ddlnYmd == null ? "업무 마감일이 삭제되었습니다" : "업무 마감일이 변경되었습니다",
                    ddlnYmd == null ? null : DeptJobPeople.deadlineText(ddlnYmd));
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                DeptJob existing = findDeptJob(deptTaskSn);
                authorize.accept(existing);
                Long previous = existing.getAtchFileSn();
                return previous != null && !Objects.equals(previous, dto.getAtchFileSn()) ? previous : null;
            }, action);
            return;
        }
        action.run();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteDeptJob(Long deptTaskSn, Integer version) {
        java.util.function.Consumer<DeptJob> assertDeletable = target -> {
            assertPicOrAdmin(target, "DEPT_JOB_DELETE_ALL");
            // 화면이 읽은 뒤 내용·담당자·상태가 바뀐 업무를 보지 않고 지우지 않게 한다(인가 판정 뒤).
            EntityVersions.assertCurrent(version, target.getVersion());
        };
        Runnable action = () -> {
            // 없는 id 는 404 로, 남의 업무는 인가 실패로 되돌린다.
            DeptJob deptJob = findDeptJob(deptTaskSn);

            assertDeletable.accept(deptJob);

            Long atchFileSn = deptJob.getAtchFileSn();
            if (atchFileSn != null) {
                attachmentAssignmentPolicy.lockForRelease(atchFileSn);
            }
            deptJobRepository.delete(deptJob);
            if (atchFileSn != null) {
                deptJobRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                DeptJob existing = findDeptJob(deptTaskSn);
                // 저장소에서 지울 준비를 하기 전에도 본다. 저장소가 답하지 않으면 거절할 요청이 500 이 된다.
                assertDeletable.accept(existing);
                return existing.getAtchFileSn();
            }, action);
            return;
        }
        action.run();
    }

    /**
     * 요청이 뜻하는 마감일 — 보내지 않으면(null) 지금 값을 유지하고, 빈 문자열이면 지우고, 날짜면 그 날짜로 바꾼다.
     * 유지로 보는 이유: 마감일을 모르는 옛 화면의 저장도 버전이 맞으면 통과하므로, 비움으로 보면 마감일이 조용히 사라진다.
     */
    private static String resolveDeadline(String requested, String current) {
        if (requested == null) {
            return current;
        }
        String ymd = Ymd.compact(requested);
        return ymd.isEmpty() ? null : ymd;
    }

    private static void validatePriority(String priority) {
        if (priority != null && !PRIORITY_PATTERN.matcher(priority).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, DeptJobSaveRequest.PRIORITY_MESSAGE);
        }
    }

    /** 쓰기 잠금 전 스칼라 프로젝션으로 업무함 존재·소속을 먼저 확인한다(L1 캐시에 엔티티를 올리지 않는다). */
    private void precheckJobBoxAssignable(Long boxSn) {
        if (boxSn == null) {
            return;
        }
        List<String> boxDeptIds = deptJobBoxRepository.findDeptIdByBoxSn(boxSn);
        if (boxDeptIds.isEmpty()) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "부서업무함을 찾을 수 없습니다.");
        }
        if (isDeptJobAdmin()) {
            return;
        }
        String boxDeptId = boxDeptIds.getFirst();
        String actorEsntlId = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank()).orElse(null);
        String myDept = actorEsntlId == null ? null
                : deptJobBoxRepository.findUserDeptId(actorEsntlId)
                        .filter(ognzId -> !ognzId.isBlank())
                        .orElse(null);
        if (myDept == null || !myDept.equals(boxDeptId)) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "소속 부서의 업무함만 지정할 수 있습니다.");
        }
    }

    /**
     * 업무함 지정 인가 — 존재 여부와 함께 일반 사용자는 본인 소속 부서의 업무함에만 등록·이동할 수 있다.
     * 전체 수정 권한자({@code DEPT_JOB_UPDATE_ALL})는 모든 부서 및 미지정 부서 업무함에 지정할 수 있고,
     * {@code boxSn == null}(업무함 미지정·해제)은 부서 미배정 사용자를 포함해 모두 허용한다.
     *
     * <p>업무함(DeptJobBox) → 관련 사용자 행(등록·수정자 및 새 담당자를 esntlId 오름차순) 순으로 비관적 잠금을 잡아,
     * 동시 부서 이동 TOCTOU 와 일괄 사용자 삭제(UserService#cleanupDependentsAndDelete)와의 교착을 함께 막는다.</p>
     */
    private LockedUsers assertJobBoxAssignable(Long boxSn, List<String> extraUserIdsToLock) {
        if (boxSn == null) {
            return people.lockInOrder(extraUserIdsToLock);
        }
        DeptJobBox box = deptJobBoxRepository.findByIdForUpdate(boxSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "부서업무함을 찾을 수 없습니다."));
        if (isDeptJobAdmin()) {
            return people.lockInOrder(extraUserIdsToLock);
        }
        String actorEsntlId = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank()).orElse(null);
        List<String> allIds = new ArrayList<>(extraUserIdsToLock);
        allIds.add(actorEsntlId);
        LockedUsers lockedUsers = people.lockInOrder(allIds);
        String myDept = actorEsntlId == null ? null
                : lockedUsers.find(actorEsntlId)
                        .map(User::getOgnzId)
                        .filter(ognzId -> !ognzId.isBlank())
                        .orElse(null);
        if (myDept == null || !myDept.equals(box.getDeptId())) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "소속 부서의 업무함만 지정할 수 있습니다.");
        }
        return lockedUsers;
    }

    /**
     * 부서 업무 쓰기 인가 — <b>담당자 본인 또는 관리자</b>(백엔드 헌법 제8조: 서비스 레이어 재검증).
     *
     * <p>컨트롤러 operation binding({@code DEPT_JOB_UPDATE}·{@code DEPT_JOB_DELETE})은 "그 기능을 쓸 수 있는가"만
     * 본다(기본 그룹에 ROLE_USER 포함). 그것만으로는 권한을 가진 아무나 URL 의 id 를 바꿔 남의 업무를 고칠 수
     * 있으므로(IDOR),
     * 실제 소유 판정은 반드시 이 계층에서 한다.</p>
     *
     * <p><b>[담당자 축 = esntlId]</b> {@code pic_id} 에는 esntlId 가 저장되므로
     * {@code getCurrentEsntlId()} 와 비교한다. 감사 컬럼용
     * {@link SecurityUtil#assertOwnerOrPermission(String, String)}(loginId 기준)을
     * 여기에 쓰면 축이 어긋나 담당자 본인이 상시 403 을 맞는다.</p>
     *
     * <p><b>[담당자 공석 폴백]</b> {@code pic_id} 는 nullable 이다. 담당자가 비어 있는 행에
     * 담당자 검사만 걸면 <b>관리자 외에는 아무도 손댈 수 없는 고아 데이터</b>가 된다.
     * 그래서 담당자가 없을 때만 등록자(frstRgtrId=loginId) 기준으로 판정한다.
     * 담당자가 지정돼 있으면 등록자라도 통과시키지 않는다 — 승인된 규칙이 "담당자 본인 또는 관리자"이고,
     * 등록자를 상시 허용하면 업무를 넘겨받은 담당자가 원 등록자의 수정을 막을 수 없기 때문이다.</p>
     *
     * @throws BusinessException ACCESS_DENIED(403) — 담당자도 관리자도 아닐 때.
     *         존재하지 않는 id 는 호출부에서 이미 RESOURCE_NOT_FOUND(404)로 갈린다.
     */
    private void assertPicOrAdmin(DeptJob deptJob, String overridePermission) {
        String picId = deptJob.getPicId();
        if (picId == null || picId.isBlank()) {
            // 담당자 공석 — 등록자 기준(loginId)으로 판정한다.
            SecurityUtil.assertOwnerOrPermission(deptJob.getFrstRgtrId(), overridePermission);
            return;
        }

        SecurityUtil.assertOwnerOrPermissionByEsntlId(picId, overridePermission);
    }

    /** 인증된 CustomUserDetails에서만 생성 actor의 esntlId를 취한다. */
    private String currentEsntlIdOrDeny() {
        String loginId = SecurityUtil.getCurrentLoginId().orElse(null);
        String esntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
        if (loginId == null || loginId.isBlank() || esntlId == null || esntlId.isBlank()) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
        return esntlId;
    }

    /** 신규 배정만 현재 사용 중 계정인지 확인한다. 기존 비활성 담당자의 업무 정정은 허용한다. */
    private void assertActiveAssignee(String esntlId, LockedUsers lockedUsers) {
        Optional<User> user = lockedUsers.byEsntlId().containsKey(esntlId)
                ? lockedUsers.byEsntlId().get(esntlId)
                : userRepository.findByEsntlId(esntlId);
        user.filter(found -> "P".equals(found.getUserSttsCd()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE));
    }

    /** 공유 업무에 연결하기 전에 첨부의 존재와 재게시 권한을 확인한다. */
    private void assertAttachmentIsAssignable(Long atchFileSn) {
        if (atchFileSn == null) {
            return;
        }
        attachmentAssignmentPolicy.assertAssignable(atchFileSn);
    }

    /** 비관적 잠금 구간 안에서 잠금 행 기준으로 첨부 존재·재게시 권한을 재검증한다. */
    private void assertLockedAttachmentIsAssignable(Long atchFileSn) {
        if (atchFileSn == null) {
            return;
        }
        attachmentAssignmentPolicy.assertLockedAssignable(atchFileSn);
    }

    /**
     * 수정·삭제 가능 여부 — {@link #assertPicOrAdmin} 과 컨트롤러 기능 권한을 예외 대신 boolean 으로 계산한다.
     * 같은 부서 사람은 업무를 보지만 고칠 수 있는 사람은 담당자(공석이면 등록자)·관리자뿐이다.
     * 표시용 힌트이고 인가는 쓰기 경로가 집행한다.
     */
    private boolean canWrite(DeptJob deptJob, String operationPermission, String overridePermission) {
        if (!SecurityUtil.hasPermission(operationPermission)) {
            return false;
        }
        if (SecurityUtil.hasPermission(overridePermission)) {
            return true;
        }
        String picId = deptJob.getPicId();
        if (picId == null || picId.isBlank()) {
            String owner = deptJob.getFrstRgtrId();
            return owner != null && !owner.isBlank()
                    && SecurityUtil.getCurrentLoginId().filter(owner::equals).isPresent();
        }
        return SecurityUtil.getCurrentEsntlId().filter(picId::equals).isPresent();
    }

    private DeptJobDto toDto(DeptJob entity) {
        return toDtos(List.of(entity)).getFirst();
    }

    /** 업무함·부서·담당자 이름을 페이지 단위로 한 번씩 읽어 붙인다 — 행마다 따로 읽으면 한 페이지(20행)에 최대 60번을 더 조회한다. */
    private List<DeptJobDto> toDtos(List<DeptJob> entities) {
        Map<Long, DeptJobBox> boxes = new HashMap<>();
        Set<Long> boxSns = entities.stream().map(DeptJob::getDeptTaskBoxSn).filter(Objects::nonNull)
                .collect(Collectors.toSet());
        if (!boxSns.isEmpty()) {
            deptJobBoxRepository.findAllById(boxSns).forEach(box -> boxes.put(box.getDeptTaskBoxSn(), box));
        }
        Map<String, String> deptNames = new HashMap<>();
        Set<String> deptIds = boxes.values().stream().map(DeptJobBox::getDeptId)
                .filter(Objects::nonNull).collect(Collectors.toSet());
        if (!deptIds.isEmpty()) {
            organizationManageRepository.findByOgnzIdIn(deptIds).forEach(org -> deptNames.put(org.getOgnzId(), org.getOgnzNm()));
        }
        Map<String, String> picNames = new HashMap<>();
        Set<String> picIds = entities.stream().map(DeptJob::getPicId).filter(Objects::nonNull)
                .collect(Collectors.toSet());
        if (!picIds.isEmpty()) {
            userRepository.findByEsntlIdIn(picIds).forEach(user -> picNames.put(user.getEsntlId(), user.getUserNm()));
        }
        return entities.stream().map(entity -> toDto(entity, boxes, deptNames, picNames)).toList();
    }

    private DeptJobDto toDto(DeptJob entity, Map<Long, DeptJobBox> boxes,
            Map<String, String> deptNames, Map<String, String> picNames) {
        DeptJobDto dto = deptJobMapper.toDto(entity);
        dto.setEditable(canWrite(entity, "DEPT_JOB_UPDATE", "DEPT_JOB_UPDATE_ALL"));
        dto.setDeletable(canWrite(entity, "DEPT_JOB_DELETE", "DEPT_JOB_DELETE_ALL"));
        // 업무를 볼 수 있어 이 응답을 받은 사람이므로 기능 권한만 본다(등록은 DeptJobCommentService 가 다시 판정한다).
        dto.setCommentable(SecurityUtil.hasPermission("DEPT_JOB_READ") && SecurityUtil.hasPermission("DEPT_JOB_UPDATE"));
        dto.setDueState(DeptJobDueState.of(entity.isDone(), entity.getDdlnYmd(), LocalDate.now(ServiceTime.clock())));
        dto.setReassignable(SecurityUtil.hasPermission("DEPT_JOB_UPDATE")
                && (isDeptJobAdmin() || isAssignee(entity) || isRegistrar(entity)));

        // nullable 데이터에 required() 를 걸지 않는다 — dept_task_box_sn·dept_id·pic_id 는 모두 물리 스키마상 nullable 이고,
        //   업무함은 선택 항목이라 미지정 업무가 계속 만들어진다(null 이면 예외를 내면 목록·상세 조회가 통째로 깨진다).
        //   required() 는 프로그래밍 오류를 잡는 가드이지 비어 있을 수 있는 도메인 값에 쓸 것이 아니므로, id 가 없으면 조회를 건너뛴다.
        DeptJobBox box = entity.getDeptTaskBoxSn() == null ? null
                : boxes.get(entity.getDeptTaskBoxSn());
        if (box != null) {
            dto.setDeptTaskBoxNm(box.getDeptTaskBoxNm());
            dto.setDeptId(box.getDeptId());
            if (box.getDeptId() != null) {
                dto.setDeptNm(deptNames.get(box.getDeptId()));
            }
        }

        if (entity.getPicId() != null) {
            dto.setPicNm(picNames.get(entity.getPicId()));
        }

        return dto;
    }
}
