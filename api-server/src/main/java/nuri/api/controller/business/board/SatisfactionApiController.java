package nuri.api.controller.business.board;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import nuri.api.controller.business.board.dto.SatisfactionAverageResponse;
import nuri.business.service.board.BoardAccessService;
import nuri.business.service.board.SatisfactionService;
import nuri.business.service.board.dto.SatisfactionDto;
import nuri.foundation.core.response.ApiResponse;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import nuri.foundation.core.response.PageResponse;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;

/**
 * 게시글 만족도 API.
 *
 * <p>익명 만족도 비밀번호 계약은 지원하지 않는다. 모든 일반 쓰기는 인증 사용자 전용이며,
 * 수정·삭제의 실질 owner-or-admin 판정은 서비스가 감사 작성자 기준으로 다시 수행한다.
 *
 * <p><b>경로를 게시글 하위로 중첩</b>했다({@code /boards/{bbsId}/posts/{pstSn}/satisfactions}).
 * 만족도는 게시글에 종속된 자원이고, 경로가 조회 범위를 강제하면 서비스가 범위를 놓쳐도
 * 다른 게시글의 값이 섞이지 않는다.
 *
 * <p><b>인가</b>: 조회·등록·수정·삭제는 {@code SATISFY_READ}·{@code SATISFY_CREATE}·{@code SATISFY_UPDATE}·
 * {@code SATISFY_DELETE}, 관리자 대리 삭제만 별도 권한 {@code SATISFY_MODERATE} 다. 각 핸들러의 operation
 * binding 을 HTTP 계층({@code OperationAuthorizationManager})과 메서드 계층
 * ({@code @PreAuthorize("@permissionPolicy.allowed(...)")})이 이중 집행하고, 실질 소유권 판정은 서비스가
 * 다시 한다({@code SecurityUtil.assertOwnerOrPermission} — 백엔드 헌법 제8조 계층 이중 검증).
 *
 * <p>{@code SecurityAuthAnnotationLinterTest} 가 모든 핸들러의 {@code @PreAuthorize} 가 자기 operation binding 을
 * 가리키는지 확인한다.
 */
@Tag(name = "Satisfaction", description = "게시글 만족도 API")
@RestController
@RequestMapping("/api/v1/boards/{bbsId}/posts/{pstSn}/satisfactions")
@RequiredArgsConstructor
public class SatisfactionApiController {

    private final SatisfactionService satisfactionService;
    private final BoardAccessService boardAccess;

    /*
      조회·등록도 형제 자원인 댓글(`/api/v1/comments`)과 같은 게시글 가시성 가드(boardAccess)를 지나 두 자원의 인가 의미를
      맞춘다 — 비밀글이면 게시글 작성자이거나 BOARD_READ_ALL 권한이 있어야 한다. 서비스의 소유권 검사는 수정·삭제 경로의
      평가 작성자 확인뿐이라(게시글 작성자와는 별개의 조건), 가드가 없으면 인증 사용자가 pstSn 을 순차 열거해 비밀글의 만족도
      자유서술(dgstfnCn)과 평가자 이름(userNm)을 읽는다(RateLimitFilter 기본 용량이 IP·분당 10,000 이라 레이트로도 억제되지
      않는다). 활성 글을 요구하므로 삭제된 글의 만족도 조회는 404 다.
    */

