package nuri.business.service.board;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import lombok.extern.slf4j.Slf4j;
import nuri.business.core.config.BoardIdProperties;
import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardDetailResult;
import nuri.business.domain.board.BoardMaster;
import nuri.business.domain.board.BoardMasterRepository;
import nuri.business.domain.board.BoardOptionRow;
import nuri.business.domain.board.BoardRecommendation;
import nuri.business.domain.board.BoardRecommendationId;
import nuri.business.domain.board.BoardRecommendationRepository;
import nuri.business.domain.board.BoardRepository;
import nuri.business.domain.board.BoardRevisionRepository;
import nuri.business.domain.board.exception.BoardErrorCode;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.board.dto.BoardDto;
import nuri.business.service.board.dto.BoardMapper;
import nuri.business.service.board.dto.BoardMetaDto;
import nuri.business.service.board.dto.BoardOptionDto;
import nuri.business.service.board.dto.BoardPostListFilter;
import nuri.business.service.board.dto.BoardRevisionDetailDto;
import nuri.business.service.board.dto.BoardRevisionDto;
import nuri.business.service.board.dto.BoardSaveRequest;
import nuri.business.service.board.dto.BoardSearchHit;
import nuri.business.service.board.dto.BoardStatsResponse;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.FileService;
import nuri.business.service.user.UserService;
import nuri.foundation.core.community.CommunityBoardAccessPort;
import nuri.foundation.core.event.PostCreatedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.TransactionUtils;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.time.Clock;
import java.util.List;
import java.util.Objects;
import java.util.Set;

import static nuri.business.service.board.BoardPolicySupport.*;

@Slf4j
@Service
public class BoardService extends BaseAbstractService {

    /** 통합 검색이 요구하는 최소 검색어 길이. */
    public static final int GLOBAL_SEARCH_MIN_KEYWORD_LENGTH = 2;
    /** 통합 검색 1회 응답의 최대 건수. */
    public static final int GLOBAL_SEARCH_MAX_RESULTS = 20;
    private static final String QNA_SOLVED = "SOLVED";

    private final BoardRepository boardRepository;
    private final BoardMasterRepository boardMasterRepository;
    private final FileService fileService;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final ApplicationEventPublisher eventPublisher;
    private final MeterRegistry meterRegistry;
    private final BoardViewCountService viewCountService;
    private final BoardMapper boardMapper;
    private final @Nullable CommunityBoardAccessPort communityBoardAccess;
    private final BoardRecommendationRepository recommendationRepository;
    private final BoardAccessService accessGate;
    private final BoardQuerySupport querySupport;
    private final BoardWriteHelper writeHelper;
    private final BoardRevisionSupport revisions;

    /** 게시 기간 판정의 시계(ADR-0040 결정 3). 생성자 인자가 아니다 — Clock 빈이 없고 직접 생성하는 시험이 많다. */
    private Clock clock = Clock.system(BoardPolicySupport.SERVICE_ZONE);

    public BoardService(BoardRepository boardRepository, BoardMasterRepository boardMasterRepository,
            UserService userService, FileService fileService,
            AttachmentAssignmentPolicy attachmentAssignmentPolicy, ApplicationEventPublisher eventPublisher,
            MeterRegistry meterRegistry, BoardViewCountService viewCountService, BoardMapper boardMapper,
            BoardIdProperties boardIdProperties, BoardRecommendationRepository recommendationRepository,
            BoardRevisionRepository revisionRepository,
            @Nullable CommunityBoardAccessPort communityBoardAccess) {
        this(boardRepository, boardMasterRepository, userService, fileService, attachmentAssignmentPolicy,
                eventPublisher, meterRegistry, viewCountService, boardMapper, boardIdProperties,
                recommendationRepository, revisionRepository, communityBoardAccess, null);
    }

