package nuri.business.service.informalsanction;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.informalsanction.InformalSanction;
import nuri.business.domain.informalsanction.InformalSanctionReference;
import nuri.business.domain.informalsanction.InformalSanctionReferenceRepository;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.code.CommonCodeService;
import nuri.business.service.informalsanction.dto.ApprovalStageRequest;
import nuri.business.service.informalsanction.dto.InformalSanctionDto;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.context.ApplicationEventPublisher;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import static nuri.business.service.informalsanction.InformalSanctionReadAssembler.*;

/**
 * 비공식 결재 문서·결재선·참조자 유효성 검증 및 참조 지정 처리를 담당한다.
 */
@RequiredArgsConstructor
final class InformalSanctionLineValidator {

    private final CommonCodeService commonCodeService;
    private final UserRepository userRepository;
    private final InformalSanctionReferenceRepository referenceRepository;
    private final ApplicationEventPublisher eventPublisher;

    void validateDocument(InformalSanctionDto dto) {
        Objects.requireNonNull(dto);
        if (dto.getTaskSeCd() == null || dto.getTaskSeCd().length() > 12
                || dto.getDocTtl() != null && dto.getDocTtl().length() > 256
                || dto.getDocCn() != null && dto.getDocCn().length() > 4000) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        boolean known = commonCodeService.getCodesByGroup(InformalSanctionService.TASK_TYPE_CODE_GROUP).stream()
                .anyMatch(c -> Objects.equals(c.dtlCd(), dto.getTaskSeCd()));
        if (!known) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "등록되지 않은 업무 구분 코드입니다.");
        }
    }

    /** 로그인 ID 를 알 수 없으면 'SYSTEM' 으로 채우지 않고 거부한다 — 누가 했는지 모르는 처리 이력을 남기지 않는다. */
    static String currentLoginId() {
        return SecurityUtil.getCurrentLoginId().filter(loginId -> !loginId.isBlank())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED,
                        "로그인 정보를 확인할 수 없어 처리하지 못했습니다. 다시 로그인해 주세요."));
    }

    List<ApprovalStageRequest> validateStages(String applicant, List<ApprovalStageRequest> requests) {
        Set<String> participants = new LinkedHashSet<>();
        List<ApprovalStageRequest> stages = parseStageStructure(applicant, requests, participants);
        List<User> found = userRepository.findAllById(participants);
        // 거부 사유에 대상자 이름을 싣는다 — 여러 결재자 중 누가 문제인지 화면이 말할 수 있어야 한다.
        //   존재하지 않는 식별자는 이름이 없어 일반 문구로 거부한다(식별자를 되돌려 주지 않는다).
        List<String> inactiveNames = found.stream()
                .filter(u -> !"P".equals(u.getUserSttsCd()))
                .map(User::getUserNm)
                .filter(name -> name != null && !name.isBlank())
                .sorted()
                .toList();
        if (!inactiveNames.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "사용 중이 아닌 계정은 결재자로 지정할 수 없습니다: " + String.join(", ", inactiveNames));
        }
        Set<String> active = found.stream()
                .filter(u -> "P".equals(u.getUserSttsCd())).map(User::getEsntlId).collect(Collectors.toSet());
        if (!active.containsAll(participants)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "결재자로 지정할 수 없는 사용자입니다.");
        }
        // 결재 권한(APPROVAL_APPROVE)이 없는 사람에게 올리면 그 단계의 승인이 403 이라 결재자 교체·대리결재 전까지 문서가
        //   멈춘다. 상신 시점에 이름을 밝혀 거부한다. 보유자 전체가 아니라 지정한 결재자 가운데 보유자만 읽는다.
        Set<String> approvers = participants.isEmpty() ? Set.of()
                : new HashSet<>(userRepository.findActiveEsntlIdsHoldingPermissionAmong(
                        InformalSanctionService.APPROVE_PERMISSION, participants));
        List<String> unauthorizedNames = found.stream()
                .filter(u -> !approvers.contains(u.getEsntlId()))
                .map(u -> u.getUserNm() == null || u.getUserNm().isBlank() ? "이름 없는 사용자" : u.getUserNm())
                .sorted()
                .toList();
        if (!unauthorizedNames.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "결재 권한이 없는 사용자는 결재자로 지정할 수 없습니다: " + String.join(", ", unauthorizedNames));
        }
        return stages;
    }

    /**
     * 참조자 검사. 지정은 차수 단위라 {@code cycle} 차수에 <b>새로</b> 지정할 사람만 돌려준다.
     */
    ReferencePlan validateReferences(String applicant, BigDecimal cycle, Set<String> lineUsers,
                                     List<String> requested, List<InformalSanctionReference> existing) {
        ReferencePlan plan = parseReferenceStructure(applicant, cycle, lineUsers, requested, existing);
        if (plan.users().isEmpty()) {
            return ReferencePlan.NONE;
        }
        List<String> fresh = plan.users();
        List<User> found = userRepository.findAllById(fresh);
        List<String> inactiveNames = found.stream()
                .filter(u -> !"P".equals(u.getUserSttsCd()))
                .map(User::getUserNm)
                .filter(name -> name != null && !name.isBlank())
                .sorted()
                .toList();
        if (!inactiveNames.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "사용 중이 아닌 계정은 참조자로 지정할 수 없습니다: " + String.join(", ", inactiveNames));
        }
        Set<String> active = found.stream()
                .filter(u -> "P".equals(u.getUserSttsCd())).map(User::getEsntlId).collect(Collectors.toSet());
        if (!active.containsAll(fresh)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "참조자로 지정할 수 없는 사용자입니다.");
        }
        Set<String> readers = new HashSet<>(userRepository.findActiveEsntlIdsHoldingPermissionAmong(
                InformalSanctionService.READ_PERMISSION, fresh));
        List<String> unreadableNames = found.stream()
                .filter(u -> !readers.contains(u.getEsntlId()))
                .map(u -> u.getUserNm() == null || u.getUserNm().isBlank() ? "이름 없는 사용자" : u.getUserNm())
                .sorted()
                .toList();
        if (!unreadableNames.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "결재 조회 권한이 없는 사용자는 참조자로 지정할 수 없습니다: " + String.join(", ", unreadableNames));
        }
        return plan;
    }

    /**
     * 참조 행을 지금 차수로 넣고 이 문서에 처음 참조되는 사람에게만 알린다.
     * 결재 순서 알림과 다른 eventId 를 쓴다 — 같은 사람이 두 알림을 받을 수 있고, 멱등 키 겹침 시 롤백되기 때문이다.
     */
    void designateReferences(InformalSanction sanction, ReferencePlan plan, String designatorId) {
        if (plan.users().isEmpty()) {
            return;
        }
        String loginId = currentLoginId();
        LocalDateTime now = LocalDateTime.now();
        referenceRepository.saveAll(plan.users().stream()
                .map(userId -> InformalSanctionReference.designate(sanction, userId, designatorId, loginId, now))
                .toList());
        UUID eventId = UUID.randomUUID();
        plan.firstTime().forEach(receiver -> eventPublisher.publishEvent(new NotificationRequestedEvent(eventId,
                receiver, "참조로 지정되었습니다", documentLabel(sanction)
                        + "를 참조로 받았습니다. 결재함의 '참조된 결재' 에서 읽을 수 있습니다.",
                referencedLink(sanction.getIfmlAtrzSn()))));
    }
}
