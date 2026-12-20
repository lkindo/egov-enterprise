package nuri.api.controller.business.comment;

import io.swagger.v3.oas.annotations.Operation;
import jakarta.validation.Valid;
import nuri.business.service.board.BoardAccessService;
import nuri.business.service.comment.CommentService;
import nuri.business.service.comment.dto.CommentDto;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/comments")
@RequiredArgsConstructor
public class CommentApiController {

    private final CommentService commentService;
    private final BoardAccessService boardAccess;

    @Operation(summary = "댓글 목록 조회", description = "게시글의 댓글을 등록순으로 조회합니다. 게시글을 열람할 수 있는 사용자만 볼 수 있습니다. "
            + "afterAnsSn 을 주면 그 번호 뒤의 댓글을 번호순으로 size 건 주고, total 은 그 번호 뒤에 남은 댓글 수입니다. total 은 목록과 따로 "
            + "세므로 그사이 바뀌면 목록과 어긋날 수 있어, 더 있는지는 size 건을 채워 받았는지로 판단합니다. 이어 읽는 사이 다른 댓글이 지워지거나 "
            + "등록돼도 이미 있던 댓글이 빠지거나 겹치지 않지만, 번호를 먼저 받고 늦게 저장된 댓글은 그 번호를 지나 읽었으면 다시 받지 않습니다. "
            + "afterAnsSn 과 2 이상의 page 를 함께 주면 400 입니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.comment.CommentApiController#getComments')")
    public ResponseEntity<ApiResponse<PageResponse<CommentDto>>> getComments(
            @RequestParam Long pstSn,
            @RequestParam String bbsId,
            @io.swagger.v3.oas.annotations.Parameter(description = "이 번호 뒤의 댓글부터 읽는다(마지막으로 읽은 댓글 번호). 없으면 쪽 번호로 읽는다.")
            @RequestParam(required = false) Long afterAnsSn,
            @PageableDefault(size = 10) Pageable pageable) {
        // [2026-10-23 ADR-0040 결정 1] 목록은 열람 경계 — 조회 대행 권한자는 사용 안 함 게시판 글의 댓글도 읽는다.
        boardAccess.assertCommentReadAccess(bbsId, pstSn);
        Page<CommentDto> result = afterAnsSn == null
                ? commentService.getComments(pstSn, bbsId, pageable)
                : commentService.getCommentsAfter(pstSn, bbsId, afterAnsSn, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    /**
     * 댓글 등록. 작성자는 <b>요청 본문이 아니라 인증 주체</b>에서 온다.
     *
     * <p>{@code getUsername()} 이 아니라 {@code getEsntlId()} 를 쓴다 — 두 값이 같더라도
     * {@code wrter_id} 는 esntlId 축이며, {@link CustomUserDetails} 가 그 혼동을 경고한다.
     */
    @Operation(summary = "댓글 등록", description = "게시글에 댓글을 등록합니다. 작성자는 요청 본문이 아니라 로그인한 사용자이며, 댓글을 받지 않거나 사용하지 않는 게시판이면 거부합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.comment.CommentApiController#createComment')")
    public ResponseEntity<ApiResponse<Long>> createComment(
            @AuthenticationPrincipal CustomUserDetails userDetails,
            @Valid @RequestBody CommentDto commentDto) {
        boardAccess.assertCommentAccess(commentDto.getBbsId(), commentDto.getPstSn());
        boardAccess.assertCommentsEnabled(commentDto.getBbsId());
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(
                commentService.createComment(userDetails.getEsntlId(), userDetails.getUserNm(), commentDto)));
    }

    @Operation(summary = "댓글 수정", description = "댓글 본문을 수정합니다. 게시글에 댓글을 쓸 수 있어야 하며, 작성자이거나 모든 댓글 수정 권한(COMMENT_UPDATE_ALL)이 있어야 합니다.")
    @PutMapping("/{commentNo}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.comment.CommentApiController#updateComment')")
    public ResponseEntity<ApiResponse<Void>> updateComment(
            @PathVariable Long commentNo,
            @Valid @RequestBody CommentDto commentDto) {
        assertPostAccess(commentNo);
        commentService.updateComment(commentNo, commentDto.getAnsCn());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "댓글 삭제", description = "댓글을 삭제합니다. 게시글에 댓글을 쓸 수 있어야 하며, 작성자이거나 모든 댓글 삭제 권한(COMMENT_DELETE_ALL)이 있어야 합니다.")
    @DeleteMapping("/{commentNo}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.comment.CommentApiController#deleteComment')")
    public ResponseEntity<ApiResponse<Void>> deleteComment(@PathVariable Long commentNo) {
        assertPostAccess(commentNo);
        commentService.deleteComment(commentNo);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /**
     * 수정·삭제도 등록·조회와 같은 게시글 경계를 지난다(2026-09-25 DIP S8).
     *
     * <p>종전에는 작성자 확인만 했다. 회원 전용 게시판에서 탈퇴·강제 탈퇴한 사람은 글을 읽을 수
     * 없는데도 자기가 남긴 댓글은 고치고 지울 수 있었다 — 읽지 못하는 대화에 계속 쓰는 경로다.
     */
    private void assertPostAccess(Long commentNo) {
        CommentService.CommentLocation location = commentService.getCommentLocation(commentNo);
        boardAccess.assertCommentAccess(location.bbsId(), location.pstSn());
    }
}
