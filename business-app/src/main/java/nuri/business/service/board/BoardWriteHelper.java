package nuri.business.service.board;

import nuri.business.domain.board.Board;
import nuri.business.domain.board.BoardMaster;
import nuri.business.service.board.dto.BoardSaveRequest;
import nuri.business.service.file.FileService;
import nuri.business.service.user.UserService;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.TransactionUtils;
import org.jspecify.annotations.Nullable;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;
import java.util.function.Supplier;

import static nuri.business.service.board.BoardPolicySupport.*;

/**
 * 게시글 등록·수정의 기간 검증, 작성자 조회, 첨부 용량 검증 및 짧은 쓰기 트랜잭션·보상 삭제 실행을 보조한다.
 */
final class BoardWriteHelper {

    private final UserService userService;
    private final FileService fileService;
    private final @Nullable PlatformTransactionManager transactionManager;
    private final Supplier<String> todaySupplier;

    BoardWriteHelper(
            UserService userService,
            FileService fileService,
            @Nullable PlatformTransactionManager transactionManager,
            Supplier<String> todaySupplier) {
        this.userService = userService;
        this.fileService = fileService;
        this.transactionManager = transactionManager;
        this.todaySupplier = todaySupplier;
    }

    void assertPeriodChange(BoardMaster master, Board board, BoardSaveRequest request) {
        assertVersioned(board);
        EntityVersions.assertCurrent(request.version(), board.getVersion());
        String today = todaySupplier.get();
        String start = requestedYmd(request.pstBgngYmd());
        String end = requestedYmd(request.pstEndYmd());
        if (startDateChanged(board.getPstBgngYmd(), start)) {
            assertStartDateChangeAllowed(board.getPstBgngYmd(), start, today);
            assertFutureStartAllowed(master, start, today);
        }
        assertPeriodOrder(start != null ? start : board.getPstBgngYmd(), end != null ? end : board.getPstEndYmd());
    }

    void assertGroupAttachable(BoardMaster master, Long fileGroupId) {
        List<Long> sizes = fileService.getFileList(fileGroupId).stream()
                .map(file -> file == null ? null : file.getFileMg())
                .toList();
        assertAttachedGroupAllowed(master, sizes);
    }

    String resolveAuthorName(String userId) {
        return userService.getUserById(Objects.requireNonNull(userId, "userId 는 null 일 수 없습니다")).userNm();
    }

    NormalizedPostFields normalizePostFields(
            BoardMaster master, BoardSaveRequest request, @Nullable String existingSecretYn) {
        return new NormalizedPostFields(
                sanitizeAndValidateContent(request.pstCn()),
                requestedYmd(request.pstBgngYmd()),
                requestedYmd(request.pstEndYmd()),
                parseDateTime(request.evntDt()),
                resolveSecretYn(master, request.scrtYn(), existingSecretYn));
    }

    record NormalizedPostFields(
            String sanitizedContent,
            @Nullable String startYmd,
            @Nullable String endYmd,
            @Nullable LocalDateTime eventDate,
            String secretYn) {}

    BoardSaveRequest withFileGroupId(BoardSaveRequest request, @Nullable Long fileGroupId) {
        return new BoardSaveRequest(
                request.bbsId(), request.pstTtl(), request.pstCn(),
                request.pstBgngYmd(), request.pstEndYmd(), fileGroupId,
                request.evntDt(), request.qnaSttsCd(), request.qnaCatCd(),
                request.scrtYn(), request.useYn(), request.pswd(), request.version());
    }

    boolean isStandaloneTransaction() {
        return transactionManager != null && !TransactionSynchronizationManager.isActualTransactionActive();
    }

    <T> T executeReadOnly(Supplier<T> action) {
        if (!isStandaloneTransaction()) {
            return action.get();
        }
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setReadOnly(true);
        return template.execute(status -> action.get());
    }

    <T> T runWithPreparedCompensation(
            FileService.@Nullable PreparedBoardUpload prepared,
            String rollbackMessage,
            Supplier<T> action) {
        boolean[] txCallbackStarted = new boolean[1];
        try {
            return executeWrite(() -> {
                txCallbackStarted[0] = true;
                if (prepared != null) {
                    TransactionUtils.runAfterRollback(() -> fileService.compensatePreparedBoardUpload(
                            prepared, new IllegalStateException(rollbackMessage)));
                }
                return action.get();
            });
        } catch (RuntimeException failure) {
            if (!txCallbackStarted[0] && prepared != null) {
                fileService.compensatePreparedBoardUpload(prepared, failure);
            }
            throw failure;
        }
    }

    void runWithPreparedCompensationVoid(
            FileService.@Nullable PreparedBoardUpload prepared,
            String rollbackMessage,
            Runnable action) {
        runWithPreparedCompensation(prepared, rollbackMessage, () -> {
            action.run();
            return null;
        });
    }

    private <T> T executeWrite(Supplier<T> action) {
        if (!isStandaloneTransaction()) {
            return action.get();
        }
        return new TransactionTemplate(transactionManager).execute(status -> action.get());
    }
}
