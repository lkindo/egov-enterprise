package nuri.business.service.board;

import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardMaster;
import nuri.business.domain.board.BoardRevision;
import nuri.business.domain.board.BoardRevisionRepository;
import nuri.business.domain.board.BoardRevisionRow;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.board.dto.BoardRevisionDetailDto;
import nuri.business.service.board.dto.BoardRevisionDto;
import nuri.business.service.board.dto.PostingStatus;
import nuri.foundation.constants.Constants;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;

/**
 * 글의 수정 이력(ADR-0077). 고치기 직전의 제목과 본문을 남기고, <b>이미 그 내용을 볼 수 있던 사람</b>에게만 돌려준다 — 글의 작성자는
 * 모두, 고친 사람은 자기가 고친 것만이다. 그래서 전체 수정·조회 권한이 있어도 남이 지운 내용을 새로 보지 못한다.
 *
 * <p>글을 지금 고칠 수 있는지는 {@link BoardService} 가 먼저 판정하고 그 글을 넘긴다.
 */
final class BoardRevisionSupport {

    /** 글마다 남기는 최근 이력 수. */
    static final int MAX_PER_POST = 30;

    private final BoardRevisionRepository revisions;

    BoardRevisionSupport(BoardRevisionRepository revisions) {
        this.revisions = revisions;
    }

    /**
     * 저장하기 직전에 부른다. 이력을 남기는 게시판에서 제목이나 본문이 달라질 때만 남긴다. 저장하기 전이나 후 어느 한쪽이라도 비밀글이면
     * 남기지 않는다. 글을 쓰는 트랜잭션 안에서 부르므로 저장이 거부되면 이력도 남지 않는다.
     *
     * <p>전체 수정 권한이 있어도 조회 권한이 없거나, 게시 기간 밖이거나, 사용 여부가 빈 옛 글이면 열지 못하는 채로 고칠 수 있다. 그때는 고친 사람을 비워, 덮어쓴
     * 내용을 이력으로 받아 가지 못하게 한다. 작성자는 그대로 되찾는다.
     */
    void recordBefore(BoardMaster master, Board post, String nextTitle, String nextContent, String nextSecretYn, String today) {
        boolean unchanged = Objects.equals(post.getPstTtl(), nextTitle) && Objects.equals(post.getPstCn(), nextContent);
        if (unchanged || !master.keepsRevisions() || "Y".equals(post.getScrtYn()) || "Y".equals(nextSecretYn)) {
            return;
        }
        String editor = currentUser();
        boolean readable = isAuthor(post, editor) || SecurityUtil.hasPermission("BOARD_READ") && "Y".equals(post.getUseYn())
                && (SecurityUtil.hasPermission("BOARD_READ_ALL")
                || BoardPolicySupport.postingStatusOf(post.getPstBgngYmd(), post.getPstEndYmd(), today) == PostingStatus.POSTING);
        revisions.save(BoardRevision.before(post, readable ? editor : null,
                SecurityUtil.getCurrentLoginId().orElse("SYSTEM"), LocalDateTime.now()));
        List<Long> ids = revisions.findIdsNewestFirst(post.getPstSn());
        if (ids.size() > MAX_PER_POST) {
            revisions.deleteByIds(ids.subList(MAX_PER_POST, ids.size()));
        }
    }

    public List<BoardRevisionDto> list(Board post) {
        String viewer = currentUser();
        boolean author = isAuthor(post, viewer);
        List<BoardRevisionRow> rows = author
                ? revisions.findAllRows(post.getPstSn()) : revisions.findRowsEditedBy(post.getPstSn(), viewer);
        return rows.stream()
                .map(row -> new BoardRevisionDto(row.pstRvsnSn(), row.pstTtl(), row.editorName(), row.crtDt(), author))
                .toList();
    }

    BoardRevisionDetailDto get(Board post, Long pstRvsnSn) {
        BoardRevision revision = visible(post, pstRvsnSn);
        return new BoardRevisionDetailDto(
                revision.getPstRvsnSn(), revision.getPstTtl(), BoardHtmlSanitizer.sanitize(revision.getPstCn()));
    }

    /** 글의 작성자만 지운다. 고친 사람은 볼 수만 있다 — 남의 글의 이력을 없애지 못한다. */
    public void delete(Board post, Long pstRvsnSn) {
        BoardRevision revision = visible(post, pstRvsnSn);
        if (!isAuthor(post, currentUser())) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "글의 작성자만 수정 이력을 지울 수 있습니다.");
        }
        revisions.deleteByIds(List.of(revision.getPstRvsnSn()));
    }

    /** 글을 지울 때 함께 지운다. 글 삭제는 숨김이라 외래키로는 지워지지 않고, 숨긴 글의 이력은 아무도 열어 지울 수 없다. */
    void deleteAll(Long pstSn) {
        revisions.deleteByPost(pstSn);
    }

    /** 볼 수 없는 이력은 없는 이력과 같다(404) — 남이 고친 사실을 알리지 않는다. */
    private BoardRevision visible(Board post, Long pstRvsnSn) {
        String viewer = currentUser();
        return revisions.findByPstRvsnSnAndPstSn(pstRvsnSn, post.getPstSn())
                .filter(revision -> isAuthor(post, viewer) || viewer.equals(revision.getChgUserIdntfr()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    /** 삭제된 계정의 글은 시스템 계정의 것이 된다. 그 계정을 작성자로 치면 탈퇴한 사람들의 이력이 모두 열린다. */
    private static boolean isAuthor(Board post, String viewer) {
        return viewer.equals(post.getUserId()) && !Constants.User.SYSTEM_ADMIN_ESNTL_ID.equals(viewer);
    }

    private static String currentUser() {
        return SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
    }
}
