package nuri.api.controller.business.board;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.board.BoardService;
import nuri.business.service.board.dto.BoardDto;
import nuri.business.service.board.dto.BoardMetaDto;
import nuri.business.service.board.dto.BoardOptionDto;
import nuri.business.service.board.dto.BoardPostListFilter;
import nuri.business.service.board.dto.BoardRevisionDetailDto;
import nuri.business.service.board.dto.BoardRevisionDto;
import nuri.business.service.board.dto.BoardSaveRequest;
import nuri.business.service.board.dto.BoardStatsResponse;
import nuri.api.controller.business.board.dto.BoardSearchItemResponse;
import nuri.api.controller.business.board.dto.PublicFaqDetailResponse;
import nuri.api.controller.business.board.dto.PublicFaqListItemResponse;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.List;
import java.util.Objects;

@Tag(name = "Board", description = "게시판 관리 API")
@RestController
@RequestMapping("/api/v1/boards")
@RequiredArgsConstructor
public class BoardApiController {

    private final BoardService boardService;

    @Operation(summary = "게시글 목록 조회", description = "특정 게시판의 게시글 목록을 페이징하여 조회합니다. "
            + "사용 안 함 게시판은 조회 대행 권한(BOARD_READ_ALL) 보유자만 조회하고, 그 밖에는 없는 게시판과 같은 404 입니다. "
            + "게시 기간 밖의 글(시작일 전 예약 글·종료일이 지난 글)은 작성자와 조회 대행 권한 보유자에게만 보이며, 각 글의 "
            + "postingStatus 는 서버가 오늘(Asia/Seoul) 기준으로 판정합니다. 기본 정렬과 orderBy=date 는 지금 상단 고정 중인 글(pinned)을 "
            + "먼저 두고, 그다음 게시 기준일(작성일자와 게시 시작일 중 늦은 값) 내림차순입니다. orderBy=views·comments 는 고정 우선을 "
            + "두지 않습니다.")
    @GetMapping("/{bbsId}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getPosts')")
    public ResponseEntity<ApiResponse<PageResponse<BoardDto>>> getPosts(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @RequestParam(required = false, defaultValue = "0") String searchCnd,
            @RequestParam(required = false, defaultValue = "") String searchWrd,
            @Parameter(description = "정렬 기준(date 최신순 · views 조회수순 · comments 댓글순, 비우면 date, 그 밖의 값은 400)",
                    schema = @Schema(allowableValues = { "date", "views", "comments" }))
            @RequestParam(required = false) String orderBy,
            @RequestParam(required = false) String startDate,
            @RequestParam(required = false) String endDate,
            @RequestParam(required = false) String qnaStatus,
            @RequestParam(required = false) String qnaCategory,
            @Parameter(description = "기간 기준. 비우거나 CREATED 면 작성일, EVENT 면 행사일(없으면 작성일)", example = "EVENT")
            @RequestParam(required = false) String dateBasis,
            @Parameter(description = "게시 상태(서버 기준일 판정). 비우면 전체이고, 그 밖의 값은 400 입니다. 일반 사용자에게는 "
                    + "볼 수 있는 글 안에서만 좁혀집니다",
                    schema = @Schema(allowableValues = { "SCHEDULED", "POSTING", "ENDED" }))
            @RequestParam(required = false) String postingStatus,
            @Parameter(description = "상단 고정 조건(서버 기준일 판정). true 면 지금 고정 중인 글, false 면 그 밖의 글이고 비우면 전체입니다. "
                    + "일반 사용자에게는 볼 수 있는 글 안에서만 좁혀집니다")
            @RequestParam(required = false) Boolean pinned,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<BoardDto> result = boardService.getBoardPosts(
                bbsId, searchCnd, searchWrd, orderBy, startDate, endDate,
                qnaStatus, qnaCategory, dateBasis, pageable,
                BoardPostListFilter.of(postingStatus, pinned));
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    /**
     * 통합 검색({@code /search} 화면)의 게시글 창구. 새 노출 경로를 만들지 않고 기존 게시판 목록과 같은 가시성 술어를
     * 재사용하므로, 여기서 보이는 글은 모두 해당 게시판 목록에서 이미 보이는 글이다.
     *
     * <p>페이지 번호를 받지 않는다 — 넘겨 가며 전량 수집하는 경로를 만들지 않기 위해서다
     * (담당자 검색 API 가 같은 이유로 {@code PageResponse} 를 쓰지 않는다). 상한은
     * {@code BoardService.GLOBAL_SEARCH_MAX_RESULTS} 다.
     */
    @Operation(summary = "게시글 통합 검색",
            description = """
                    활성 게시판 전체에서 게시글을 찾습니다. 제목이 맞는 글이 먼저이고, 20건이 안 되면 본문만 맞는 글을 이어 싣습니다. \
                    대소문자를 가리지 않으며, 본문은 서식 태그와 그림·영상의 설명을 뺀 글자에서 찾습니다.
                    검색어는 2자 이상이어야 하며(미달 시 빈 목록), 최대 20건까지 반환합니다.
                    비밀글은 작성자 본인과 관리자에게만 제목으로 보입니다. 본문으로는 누구에게나 지금 게시 중인 공개 글만 찾아 주고 \
                    excerpt 에 맞은 자리의 앞뒤 글자를 싣습니다.""")
    @GetMapping("/search")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#searchPosts')")
    public ResponseEntity<ApiResponse<List<BoardSearchItemResponse>>> searchPosts(
            @Parameter(description = "검색어(2자 이상)") @RequestParam(required = false) String keyword,
            @PageableDefault(size = 20) Pageable pageable) {
        List<BoardSearchItemResponse> result = boardService.searchAcrossBoards(keyword, pageable.getPageSize()).stream()
                .map(BoardSearchItemResponse::from)
                .toList();
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    /**
     * 이용 화면의 게시판 선택지(ADR-0040 결정 11). 페이지를 받지 않는다 — 사용 중이고 호출자가 열 수 있는 게시판 전부다.
     * 리터럴 경로라 같은 자리의 {@code /{bbsId}} 보다 먼저 맞는다(Spring 의 리터럴 우선, 인가 매처의 구체성 정렬).
     */
    @Operation(summary = "게시판 선택지 조회",
            description = "사용 중인 게시판 가운데 호출자가 이용할 수 있는 것만 ID·이름으로 돌려줍니다. 커뮤니티 귀속 게시판은 "
                    + "승인 회원(또는 조회 대행 권한 보유자)에게만 보입니다.")
    @GetMapping("/options")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getBoardOptions')")
    public ResponseEntity<ApiResponse<List<BoardOptionDto>>> getBoardOptions() {
        return ResponseEntity.ok(ApiResponse.success(boardService.getBoardOptions()));
    }

    @Operation(summary = "공개 FAQ 목록 조회", description = "활성 FAQ 게시판의 공개 글 제목만 검색하여 조회합니다.")
    @GetMapping("/public-faqs")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getPublicFaqs')")
    public ResponseEntity<ApiResponse<PageResponse<PublicFaqListItemResponse>>> getPublicFaqs(
            @RequestParam(required = false, defaultValue = "") String keyword,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<PublicFaqListItemResponse> result = boardService.getPublicFaqPosts(keyword, pageable)
                .map(PublicFaqListItemResponse::from);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "공개 FAQ 상세 조회", description = "활성 FAQ 게시판의 공개 글 상세만 조회합니다.")
    @GetMapping("/public-faqs/{pstSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getPublicFaqDetail')")
    public ResponseEntity<ApiResponse<PublicFaqDetailResponse>> getPublicFaqDetail(
            @Parameter(description = "FAQ 게시글 ID", example = "1") @PathVariable Long pstSn) {
        return ResponseEntity.ok(ApiResponse.success(
                PublicFaqDetailResponse.from(boardService.getPublicFaqDetail(pstSn))));
    }

    @Operation(summary = "게시판 메타 조회",
            description = "게시글 목록·상세 화면이 쓰는 게시판 제목·설명·템플릿·설정입니다. 커뮤니티 귀속 게시판은 회원만 조회합니다. "
                    + "사용 안 함 게시판은 조회 대행 권한 보유자만 조회하며 그때 inUse 는 false 입니다.")
    @GetMapping("/{bbsId}/meta")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getBoardMeta')")
    public ResponseEntity<ApiResponse<BoardMetaDto>> getBoardMeta(
            @Parameter(description = "게시판 ID", example = "BBSMSTR_AAAAAAAAAAAA") @PathVariable String bbsId) {
        return ResponseEntity.ok(ApiResponse.success(boardService.getBoardMeta(bbsId)));
    }

    @Operation(summary = "게시판 통계 조회", description = "특정 게시판의 전체 게시글 수, 조회수 총합 등의 통계 정보를 조회합니다.")
    @GetMapping("/{bbsId}/stats")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getStats')")
    public ResponseEntity<ApiResponse<BoardStatsResponse>> getStats(
            @Parameter(description = "게시판 ID", example = "BBSMSTR_AAAAAAAAAAAA") @PathVariable String bbsId) {
        return ResponseEntity.ok(ApiResponse.success(boardService.getBoardStats(bbsId)));
    }

    @Operation(summary = "게시글 상세 조회", description = "특정 게시판의 게시글 상세 정보를 조회합니다. "
            + "사용 안 함 게시판의 글은 조회 대행 권한 보유자만 조회합니다.")
    @GetMapping("/{bbsId}/posts/{pstSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getPost')")
    public ResponseEntity<ApiResponse<BoardDto>> getPost(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn,
            @Parameter(description = "조회수를 올릴지. 수정 화면처럼 읽기가 아닌 진입은 false 로 부른다", example = "true")
            @RequestParam(defaultValue = "true") boolean countView) {
        return ResponseEntity.ok(ApiResponse.success(boardService.getPostDetail(bbsId, pstSn, countView)));
    }

    @Operation(summary = "게시글 등록", description = "새로운 게시글을 등록합니다. 첨부를 함께 올리려면 /{bbsId}/posts/with-files 를 사용합니다. "
            + "게시 기간은 8자리(yyyyMMdd)이며 종료일은 시작일보다 빠를 수 없습니다(400). 예약 게시를 받지 않는 게시판에서 오늘보다 뒤의 "
            + "시작일은 400 입니다. 시작일이 오늘보다 뒤인 글은 그날까지 작성자와 조회 대행 권한자에게만 보입니다. "
            + "비밀글 정책이 REQUIRED 인 게시판은 scrtYn 과 관계없이 비밀글로 저장합니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "201",
                    description = "등록 성공 — 새 게시글 번호", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "404",
                    description = "게시판이 없거나 이용할 수 없음(사용 안 함 게시판은 조회 대행 권한 보유자만 이용, B001), 지정한 첨부 묶음이 "
                            + "없음(C007), 또는 인증 뒤 작성자 계정이 삭제됨(U001) (code: B001/C007/U001)",
                    content = @io.swagger.v3.oas.annotations.media.Content(mediaType = "application/json",
                            schema = @Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @PostMapping("/posts")
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#createPost')")
    public ResponseEntity<ApiResponse<Long>> createPost(
            @AuthenticationPrincipal UserDetails userDetails,
            @Valid @RequestBody BoardSaveRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(boardService.createPost(userDetails.getUsername(), request)));
    }

    /**
     * 첨부를 함께 올리는 게시글 등록. 첨부를 함께 보내는 쓰기는 등록·수정 모두 경로 끝이 {@code /with-files} 다.
     * JSON 등록만 {@code bbsId} 를 본문으로 받는 비대칭은 소비자 이행 비용 때문에 남겨 둔다.
     */
    @Operation(summary = "게시글 등록(첨부 포함)", description = "게시글과 첨부 파일을 함께 등록합니다. 경로와 본문의 게시판이 다르면 400 입니다. "
            + "비밀글 정책이 REQUIRED 인 게시판은 scrtYn 과 관계없이 비밀글로 저장합니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "201",
                    description = "등록 성공 — 새 게시글 번호", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "404",
                    description = "게시판이 없거나 이용할 수 없음(사용 안 함 게시판은 조회 대행 권한 보유자만 이용, B001), 파일 없이 보내며 "
                            + "지정한 첨부 묶음이 없음(C007), 또는 인증 뒤 작성자 계정이 삭제됨(U001) (code: B001/C007/U001)",
                    content = @io.swagger.v3.oas.annotations.media.Content(mediaType = "application/json",
                            schema = @Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @PostMapping(value = "/{bbsId}/posts/with-files", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#createPostWithFiles')")
    public ResponseEntity<ApiResponse<Long>> createPostWithFiles(
            @AuthenticationPrincipal UserDetails userDetails,
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Valid @RequestPart("board") BoardSaveRequest request,
            @RequestPart(value = "file", required = false) List<MultipartFile> files) throws IOException {
        assertSameBoard(bbsId, request);
        String userId = userDetails.getUsername();
        Long pstSn = hasFiles(files)
                ? boardService.createPostWithFiles(userId, request, files)
                : boardService.createPost(userId, request);
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.created(pstSn));
    }

    @Operation(summary = "게시글 수정", description = "기존 게시글 정보를 수정합니다. 첨부를 함께 올리려면 같은 경로에 /with-files 를 붙입니다. "
            + "상세 조회에서 받은 version 을 함께 보냅니다(없으면 400, 다르면 409). 게시 기간은 보내지 않거나 비우면 지금 값을 유지합니다. "
            + "게시가 시작된 글의 시작일은 게시글 전체 수정 권한(BOARD_UPDATE_ALL)이 있어야 바꿉니다(403). 예약 게시를 받지 않는 게시판의 "
            + "새 미래 시작일과, 저장값과 합쳐 종료일이 시작일보다 빠른 기간은 400 입니다. 비밀글 정책이 REQUIRED 인 게시판은 scrtYn 과 "
            + "관계없이 비밀글로 저장합니다(공개 상태로 남아 있던 글도 고치면 비밀글이 됩니다).")
    @nuri.api.support.ConflictResponse("상세 조회에서 받은 version 과 다름")
    @PutMapping("/{bbsId}/posts/{pstSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#updatePost')")
    public ResponseEntity<ApiResponse<Void>> updatePost(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn,
            @Valid @RequestBody BoardSaveRequest request) {
        boardService.updatePost(bbsId, pstSn, request);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /**
     * 첨부를 함께 올리는 게시글 수정. JSON 수정과 같은 URL 에 {@code consumes} 만 다르게 두지 않는다 —
     * springdoc 이 두 핸들러를 <b>하나의 operation 으로 병합</b>해 requestBody 에 두 미디어 타입을 싣고,
     * 생성기(codegen-zod)가 "must declare exactly one requestBody content type" 로 fail-closed 한다.
     * 그래서 첨부 동반 쓰기는 경로 끝의 {@code /with-files} 로 구분한다(등록·수정 대칭).
     */
    @Operation(summary = "게시글 수정(첨부 포함)", description = "게시글 정보와 새 첨부 파일을 함께 수정합니다. 경로와 본문의 게시판이 다르면 400 입니다. "
            + "비밀글 정책이 REQUIRED 인 게시판은 scrtYn 과 관계없이 비밀글로 저장합니다.")
    @PutMapping(value = "/{bbsId}/posts/{pstSn}/with-files", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#updatePostWithFiles')")
    public ResponseEntity<ApiResponse<Void>> updatePostWithFiles(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn,
            @Valid @RequestPart("board") BoardSaveRequest request,
            @RequestPart(value = "file", required = false) List<MultipartFile> files) throws IOException {
        assertSameBoard(bbsId, request);
        if (hasFiles(files)) {
            boardService.updatePostWithFiles(bbsId, pstSn, request, files);
        } else {
            boardService.updatePost(bbsId, pstSn, request);
        }
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "게시글 삭제", description = "게시글을 삭제합니다. 그 글의 수정 이력도 함께 지웁니다.")
    @DeleteMapping("/{bbsId}/posts/{pstSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#deletePost')")
    public ResponseEntity<ApiResponse<Void>> deletePost(
            @AuthenticationPrincipal UserDetails userDetails,
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn) {
        boardService.deletePost(bbsId, pstSn, userDetails.getUsername());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "게시글 수정 이력 조회",
            description = "글을 고치기 전 제목과 고친 사람, 고친 때를 최신순으로 돌려줍니다(본문 제외, 글마다 최대 30건). "
                    + "지금 그 글을 고칠 수 있는 사람만 부를 수 있고, 글의 작성자는 모두, 그 밖의 사람은 자기가 고친 것만 받습니다. "
                    + "비밀글의 수정과 이력을 남기지 않는 게시판의 수정은 이력이 없습니다.")
    @GetMapping("/{bbsId}/posts/{pstSn}/revisions")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getPostRevisions')")
    public ResponseEntity<ApiResponse<List<BoardRevisionDto>>> getPostRevisions(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn) {
        return ResponseEntity.ok(ApiResponse.success(boardService.getPostRevisions(bbsId, pstSn)));
    }

    @Operation(summary = "게시글 수정 이력 상세 조회",
            description = "글을 고치기 전 제목과 본문 하나를 돌려줍니다. 글의 작성자와 그 내용을 고친 사람만 볼 수 있고, 그 밖의 사람에게는 "
                    + "없는 이력과 같은 404 입니다.")
    @GetMapping("/{bbsId}/posts/{pstSn}/revisions/{pstRvsnSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#getPostRevision')")
    public ResponseEntity<ApiResponse<BoardRevisionDetailDto>> getPostRevision(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn,
            @Parameter(description = "수정 이력 번호", example = "1") @PathVariable Long pstRvsnSn) {
        return ResponseEntity.ok(ApiResponse.success(boardService.getPostRevision(bbsId, pstSn, pstRvsnSn)));
    }

    @Operation(summary = "게시글 수정 이력 삭제",
            description = "글의 작성자가 이력 하나를 지웁니다. 되살릴 수 없습니다. 작성자가 아니면 403 입니다.")
    @DeleteMapping("/{bbsId}/posts/{pstSn}/revisions/{pstRvsnSn}")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#deletePostRevision')")
    public ResponseEntity<ApiResponse<Void>> deletePostRevision(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn,
            @Parameter(description = "수정 이력 번호", example = "1") @PathVariable Long pstRvsnSn) {
        boardService.deletePostRevision(bbsId, pstSn, pstRvsnSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "질문 해결 표시", description = "Q&A 게시판의 질문을 해결됨으로 표시합니다. "
            + "작성자 또는 게시글 전체 수정 권한이 있어야 하며, Q&A 게시판이 아니면 400 입니다.")
    @PatchMapping("/{bbsId}/posts/{pstSn}/solved")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#markQuestionSolved')")
    public ResponseEntity<ApiResponse<Void>> markQuestionSolved(
            @Parameter(description = "게시판 ID", example = "BBSMSTR_DDDDDDDDDDDD") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn) {
        boardService.markQuestionSolved(bbsId, pstSn);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "게시글 좋아요(추천)",
            description = "게시글을 추천하고 추천수를 돌려줍니다. 글을 읽을 수 있는 사용자만 한 번 추천할 수 있으며, "
                    + "이미 추천했으면 409 입니다. 추천을 받지 않는 게시판은 400 입니다(자기 추천 취소는 받습니다).")
    @nuri.api.support.ConflictResponse("이미 추천함")
    @PatchMapping("/{bbsId}/posts/{pstSn}/like")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#likePost')")
    public ResponseEntity<ApiResponse<Integer>> likePost(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn) {
        // 열람 가드·1인 1회는 서비스가 집행한다.
        return ResponseEntity.ok(ApiResponse.success(boardService.incrementLike(bbsId, pstSn)));
    }

    @Operation(summary = "게시글 추천 취소",
            description = "내 추천 이력이 있으면 지우고 추천수를 하나 줄여 새 추천수를 돌려줍니다. 내 추천이 없으면 아무것도 바꾸지 않고 "
                    + "지금 추천수를 돌려줍니다. 게시판이 추천을 받지 않아도 내 추천은 취소할 수 있습니다. 다른 사람의 추천이나 이력이 없는 "
                    + "기존 추천수는 줄이지 않습니다. 추천과 같이 글을 읽을 수 있는 사용자만 부릅니다.")
    @DeleteMapping("/{bbsId}/posts/{pstSn}/like")
    @PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.board.BoardApiController#cancelLikePost')")
    public ResponseEntity<ApiResponse<Integer>> cancelLikePost(
            @Parameter(description = "게시판 ID", example = "BBS_000000000001") @PathVariable String bbsId,
            @Parameter(description = "게시글 ID", example = "1") @PathVariable Long pstSn) {
        // 열람 가드와 '내 추천만' 은 서비스가 주체 esntlId 로 집행한다(ADR-0040 결정 6).
        return ResponseEntity.ok(ApiResponse.success(boardService.cancelLike(bbsId, pstSn)));
    }

    private static boolean hasFiles(List<MultipartFile> files) {
        return files != null && !files.isEmpty();
    }

    /**
     * 첨부 동반 쓰기는 경로와 본문이 같은 게시판을 가리켜야 한다(ADR-0040 결정 1). 서비스는 등록에서 본문의 게시판을,
     * 수정에서 경로의 게시판을 쓴다 — 둘이 다르면 판정한 게시판과 쓰는 게시판이 갈릴 수 있어 서비스에 닿기 전에 거부한다.
     */
    private static void assertSameBoard(String pathBbsId, BoardSaveRequest request) {
        if (!Objects.equals(pathBbsId, request.bbsId())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "경로의 게시판과 본문의 게시판이 다릅니다.");
        }
    }
}
