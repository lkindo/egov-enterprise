package nuri.business.service.comment;

import nuri.business.domain.comment.Comment;
import nuri.business.domain.comment.CommentRepository;
import nuri.business.domain.comment.exception.CommentErrorCode;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.comment.dto.CommentDto;
import nuri.foundation.core.community.CommunityBoardAccessPort;
import nuri.foundation.core.event.PostCommentCountChangedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Optional;
import java.util.Set;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class CommentService {

    private final CommentRepository commentRepository;
    private final ApplicationEventPublisher eventPublisher;
    @Nullable
    private final CommunityBoardAccessPort communityBoardAccess;

    @Autowired
    public CommentService(
            CommentRepository commentRepository,
            ApplicationEventPublisher eventPublisher,
            @Nullable CommunityBoardAccessPort communityBoardAccess) {
        this.commentRepository = commentRepository;
        this.eventPublisher = eventPublisher;
        this.communityBoardAccess = communityBoardAccess;
    }

    public CommentService(CommentRepository commentRepository, ApplicationEventPublisher eventPublisher) {
        this(commentRepository, eventPublisher, null);
    }

    @Transactional(readOnly = true)
    public Page<CommentDto> getComments(Long pstSn, String bbsId, Pageable pageable) {
        // 글의 댓글은 대화 순서(등록순)로 읽는다 — 정렬 없는 조회는 DB 가 순서를 보장하지 않아 열 때마다 뒤섞일 수 있다.
        //   요청이 정렬을 주면 그것을 따른다.
        Pageable ordered = pageable.getSort().isSorted() ? pageable
                : PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(), Sort.by(Sort.Direction.ASC, "ansSn"));
        return commentRepository.findByBbsIdAndPstSn(bbsId, pstSn, ordered)
                .map(this::toDto);
    }

    /**
     * 글의 댓글을 번호 {@code afterAnsSn} 뒤부터 등록순으로 한 쪽 읽는다. 결과의 전체 수는 커서 뒤에 남은 댓글 수다.
     *
     * <p>커서가 곧 위치라 두 번째 이후 쪽 번호는 받지 않는다 — 함께 오면 어느 쪽을 따라야 할지 정할 수 없어 400 으로 거부한다.
     * 정렬도 번호 오름차순으로 고정한다. 순서가 다르면 '번호 뒤' 가 '다음' 이 아니게 된다.
     */
    @Transactional(readOnly = true)
    public Page<CommentDto> getCommentsAfter(Long pstSn, String bbsId, long afterAnsSn, Pageable pageable) {
        if (pageable.getPageNumber() != 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "번호 뒤부터 읽는 댓글 조회는 쪽 번호를 함께 받지 않습니다.");
        }
        Pageable first = PageRequest.of(0, pageable.getPageSize(), Sort.by(Sort.Direction.ASC, "ansSn"));
        return commentRepository.findByBbsIdAndPstSnAfter(bbsId, pstSn, afterAnsSn, first)
                .map(this::toDto);
    }

    private String todayYmd() {
        return LocalDate.now(ServiceTime.clock()).format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    private String currentViewerEsntlId() {
        return SecurityUtil.getCurrentEsntlId()
                .filter(id -> !id.isBlank())
                .orElse(null);
    }

    private Set<Long> accessibleCommunitiesFor(String viewerEsntlId) {
        return communityBoardAccess != null
                ? communityBoardAccess.accessibleCommunityIds(viewerEsntlId)
                : Set.of();
    }

    /**
     * 관리자 댓글 관리 목록. 게시판·글 번호는 선택 조건이며, 둘 다 없으면 살아 있는 전체 댓글을 최신순으로 준다 — 댓글 관리
     * 화면({@code /admin/system/comments})은 조건을 고르지 않으면 둘 다 보내지 않는다(GAP-DOMAIN-001 ⑥).
     *
     * <p>{@code BOARD_READ_ALL} 권한이 없는 경우(예: {@code COMMENT_READ_ALL} 만 보유)에는
     * 타인의 비밀글·게시 기간 밖 글·비활성 게시판·비가입 커뮤니티의 댓글을 조회 결과에서 제외한다.</p>
     */
    @Transactional(readOnly = true)
    public Page<CommentDto> getCommentsForModeration(String bbsId, Long pstSn, Pageable pageable) {
        Pageable page = pageable.getSort().isSorted() ? pageable
                : PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(), Sort.by(Sort.Direction.DESC, "ansSn"));
        boolean hasBoard = bbsId != null && !bbsId.isBlank();
        if (SecurityUtil.hasPermission("BOARD_READ_ALL")) {
            return findAllCommentsForModeration(bbsId, hasBoard, pstSn, page).map(this::toDto);
        }

        String viewerEsntlId = currentViewerEsntlId();
        if (viewerEsntlId == null) {
            return Page.empty(page);
        }
        String today = todayYmd();
        Set<Long> accessibleCommunities = accessibleCommunitiesFor(viewerEsntlId);
        Page<Comment> comments = (accessibleCommunities == null || accessibleCommunities.isEmpty())
                ? findVisiblePublicComments(bbsId, hasBoard, pstSn, viewerEsntlId, today, page)
                : findVisibleCommunityComments(bbsId, hasBoard, pstSn, viewerEsntlId, today, accessibleCommunities, page);
        return comments.map(this::toDto);
    }

    private Page<Comment> findAllCommentsForModeration(String bbsId, boolean hasBoard, Long pstSn, Pageable page) {
        if (hasBoard && pstSn != null) {
            return commentRepository.findByBbsIdAndPstSn(bbsId, pstSn, page);
        }
        if (hasBoard) {
            return commentRepository.findByBbsIdAndUseYn(bbsId, "Y", page);
        }
        if (pstSn != null) {
            return commentRepository.findByPstSnAndUseYn(pstSn, "Y", page);
        }
        return commentRepository.findByUseYn("Y", page);
    }

    private Page<Comment> findVisiblePublicComments(String bbsId, boolean hasBoard, Long pstSn,
            String viewerEsntlId, String today, Pageable page) {
        if (hasBoard && pstSn != null) {
            return commentRepository.findVisiblePublicForModerationByBbsIdAndPstSn(
                    bbsId, pstSn, viewerEsntlId, today, page);
        }
        if (hasBoard) {
            return commentRepository.findVisiblePublicForModerationByBbsId(bbsId, viewerEsntlId, today, page);
        }
        if (pstSn != null) {
            return commentRepository.findVisiblePublicForModerationByPstSn(pstSn, viewerEsntlId, today, page);
        }
        return commentRepository.findVisiblePublicForModeration(viewerEsntlId, today, page);
    }

    private Page<Comment> findVisibleCommunityComments(String bbsId, boolean hasBoard, Long pstSn,
            String viewerEsntlId, String today, Set<Long> accessibleCommunities, Pageable page) {
        if (hasBoard && pstSn != null) {
            return commentRepository.findVisibleForModerationByBbsIdAndPstSn(
                    bbsId, pstSn, viewerEsntlId, today, accessibleCommunities, page);
        }
        if (hasBoard) {
            return commentRepository.findVisibleForModerationByBbsId(
                    bbsId, viewerEsntlId, today, accessibleCommunities, page);
        }
        if (pstSn != null) {
            return commentRepository.findVisibleForModerationByPstSn(
                    pstSn, viewerEsntlId, today, accessibleCommunities, page);
        }
        return commentRepository.findVisibleForModeration(viewerEsntlId, today, accessibleCommunities, page);
    }

    /**
     * 댓글을 등록한다. 작성자 신원은 요청 본문이 아니라 <b>인증 주체에서 온 값만</b> 저장한다(게시글과 같은 규칙).
     *
     * @param wrterEsntlId 인증 주체의 고유 식별자(esntlId) — 요청 본문에서 오지 않는다
     * @param wrterNm      인증 주체의 성명
     */
    @Transactional
    public Long createComment(String wrterEsntlId, String wrterNm, CommentDto commentDto) {
        String content = requireContent(commentDto.getAnsCn());
        // 알림의 사용자 FK 잠금이 게시글·댓글 잠금보다 먼저 오게 해 계정 삭제(사용자 → 게시글)와 순서를 맞춘다.
        publishCommented(commentDto.getBbsId(), commentDto.getPstSn(), wrterEsntlId, wrterNm);
        Comment comment = Comment.builder()
                .pstSn(commentDto.getPstSn())
                .bbsId(commentDto.getBbsId())
                .wrterId(wrterEsntlId)
                .wrterNm(wrterNm)
                .ansCn(content)
                .useYn("Y")
                .build();

        Long ansSn = commentRepository.save(comment).getAnsSn();
        publishCountDelta(comment.getBbsId(), comment.getPstSn(), 1);
        return ansSn;
    }

    /**
     * 댓글이 달린 게시글의 위치. 수정·삭제 전에 게시글 접근 가드(커뮤니티 회원·비밀글)를
     * 다시 태우기 위해 쓴다.
     *
     * <p>comment 는 board 를 모른다(GAP-ARCH-001 이 역전시킨 방향) — 그래서 가드는 컨트롤러가
     * 이 위치로 {@code BoardAccessService.assertCommentAccess} 를 부르는 형태로 둔다. 등록도 같은 가드를 부르고, 목록 조회는
     * 열람 가드({@code assertCommentReadAccess})를 부른다.
     */
    @Transactional(readOnly = true)
    public CommentLocation getCommentLocation(Long commentNo) {
        Comment comment = commentRepository.findById(commentNo)
                .filter(c -> "Y".equals(c.getUseYn()))
                .orElseThrow(() -> new BusinessException(CommentErrorCode.COMMENT_NOT_FOUND));
        return new CommentLocation(comment.getBbsId(), comment.getPstSn());
    }

    /** 댓글이 속한 게시판·게시글. */
    public record CommentLocation(String bbsId, Long pstSn) {
    }

    /**
     * 댓글 본문은 비울 수 없다. 화면은 보내기 전에 막지만, 이 판정이 없으면 API 를 직접 불러 빈 댓글을 저장하거나
     * 본문 없는 수정({@code {}})으로 기존 본문을 지울 수 있다. CommentDto 는 응답에도 쓰여 DTO 에
     * {@code @NotBlank} 를 달면 응답 계약까지 바뀌므로 서비스에서 판정한다.
     */
    private static String requireContent(String content) {
        if (content == null || content.isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "댓글 내용을 입력해주세요.");
        }
        return content;
    }

    @Transactional
    public void updateComment(Long commentNo, String content) {
        requireContent(content);
        Comment comment = commentRepository.findByIdForUpdate(commentNo)
                .filter(c -> "Y".equals(c.getUseYn()))
                .orElseThrow(() -> new BusinessException(CommentErrorCode.COMMENT_NOT_FOUND));
        SecurityUtil.assertOwnerOrPermission(comment.getFrstRgtrId(), "COMMENT_UPDATE_ALL"); // [IDOR] 작성자/관리자만 수정
        comment.update(content);
    }

    @Transactional
    public void deleteComment(Long commentNo) {
        Comment comment = commentRepository.findByIdForUpdate(commentNo)
                .orElseThrow(() -> new BusinessException(CommentErrorCode.COMMENT_NOT_FOUND));
        SecurityUtil.assertOwnerOrPermission(comment.getFrstRgtrId(), "COMMENT_DELETE_ALL"); // [IDOR] 작성자/관리자만 삭제
        softDelete(comment);
    }

    /**
     * 관리자 댓글 삭제. {@code BOARD_READ_ALL} 이 없으면 목록 조회({@link #getCommentsForModeration})와
     * 같은 게시글·게시판·커뮤니티 열람 경계 안에서만 잠그고 삭제하며, 경계 밖 댓글은 존재를 노출하지 않도록 404 로 거절한다.
     */
    @Transactional
    public void deleteCommentForModeration(Long commentNo) {
        Comment comment;
        if (SecurityUtil.hasPermission("BOARD_READ_ALL")) {
            comment = commentRepository.findByIdForUpdate(commentNo)
                    .orElseThrow(() -> new BusinessException(CommentErrorCode.COMMENT_NOT_FOUND));
        } else {
            String viewerEsntlId = currentViewerEsntlId();
            if (viewerEsntlId == null) {
                throw new BusinessException(CommentErrorCode.COMMENT_NOT_FOUND);
            }
            String today = todayYmd();
            Set<Long> accessibleCommunities = accessibleCommunitiesFor(viewerEsntlId);
            Optional<Comment> visible = (accessibleCommunities == null || accessibleCommunities.isEmpty())
                    ? commentRepository.findVisiblePublicForModerationUpdate(commentNo, viewerEsntlId, today)
                    : commentRepository.findVisibleForModerationUpdate(commentNo, viewerEsntlId, today, accessibleCommunities);
            comment = visible.orElseThrow(() -> new BusinessException(CommentErrorCode.COMMENT_NOT_FOUND));
        }
        SecurityUtil.assertOwnerOrPermission(comment.getFrstRgtrId(), "COMMENT_DELETE_ALL"); // [IDOR] 작성자/관리자만 삭제
        softDelete(comment);
    }

    private void softDelete(Comment comment) {
        if (!"Y".equals(comment.getUseYn())) {
            return;
        }
        comment.delete();
        publishCountDelta(comment.getBbsId(), comment.getPstSn(), -1);
    }

    /**
     * 댓글 수 단건 변화량을 <b>원본 댓글 트랜잭션 안에서</b> 알린다.
     *
     * <p>절대 개수를 다시 세지 않는다. 댓글 트랜잭션 하나가 만든 실제 상태 전이만 {@code +1/-1}로
     * 표현하면 추가 SELECT가 없어지고, board는 자기 행의 원자 UPDATE만으로 동시 갱신을 보존한다.
     * 동기 consumer가 같은 트랜잭션에 참여하므로 댓글 저장과 count 갱신은 함께 commit/rollback되고,
     * 비동기 순서 역전으로 {@code -1}이 {@code +1}보다 먼저 0 하한에 닿는 오차도 만들지 않는다.
     *
     * <p>board 를 직접 부르지 않는다. 게시글의 {@code cmnt_cnt} 는 board 소유이고, 그 쪽
     * 리스너가 이 이벤트를 받아 벌크 UPDATE 로 반영한다.
     */
    private void publishCountDelta(String bbsId, Long pstSn, int delta) {
        if (bbsId == null || pstSn == null) return;
        eventPublisher.publishEvent(new PostCommentCountChangedEvent(bbsId, pstSn, delta));
    }

    /**
     * 댓글이 <b>새로 달렸음</b>을 같은 트랜잭션에 알린다 — 게시글 작성자 알림의 출발점이다.
     *
     * <p><b>왜 개수 이벤트를 재사용하지 않는가</b> — 그 이벤트는 삭제에도 발행되고 누가 썼는지를
     * 나르지 않는다. 하나로 겸하게 하면 댓글을 지웠을 때도 "댓글이 달렸다" 알림이 나간다.
     *
     * <p><b>왜 게시글 작성자를 여기서 찾지 않는가</b> — comment 는 게시글의 작성자를 모른다.
     * 알아내려면 board 를 조회해야 하고 그 순간 comment→board 결합이 되살아난다
     * (GAP-ARCH-001 이 역전시킨 방향이다). 게시글을 소유한 board 가
     * 이 이벤트를 받아 작성자를 판정한다.
     */
    private void publishCommented(String bbsId, Long pstSn, String wrterEsntlId, String wrterNm) {
        if (bbsId == null || pstSn == null) return;
        eventPublisher.publishEvent(
                new nuri.foundation.core.event.PostCommentedEvent(bbsId, pstSn, wrterEsntlId, wrterNm));
    }

    private CommentDto toDto(Comment entity) {
        boolean owner = SecurityUtil.getCurrentLoginId()
                .filter(loginId -> loginId.equals(entity.getFrstRgtrId())).isPresent();
        return CommentDto.builder()
                .ansSn(entity.getAnsSn())
                .pstSn(entity.getPstSn())
                .bbsId(entity.getBbsId())
                .wrterId(entity.getWrterId())
                .wrterNm(entity.getWrterNm())
                .editable(SecurityUtil.hasPermission("COMMENT_UPDATE")
                        && (owner || SecurityUtil.hasPermission("COMMENT_UPDATE_ALL")))
                .deletable(SecurityUtil.hasPermission("COMMENT_DELETE")
                        && (owner || SecurityUtil.hasPermission("COMMENT_DELETE_ALL")))
                .ansCn(entity.getAnsCn())
                .crtDt(entity.getCrtDt() != null ? entity.getCrtDt().toString() : null)
                .build();
    }
}
