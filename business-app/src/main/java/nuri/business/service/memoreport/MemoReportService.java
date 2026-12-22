package nuri.business.service.memoreport;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.business.domain.memoreport.MemoReport;
import nuri.business.domain.memoreport.MemoReportParties;
import nuri.business.domain.memoreport.MemoReportRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.file.FileService;
import nuri.business.service.file.dto.FileReadSnapshot;
import nuri.business.service.memoreport.dto.MemoInstructionRequest;
import nuri.business.service.memoreport.dto.MemoReportDto;
import nuri.business.service.memoreport.dto.MemoReportMapper;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.user.UserDisplayNameLookup;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import org.jspecify.annotations.NonNull;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class MemoReportService {

    private final MemoReportRepository memoReportRepository;
    private final UserRepository userRepository;
    private final MemoReportMapper memoReportMapper;
    private final UserDisplayNameLookup userDisplayNameLookup;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final FileService fileService;
    private final ApplicationEventPublisher eventPublisher;
    private final VendorSqlDialect vendorSql;

    /**
     * 알림의 목적지. 쿼리를 싣지 않는다 — 승인된 URL 키 없이 딥링크를 만들지 않는다. 수신자는 화면의 기본 탭이
     * '받은 보고' 라 곧바로 보인다.
     */
    private static final String MEMO_REPORT_ROUTE = "/admin/operation/memo-reports";
    /**
     * 보고한 사람에게 보내는 알림의 목적지 — 자기 보고는 '발신함'(tab=MY)에 있다. 쿼리 없는 경로는 기본 탭인
     * '수신함' 을 열어, 지시가 달린 자기 보고를 찾으려면 탭을 한 번 더 바꿔야 한다.
     */
    private static final String MEMO_REPORT_SENT_ROUTE = MEMO_REPORT_ROUTE + "?tab=MY";

    /**
     * 조직 전체 메모보고 목록 — <b>관리자 전용</b>. 컨트롤러 operation binding({@code MEMO_RPT_READ_ALL})과 짝을 이루는
     * 서비스 레이어 2차 검증({@code SecurityUtil.assertPermission})을 둔다. — 백엔드 헌법 제8조(이중 검증)
     *
     * <p>일반 사용자는 {@code /my}(작성) · {@code /received}(수신) 경로를 쓴다.</p>
     */
    public Page<MemoReportDto> getMemoReportList(String keyword, @NonNull Pageable pageable) {
        Objects.requireNonNull(pageable);
        SecurityUtil.assertPermission("MEMO_RPT_READ_ALL");
        return toDtoPage(memoReportRepository.searchByTitle(keyword != null ? keyword : "", newestFirst(pageable)));
    }

    /** 발신함. 검색어가 있으면 소유 스코프(userId) 안에서 제목 조건만 더한다 — 인가 범위는 넓어지지 않는다. */
    public Page<MemoReportDto> getMyReportList(String writerId, String keyword, @NonNull Pageable pageable) {
        Objects.requireNonNull(pageable);
        Page<MemoReport> page = hasKeyword(keyword)
                ? memoReportRepository.findByUserIdAndRptTtlContaining(writerId, keyword.trim(), newestFirst(pageable))
                : memoReportRepository.findByUserId(writerId, newestFirst(pageable));
        return toDtoPage(page);
    }

    /** 수신함. 발신함과 같이 제목 검색을 지원한다(소유 스코프는 rptrId 로 유지). */
    public Page<MemoReportDto> getReceivedReportList(String rptUserId, String keyword, @NonNull Pageable pageable) {
        Objects.requireNonNull(pageable);
        Page<MemoReport> page = hasKeyword(keyword)
                ? memoReportRepository.findByRptrIdAndRptTtlContaining(rptUserId, keyword.trim(), newestFirst(pageable))
                : memoReportRepository.findByRptrId(rptUserId, newestFirst(pageable));
        return toDtoPage(page);
    }

    /**
     * 정렬 없는 페이지 조회는 DB 가 순서를 보장하지 않는다 — 페이지를 넘기면 같은 보고가 두 번
     * 보이거나 빠질 수 있다. 요청이 정렬을 주지 않으면 최신순(일련번호 역순)으로 둔다.
     */
    private static Pageable newestFirst(Pageable pageable) {
        return pageable.getSort().isSorted() ? pageable
                : PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(), Sort.by(Sort.Direction.DESC, "memoRptSn"));
    }

    private static boolean hasKeyword(String keyword) {
        return keyword != null && !keyword.trim().isEmpty();
    }

    /**
     * 현재 주체가 이 보고를 수정·삭제할 수 있는지 — {@code updateMemoReport}·{@code deleteMemoReport}
     * 의 기능 권한과 {@code assertOwnerOrPermission} 소유·전체 권한 규칙을
     * 예외 대신 boolean 으로 계산한다.
     *
     * <p>화면이 인가를 흉내내지 않게 하려고 판정을 서버에 둔다. 그 인가는
     * loginId 축(감사 컬럼 {@code frstRgtrId})인데 같은 도메인의 열람 인가는 esntlId 축
     * ({@code userId}·{@code rptrId})이라, 화면은 응답만 보고 판정할 수 없다.
     *
     * <p>⚠ 이 값은 <b>표시용 힌트</b>이고 인가 자체가 아니다. 실제 차단은 쓰기 경로의
     * {@code assertOwnerOrPermission} 과 컨트롤러 기능 권한이 그대로 집행한다(백엔드 헌법 제8조 — 이중 검증).
     */
    private boolean canModify(MemoReport entity, String operationPermission, String overridePermission) {
        if (!SecurityUtil.hasPermission(operationPermission)) {
            return false;
        }
        if (SecurityUtil.hasPermission(overridePermission)) {
            return true;
        }
        String owner = entity.getFrstRgtrId();
        if (!StringUtils.hasText(owner)) {
            // 작성자 정보가 없으면 소유 판정이 불가능하다 — assertOwnerOrPermission 도 같은 입력에서
            // 거부하므로(현재 loginId 와 null 은 같을 수 없다) 화면에도 열어 주지 않는다.
            return false;
        }
        return SecurityUtil.getCurrentLoginId()
                .filter(owner::equals)
                .isPresent();
    }

    /** 열람 범위가 확정된 페이지의 참여자만 한 번에 해석한다. */
    private Page<MemoReportDto> toDtoPage(Page<MemoReport> page) {
        Map<String, String> names = participantNames(page.getContent());
        return page.map(entity -> toDtoWithPermission(entity, names));
    }

    private Map<String, String> participantNames(Collection<MemoReport> reports) {
        var ids = new LinkedHashSet<String>();
        for (MemoReport report : reports) {
            if (StringUtils.hasText(report.getUserId())) ids.add(report.getUserId());
            if (StringUtils.hasText(report.getRptrId())) ids.add(report.getRptrId());
        }
        return ids.isEmpty() ? Map.of() : userDisplayNameLookup.findDisplayNames(ids);
    }

    /** 매퍼는 요청 컨텍스트를 모르므로 이름과 수정·삭제의 독립적인 서버 판정을 덧붙인다. */
    private MemoReportDto toDtoWithPermission(MemoReport entity, Map<String, String> names) {
        MemoReportDto dto = memoReportMapper.toDto(entity);
        dto.setWrterNm(entity.getUserId() == null ? null : names.get(entity.getUserId()));
        dto.setRptrNm(entity.getRptrId() == null ? null : names.get(entity.getRptrId()));
        dto.setEditable(!hasInstruction(entity) && canModify(entity, "MEMO_RPT_UPDATE", "MEMO_RPT_UPDATE_ALL"));
        // 지시가 달린 보고는 작성자가 지우지 못한다 — 수정과 같이 지시가 가리키던 내용이 사라진다.
        //   전체 삭제 권한자는 정리할 수 있고, 그때는 두 당사자에게 알린다(deleteMemoReport).
        dto.setDeletable(canModify(entity, "MEMO_RPT_DELETE", "MEMO_RPT_DELETE_ALL")
                && (!hasInstruction(entity) || SecurityUtil.hasPermission("MEMO_RPT_DELETE_ALL")));
        dto.setInstructable(canInstruct(entity));
        return dto;
    }

    @Transactional
    public MemoReportDto getMemoReport(@NonNull Long memoRptSn) {
        // 수신자 열람만 쓰기 잠금을 잡는다. 어느 열람이든 진행 중인 수정이 커밋된 뒤의 한 버전(본문·첨부)을 읽어야 한다 — 잠그지
        //   않으면 본문과 첨부를 서로 다른 커밋에서 읽고, 수정이 옛 첨부 묶음을 지운 뒤라면 첨부 조회가 404 다
        //   (MemoReportRecipientIntegrityIntegrationTest#detailWaitsForBodyWriter… · authorDetailWaitsForAttachmentReplacement…).
        //   수신자는 최초 열람을 같은 트랜잭션에서 기록하므로 쓰기 잠금이고, 작성자·관리자는 공유 잠금이라 열람끼리는 서로 기다리지
        //   않는다. 수신자는 등록 뒤 바뀌지 않고(수정이 거부한다) 비어 있을 수 없어(NOT NULL) 잠그기 전에 읽어 갈라도 된다 — 선조회에
        //   행이 없으면 바로 404 다(그 사이 커밋된 행을 잠금 없이 수신자 경로로 읽지 않게). 당사자도 관리자도 아니면 잠그기 전에
        //   거절한다 — 남의 보고 요청이 진행 중인 수정을 기다리다 잠금 대기 초과(409)로 끝나지 않게. 최종 인가는 아래에서 잠근 행으로
        //   다시 한다.
        MemoReportParties parties = memoReportRepository.findParties(memoRptSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        assertPartyOrAdminBeforeLock(parties);
        boolean recipientRead = SecurityUtil.getCurrentEsntlId()
                .map(current -> current.equals(parties.recipientId())).orElse(false);
        MemoReport entity = (recipientRead ? memoReportRepository.findByIdForUpdate(memoRptSn)
                : memoReportRepository.findByIdForShare(memoRptSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        assertParticipantOrAdmin(entity); // [IDOR] 작성자·수신자·관리자만 열람
        String actor = currentEsntlIdOrDeny();
        boolean recipient = actor.equals(entity.getRptrId());
        boolean participant = recipient || actor.equals(entity.getUserId());
        // 본문 권한은 파일 목록 작업권한을 대신하지 않는다. 허용된 참여자도 기존 파일 인가를 통과해야 한다.
        FileReadSnapshot snapshot = participant && canReadAttachments(entity) ? readAttachments(entity, false) : null;
        LocalDateTime firstReadAt = entity.getRptrInqDt();
        if (recipient && firstReadAt == null) {
            // PostgreSQL timestamp(6)에 저장되는 정밀도로 응답도 맞춘다. 첫 응답과 재조회가 같은 최초 시각이다.
            // 열람만으로 @Version·감사 수정자를 올리지 않도록 벌크 조건부 UPDATE 로 기록한다.
            firstReadAt = vendorSql.storedTimestamp(ServiceTime.now());
            memoReportRepository.recordFirstReadIfUnread(memoRptSn, firstReadAt);
        }
        MemoReportDto dto = toDtoWithPermission(entity, participantNames(List.of(entity)));
        if (firstReadAt != null) dto.setRptrInqDt(firstReadAt);
        if (snapshot == null) dto.setInstructable(false);
        if (snapshot != null) dto.setAttachments(snapshot.toFileDtos());
        if (recipient && snapshot != null) dto.setInstructionReadToken(instructionReadToken(entity, snapshot));
        return dto;
    }

    private boolean canReadAttachments(MemoReport entity) {
        return entity.getAtchFileSn() == null
                || SecurityUtil.hasPermission("FILE_READ")
                || SecurityUtil.hasPermission("FILE_READ_ALL");
    }

    private FileReadSnapshot readAttachments(MemoReport entity, boolean forUpdate) {
        if (entity.getAtchFileSn() == null) return FileReadSnapshot.empty();
        // 토큰 발급 뒤 파일 목록 권한이 회수됐어도 지시 저장에서 이를 우회할 수 없다.
        if (!canReadAttachments(entity)) throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        return forUpdate ? fileService.getReadSnapshotForUpdate(entity.getAtchFileSn())
                : fileService.getReadSnapshot(entity.getAtchFileSn());
    }

    /** 지시 자체·열람/감사 시각을 제외한 실제 값의 지문. 파일 목록은 응답과 같은 불변 복사본이다. */
    private static String instructionReadToken(MemoReport entity, FileReadSnapshot snapshot) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            addTokenValue(digest, "nuri.memoreport.instruction-read.v1");
            addTokenValue(digest, entity.getMemoRptSn());
            addTokenValue(digest, entity.getRptTtl());
            addTokenValue(digest, entity.getMemoRptYmd());
            addTokenValue(digest, entity.getRptCn());
            addTokenValue(digest, entity.getAtchFileSn());
            var files = snapshot.files().stream().sorted(Comparator
                    .comparing(FileReadSnapshot.Entry::id, Comparator.nullsFirst(Comparator.naturalOrder()))
                    .thenComparing(FileReadSnapshot.Entry::atchFileSeq, Comparator.nullsFirst(Comparator.naturalOrder())))
                    .toList();
            addTokenValue(digest, files.size());
            for (FileReadSnapshot.Entry file : files) {
                addTokenValue(digest, file.id());
                addTokenValue(digest, file.atchFileSeq());
                addTokenValue(digest, file.strgFileNm());
                addTokenValue(digest, file.fileStrgPath());
                addTokenValue(digest, file.orgnlFileNm());
                addTokenValue(digest, file.fileEstn());
                addTokenValue(digest, file.fileSz());
                addTokenValue(digest, file.fileCn());
            }
            return HexFormat.of().formatHex(digest.digest());
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256을 사용할 수 없습니다.", ex);
        }
    }

    private static void addTokenValue(MessageDigest digest, Object value) {
        byte[] bytes = value == null ? null : value.toString().getBytes(StandardCharsets.UTF_8);
        digest.update(ByteBuffer.allocate(Integer.BYTES).putInt(bytes == null ? -1 : bytes.length).array());
        if (bytes != null) digest.update(bytes);
    }

    /**
     * 메모보고 열람 권한 검증. 작성자({@code userId}) 또는 수신자({@code rptrId}) 또는 관리자만 통과한다.
     *
     * <p>표준 가드 {@code SecurityUtil.assertOwnerOrPermission} 은 loginId(=frstRgtrId) 축이라 여기서는 쓸 수 없다.
     * 메모보고의 참여자 필드는 {@code createMemoReport} 가 principal 의 {@code getUsername()} 을 저장하므로
     * <b>esntlId</b> 축이며, loginId 로 비교하면 수신자가 자기 앞으로 온 보고를 열지 못하는 오탐이 난다.</p>
     */
    private void assertParticipantOrAdmin(MemoReport entity) {
        if (SecurityUtil.hasPermission("MEMO_RPT_READ_ALL")) {
            return;
        }
        String esntlId = currentEsntlIdOrDeny();
        if (!esntlId.equals(entity.getUserId()) && !esntlId.equals(entity.getRptrId())) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
    }

    /**
     * 잠그기 전 선거절 — {@link #assertParticipantOrAdmin(MemoReport)} 와 같은 판정을 선조회한 당사자로 한다.
     * 남의 보고 요청이 진행 중인 수정을 기다리지 않게 한다. 최종 판정은 잠근 행으로 다시 한다.
     */
    private void assertPartyOrAdminBeforeLock(MemoReportParties parties) {
        if (SecurityUtil.hasPermission("MEMO_RPT_READ_ALL")) {
            return;
        }
        String esntlId = currentEsntlIdOrDeny();
        if (!esntlId.equals(parties.authorId()) && !esntlId.equals(parties.recipientId())) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
    }

    /** 현재 주체의 esntlId. 인증 정보가 없으면 조회를 허용하지 않는다(fail-closed). */
    private String currentEsntlIdOrDeny() {
        return SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
    }

    @Transactional
    public Long createMemoReport(String userId, MemoReportDto dto) {
        if (dto.getRptrId() == null || dto.getRptrId().isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "보고 수신자를 선택해 주세요.");
        }
        // 비활성화 UPDATE와 같은 사용자 행을 잠가 등록 중 상태가 바뀌지 않게 한다.
        userRepository.findByEsntlIdForUpdate(dto.getRptrId())
                .filter(user -> "P".equals(user.getUserSttsCd()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "존재하는 활성 사용자를 보고 수신자로 선택해 주세요."));
        Long atchFileSn = dto.getAtchFileSn();
        if (atchFileSn != null) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
        }
        MemoReport entity = MemoReport.builder()
                .rptTtl(dto.getRptTtl())
                .memoRptYmd(dto.getMemoRptYmd())
                .userId(userId)
                .rptrId(dto.getRptrId())
                .rptCn(dto.getRptCn())
                .atchFileSn(atchFileSn)
                .build();
        Long memoRptSn = memoReportRepository.save(entity).getMemoRptSn();
        // 받은 사람에게 알린다. 자기에게 보낸 보고는 알리지 않는다.
        String recipient = dto.getRptrId();
        if (StringUtils.hasText(recipient) && !recipient.equals(userId)) {
            publishNotification(recipient, "메모 보고가 도착했습니다", titleOf(dto.getRptTtl()), MEMO_REPORT_ROUTE);
        }
        return memoRptSn;
    }

    private static String titleOf(String rptTtl) {
        return StringUtils.hasText(rptTtl) ? rptTtl : "(제목 없음)";
    }

    /** 여러 당사자의 사용자 행을 계정 삭제와 같은 순서(식별자 오름차순)로 잠근다 — 서로 기다리다 교착하지 않게 한다. */
    private void lockPartiesInIdOrder(Collection<String> esntlIds) {
        esntlIds.stream().distinct().sorted().forEach(userRepository::findByEsntlIdForUpdate);
    }

    /**
     * 보고와 알림 의도를 같은 트랜잭션에 저장해 함께 commit/rollback한다. 받을 계정이 있을 때만 알린다 — 메모 보고 행은 사용자 삭제
     * 뒤에도 작성자·수신자 식별자를 그대로 들고 있지만(사용자 FK 없음) 알림 행(tb_user_noti)은 사용자 FK 가 있고 업무 트랜잭션 안에서
     * 저장된다. 지워진 당사자에게 보내면 FK 위반으로 지시 저장·관리자 삭제가 함께 되돌아가 문서를 움직일 수 없다 — 결재의
     * {@code ApprovalRecipients} 와 같은 이유다. 알림 저장 쪽에서 일괄로 거르지 않는 이유도 같다(식별자 축을 잘못 넘긴 호출이 FK
     * 위반으로 드러나는 신호를 지우지 않는다).
     *
     * <p>존재는 사용자 행을 잠그고 본다 — 잠그지 않고 보면 아직 커밋되지 않은 계정 삭제 앞의 행을 보고 발행했다가 삭제가 먼저 커밋되면
     * 같은 FK 위반이 난다. 잠금은 계정 삭제({@code UserService} 의 사용자 행 잠금)와 직렬화되고, 삭제가 이기면 행이 없어
     * 건너뛴다. 당사자가 둘이면 호출부가 먼저 {@link #lockPartiesInIdOrder} 로 삭제 경로와 같은 순서(식별자 오름차순)로 잠근다.
     */
    private void publishNotification(String receiverEsntlId, String title, String content, String route) {
        if (userRepository.findByEsntlIdForUpdate(receiverEsntlId).isEmpty()) {
            return;
        }
        eventPublisher.publishEvent(
                new nuri.foundation.core.event.NotificationRequestedEvent(receiverEsntlId, title, content, route));
    }

    /**
     * 지시를 남길 수 있는가 — 지시 기능 권한과 수신자 규칙(assertRecipient)을 boolean 으로 계산한다(권한을 회수한 사용자에게
     * 지시 칸이 남아 저장 때 403 을 만나지 않게). 전체 수정 권한(MEMO_RPT_UPDATE_ALL)은 지시를 열지 않는다 — 쓰기 가드와 같다
     * (GAP-MEMO-001). 첨부 묶음이 있으면 파일 목록 기능 권한도 필요하다. 실제 파일 접근과 저장 검증은 상세·쓰기 경로가 집행한다.
     */
    private boolean canInstruct(MemoReport entity) {
        if (!SecurityUtil.hasPermission("MEMO_RPT_INSTRUCT") || !canReadAttachments(entity)) {
            return false;
        }
        return SecurityUtil.getCurrentEsntlId()
                .filter(id -> id.equals(entity.getRptrId()))
                .isPresent();
    }

    /** 지시가 달렸는가. 지시는 그때의 본문을 두고 내린 것이라, 달린 뒤에는 본문을 바꾸지 않는다. */
    private static boolean hasInstruction(MemoReport entity) {
        return StringUtils.hasText(entity.getDrctnMttr());
    }

    private MemoReport findForUpdate(Long memoRptSn) {
        return memoReportRepository.findByIdForUpdate(memoRptSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void updateMemoReport(Long memoRptSn, String userId, MemoReportDto dto) {
        java.util.function.Consumer<MemoReport> authorize = entity -> {
            SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "MEMO_RPT_UPDATE_ALL"); // [IDOR] 작성자/관리자만 수정
            // 지시가 달린 뒤 본문을 바꾸면 지시가 가리키던 내용이 사라진다 — 관리자도 고치지 않는다.
            if (hasInstruction(entity)) {
                throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "지시가 달린 보고는 고칠 수 없습니다. 새 보고로 올려 주세요.");
            }
        };
        Runnable action = () -> {
            MemoReport entity = findForUpdate(Objects.requireNonNull(memoRptSn));
            authorize.accept(entity);
            if (!Objects.equals(entity.getRptrId(), dto.getRptrId())) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "등록한 보고의 수신자는 변경할 수 없습니다. 새 보고를 작성해 주세요.");
            }
            EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
            Long previousAtchFileSn = entity.getAtchFileSn();
            Long atchFileSn = dto.getAtchFileSn();
            boolean attachmentChanged = !Objects.equals(previousAtchFileSn, atchFileSn);
            if (attachmentChanged && atchFileSn != null) {
                attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            }
            if (attachmentChanged) {
                // 기존 첨부와 새 첨부 FileMaster 를 식별자 오름차순으로 함께 잠가 DeptJobService 등 타 도메인과의 교착을 막는다.
                attachmentAssignmentPolicy.lockMastersInOrder(previousAtchFileSn, atchFileSn);
            }
            if (attachmentChanged && atchFileSn != null) {
                attachmentAssignmentPolicy.assertLockedAssignable(atchFileSn);
            }
            entity.update(dto.getRptTtl(), dto.getMemoRptYmd(), entity.getUserId(), dto.getRptrId(),
                    dto.getRptCn(), atchFileSn);
            entity.setLastMdfrId(SecurityUtil.getCurrentLoginId().orElse(userId));
            memoReportRepository.flush();
            if (previousAtchFileSn != null && !Objects.equals(previousAtchFileSn, entity.getAtchFileSn())) {
                attachmentAssignmentPolicy.releaseIfUnreferenced(previousAtchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                MemoReport existing = memoReportRepository.findById(Objects.requireNonNull(memoRptSn))
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                authorize.accept(existing);
                Long previous = existing.getAtchFileSn();
                return previous != null && !Objects.equals(previous, dto.getAtchFileSn()) ? previous : null;
            }, action);
            return;
        }
        action.run();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteMemoReport(@NonNull Long memoRptSn, Integer version) {
        java.util.function.Consumer<MemoReport> authorize = target -> {
            SecurityUtil.assertOwnerOrPermission(target.getFrstRgtrId(), "MEMO_RPT_DELETE_ALL"); // [IDOR] 작성자/관리자만 삭제
            // 지시가 달린 보고는 작성자가 지우지 못한다 — 수정 차단을 삭제로 우회하면 지시와 함께 받은 사람의 수신함에서도
            //   알림 없이 사라진다. 전체 삭제 권한자는 정리할 수 있되 두 당사자에게 알린다.
            if (hasInstruction(target) && !SecurityUtil.hasPermission("MEMO_RPT_DELETE_ALL")) {
                throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                        "지시가 달린 보고는 지울 수 없습니다. 지시를 받은 뒤의 기록이라 그대로 둡니다.");
            }
        };
        Runnable action = () -> {
            MemoReport entity = findForUpdate(memoRptSn);
            authorize.accept(entity);
            boolean instructed = hasInstruction(entity);
            EntityVersions.assertCurrent(version, entity.getVersion());
            Long atchFileSn = entity.getAtchFileSn();
            if (atchFileSn != null) {
                // DeptJobService·FileService 와 동일하게 FileMaster 를 User 행 잠금보다 먼저 잠근다.
                attachmentAssignmentPolicy.lockForRelease(atchFileSn);
            }
            if (instructed) {
                String actor = SecurityUtil.getCurrentEsntlId().orElse(null);
                Set<String> parties = new LinkedHashSet<>(Arrays.asList(entity.getUserId(), entity.getRptrId()));
                parties.removeIf(party -> !StringUtils.hasText(party) || party.equals(actor));
                lockPartiesInIdOrder(parties);
                for (String party : parties) {
                    publishNotification(party, "지시가 달린 메모 보고가 삭제되었습니다", titleOf(entity.getRptTtl()), MEMO_REPORT_ROUTE);
                }
            }
            memoReportRepository.delete(entity);
            if (atchFileSn != null) {
                memoReportRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                MemoReport existing = memoReportRepository.findById(memoRptSn)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                authorize.accept(existing);
                return existing.getAtchFileSn();
            }, action);
            return;
        }
        action.run();
    }

    @Transactional
    public void updateDrctMatter(Long memoRptSn, String instrCn, String instructionReadToken) {
        MemoReport entity = findForUpdate(memoRptSn);
        assertRecipient(entity); // [IDOR] 지시는 보고를 받은 사람만 남긴다 — 관리자 우회 없음(GAP-MEMO-001)
        validateInstructionInput(instrCn, instructionReadToken);
        FileReadSnapshot snapshot = readAttachments(entity, true);
        if (!instructionReadToken.equals(instructionReadToken(entity, snapshot))) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION);
        }
        // 지금 달린 지시와 같은 지시는 바꾸지도 알리지도 않는다 — 다시 저장한 것만으로 등록 시각이 바뀌고 작성자가 '변경' 알림을 받는다.
        //   인가·입력·읽은 내용 대조를 모두 통과한 뒤에만 건너뛴다(건너뛰기가 그 검사들을 우회하는 길이 되지 않게).
        if (hasInstruction(entity) && Objects.equals(entity.getDrctnMttr(), instrCn)) {
            return;
        }
        // 이미 지시가 있던 보고에 다른 지시를 남기면 '변경' 으로 알린다 — 작성자가 새 지시인지 바뀐 지시인지 구분할 수 있게.
        boolean replacing = hasInstruction(entity);
        entity.updateDrctMatter(instrCn, ServiceTime.now());
        // 보고한 사람에게 지시가 달렸다고 알린다. 자기 보고는 알리지 않는다.
        String author = entity.getUserId();
        String actor = SecurityUtil.getCurrentEsntlId().orElse(null);
        if (StringUtils.hasText(instrCn) && StringUtils.hasText(author) && !author.equals(actor)) {
            publishNotification(author, replacing ? "메모 보고의 지시가 변경되었습니다" : "메모 보고에 지시가 달렸습니다",
                    titleOf(entity.getRptTtl()), MEMO_REPORT_SENT_ROUTE);
        }
    }

    private static void validateInstructionInput(String instrCn, String instructionReadToken) {
        if (instructionReadToken == null || instructionReadToken.length() != 64
                || !instructionReadToken.matches(MemoInstructionRequest.READ_TOKEN_PATTERN)
                || instrCn == null || instrCn.isBlank() || instrCn.length() > 4000) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }

    /**
     * 지시사항 작성 권한. 보고의 <b>수신자</b>({@code rptrId}, esntlId 축)만 통과한다 — 관리자 우회는 없다(GAP-MEMO-001).
     *
     * <p>지시는 보고를 받은 사람이 작성자에게 내리는 것이라 열람 가드(작성자·수신자·관리자)를 쓰지 않는다 — 쓰면
     * <b>작성자가 수신자의 지시를 덮어쓸 수 있다</b>.</p>
     *
     * <p>전체 수정 권한(MEMO_RPT_UPDATE_ALL)도 지시를 열지 않는다. 지시에는 작성자 칸이 없어, 수신자가 아닌 사람이 단 지시도
     * 보고한 사람에게는 수신자의 지시처럼 보인다. 본문 대행 수정(updateMemoReport)은 그 권한으로 한다.</p>
     */
    private void assertRecipient(MemoReport entity) {
        String esntlId = currentEsntlIdOrDeny();
        if (!esntlId.equals(entity.getRptrId())) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
    }
}
