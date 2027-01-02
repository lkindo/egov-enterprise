package nuri.business.service.informalsanction;

import nuri.business.service.system.user.UserAbsencePeriodService;
import nuri.business.service.user.NotificationReceivers;
import nuri.business.service.informalsanction.form.LeaveApprovalForm;
import nuri.business.service.informalsanction.form.ApprovalFormDefinition;
import nuri.business.service.informalsanction.form.ApprovalForms;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.informalsanction.*;
import nuri.business.domain.user.repository.UserAbsenceRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.code.CommonCodeService;
import nuri.business.service.code.dto.CommonCodeDto;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.informalsanction.dto.*;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;

import static nuri.business.service.informalsanction.InformalSanctionReadAssembler.*;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class InformalSanctionService {
    private final InformalSanctionRepository informalSanctionRepository;
    private final CommonCodeService commonCodeService;
    private final ApplicationEventPublisher eventPublisher;
    private final InformalSanctionMapper informalSanctionMapper;
    private final UserRepository userRepository;
    private final InformalSanctionDetailRepository detailRepository;
    private final InformalSanctionHistoryRepository historyRepository;
    private final InformalSanctionProcessRepository processRepository;
    private final InformalSanctionReferenceRepository referenceRepository;
    /** [V2_151] 첨부 묶음 할당은 원 업로더만 — 새 묶음을 문서에 붙이기 전에 확인한다. */
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    /** [V2_151] 대리결재 — 오늘 부재 기간에 나에게 결재를 맡긴 사람. */
    private final UserAbsenceRepository userAbsenceRepository;
    /** [V2_151] 대리결재는 응답 전에 민감 작업 감사 원장에 남긴다(같은 트랜잭션). */
    private final SensitiveAuditPort sensitiveAudit;
    /** 결재 알림을 받을 수 있는 사람(계정이 있는 사람)만 고른다. */
    private final ApprovalRecipients approvalRecipients;
    /** 입력 양식의 정의·검사와 최종 승인 뒤에 할 일. */
    private final ApprovalForms approvalForms;
    /** 신청자가 자기 휴가의 부재 표시를 거둔다. */
    private final UserAbsencePeriodService absencePeriods;

    /** 대리결재의 민감 작업 감사 이름 — 대상은 {@code 문서번호/차수/원결재자}. */
    static final String SUBSTITUTE_AUDIT_OPERATION = "SANCTION_DELEGATED_ACT";

    static final String TASK_TYPE_CODE_GROUP = "COM075";
    static final String APPROVE_PERMISSION = "APPROVAL_APPROVE";
    static final String WITHDRAW_PERMISSION = "APPROVAL_CANCEL";
    static final String DRAFT_PERMISSION = "APPROVAL_CREATE";
    /** 참조자가 문서를 읽는 권한 — 이 권한이 없으면 지정해도 읽을 수 없으므로 지정을 거부한다. */
    static final String READ_PERMISSION = "APPROVAL_READ";
    static final int MAX_REFERENCES = 20;
    private static final List<String> PROCESSED_STATUS_CODES = List.of("C", "R");

    public Page<InformalSanctionDto> getInformalSanctionList(String aplcntId, Pageable pageable) {
        return getInformalSanctionList(aplcntId, ApprovalListFilter.NONE, pageable);
    }

    static void assertCurrentParticipant(String participant) {
        if (participant == null || participant.isBlank() || participant.length() > 20) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        SecurityUtil.assertOwnerByEsntlId(participant);
    }

    /** 내가 올린 결재. 조건은 제목·요청일 기간·문서 상태다. */
    public Page<InformalSanctionDto> getInformalSanctionList(String aplcntId, ApprovalListFilter filter, Pageable pageable) {
        assertCurrentParticipant(aplcntId);
        ApprovalListFilter f = Objects.requireNonNull(filter);
        return toDtoPage(informalSanctionRepository.findSubmitted(aplcntId, f.keywordPattern(), f.fromYmd(), f.toYmd(),
                f.status(), Objects.requireNonNull(pageable)), aplcntId);
    }

    /** 현재 차수에서 활성화된 본인의 미처리 라인만 대기함에 포함한다. */
    public Page<InformalSanctionDto> getPendingApprovalList(String aprvrId, Pageable pageable) {
        return getPendingApprovalList(aprvrId, ApprovalListFilter.NONE, pageable);
    }

    /**
     * 대기함은 늘 대기 문서라 상태 조건은 쓰지 않는다. 오늘 부재 기간에 나에게 결재를 맡긴 사람의 차례인 문서도 싣되(V2_151),
     * 내가 기안했거나 그 차수 결재선에 내가 있는 문서는 뺀다(같은 문서를 두 번 결정하지 않는다). 상세·결정과 같은 판정이다.
     */
    public Page<InformalSanctionDto> getPendingApprovalList(String aprvrId, ApprovalListFilter filter, Pageable pageable) {
        assertCurrentParticipant(aprvrId);
        ApprovalListFilter f = Objects.requireNonNull(filter).withoutStatus();
        List<String> delegators = delegatorsToday(aprvrId);
        Page<InformalSanction> page = delegators.isEmpty()
                ? informalSanctionRepository.findPending(aprvrId, f.keywordPattern(), f.fromYmd(), f.toYmd(),
                        null, Objects.requireNonNull(pageable))
                : informalSanctionRepository.findPendingWithSubstitution(aprvrId, delegators, f.keywordPattern(),
                        f.fromYmd(), f.toYmd(), null, Objects.requireNonNull(pageable));
        return toDtoPage(page, aprvrId, Set.copyOf(delegators));
    }

    /** 문서가 계속 결재 중이거나 재상신됐어도 본인이 결정한 라인은 이력에 남는다. */
    public Page<InformalSanctionDto> getProcessedApprovalList(String aprvrId, Pageable pageable) {
        return getProcessedApprovalList(aprvrId, ApprovalListFilter.NONE, pageable);
    }

    /** 상태 조건은 문서의 지금 상태다(내가 결정한 라인의 결과가 아니다). */
    public Page<InformalSanctionDto> getProcessedApprovalList(String aprvrId, ApprovalListFilter filter, Pageable pageable) {
        assertCurrentParticipant(aprvrId);
        ApprovalListFilter f = Objects.requireNonNull(filter);
        return toDtoPage(informalSanctionRepository.findProcessed(aprvrId, PROCESSED_STATUS_CODES, f.keywordPattern(),
                f.fromYmd(), f.toYmd(), f.status(), Objects.requireNonNull(pageable)), aprvrId);
    }

    /**
     * '참조된 결재' — 내가 참조자로 지정된 문서. 조건은 다른 탭과 같고 상태 조건은 문서의 지금 상태다.
     * 참조자는 결재선에 들지 않으므로 대기 건수·처리함에 섞이지 않는다(그 질의는 결재선 표만 읽는다).
     */
    public Page<InformalSanctionDto> getReferencedApprovalList(String userId, ApprovalListFilter filter, Pageable pageable) {
        assertCurrentParticipant(userId);
        ApprovalListFilter f = Objects.requireNonNull(filter);
        return toDtoPage(informalSanctionRepository.findReferenced(userId, f.keywordPattern(), f.fromYmd(), f.toYmd(),
                f.status(), Objects.requireNonNull(pageable)), userId);
    }

    /** 통합 검색이 한 번에 돌려주는 문서 수. */
    public static final int SEARCH_MAX_RESULTS = 10;
    private static final int SEARCH_MIN_KEYWORD_LENGTH = 2;
    /** 오늘 나에게 결재를 맡긴 사람이 없을 때 넘기는 값. 사용자 고유번호는 비어 있지 않으므로 아무도 맞지 않는다. */
    private static final List<String> NO_DELEGATOR = List.of("");

    /** 통합 검색(ADR-0076). 내가 올린·처리할·처리한·참조된 문서를 제목과 문서 번호로 찾는다. 같은 문서는 한 번만 나온다. */
    public List<ApprovalSearchItemDto> searchApprovals(String userId, String keyword) {
        assertCurrentParticipant(userId);
        String trimmed = keyword == null ? "" : keyword.trim();
        if (trimmed.length() < SEARCH_MIN_KEYWORD_LENGTH) {
            return List.of();
        }
        List<String> delegators = delegatorsToday(userId);
        List<InformalSanction> found = informalSanctionRepository.searchListed(userId,
                delegators.isEmpty() ? NO_DELEGATOR : delegators, PROCESSED_STATUS_CODES,
                ApprovalListFilter.keywordPattern(trimmed), Limit.of(SEARCH_MAX_RESULTS));
        // 이전 차수에만 참여한 결재자는 그 차수의 제목을 본다. 목록과 같은 변환을 거치고, 그 사람에게 보이는 제목에 검색어가 없으면 뺀다 —
        //   남겨 두면 볼 수 없는 새 제목에 어떤 말이 있는지 검색으로 알아낼 수 있다.
        String needle = trimmed.toLowerCase(Locale.ROOT);
        return toDtoPage(new PageImpl<>(found), userId, Set.copyOf(delegators)).stream()
                .filter(dto -> (dto.getDocTtl() != null && dto.getDocTtl().toLowerCase(Locale.ROOT).contains(needle))
                        || String.valueOf(dto.getIfmlAtrzSn()).contains(needle))
                .map(dto -> new ApprovalSearchItemDto(
                        dto.getIfmlAtrzSn(), dto.getDocTtl(), dto.getAplcntNm(), dto.getReqYmd(), dto.getAprvYn()))
                .toList();
    }

    public List<CommonCodeDto> getTaskTypes() {
        return commonCodeService.getCodesByGroup(TASK_TYPE_CODE_GROUP);
    }

    /** 기안할 때 고를 수 있는 입력 양식. */
    public List<ApprovalFormDefinition> getForms() {
        return approvalForms.definitions();
    }

    /** 상세. 신청자·결재선에 든 사람·참조자·대리결재자만 연다(그 밖의 사람에게는 404). */
    public InformalSanctionDto getInformalSanction(Long id, String participantId) {
        assertCurrentParticipant(participantId);
        Set<String> delegators = Set.copyOf(delegatorsToday(participantId));
        InformalSanction sanction = informalSanctionRepository.findByIdAndParticipant(
                        Objects.requireNonNull(id), participantId)
                .or(() -> currentSubstitution(id, participantId, delegators))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        List<InformalSanctionDetail> lines = detailRepository.findForDocuments(List.of(id));
        List<InformalSanctionHistory> history = historyRepository.findForDocuments(List.of(id));
        List<InformalSanctionProcess> processes = processRepository.findForDocuments(List.of(id));
        List<InformalSanctionReference> references = referenceRepository.findForDocuments(List.of(id));
        InformalSanctionPageAssembler pageAssembler = pages();
        InformalSanctionDto dto = toParticipantDto(informalSanctionMapper, sanction, participantId, lines, history, processes, references,
                pageAssembler.userNames(List.of(sanction), lines, processes), pageAssembler.absentUsers(lines),
                pageAssembler.taskTypeNames(), pageAssembler.referenceProfiles(references), true, delegators);
        dto.setCanEndAbsence(participantId.equals(sanction.getAplcntId()) && "C".equals(sanction.getAprvYn())
                && SecurityUtil.hasPermission(WITHDRAW_PERMISSION)
                && absencePeriods.remains(LeaveApprovalForm.documentNo(id)));
        return dto;
    }

    /**
     * 신청자가 승인된 휴가의 부재 표시를 거둔다(미루거나 나와서 일하는 경우). 결재 문서와 승인 기록은 바뀌지 않는다. 남의 문서와 없는
     * 문서는 같은 404 다.
     */
    @Transactional
    public void endAbsence(Long id) {
        SecurityUtil.assertPermission("APPROVAL_CANCEL");
        String actor = SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
        if (informalSanctionRepository.findById(Objects.requireNonNull(id))
                .filter(sanction -> actor.equals(sanction.getAplcntId())).isEmpty()) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        absencePeriods.withdraw(actor, LeaveApprovalForm.documentNo(id));
    }

    private Optional<InformalSanction> currentSubstitution(Long id, String actor, Set<String> delegators) {
        if (delegators.isEmpty()) return Optional.empty();
        return informalSanctionRepository.findById(id).filter(sanction -> !substitutableLines(sanction,
                detailRepository.findRevision(id, sanction.getAtrzCycl()), actor, delegators).isEmpty());
    }

    private static List<InformalSanctionDetail> substitutableLines(InformalSanction sanction,
                                                                   List<InformalSanctionDetail> currentLines,
                                                                   String actor, Set<String> delegators) {
        if (!"A".equals(sanction.getAprvYn()) || actor.equals(sanction.getAplcntId()) || delegators.isEmpty()
                || currentLines.stream().anyMatch(d -> actor.equals(d.getId().getUserId()) || actor.equals(d.getSbtAprvrId()))) {
            return List.of();
        }
        return currentLines.stream()
                .filter(d -> d.status() == ApprovalStatus.ACTIVE && delegators.contains(d.getId().getUserId()))
                .sorted(Comparator.comparing(d -> d.getId().getUserId()))
                .toList();
    }

    private List<String> delegatorsToday(String delegate) {
        return userAbsenceRepository.findDelegatorsOn(delegate, serviceToday());
    }

    static String serviceToday() {
        return LocalDate.now(ServiceTime.clock()).format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    /** 기존 단일 aprvrId 요청은 한 단계의 승인으로 유지한다. */
    @Transactional
    public Long registerInformalSanction(InformalSanctionDto dto) {
        return registerInformalSanction(dto, legacyStages(dto));
    }

    @Transactional
    public Long registerInformalSanction(InformalSanctionDto dto, List<ApprovalStageRequest> requests) {
        return registerInformalSanction(dto, requests, null);
    }

    /** 참조자를 함께 지정해 상신한다. 참조자는 차수 1 에 지정한 것으로 남고 지정 알림을 받는다. */
    @Transactional
    public Long registerInformalSanction(InformalSanctionDto dto, List<ApprovalStageRequest> requests,
                                         List<String> references) {
        InformalSanctionLineValidator lineValidator = validator();
        lineValidator.validateDocument(dto);
        assertCurrentParticipant(dto.getAplcntId());
        List<ApprovalStageRequest> stages = lineValidator.validateStages(dto.getAplcntId(),
                requests == null ? legacyStages(dto) : requests);
        ReferencePlan designated = lineValidator.validateReferences(dto.getAplcntId(), BigDecimal.ONE, lineUsers(stages),
                references, List.of());
        String formContent = approvalForms.complete(dto.getFormSeCd(), dto.getFormValues());
        InformalSanction saved = saveNewDocument(dto, stages.getFirst().approverIds().getFirst());
        lockNotifiedPeople(stages, designated);
        createRevision(saved, stages, dto.getFormSeCd(), formContent);
        lineValidator.designateReferences(saved, designated, dto.getAplcntId());
        return saved.getIfmlAtrzSn();
    }

    private InformalSanction saveNewDocument(InformalSanctionDto dto, String firstApprover) {
        Long atchFileSn = dto.getAtchFileSn();
        if (atchFileSn != null) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
        }
        return informalSanctionRepository.save(InformalSanction.builder()
                .taskSeCd(dto.getTaskSeCd()).aplcntId(dto.getAplcntId())
                .reqYmd(requestDate(dto.getReqYmd())).docTtl(dto.getDocTtl()).docCn(dto.getDocCn())
                .aprvrId(firstApprover).aprvYn("A")
                .atrzCycl(BigDecimal.ONE).atchFileSn(atchFileSn).build());
    }

    private void replaceAttachmentForResubmission(InformalSanction sanction, InformalSanctionDto dto) {
        Long atchFileSn = dto.getAtchFileSn();
        if (atchFileSn != null && !atchFileSn.equals(sanction.getAtchFileSn())) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
        }
        sanction.replaceAttachment(atchFileSn);
    }

    /** 회수한다. 상세에서 읽은 버전이 지금 문서와 같아야 한다 — 버전 없이 회수하는 경로는 두지 않는다. */
    @Transactional
    public void deleteInformalSanction(Long id, Integer expectedVersion) {
        InformalSanctionFollowUpCoordinator coordinator = followUp();
        InformalSanction sanction = coordinator.lock(id);
        SecurityUtil.assertOwnerByEsntlId(sanction.getAplcntId());
        assertInProgress(sanction, "회수");
        assertVersion(sanction, expectedVersion);
        InformalSanctionHistory history = coordinator.currentHistory(sanction);
        List<InformalSanctionDetail> lines = detailRepository.findRevision(id, sanction.getAtrzCycl());
        List<String> activeApprovers = lines.stream().filter(d -> d.status() == ApprovalStatus.ACTIVE)
                .map(d -> d.getId().getUserId()).toList();
        sanction.withdraw();
        lines.forEach(InformalSanctionDetail::cancel);
        history.updateResult(sanction);
        notifier().notifyExisting(UUID.randomUUID(), ApprovalNotificationTopics.RESULT, activeApprovers, "결재가 회수되었습니다",
                documentLabel(sanction) + "를 신청자가 회수했습니다. 처리할 필요가 없습니다.", "/approvals");
    }

    @Transactional
    public void resubmitInformalSanction(Long id, InformalSanctionDto dto, Integer expectedVersion) {
        resubmitInformalSanction(id, dto, expectedVersion, legacyStages(dto));
    }

    @Transactional
    public void resubmitInformalSanction(Long id, InformalSanctionDto dto, Integer expectedVersion,
                                         List<ApprovalStageRequest> requests) {
        resubmitInformalSanction(id, dto, expectedVersion, requests, null);
    }

    /** 재상신에서도 참조자를 지정한다. */
    @Transactional
    public void resubmitInformalSanction(Long id, InformalSanctionDto dto, Integer expectedVersion,
                                         List<ApprovalStageRequest> requests, List<String> references) {
        InformalSanctionFollowUpCoordinator coordinator = followUp();
        InformalSanctionLineValidator lineValidator = validator();
        InformalSanction sanction = coordinator.lock(id);
        SecurityUtil.assertOwnerByEsntlId(sanction.getAplcntId());
        assertVersion(sanction, expectedVersion);
        if (!List.of("R", "W").contains(sanction.getAprvYn())) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "반려되었거나 회수한 결재만 다시 올릴 수 있습니다. 최신 상태를 확인해 주세요.");
        }
        lineValidator.validateDocument(dto);
        List<ApprovalStageRequest> stages = lineValidator.validateStages(sanction.getAplcntId(),
                requests == null ? legacyStages(dto) : requests);
        ReferencePlan designated = lineValidator.validateReferences(sanction.getAplcntId(),
                sanction.getAtrzCycl().add(BigDecimal.ONE), lineUsers(stages), references,
                referenceRepository.findForDocuments(List.of(id)));
        InformalSanctionHistory previous = coordinator.currentHistory(sanction);
        ApprovalForms.assertStated(previous.getFormSeCd(), dto.getFormSeCd());
        String formContent = approvalForms.complete(dto.getFormSeCd(), dto.getFormValues());
        previous.updateResult(sanction);
        replaceAttachmentForResubmission(sanction, dto);
        sanction.resubmit(dto.getTaskSeCd(), requestDate(dto.getReqYmd()), dto.getDocTtl(), dto.getDocCn(),
                stages.getFirst().approverIds().getFirst());
        lockNotifiedPeople(stages, designated);
        createRevision(sanction, stages, dto.getFormSeCd(), formContent);
        lineValidator.designateReferences(sanction, designated, sanction.getAplcntId());
    }

    @Transactional
    public void confirmInformalSanction(Long id, String aprvYn, String opinion, Integer expectedVersion) {
        confirmInformalSanction(id, aprvYn, opinion, expectedVersion, null);
    }

    @Transactional
    public void confirmInformalSanction(Long id, String aprvYn, String opinion, Integer expectedVersion,
                                        String onBehalfOf) {
        confirmInformalSanction(id, aprvYn, opinion, expectedVersion, onBehalfOf, null);
    }

    /**
     * 승인·반려 및 부재 중 대리결재 처리.
     *
     * @param formToken 상세가 준 입력 양식의 확인값. 양식으로 올린 차수의 승인에만 필수다
     */
    @Transactional
    public void confirmInformalSanction(Long id, String aprvYn, String opinion, Integer expectedVersion,
                                        String onBehalfOf, String formToken) {
        InformalSanctionFollowUpCoordinator coordinator = followUp();
        InformalSanction sanction = coordinator.lock(id);
        String actor = SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
        String principal = onBehalfOf == null || onBehalfOf.isBlank() || onBehalfOf.equals(actor) ? null : onBehalfOf;
        List<InformalSanctionDetail> lines = detailRepository.findRevision(id, sanction.getAtrzCycl());
        Optional<InformalSanctionDetail> found = principal == null
                ? lines.stream().filter(d -> actor.equals(d.getId().getUserId())).findFirst() : Optional.empty();
        boolean substitute = false;
        if (found.isEmpty()) {
            List<InformalSanctionDetail> candidates = substitutableLines(sanction, lines, actor,
                    Set.copyOf(delegatorsToday(actor))).stream()
                    .filter(d -> principal == null || principal.equals(d.getId().getUserId())).toList();
            if (candidates.size() > 1) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "대신 결재할 결재자를 골라 주세요. 이 단계에서 여러 사람이 결재를 맡겼습니다.");
            }
            found = candidates.stream().findFirst();
            substitute = found.isPresent();
        }
        if (found.isEmpty()) {
            coordinator.assertNotReplacedOut(sanction, actor);
        }
        InformalSanctionDetail ownLine = found.orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        if (!substitute) SecurityUtil.assertOwnerByEsntlId(ownLine.getId().getUserId());
        assertInProgress(sanction, "처리");
        if (ownLine.status() == ApprovalStatus.WAITING) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "아직 결재 차례가 아닙니다. 앞 단계의 결재가 끝나면 알림이 옵니다.");
        }
        if (ownLine.status() != ApprovalStatus.ACTIVE) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "이미 처리한 결재입니다. 최신 상태를 확인해 주세요.");
        }
        assertVersion(sanction, expectedVersion);
        if (!"C".equals(aprvYn) && !"R".equals(aprvYn)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "잘못된 결재 상태 코드입니다.");
        }
        InformalSanctionHistory history = coordinator.currentHistory(sanction);
        // 양식을 모르는 화면(배포 전에 열어 둔 결재함, 옛 연계)과 목록만 읽은 요청은 휴가 기간이나 금액을 보여 주지 않은 채 승인을 보낸다.
        if ("C".equals(aprvYn) && history.getFormSeCd() != null) {
            if (!Objects.equals(ApprovalForms.confirmToken(history), formToken)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "입력 양식으로 올린 문서입니다. 화면을 새로고침한 뒤 상세에서 입력한 값을 확인하고 승인해 주세요.");
            }
        }
        lockPeopleForDecision(sanction, lines, ownLine, aprvYn, substitute, actor);
        InformalSanctionNotifier notifier = notifier();
        if (substitute) {
            String principalId = ownLine.getId().getUserId();
            ownLine.decideAsSubstitute(actor, "C".equals(aprvYn), opinion, LocalDateTime.now());
            sensitiveAudit.recordMutation(SUBSTITUTE_AUDIT_OPERATION,
                    id + "/" + sanction.getAtrzCycl().toPlainString() + "/" + principalId);
            notifier.notifyExisting(UUID.randomUUID(), ApprovalNotificationTopics.RESULT, List.of(principalId),
                    "대리결재가 처리되었습니다", documentLabel(sanction) + "를 부재 중 대리결재자가 "
                            + ("C".equals(aprvYn) ? "승인" : "반려") + "했습니다.", processedLink(id));
        } else {
            ownLine.decide("C".equals(aprvYn), opinion, LocalDateTime.now());
        }
        if ("R".equals(aprvYn)) {
            handleRejection(sanction, history, lines, notifier, actor, opinion);
            return;
        }
        advanceAfterApproval(coordinator, sanction, history, lines, ownLine, notifier, actor, opinion);
    }

    /**
     * 승인·반려·대리결재에서 알림을 받을 모든 사람과 신청자의 행을 계정 삭제와 같은 esntlId 오름차순으로 먼저 잠근다.
     * 그룹별로 따로 알림을 발행하다 역순으로 사용자 행을 잠그면 다중 계정 삭제(UserService#cleanupDependentsAndDelete)와 교착한다.
     */
    private void lockPeopleForDecision(InformalSanction sanction, List<InformalSanctionDetail> lines,
                                       InformalSanctionDetail ownLine, String aprvYn, boolean substitute, String actor) {
        Set<String> people = new HashSet<>();
        if (substitute) {
            people.add(ownLine.getId().getUserId());
        }
        if ("R".equals(aprvYn)) {
            people.add(sanction.getAplcntId());
            lines.stream()
                    .filter(d -> d.status() == ApprovalStatus.ACTIVE && !actor.equals(d.getId().getUserId()))
                    .forEach(d -> people.add(d.getId().getUserId()));
            referenceRepository.findForDocuments(List.of(sanction.getIfmlAtrzSn())).stream()
                    .filter(r -> r.designatedIn(sanction.getAtrzCycl()))
                    .forEach(r -> people.add(r.getId().getUserId()));
        } else {
            BigDecimal stage = ownLine.getId().getAtrzSeq();
            boolean stageFinished = lines.stream()
                    .filter(d -> d != ownLine && d.getId().getAtrzSeq().compareTo(stage) == 0)
                    .allMatch(d -> d.status() == ApprovalStatus.APPROVED);
            if (stageFinished) {
                Optional<BigDecimal> next = lines.stream()
                        .filter(d -> d.status() == ApprovalStatus.WAITING)
                        .map(d -> d.getId().getAtrzSeq()).min(BigDecimal::compareTo);
                if (next.isEmpty()) {
                    people.add(sanction.getAplcntId());
                    referenceRepository.findForDocuments(List.of(sanction.getIfmlAtrzSn())).stream()
                            .filter(r -> r.designatedIn(sanction.getAtrzCycl()))
                            .forEach(r -> people.add(r.getId().getUserId()));
                } else {
                    lines.stream()
                            .filter(d -> d.getId().getAtrzSeq().compareTo(next.get()) == 0)
                            .forEach(d -> people.add(d.getId().getUserId()));
                }
            }
        }
        new NotificationReceivers(userRepository).lockInOrder(people);
    }

    private void handleRejection(InformalSanction sanction, InformalSanctionHistory history,
                                 List<InformalSanctionDetail> lines, InformalSanctionNotifier notifier,
                                 String actor, String opinion) {
        List<String> otherActiveApprovers = lines.stream()
                .filter(d -> d.status() == ApprovalStatus.ACTIVE && !actor.equals(d.getId().getUserId()))
                .map(d -> d.getId().getUserId()).sorted().toList();
        sanction.reject(opinion);
        lines.forEach(InformalSanctionDetail::cancel);
        history.updateResult(sanction);
        notifier.publishFinalStatus(sanction, actor, opinion, lines);
        notifier.notifyExisting(UUID.randomUUID(), ApprovalNotificationTopics.RESULT, otherActiveApprovers, "결재가 반려되었습니다",
                documentLabel(sanction) + "를 다른 결재자가 반려했습니다. 처리할 필요가 없습니다.", "/approvals");
    }

    private void advanceAfterApproval(InformalSanctionFollowUpCoordinator coordinator, InformalSanction sanction,
                                      InformalSanctionHistory history, List<InformalSanctionDetail> lines,
                                      InformalSanctionDetail ownLine, InformalSanctionNotifier notifier,
                                      String actor, String opinion) {
        BigDecimal stage = ownLine.getId().getAtrzSeq();
        boolean stageFinished = lines.stream().filter(d -> d.getId().getAtrzSeq().compareTo(stage) == 0)
                .allMatch(d -> d.status() == ApprovalStatus.APPROVED);
        if (stageFinished) {
            Optional<BigDecimal> next = lines.stream().filter(d -> d.status() == ApprovalStatus.WAITING)
                    .map(d -> d.getId().getAtrzSeq()).min(BigDecimal::compareTo);
            if (next.isEmpty()) {
                sanction.approve();
                history.updateResult(sanction);
                approvalForms.approved(history.getFormSeCd(), history.getInptCn(), sanction.getIfmlAtrzSn(), sanction.getAplcntId());
                notifier.publishFinalStatus(sanction, actor, opinion, lines);
                return;
            }
            lines.stream().filter(d -> d.getId().getAtrzSeq().compareTo(next.get()) == 0)
                    .forEach(InformalSanctionDetail::activate);
            notifier.publishStageAvailable(sanction, lines);
        }
        String representative = lines.stream().filter(d -> d.status() == ApprovalStatus.ACTIVE)
                .map(d -> d.getId().getUserId()).sorted().findFirst()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_STATE));
        coordinator.updateRepresentativeOrBumpVersion(sanction, representative);
    }

    /** 기안자가 지금 차례인 결재자에게 하루 한 번 재알림을 보낸다. */
    @Transactional
    public int remindApprovers(Long id) {
        return followUp().remindApprovers(id);
    }

    /** 기안자가 아직 처리하지 않은 결재자를 다른 사람으로 바꾼다. */
    @Transactional
    public void replaceApprover(Long id, String fromUserId, String toUserId, Integer expectedVersion) {
        followUp().replaceApprover(id, fromUserId, toUserId, expectedVersion);
    }

    /** 결재자가 반려하지 않고 기안자에게 보완을 요청한다. */
    @Transactional
    public void requestSupplement(Long id, String question, Integer expectedVersion) {
        followUp().requestSupplement(id, question, expectedVersion);
    }

    /** 기안자가 열린 보완 요청에 답한다. */
    @Transactional
    public void answerSupplement(Long id, String answer, String docCn, Integer expectedVersion) {
        followUp().answerSupplement(id, answer, docCn, expectedVersion);
    }

    /** 지금 차례인 결재자가 참조자를 더한다. */
    @Transactional
    public int addReferences(Long id, List<String> references, Integer expectedVersion) {
        return followUp().addReferences(id, references, expectedVersion);
    }

    /**
     * 상신 알림을 받을 첫 단계 결재자와 처음 참조되는 사람을 계정 삭제와 같은 순서로 한 번에 잠근다. 두 알림이 따로 잠그면 결재자를
     * 쥔 채 그보다 앞선 참조자를 기다려 여러 계정을 지우는 트랜잭션과 교착한다. 첨부 잠금 뒤, 알림을 발행하기 전에 부른다.
     */
    private void lockNotifiedPeople(List<ApprovalStageRequest> stages, ReferencePlan designated) {
        Set<String> people = new HashSet<>(stages.getFirst().approverIds());
        people.addAll(designated.firstTime());
        notifier().existingUsers(people);
    }

    private void createRevision(InformalSanction sanction, List<ApprovalStageRequest> stages, String formSeCd,
                                String formContent) {
        historyRepository.saveAndFlush(InformalSanctionHistory.create(sanction).withForm(formSeCd, formContent));
        List<InformalSanctionDetail> lines = new ArrayList<>();
        for (int i = 0; i < stages.size(); i++) {
            ApprovalStageRequest stage = stages.get(i);
            for (String userId : stage.approverIds()) {
                lines.add(InformalSanctionDetail.create(new InformalSanctionDetailId(
                        sanction.getIfmlAtrzSn(), sanction.getAtrzCycl(), BigDecimal.valueOf(i + 1), userId),
                        stage.kind(), i == 0));
            }
        }
        detailRepository.saveAll(lines);
        notifier().publishStageAvailable(sanction, lines);
    }

    private InformalSanctionLineValidator validator() {
        return new InformalSanctionLineValidator(commonCodeService, userRepository, referenceRepository, notifier());
    }

    private InformalSanctionFollowUpCoordinator followUp() {
        return new InformalSanctionFollowUpCoordinator(informalSanctionRepository, detailRepository, historyRepository,
                processRepository, referenceRepository, userAbsenceRepository, eventPublisher,
                validator(), notifier());
    }

    private InformalSanctionNotifier notifier() {
        return new InformalSanctionNotifier(eventPublisher, approvalRecipients, referenceRepository);
    }

    private InformalSanctionPageAssembler pages() {
        return new InformalSanctionPageAssembler(informalSanctionMapper, detailRepository, historyRepository, processRepository,
                referenceRepository, userRepository, commonCodeService);
    }

    private Page<InformalSanctionDto> toDtoPage(Page<InformalSanction> page, String actor) { return pages().toDtoPage(page, actor, Set.of()); }

    private Page<InformalSanctionDto> toDtoPage(Page<InformalSanction> page, String actor, Set<String> delegators) { return pages().toDtoPage(page, actor, delegators); }
}
