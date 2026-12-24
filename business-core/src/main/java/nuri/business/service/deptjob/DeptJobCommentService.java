package nuri.business.service.deptjob;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.deptjob.DeptJob;
import nuri.business.domain.deptjob.DeptJobComment;
import nuri.business.domain.deptjob.DeptJobCommentRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.business.service.deptjob.dto.DeptJobCommentDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 부서 업무의 댓글. 게시판 댓글 기능에 기대지 않는다 — 업무 관리는 모든 구성에 들어가는 공통 기반이고 게시판은 선택 기능이다.
 *
 * <p>업무를 볼 수 있는 사람이 읽고, 그 가운데 업무 수정 기능 권한이 있는 사람이 쓴다. 지우는 사람은 쓴 사람과 전체 삭제
 * 권한자뿐이다 — 담당자라도 남의 댓글은 지우지 못한다. 컨트롤러에는 기능 권한을 하나만 묶을 수 있어 나머지는 여기서 본다.</p>
 */
@Service
@Transactional(readOnly = true)
public class DeptJobCommentService extends BaseAbstractService {

    public static final int MAX_LENGTH = 4000;

    private final DeptJobService deptJobService;
    private final DeptJobCommentRepository commentRepository;
    private final UserRepository userRepository;
    private final DeptJobPeople people;

    public DeptJobCommentService(DeptJobService deptJobService, DeptJobCommentRepository commentRepository,
            UserRepository userRepository, ApplicationEventPublisher eventPublisher) {
        this.deptJobService = required(deptJobService, "DeptJobService 는 null 일 수 없습니다");
        this.commentRepository = required(commentRepository, "DeptJobCommentRepository 는 null 일 수 없습니다");
        this.userRepository = required(userRepository, "UserRepository 는 null 일 수 없습니다");
        this.people = new DeptJobPeople(this.userRepository,
                required(eventPublisher, "ApplicationEventPublisher 는 null 일 수 없습니다"));
    }

    /**
     * 최근에 쓴 것부터 읽는다. 열람 판정과 댓글을 한 시점의 자료로 읽는다 — 판정한 뒤 담당자가 바뀌면, 볼 수 없게 된 사람이 그 뒤에 쓴
     * 댓글까지 읽을 수 있다.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Page<DeptJobCommentDto> getComments(Long deptTaskSn, Pageable pageable) {
        SecurityUtil.assertPermission("DEPT_JOB_READ");
        deptJobService.findViewable(deptTaskSn);
        Page<DeptJobComment> page = commentRepository.findByDeptTaskSnOrderByDeptTaskCmntSnDesc(deptTaskSn,
                required(pageable, "pageable 는 null 일 수 없습니다"));
        Set<String> authorIds = page.getContent().stream().map(DeptJobComment::getUserInsdIdntfr)
                .filter(Objects::nonNull).collect(Collectors.toSet());
        Map<String, String> names = new HashMap<>();
        if (!authorIds.isEmpty()) {
            userRepository.findByEsntlIdIn(authorIds).forEach(user -> names.put(user.getEsntlId(), user.getUserNm()));
        }
        boolean writable = canWrite();
        return page.map(comment -> new DeptJobCommentDto(comment.getDeptTaskCmntSn(), comment.getCmntCn(),
                comment.getUserInsdIdntfr() == null ? null : names.get(comment.getUserInsdIdntfr()),
                comment.getCrtDt(), writable && canRemove(comment)));
    }

    /**
     * 댓글을 등록하고 등록자와 담당자 가운데 쓴 사람이 아닌 쪽에 알린다. 본문은 알림에 싣지 않는다 — 댓글을 지워도 알림에
     * 남기 때문이다. 업무의 버전은 올리지 않는다 — 그때 업무를 고치던 사람의 저장이 409 가 되지 않게 한다.
     */
    @Transactional
    public Long createComment(Long deptTaskSn, String cmntCn) {
        assertCanWrite();
        if (cmntCn == null || cmntCn.isBlank() || cmntCn.length() > MAX_LENGTH) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "댓글은 1자 이상 " + MAX_LENGTH + "자 이하로 입력해 주세요.");
        }
        DeptJob deptJob = deptJobService.findViewable(deptTaskSn);
        String author = SecurityUtil.getCurrentEsntlId().filter(id -> !id.isBlank())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        Set<String> receivers = people.counterparts(deptJob.getFrstRgtrId(), deptJob.getPicId(), author);
        // 쓴 사람의 외래키 검사도 그 계정의 행을 기다린다. 받는 사람만 먼저 잠그면 계정 삭제와 서로 기다릴 수 있어 함께 잠근다.
        Set<String> usersToLock = new HashSet<>(receivers);
        usersToLock.add(author);
        LockedUsers lockedUsers = people.lockInOrder(usersToLock);
        if (lockedUsers.find(author).isEmpty()) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
        Long commentSn;
        try {
            commentSn = commentRepository.saveAndFlush(DeptJobComment.create(deptTaskSn, cmntCn, author))
                    .getDeptTaskCmntSn();
        } catch (DataIntegrityViolationException deletedMeanwhile) {
            // 쓴 사람은 잠갔으므로 남은 외래키는 업무뿐이다 — 쓰는 사이 업무가 지워졌다.
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        people.notifyReaders(DeptJobNotificationTopics.COMMENT, receivers, lockedUsers, deptJob, "업무에 댓글이 등록되었습니다", null);
        return commentSn;
    }

    @Transactional
    public void deleteComment(Long deptTaskSn, Long deptTaskCmntSn) {
        assertCanWrite();
        deptJobService.findViewable(deptTaskSn);
        DeptJobComment comment = commentRepository.findByDeptTaskCmntSnAndDeptTaskSn(deptTaskCmntSn, deptTaskSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        SecurityUtil.assertOwnerOrPermissionByEsntlId(comment.getUserInsdIdntfr(), "DEPT_JOB_DELETE_ALL");
        commentRepository.delete(comment);
    }

    private static boolean canWrite() {
        return SecurityUtil.hasPermission("DEPT_JOB_READ") && SecurityUtil.hasPermission("DEPT_JOB_UPDATE");
    }

    private static void assertCanWrite() {
        SecurityUtil.assertPermission("DEPT_JOB_READ");
        SecurityUtil.assertPermission("DEPT_JOB_UPDATE");
    }

    /**
     * 쓴 사람 본인이거나 전체 삭제 권한자. 계정이 삭제된 사람의 댓글은 전체 삭제 권한자만 지운다.
     * 화면에 보일 단추를 정하는 값이고 인가는 {@link #deleteComment} 가 집행한다.
     */
    private static boolean canRemove(DeptJobComment comment) {
        return SecurityUtil.hasPermission("DEPT_JOB_DELETE_ALL")
                || (comment.getUserInsdIdntfr() != null
                        && SecurityUtil.getCurrentEsntlId().filter(comment.getUserInsdIdntfr()::equals).isPresent());
    }
}
