package nuri.business.service.informalsanction;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.informalsanction.*;
import nuri.business.domain.user.repository.UserAbsenceRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.informalsanction.dto.ApprovalStageRequest;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.context.ApplicationEventPublisher;

import java.time.LocalDateTime;
import java.util.*;

import static nuri.business.service.informalsanction.InformalSanctionReadAssembler.*;

/**
 * 비공식 결재의 재알림·결재자 교체·보완 요청/답변·참조자 추가 및 공통 잠금/이력 보조를 담당한다.
 */
@RequiredArgsConstructor
final class InformalSanctionFollowUpCoordinator {

    private final InformalSanctionRepository informalSanctionRepository;
    private final InformalSanctionDetailRepository detailRepository;
    private final InformalSanctionHistoryRepository historyRepository;
    private final InformalSanctionProcessRepository processRepository;
    private final InformalSanctionReferenceRepository referenceRepository;
    private final UserAbsenceRepository userAbsenceRepository;
    private final ApplicationEventPublisher eventPublisher;
    private final InformalSanctionLineValidator validator;
    private final InformalSanctionNotifier notifier;

    int remindApprovers(Long id) {
        InformalSanction sanction = lock(id);
        SecurityUtil.assertOwnerByEsntlId(sanction.getAplcntId());
        assertInProgress(sanction, "재알림");
        if (cycleProcesses(sanction).stream().anyMatch(InformalSanctionReadAssembler::remindedToday)) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE,
                    "오늘은 이미 재알림을 보냈습니다. 내일 다시 보낼 수 있습니다.");
        }
        List<InformalSanctionDetail> lines = detailRepository.findRevision(id, sanction.getAtrzCycl());
        List<String> active = lines.stream()
                .filter(d -> d.status() == ApprovalStatus.ACTIVE).map(d -> d.getId().getUserId()).toList();
        if (active.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, "재알림을 받을 결재자가 없습니다.");
        }
        List<String> candidates = new ArrayList<>(active);
        candidates.addAll(activeDelegatesFor(sanction, lines, active));
        List<String> receivers = notifier.existingUsers(candidates);
        if (receivers.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE,
                    "차례인 결재자의 계정이 없어 재알림을 보낼 수 없습니다. 결재자를 바꾸거나 회수해 주세요.");
        }
        recordProcess(sanction, ApprovalProcessType.REMIND, sanction.getAplcntId(), null, null, null, LocalDateTime.now());
        UUID eventId = UUID.randomUUID();
        receivers.forEach(receiver -> eventPublisher.publishEvent(new NotificationRequestedEvent(eventId,
                ApprovalNotificationTopics.TODO, receiver, "결재 재알림", documentLabel(sanction) + "를 기다리고 있습니다. 확인해 주세요.", pendingLink(id))));
        return receivers.size();
    }

    void replaceApprover(Long id, String fromUserId, String toUserId, Integer expectedVersion) {
        InformalSanction sanction = lock(id);
        SecurityUtil.assertOwnerByEsntlId(sanction.getAplcntId());
        assertInProgress(sanction, "결재자 변경");
        assertVersion(sanction, expectedVersion);
        List<InformalSanctionDetail> lines = detailRepository.findRevision(id, sanction.getAtrzCycl());
        InformalSanctionDetail previous = lines.stream().filter(d -> d.getId().getUserId().equals(fromUserId)).findFirst()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND,
                        "결재선에 없는 사람입니다. 최신 상태를 확인해 주세요."));
        if (previous.status() != ApprovalStatus.WAITING && previous.status() != ApprovalStatus.ACTIVE) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "이미 처리한 결재자는 바꿀 수 없습니다. 최신 상태를 확인해 주세요.");
        }
        // 이 차수에서 다른 결재자 대신 결정한 대리결재자도 결재선에 있는 사람이다 — 넣으면 한 차수에서 두 번 결정한다.
        if (lines.stream().anyMatch(d -> isParticipantOnLine(d, toUserId))) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이미 결재선에 있는 사람입니다.");
        }
        if (referenceRepository.findForDocuments(List.of(id)).stream().anyMatch(r ->
                r.designatedIn(sanction.getAtrzCycl()) && r.getId().getUserId().equals(toUserId))) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "이 차수의 참조자는 결재자로 바꿀 수 없습니다. 결재선을 바꾸려면 회수한 뒤 다시 올려 주세요.");
        }
        validator.validateStages(sanction.getAplcntId(), List.of(new ApprovalStageRequest(previous.kind(), List.of(toUserId))));
        boolean wasActive = previous.status() == ApprovalStatus.ACTIVE;
        InformalSanctionDetail replacement = previous.reassignTo(toUserId);
        detailRepository.delete(previous);
        detailRepository.flush();
        detailRepository.save(replacement);
        String representative = lines.stream().map(d -> d == previous ? replacement : d)
                .filter(d -> d.status() == ApprovalStatus.ACTIVE).map(d -> d.getId().getUserId()).sorted().findFirst()
                .orElse(sanction.getAprvrId());
        updateRepresentativeOrBumpVersion(sanction, representative);
        recordProcess(sanction, ApprovalProcessType.REPLACE, sanction.getAplcntId(), toUserId, fromUserId, null,
                LocalDateTime.now());
        UUID eventId = UUID.randomUUID();
        // 변경 전·후 수신자를 esntlId 오름차순으로 함께 잠가 다중 계정 삭제와 잠금 순서를 맞춘다.
        List<String> existing = notifier.existingUsers(wasActive ? List.of(fromUserId, toUserId) : List.of(fromUserId));
        if (existing.contains(fromUserId)) {
            eventPublisher.publishEvent(new NotificationRequestedEvent(eventId, ApprovalNotificationTopics.RESULT, fromUserId,
                    "결재선에서 빠졌습니다",
                    documentLabel(sanction) + "의 결재자를 기안자가 다른 사람으로 바꿨습니다. 처리할 필요가 없습니다.", "/approvals"));
        }
        if (wasActive && existing.contains(toUserId)) {
            eventPublisher.publishEvent(new NotificationRequestedEvent(eventId, ApprovalNotificationTopics.TODO, toUserId, "결재 순서 도래",
                    documentLabel(sanction) + "를 확인해 주세요.", pendingLink(id)));
        }
    }

    public void requestSupplement(Long id, String question, Integer expectedVersion) {
        InformalSanction sanction = lock(id);
        String actor = SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
        List<InformalSanctionDetail> lines = detailRepository.findRevision(id, sanction.getAtrzCycl());
        Optional<InformalSanctionDetail> found = lines.stream().filter(d -> actor.equals(d.getId().getUserId())).findFirst();
        if (found.isEmpty()) {
            assertNotReplacedOut(sanction, actor);
        }
        InformalSanctionDetail ownLine = found.orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        SecurityUtil.assertOwnerByEsntlId(ownLine.getId().getUserId());
        assertInProgress(sanction, "보완 요청");
        if (ownLine.status() == ApprovalStatus.WAITING) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "아직 결재 차례가 아닙니다. 앞 단계의 결재가 끝나면 알림이 옵니다.");
        }
        if (ownLine.status() != ApprovalStatus.ACTIVE) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "이미 처리한 결재입니다. 최신 상태를 확인해 주세요.");
        }
        assertVersion(sanction, expectedVersion);
        String text = requiredText(question, "보완 요청 내용을 적어 주세요.");
        if (openSupplement(lines, cycleProcesses(sanction)) != null) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "이미 보완 요청 중인 문서입니다. 기안자의 답을 기다려 주세요.");
        }
        recordProcess(sanction, ApprovalProcessType.ASK, actor, sanction.getAplcntId(), null, text, LocalDateTime.now());
        informalSanctionRepository.forceIncrementVersion(sanction);
        notifier.notifyExisting(UUID.randomUUID(), ApprovalNotificationTopics.TODO, List.of(sanction.getAplcntId()),
                "보완 요청이 왔습니다", documentLabel(sanction)
                        + "에 결재자가 보완을 요청했습니다. 결재함에서 요청 내용을 확인하고 답해 주세요.", submittedLink(id));
    }

    void answerSupplement(Long id, String answer, String docCn, Integer expectedVersion) {
        InformalSanction sanction = lock(id);
        SecurityUtil.assertOwnerByEsntlId(sanction.getAplcntId());
        assertInProgress(sanction, "보완 답변");
        assertVersion(sanction, expectedVersion);
        List<InformalSanctionDetail> lines = detailRepository.findRevision(id, sanction.getAtrzCycl());
        InformalSanctionProcess ask = openSupplement(lines, cycleProcesses(sanction));
        if (ask == null) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION, "답할 보완 요청이 없습니다. 최신 상태를 확인해 주세요.");
        }
        String text = requiredText(answer, "보완 요청에 대한 답을 적어 주세요.");
        String content = docCn == null ? sanction.getDocCn() : docCn;
        if (content != null && content.length() > 4000) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "본문은 4000자 이내로 적어 주세요.");
        }
        boolean revised = !Objects.equals(content, sanction.getDocCn());
        LocalDateTime now = LocalDateTime.now();
        String before = sanction.getDocCn();
        recordProcess(sanction, ApprovalProcessType.ANSWER, sanction.getAplcntId(), ask.getChgUserIdntfr(), null, text, now);
        if (revised) {
            recordProcess(sanction, ApprovalProcessType.REVISE, sanction.getAplcntId(), null, null,
                    before == null || before.isBlank() ? "(본문 없음)" : before, now);
            sanction.reviseBody(content);
            currentHistory(sanction).reviseBody(sanction);
        } else {
            informalSanctionRepository.forceIncrementVersion(sanction);
        }
        UUID eventId = UUID.randomUUID();
        List<InformalSanctionDetail> approvedLines = revised
                ? lines.stream().filter(d -> d.status() == ApprovalStatus.APPROVED).toList()
                : List.of();
        // 보완 요청자와 기승인 결재자를 한 정렬 순서로 함께 잠가 다중 계정 삭제와 잠금 순서를 맞춘다.
        Set<String> candidates = new HashSet<>(lineParticipants(approvedLines));
        if (ask.getChgUserIdntfr() != null) {
            candidates.add(ask.getChgUserIdntfr());
        }
        List<String> existing = notifier.existingUsers(candidates);
        if (ask.getChgUserIdntfr() != null && existing.contains(ask.getChgUserIdntfr())) {
            eventPublisher.publishEvent(new NotificationRequestedEvent(eventId, ApprovalNotificationTopics.TODO, ask.getChgUserIdntfr(),
                    "보완 답변이 왔습니다",
                    documentLabel(sanction) + "에 기안자가 답했습니다. 내용을 확인하고 결재해 주세요.", pendingLink(id)));
        }
        if (revised) {
            Set<String> approvedUsers = Set.copyOf(lineParticipants(approvedLines));
            existing.stream().filter(approvedUsers::contains).forEach(receiver ->
                    eventPublisher.publishEvent(new NotificationRequestedEvent(eventId, ApprovalNotificationTopics.RESULT, receiver,
                            "결재한 문서의 내용이 바뀌었습니다", documentLabel(sanction)
                                    + "의 내용을 기안자가 보완했습니다. 앞서 한 승인은 그대로입니다.", processedLink(id))));
        }
    }

    public int addReferences(Long id, List<String> references, Integer expectedVersion) {
        InformalSanction sanction = lock(id);
        String actor = SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED));
        List<InformalSanctionDetail> lines = detailRepository.findRevision(id, sanction.getAtrzCycl());
        Optional<InformalSanctionDetail> found = lines.stream().filter(d -> actor.equals(d.getId().getUserId())).findFirst();
        if (found.isEmpty()) {
            assertNotReplacedOut(sanction, actor);
        }
        InformalSanctionDetail ownLine = found.orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED,
                "지금 차례인 결재자만 참조자를 더할 수 있습니다."));
        SecurityUtil.assertOwnerByEsntlId(ownLine.getId().getUserId());
        assertInProgress(sanction, "참조자 추가");
        if (ownLine.status() == ApprovalStatus.WAITING) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "지금 차례인 결재자만 참조자를 더할 수 있습니다.");
        }
        if (ownLine.status() != ApprovalStatus.ACTIVE) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "이미 처리한 결재입니다. 최신 상태를 확인해 주세요.");
        }
        assertVersion(sanction, expectedVersion);
        List<InformalSanctionReference> existing = referenceRepository.findForDocuments(List.of(id));
        if (drafterDesignated(sanction, existing)) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "기안자가 참조자를 지정한 결재는 결재자가 참조자를 더할 수 없습니다.");
        }
        Set<String> lineUsers = lineParticipants(lines);
        ReferencePlan designated = validator.validateReferences(
                sanction.getAplcntId(), sanction.getAtrzCycl(), lineUsers, references, existing);
        if (designated.users().isEmpty()) {
            return 0;
        }
        validator.designateReferences(sanction, designated, actor);
        informalSanctionRepository.forceIncrementVersion(sanction);
        return designated.users().size();
    }

    InformalSanction lock(Long id) {
        return informalSanctionRepository.findByIdForUpdate(Objects.requireNonNull(id))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    InformalSanctionHistory currentHistory(InformalSanction sanction) {
        return historyRepository.findById(new InformalSanctionHistoryId(
                        sanction.getIfmlAtrzSn(), sanction.getAtrzCycl()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_STATE, "결재 차수 이력을 확인할 수 없습니다."));
    }

    /**
     * 결재자 변경으로 빠진 사람이 열어 둔 화면에서 처리할 때 409 로 충돌 사유를 알리고, 원래 비참여자는 403 을 유지한다(H3).
     */
    void assertNotReplacedOut(InformalSanction sanction, String actor) {
        boolean replacedOut = cycleProcesses(sanction).stream().anyMatch(p ->
                p.getPrcsTypeCd() == ApprovalProcessType.REPLACE && actor.equals(p.getBfrUserId()));
        if (replacedOut) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "기안자가 결재자를 바꿔 이 결재선에서 빠졌습니다. 최신 상태를 확인해 주세요.");
        }
    }

    void updateRepresentativeOrBumpVersion(InformalSanction sanction, String representative) {
        if (representative.equals(sanction.getAprvrId())) {
            informalSanctionRepository.forceIncrementVersion(sanction);
        } else {
            sanction.selectRepresentativeApprover(representative);
        }
    }

    private List<String> activeDelegatesFor(InformalSanction sanction, List<InformalSanctionDetail> currentLines,
                                            List<String> active) {
        return userAbsenceRepository.findActiveDelegatesFor(active, InformalSanctionService.serviceToday()).stream()
                .filter(delegate -> delegate != null && !delegate.isBlank())
                .filter(delegate -> !delegate.equals(sanction.getAplcntId()))
                .filter(delegate -> currentLines.stream()
                        .noneMatch(d -> isParticipantOnLine(d, delegate)))
                .toList();
    }

    private List<InformalSanctionProcess> cycleProcesses(InformalSanction sanction) {
        return processRepository.findForDocuments(List.of(sanction.getIfmlAtrzSn())).stream()
                .filter(p -> p.getAtrzCycl().compareTo(sanction.getAtrzCycl()) == 0).toList();
    }

    private void recordProcess(InformalSanction sanction, ApprovalProcessType type, String actor, String targetUserId,
                               String beforeUserId, String content, LocalDateTime at) {
        processRepository.save(InformalSanctionProcess.record(
                sanction, type, actor, InformalSanctionLineValidator.currentLoginId(), targetUserId,
                beforeUserId, content, at));
    }
}