    @Operation(summary = "만족도 목록", description = "해당 게시글의 사용 중(use_yn='Y') 만족도를 등록 번호 역순으로 한 쪽씩 반환한다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.SatisfactionApiController#getList')")
    public ResponseEntity<ApiResponse<PageResponse<SatisfactionDto>>> getList(
            @PathVariable String bbsId, @PathVariable Long pstSn,
            @PageableDefault(size = 10) Pageable pageable) {
        boardAccess.assertCommentReadAccess(bbsId, pstSn);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(satisfactionService.getSatisfactionList(bbsId, pstSn, pageable))));
    }

    @Operation(summary = "만족도 평균",
            description = "평가가 하나도 없으면 average 는 null 이다 — 0 과 구분해야 한다.")
    @GetMapping("/average")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.SatisfactionApiController#getAverage')")
    public ResponseEntity<ApiResponse<SatisfactionAverageResponse>> getAverage(
            @PathVariable String bbsId, @PathVariable Long pstSn) {
        // ⚠ null 을 0.0 으로 바꾸지 않는다 — "아무도 평가하지 않음" 과 "모두 최하점" 이 화면에서 같아진다.
        boardAccess.assertCommentReadAccess(bbsId, pstSn);
        Double average = satisfactionService.getAverageSatisfaction(bbsId, pstSn);
        return ResponseEntity.ok(ApiResponse.success(SatisfactionAverageResponse.of(average)));
    }

    @Operation(summary = "만족도 등록")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.SatisfactionApiController#create')")
    public ResponseEntity<ApiResponse<Long>> create(
            @PathVariable String bbsId, @PathVariable Long pstSn,
            @Valid @RequestBody SatisfactionDto dto) {
        // 경로를 정본으로 삼는다 — 본문이 다른 게시글을 가리켜도 경로가 이긴다.
        dto.setBbsId(bbsId);
        dto.setPstSn(pstSn);
        // 댓글 등록(CommentApiController)과 같은 자리에서 같은 검사를 한다 — 볼 수 없는 글에 평가를 남길 수 없다.
        boardAccess.assertCommentAccess(bbsId, pstSn);
        // 만족도 조사를 쓰지 않는 게시판에는 새 평가를 받지 않는다.
        boardAccess.assertSatisfactionEnabled(bbsId);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(satisfactionService.createSatisfaction(dto)));
    }

    @Operation(summary = "만족도 수정", description = "인증된 작성자 또는 관리자만 수정할 수 있다.")
    @PutMapping("/{dgstfnSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.SatisfactionApiController#update')")
    public ResponseEntity<ApiResponse<Void>> update(
            @PathVariable String bbsId, @PathVariable Long pstSn,
            @PathVariable Long dgstfnSn, @Valid @RequestBody SatisfactionDto dto) {
        assertSatisfactionAccess(bbsId, pstSn, dgstfnSn);
        dto.setDgstfnSn(dgstfnSn);
        satisfactionService.updateSatisfaction(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "만족도 삭제", description = "논리 삭제. 인증된 작성자 또는 관리자만 삭제할 수 있다.")
    @DeleteMapping("/{dgstfnSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.SatisfactionApiController#delete')")
    public ResponseEntity<ApiResponse<Void>> delete(
            @PathVariable String bbsId, @PathVariable Long pstSn,
            @PathVariable Long dgstfnSn) {
        assertSatisfactionAccess(bbsId, pstSn, dgstfnSn);
        satisfactionService.deleteSatisfaction(dgstfnSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /**
     * 수정·삭제·대리 삭제도 조회·등록과 같은 게시글 경계를 지나고, 평가가 경로의 글에 실제로 속하는지 본다(ADR-0040 A0).
     * 작성자 확인만으로는 읽지 못하는 글(예: 회원 전용 게시판에서 탈퇴한 사람)의 자기 평가를 고치고 지울 수 있고, 경로의 글과
     * 평가의 글이 달라도 통과한다. 가드를 먼저 부른다 — 소속 대조를 앞에 두면 읽을 수 없는 글의 평가 번호가 있는지 404/403
     * 차이로 드러난다.
     */
    private void assertSatisfactionAccess(String bbsId, Long pstSn, Long dgstfnSn) {
        // 열람 경계(ADR-0040 결정 1) — 사용 안 함 게시판은 조회 대행 권한자만 정리한다. 지정 게시판 편집 가드는
        //   두지 않는다(일반 사용자의 '내 평가 수정' 을 새로 막지 않는다, H3).
        boardAccess.assertCommentReadAccess(bbsId, pstSn);
        satisfactionService.assertLocatedAt(dgstfnSn, bbsId, pstSn);
    }

    @Operation(summary = "만족도 강제 삭제(관리자)",
            description = "비밀번호 없이 지운다. 욕설·스팸 정리를 위한 대리 삭제 경로다.")
    @DeleteMapping("/{dgstfnSn}/moderate")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.SatisfactionApiController#moderate')")
    public ResponseEntity<ApiResponse<Void>> moderate(
            @PathVariable String bbsId, @PathVariable Long pstSn, @PathVariable Long dgstfnSn) {
        assertSatisfactionAccess(bbsId, pstSn, dgstfnSn);
        satisfactionService.deleteByModerator(dgstfnSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