    @Autowired
    public BoardService(BoardRepository boardRepository, BoardMasterRepository boardMasterRepository,
            UserService userService, FileService fileService,
            AttachmentAssignmentPolicy attachmentAssignmentPolicy, ApplicationEventPublisher eventPublisher,
            MeterRegistry meterRegistry, BoardViewCountService viewCountService, BoardMapper boardMapper,
            BoardIdProperties boardIdProperties, BoardRecommendationRepository recommendationRepository,
            BoardRevisionRepository revisionRepository,
            @Nullable CommunityBoardAccessPort communityBoardAccess,
            @Nullable PlatformTransactionManager transactionManager) {
        this.boardRepository = required(boardRepository, "boardRepository 는 null 일 수 없습니다");
        this.boardMasterRepository = required(boardMasterRepository, "boardMasterRepository 는 null 일 수 없습니다");
        UserService validatedUserService = required(userService, "userService 는 null 일 수 없습니다");
        this.fileService = required(fileService, "fileService 는 null 일 수 없습니다");
        this.attachmentAssignmentPolicy = required(attachmentAssignmentPolicy, "attachmentAssignmentPolicy 는 null 일 수 없습니다");
        this.eventPublisher = required(eventPublisher, "eventPublisher 는 null 일 수 없습니다");
        this.meterRegistry = required(meterRegistry, "meterRegistry 는 null 일 수 없습니다");
        this.viewCountService = required(viewCountService, "viewCountService 는 null 일 수 없습니다");
        this.boardMapper = required(boardMapper, "boardMapper 는 null 일 수 없습니다");
        BoardIdProperties validatedBoardIds = required(boardIdProperties, "boardIdProperties 는 null 일 수 없습니다");
        this.communityBoardAccess = communityBoardAccess;
        this.recommendationRepository = required(recommendationRepository, "recommendationRepository 는 null 일 수 없습니다");
        this.accessGate = new BoardAccessService(
                this.boardRepository, this.boardMasterRepository, validatedBoardIds, communityBoardAccess);
        this.querySupport = new BoardQuerySupport(this.boardRepository, this.boardMasterRepository,
                this.viewCountService, this.boardMapper, validatedBoardIds, communityBoardAccess,
                this.recommendationRepository, this.accessGate, this::today);
        this.writeHelper = new BoardWriteHelper(validatedUserService, this.fileService, transactionManager, this::today);
        this.revisions = new BoardRevisionSupport(required(revisionRepository, "revisionRepository 는 null 일 수 없습니다"));
    }

    /** 날짜 경계 회귀 시험에서 운영과 같은 시간대의 시계를 고정한다(ADR-0040 결정 3). 접근 판정도 같은 시계를 쓴다. */
    void useClock(Clock clock) {
        this.clock = Objects.requireNonNull(clock, "clock");
        accessGate.useClock(clock);
    }

    private String today() {
        return todayYmd(clock);
    }

    /** 업무 홈 카드용 최근 글. 운영자 열람 예외를 두지 않는다(ADR-0040 결정 1). */
    @Transactional(readOnly = true)
    public Page<BoardDto> getBoardPosts(@NonNull String bbsId, @NonNull Pageable pageable) {
        return querySupport.listPosts(
                false, bbsId, "0", "", null, null, null, null, null, null, pageable, BoardPostListFilter.NONE);
    }

    /** 게시판 목록 조회(운영 필터·기간·검색). */
    @Transactional(readOnly = true)
    public Page<BoardDto> getBoardPosts(@NonNull String bbsId, String searchCnd, String searchWrd,
            String orderBy, String startDate, String endDate, String qnaStatus, String qnaCategory,
            String dateBasis, @NonNull Pageable pageable, @NonNull BoardPostListFilter filter) {
        return querySupport.listPosts(true, bbsId, searchCnd, searchWrd, orderBy, startDate, endDate,
                qnaStatus, qnaCategory, dateBasis, pageable, filter);
    }

    /** 활성 게시판 전체에서 게시글을 제목, 본문 순으로 찾는다(통합 검색 전용). 페이지를 받지 않고 상한까지만 돌려준다. */
    @Transactional(readOnly = true)
    public List<BoardSearchHit> searchAcrossBoards(String keyword, int size) {
        return querySupport.searchAcrossBoards(keyword, size);
    }

    @Transactional(readOnly = true)
    public Page<BoardDto> getPublicFaqPosts(String searchWrd, @NonNull Pageable pageable) {
        return querySupport.getPublicFaqPosts(searchWrd, pageable);
    }

    /** 게시글 목록·상세 화면용 게시판 메타. */
    @Transactional(readOnly = true)
    public BoardMetaDto getBoardMeta(@NonNull String bbsId) {
        return querySupport.getBoardMeta(bbsId);
    }

    @Transactional(readOnly = true)
    public BoardStatsResponse getBoardStats(@NonNull String bbsId) {
        return querySupport.getBoardStats(bbsId);
    }

    /** 호출자가 이용할 수 있는 게시판 선택지(ADR-0040 결정 11). */
    @Transactional(readOnly = true)
    public List<BoardOptionDto> getBoardOptions() {
        boolean readAll = SecurityUtil.hasPermission("BOARD_READ_ALL");
        String esntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
        List<BoardOptionRow> options = boardMasterRepository.findActiveBoardOptions();
        boolean hasCommunityBoard = !readAll && esntlId != null && communityBoardAccess != null
                && options.stream().anyMatch(row -> row.cmntySn() != null);
        Set<Long> accessible = hasCommunityBoard ? communityBoardAccess.accessibleCommunityIds(esntlId) : Set.of();
        return options.stream()
                .filter(row -> row.cmntySn() == null || readAll || accessible.contains(row.cmntySn()))
                .map(row -> new BoardOptionDto(row.bbsId(), row.bbsTtl()))
                .toList();
    }

    @Transactional
    public Long createPost(@NonNull String userId, @NonNull BoardSaveRequest request) {
        // 지정 게시판 가드 → 사용 여부(운영자 예외) → 커뮤니티 가드 순이며, 채번 직렬화를 위해 마스터 행을 잠가 읽는다.
        BoardMaster master = accessGate.loadWritableMaster(request.bbsId(), true);
        assertQnaStatusAllowed(master, request.qnaSttsCd());
        String pstBgngYmd = requestedYmd(request.pstBgngYmd());
        assertFutureStartAllowed(master, pstBgngYmd, today());
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            if (request.atchFileSn() != null) {
                attachmentAssignmentPolicy.assertAssignable(request.atchFileSn());
                attachmentAssignmentPolicy.lockAssignable(null, request.atchFileSn());
                writeHelper.assertGroupAttachable(master, request.atchFileSn());
            }
            String userNm = writeHelper.resolveAuthorName(userId);
            Long sortOrdr = boardRepository.findMaxSortOrdr(master.getBbsId()) + 1;
            var fields = writeHelper.normalizePostFields(request);
            Board board = Board.builder()
                    .bbsId(master.getBbsId()).ansSn(1L)
                    .useYn(request.useYn() != null ? request.useYn() : "Y")
                    .qnaSttsCd(request.qnaSttsCd() != null ? request.qnaSttsCd() : "OPEN")
                    .evntDt(fields.eventDate()).inqCnt(0).likeCnt(0)
                    .userId(userId).userNm(userNm).sortOrdr(sortOrdr)
                    .pstTtl(request.pstTtl()).pstCn(fields.sanitizedContent())
                    .pstBgngYmd(pstBgngYmd).pstEndYmd(fields.endYmd())
                    .atchFileSn(request.atchFileSn()).qnaCatCd(request.qnaCatCd())
                    .scrtYn(resolveSecretYn(master, request.scrtYn(), null)).pswd(null)
                    .build();
            Long pstSn = required(boardRepository.save(required(board, "board 는 null 일 수 없습니다")),
                    "boardRepository.save() 결과는 null 일 수 없습니다").getPstSn();
            TransactionUtils.runAfterCommit(
                    () -> eventPublisher.publishEvent(new PostCreatedEvent(this, master.getBbsId(), pstSn, userId)));
            return pstSn;
        } finally {
            sample.stop(meterRegistry.timer("egov.board.create.post", "bbsId", request.bbsId()));
        }
    }

    @Transactional(propagation = Propagation.SUPPORTS)
    public Long createPostWithFiles(@NonNull String userId, @NonNull BoardSaveRequest request,
            List<MultipartFile> files) throws IOException {
        boolean hasFiles = files != null && !files.isEmpty();
        if (!writeHelper.isStandaloneTransaction()) {
            BoardMaster master = accessGate.loadWritableMaster(request.bbsId(), false);
            assertCreatablePostPolicy(master, request, hasFiles, files);
            Long atchFileSn = request.atchFileSn();
            if (hasFiles) {
                atchFileSn = fileService.uploadBoardFiles(files);
            }
            BoardSaveRequest newRequest = writeHelper.withFileGroupId(request, atchFileSn);
            return createPost(userId, newRequest);
        }

        // 1단계(읽기 TX) → 2단계(TX 밖 파일 저장) → 3단계(짧은 쓰기 TX 커밋 + 롤백 보상)
        writeHelper.executeReadOnly(() -> {
            BoardMaster master = accessGate.loadWritableMaster(request.bbsId(), false);
            assertCreatablePostPolicy(master, request, hasFiles, files);
            return null;
        });
        FileService.PreparedBoardUpload prepared = hasFiles ? fileService.prepareBoardFiles(null, files) : null;
        return writeHelper.runWithPreparedCompensation(prepared, "createPostWithFiles rolled back", () -> {
            Long resolvedAtchFileSn = prepared != null ? fileService.commitPreparedBoardUpload(prepared) : request.atchFileSn();
            BoardSaveRequest newRequest = writeHelper.withFileGroupId(request, resolvedAtchFileSn);
            return createPost(userId, newRequest);
        });
    }

    /** 게시글 상세. {@code countView=false} 는 조회수를 올리지 않는다. */
    @Transactional(readOnly = true)
    public BoardDto getPostDetail(@NonNull String bbsId, @NonNull Long pstSn, boolean countView) {
        String today = today();
        BoardDetailResult detail = accessGate.readableDetail(
                accessGate.loadReadableMaster(bbsId, false), bbsId, pstSn, SecurityUtil.hasPermission("BOARD_READ_ALL"));
        if ("Y".equalsIgnoreCase(detail.getScrtYn())) {
            SecurityUtil.assertOwnerOrPermissionByEsntlId(detail.getUserId(), "BOARD_READ_ALL");
        }
        assertPostingVisible(detail, today);
        if (countView) {
            viewCountService.increaseViewCount(pstSn);
        }
        BoardDto dto = boardMapper.toDto(detail);
        return querySupport.decorate(dto, detail.getUpendFixYn(), detail.getUpendFixEndYmd(), today).toBuilder()
                .recommended(SecurityUtil.getCurrentEsntlId()
                        .map(id -> recommendationRepository.existsById(new BoardRecommendationId(pstSn, id))).orElse(null))
                .build();
    }

    /** 질문을 해결됨으로 표시한다. 작성자 또는 게시글 전체 수정 권한자만 가능하다. */
    @Transactional
    public void markQuestionSolved(@NonNull String bbsId, @NonNull Long pstSn) {
        BoardMaster master = accessGate.loadWritableMaster(bbsId, false);
        if (!QNA_TEMPLATE_ID.equals(master.getTmpltId())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "Q&A 게시판의 질문만 해결됨으로 표시할 수 있습니다.");
        }
        Board board = findOwnedPost(bbsId, pstSn);
        board.markQnaStatus(QNA_SOLVED);
    }

    private void assertRecommendationEnabled(String bbsId) {
        querySupport.assertRecommendationEnabled(bbsId);
    }

    @Transactional(readOnly = true)
    public BoardDto getPublicFaqDetail(@NonNull Long pstSn) {
        return querySupport.getPublicFaqDetail(pstSn);
    }

    @Transactional
    public void updatePost(@NonNull String bbsId, @NonNull Long pstSn, @NonNull BoardSaveRequest request) {
        BoardMaster master = accessGate.loadWritableMaster(bbsId, false);
        Board board = findOwnedPost(bbsId, pstSn);
        assertUpdatablePostPolicy(master, board, request);
        updateOwnedPost(master, board, request, false);
    }

    /** 게시글 변경 및 파일 I/O보다 먼저 현재 주체의 게시글 소유권을 확정한다. */
    private Board findOwnedPost(String bbsId, Long pstSn) {
        Board board = accessGate.findPostInBoard(bbsId, pstSn);
        SecurityUtil.assertOwnerOrPermissionByEsntlId(board.getUserId(), "BOARD_UPDATE_ALL");
        return board;
    }

    private void updateOwnedPost(
            BoardMaster master, Board board, BoardSaveRequest request, boolean attachmentAlreadyValidated) {
        if (!attachmentAlreadyValidated
                && request.atchFileSn() != null
                && !Objects.equals(board.getAtchFileSn(), request.atchFileSn())) {
            attachmentAssignmentPolicy.assertAssignable(request.atchFileSn());
            attachmentAssignmentPolicy.lockAssignable(null, request.atchFileSn());
            writeHelper.assertGroupAttachable(master, request.atchFileSn());
        }
        var fields = writeHelper.normalizePostFields(request);
        String secretYn = resolveSecretYn(master, request.scrtYn(), board.getScrtYn());
        revisions.recordBefore(master, board, request.pstTtl(), fields.sanitizedContent(), secretYn, today());
        board.update(request.pstTtl(), fields.sanitizedContent(),
                board.getUserId(), board.getUserNm(), board.getPswd(),
                fields.startYmd() != null ? fields.startYmd() : board.getPstBgngYmd(),
                fields.endYmd() != null ? fields.endYmd() : board.getPstEndYmd(),
                request.atchFileSn() != null ? request.atchFileSn() : board.getAtchFileSn(),
                fields.eventDate() != null ? fields.eventDate() : board.getEvntDt(),
                request.qnaSttsCd() != null ? request.qnaSttsCd() : board.getQnaSttsCd(),
                request.qnaCatCd() != null ? request.qnaCatCd() : board.getQnaCatCd(),
                secretYn);
    }

    @Transactional(propagation = Propagation.SUPPORTS)
    public void updatePostWithFiles(@NonNull String bbsId, @NonNull Long pstSn, @NonNull BoardSaveRequest request,
            List<MultipartFile> files) throws IOException {
        boolean hasFiles = files != null && !files.isEmpty();
        if (!writeHelper.isStandaloneTransaction()) {
            BoardMaster master = accessGate.loadWritableMaster(bbsId, false);
            Board board = findOwnedPost(bbsId, pstSn);
            assertUpdatablePostPolicy(master, board, request);
            Long atchFileSn = request.atchFileSn() != null ? request.atchFileSn() : board.getAtchFileSn();
            boolean attachmentAlreadyValidated = false;
            if (atchFileSn != null && !Objects.equals(board.getAtchFileSn(), atchFileSn)) {
                attachmentAssignmentPolicy.assertAssignable(atchFileSn);
                attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
                writeHelper.assertGroupAttachable(master, atchFileSn);
                attachmentAlreadyValidated = true;
            }
            if (hasFiles) {
                assertNewFilesAllowed(master, fileService.countFilesForUpdate(atchFileSn), files);
                if (atchFileSn == null) {
                    atchFileSn = fileService.uploadBoardFiles(files);
                    attachmentAlreadyValidated = true;
                } else {
                    fileService.updateBoardFiles(atchFileSn, files);
                }
            }
            updateOwnedPost(master, board, writeHelper.withFileGroupId(request, atchFileSn), attachmentAlreadyValidated);
            return;
        }

        // 1단계(읽기 TX) → 2단계(TX 밖 파일 저장) → 3단계(짧은 쓰기 TX TOCTOU 재검증 + 커밋 + 롤백 보상)
        Long targetFileGroupId = writeHelper.executeReadOnly(() -> {
            BoardMaster master = accessGate.loadWritableMaster(bbsId, false);
            Board board = findOwnedPost(bbsId, pstSn);
            assertUpdatablePostPolicy(master, board, request);
            Long requestedOrExisting = request.atchFileSn() != null ? request.atchFileSn() : board.getAtchFileSn();
            if (requestedOrExisting != null && !Objects.equals(board.getAtchFileSn(), requestedOrExisting)) {
                attachmentAssignmentPolicy.assertAssignable(requestedOrExisting);
                writeHelper.assertGroupAttachable(master, requestedOrExisting);
            }
            if (hasFiles) {
                assertNewFilesAllowed(master, fileService.getFileList(requestedOrExisting).size(), files);
            }
            return requestedOrExisting;
        });
        FileService.PreparedBoardUpload prepared = hasFiles ? fileService.prepareBoardFiles(targetFileGroupId, files) : null;
        writeHelper.runWithPreparedCompensationVoid(prepared, "updatePostWithFiles rolled back", () -> {
            BoardMaster master = accessGate.loadWritableMaster(bbsId, false);
            Board board = findOwnedPost(bbsId, pstSn);
            assertUpdatablePostPolicy(master, board, request);
            Long atchFileSn = request.atchFileSn() != null ? request.atchFileSn() : board.getAtchFileSn();
            boolean attachmentAlreadyValidated = false;
            if (atchFileSn != null && !Objects.equals(board.getAtchFileSn(), atchFileSn)) {
                attachmentAssignmentPolicy.assertAssignable(atchFileSn);
                attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
                writeHelper.assertGroupAttachable(master, atchFileSn);
                attachmentAlreadyValidated = true;
            }
            if (prepared != null) {
                if (!Objects.equals(atchFileSn, targetFileGroupId)) {
                    throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION);
                }
                assertNewFilesAllowed(master, fileService.countFilesForUpdate(atchFileSn), files);
                atchFileSn = fileService.commitPreparedBoardUpload(prepared);
                if (targetFileGroupId == null) {
                    attachmentAlreadyValidated = true;
                }
            }
            updateOwnedPost(master, board, writeHelper.withFileGroupId(request, atchFileSn), attachmentAlreadyValidated);
        });
    }

    @Transactional
    public void deletePost(@NonNull String bbsId, @NonNull Long pstSn, String authorId) {
        accessGate.loadWritableMaster(bbsId, false);
        Board board = accessGate.findPostInBoard(bbsId, pstSn);
        SecurityUtil.assertOwnerOrPermissionByEsntlId(board.getUserId(), "BOARD_DELETE_ALL");
        board.delete();
        revisions.deleteAll(pstSn);
    }

    /** 글을 고치기 전 내용의 목록(ADR-0077). 지금 그 글을 고칠 수 있는 사람 가운데 작성자는 모두, 남은 자기가 고친 것만 받는다. */
    @Transactional(readOnly = true)
    public List<BoardRevisionDto> getPostRevisions(@NonNull String bbsId, @NonNull Long pstSn) {
        accessGate.loadWritableMaster(bbsId, false);
        return revisions.list(findOwnedPost(bbsId, pstSn));
    }

    /** 고치기 전 제목과 본문 하나. 볼 수 없는 이력은 없는 이력과 같다(404). */
    @Transactional(readOnly = true)
    public BoardRevisionDetailDto getPostRevision(@NonNull String bbsId, @NonNull Long pstSn, @NonNull Long pstRvsnSn) {
        accessGate.loadWritableMaster(bbsId, false);
        return revisions.get(findOwnedPost(bbsId, pstSn), pstRvsnSn);
    }

    /** 글의 작성자가 이력 하나를 지운다. */
    @Transactional
    public void deletePostRevision(@NonNull String bbsId, @NonNull Long pstSn, @NonNull Long pstRvsnSn) {
        accessGate.loadWritableMaster(bbsId, false);
        revisions.delete(findOwnedPost(bbsId, pstSn), pstRvsnSn);
    }

    private void assertCreatablePostPolicy(
            BoardMaster master, BoardSaveRequest request, boolean hasFiles, List<MultipartFile> files) {
        assertQnaStatusAllowed(master, request.qnaSttsCd());
        assertFutureStartAllowed(master, requestedYmd(request.pstBgngYmd()), today());
        if (hasFiles) {
            assertNewFilesAllowed(master, 0, files);
        }
    }

    private void assertUpdatablePostPolicy(BoardMaster master, Board board, BoardSaveRequest request) {
        assertQnaStatusAllowed(master, request.qnaSttsCd());
        writeHelper.assertPeriodChange(master, board, request);
    }

    /** 추천 수를 원자 UPDATE 로 올린다. */
    @Transactional
    public Integer incrementLike(@NonNull String bbsId, @NonNull Long pstSn) {
        Long id = required(pstSn, "pstSn 는 null 일 수 없습니다");
        accessGate.assertCommentAccess(bbsId, id);
        String esntlId = SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        assertRecommendationEnabled(bbsId);
        if (recommendationRepository.existsById(new BoardRecommendationId(id, esntlId))) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "이미 추천한 게시글입니다.");
        }
        try {
            recommendationRepository.saveAndFlush(BoardRecommendation.of(id, esntlId));
        } catch (DataIntegrityViolationException concurrentDuplicate) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "이미 추천한 게시글입니다.");
        }
        if (boardRepository.incrementLikeCntAtomic(id) == 0) {
            throw new BusinessException(BoardErrorCode.ARTICLE_NOT_FOUND);
        }
        return requireLikeCount(id);
    }

    /** 내 추천 취소(ADR-0040 결정 6). 이력이 없으면 현재 수를 그대로 돌려준다(멱등). */
    @Transactional
    public Integer cancelLike(@NonNull String bbsId, @NonNull Long pstSn) {
        Long id = required(pstSn, "pstSn 는 null 일 수 없습니다");
        accessGate.assertCommentAccess(bbsId, id);
        String esntlId = SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        if (recommendationRepository.deleteRecommendation(id, esntlId) == 1) {
            boardRepository.decrementLikeCntAtomic(id);
        }
        return requireLikeCount(id);
    }

    private Integer requireLikeCount(Long id) {
        return boardRepository.findById(id).map(Board::getLikeCnt)
                .orElseThrow(() -> new BusinessException(BoardErrorCode.ARTICLE_NOT_FOUND));
    }
}
