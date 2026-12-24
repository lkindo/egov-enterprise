package nuri.business.service.informalsanction;

import nuri.business.service.informalsanction.dto.ApprovalFormDto;
import nuri.business.domain.informalsanction.ApprovalProcessType;
import nuri.business.domain.informalsanction.ApprovalReferenceDesignator;
import nuri.business.domain.informalsanction.ApprovalStageKind;
import nuri.business.domain.informalsanction.ApprovalStatus;
import nuri.business.domain.informalsanction.InformalSanction;
import nuri.business.domain.informalsanction.InformalSanctionDetail;
import nuri.business.domain.informalsanction.InformalSanctionHistory;
import nuri.business.domain.informalsanction.InformalSanctionProcess;
import nuri.business.domain.informalsanction.InformalSanctionReference;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.informalsanction.dto.ApprovalApproverDto;
import nuri.business.service.informalsanction.dto.ApprovalProcessDto;
import nuri.business.service.informalsanction.dto.ApprovalReferenceDto;
import nuri.business.service.informalsanction.dto.ApprovalRevisionDto;
import nuri.business.service.informalsanction.dto.ApprovalStageDto;
import nuri.business.service.informalsanction.dto.ApprovalStageRequest;
import nuri.business.service.informalsanction.dto.ApprovalSupplementDto;
import nuri.business.service.informalsanction.dto.InformalSanctionDto;
import nuri.business.service.informalsanction.dto.InformalSanctionMapper;
import nuri.business.service.informalsanction.form.ApprovalForms;
import nuri.business.service.user.dto.UserSearchDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Collectors;

import static nuri.business.service.informalsanction.InformalSanctionService.APPROVE_PERMISSION;
import static nuri.business.service.informalsanction.InformalSanctionService.DRAFT_PERMISSION;
import static nuri.business.service.informalsanction.InformalSanctionService.MAX_REFERENCES;
import static nuri.business.service.informalsanction.InformalSanctionService.WITHDRAW_PERMISSION;

/**
 * {@link InformalSanctionService} 의 정적 보조 — 저장소에 닿지 않는다. 읽기 응답 조립과 열람 가능 차수 판정(볼 차수가 없으면
 * RESOURCE_NOT_FOUND), 현재 사용자의 참여·기능 권한({@code SecurityUtil.hasPermission})으로 계산하는 화면 쓰기 힌트(집행이
 * 아니다), 쓰기 요청의 형식 검사(결재선·참조자 구조, 진행 상태·버전, 필수 문구, 신청 일자)와 알림 링크·문구를 둔다.
 * 그 밖의 인가 집행, 조회(대상 계정의 상태·권한 확인 포함)와 쓰기 트랜잭션은 {@link InformalSanctionService} 에 남는다.
 */
final class InformalSanctionReadAssembler {
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Seoul");
    private static final int MAX_STAGE_APPROVERS = 10;
    private static final int MAX_APPROVERS = 50;

    private InformalSanctionReadAssembler() { }

    /**
     * 참조자 지정 계획 — {@code cycle} 차수에 새로 넣을 사람(요청 순서)과 그중 이 문서에 처음 참조되는 사람(지정 알림을 받는다).
     * 이전 차수 참조자를 다시 지정하면 그 차수의 행은 생기지만 알림은 다시 보내지 않는다.
     */
    record ReferencePlan(List<String> users, List<String> firstTime) {
        static final ReferencePlan NONE = new ReferencePlan(List.of(), List.of());
    }

    static InformalSanctionDto toParticipantDto(InformalSanctionMapper informalSanctionMapper,
            InformalSanction sanction, String actor,
            List<InformalSanctionDetail> lines, List<InformalSanctionHistory> revisions,
            List<InformalSanctionProcess> processes, List<InformalSanctionReference> references,
            Map<String, String> users, Set<String> absent, Map<String, String> tasks,
            Map<String, UserSearchDto> referenceProfiles, boolean includeHistory) {
        return toParticipantDto(informalSanctionMapper, sanction, actor, lines, revisions, processes, references, users,
                absent, tasks, referenceProfiles, includeHistory, Set.of());
    }

    /**
     * @param delegators 오늘 부재 기간에 {@code actor} 에게 결재를 맡긴 사람(V2_151). 이 사람들의 차례인 줄을 actor 가 대신 결정할 수
     *                   있으면 지금 차수가 보이고 승인 힌트와 {@code onBehalfOf} 가 켜진다(결정 판정과 같다). 보완 요청·참조자
     *                   추가는 자기 줄이 있는 결재자만 한다 — 대리결재자에게는 켜지지 않는다.
     */
    static InformalSanctionDto toParticipantDto(InformalSanctionMapper informalSanctionMapper,
            InformalSanction sanction, String actor,
            List<InformalSanctionDetail> lines, List<InformalSanctionHistory> revisions,
            List<InformalSanctionProcess> processes, List<InformalSanctionReference> references,
            Map<String, String> users, Set<String> absent, Map<String, String> tasks,
            Map<String, UserSearchDto> referenceProfiles, boolean includeHistory, Set<String> delegators) {
        boolean owner = actor.equals(sanction.getAplcntId());
        // 참조자는 기안자처럼 모든 차수를 읽는다 — 이 문서에 지금 사용자의 참조 행이 있는가로만 가린다(참조자 목록이 비었는지로
        //   가리지 않는다). 참조 행은 보이는 차수만 넓히고 쓰기 힌트는 켜지 않는다 — 쓰기 힌트는 자기 결재선 줄·신청자 여부와
        //   대리결재(맡긴 사람의 차례인 줄 + 승인 권한)로 따로 판정하므로, 참조자라도 대리결재 조건을 갖추면 승인 힌트가 켜진다.
        boolean referenceViewer = references.stream().anyMatch(r -> actor.equals(r.getId().getUserId()));
        // [V2_151] 대신 결정한 차수도 내가 든 차수다 — 결정한 그 차수의 내용·첨부를 계속 본다.
        Set<BigDecimal> allowed = lines.stream()
                .filter(d -> isParticipantOnLine(d, actor))
                .map(d -> d.getId().getAtrzCycl()).collect(Collectors.toSet());
        List<InformalSanctionDetail> currentLines = lines.stream()
                .filter(d -> isCycle(d, sanction.getAtrzCycl())).toList();
        boolean ownCurrentLine = currentLines.stream()
                .anyMatch(d -> isParticipantOnLine(d, actor));
        Optional<String> principal = resolveSubstitutablePrincipal(sanction, owner, ownCurrentLine, currentLines, delegators);
        if (principal.isPresent()) allowed.add(sanction.getAtrzCycl());
        if (owner || referenceViewer) revisions.forEach(h -> allowed.add(h.getId().getAtrzCycl()));
        boolean current = owner || referenceViewer || allowed.contains(sanction.getAtrzCycl());
        BigDecimal visibleCycle = current ? sanction.getAtrzCycl() : allowed.stream().max(BigDecimal::compareTo)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        InformalSanctionDto dto = informalSanctionMapper.toDto(sanction);
        if (!current) {
            applyHistoricalRevision(dto, informalSanctionMapper, visibleCycle, revisions, lines);
        }
        dto.setAtrzCycl(visibleCycle.intValueExact());
        // 보는 차수에 올린 입력 양식 — 지금 차수도 차수 이력에서 읽는다. 목록에는 이름만 싣고, 승인에 필요한 확인값은 상세에만 싣는다.
        dto.setForm(revisions.stream().filter(h -> h.getId().getAtrzCycl().compareTo(visibleCycle) == 0).findFirst()
                .map(h -> formOf(h, includeHistory)).orElse(null));
        dto.setTaskSeNm(tasks.getOrDefault(dto.getTaskSeCd(), ""));
        dto.setAplcntNm(users.getOrDefault(sanction.getAplcntId(), ""));
        dto.setAprvrNm(users.getOrDefault(dto.getAprvrId(), ""));
        List<InformalSanctionDetail> visibleLines = lines.stream()
                .filter(d -> isCycle(d, visibleCycle)).toList();
        dto.setStages(stages(visibleLines, users, absent));
        // 힌트는 서버가 그 요청을 실제로 받아 줄 때만 참이다 — 참여 조건뿐 아니라 그 동작의 기능 권한도 본다.
        // 권한을 회수한 그룹에게 버튼이 남으면 누른 뒤에야 403 을 만난다.
        boolean ownApprovable = applyDecisionHints(dto, sanction, actor, owner, current, principal, visibleLines, users);
        dto.setHistory(includeHistory ? revisions(revisions, allowed, lines, users, absent) : List.of());
        // 진행 중인 현재 차수에만 붙는 힌트 — 지금 단계 시작 시각, 열린 보완 요청, 기안자의 재알림·결재자 바꾸기·보완 답변,
        //   결재자의 보완 요청. 서버가 받아 줄 때만 참이다(쓰기 메서드와 같은 판정).
        applyProgressHints(dto, sanction, owner, current, ownApprovable, visibleLines, revisions, processes, users);
        // 참조자. 숨은 참조가 아니다 — 보는 사람이 볼 수 있는 가장 높은 차수까지 지정된 사람을 사람마다
        //   한 줄로 싣는다. 이전 차수에만 참여한 결재자는 그 뒤에 처음 지정된 참조자를 보지 않는다(차수 공개 원칙). 결재자 추가
        //   힌트는 쓰기 메서드와 같은 판정이다(20명은 서로 다른 사람 수다).
        dto.setReferenceViewer(referenceViewer);
        dto.setReferences(includeHistory ? references(references, allowed, sanction, referenceProfiles) : List.of());
        dto.setCanAddReference(ownApprovable && !drafterDesignated(sanction, references)
                && referenceRoomLeft(sanction, references, visibleLines));
        dto.setProcessHistory(includeHistory ? processes(processes, allowed, users) : List.of());
        return dto;
    }

    /**
     * 지금 대신 결정할 수 있는 원결재자 — 진행 중 문서의 차례인 줄 중 오늘 나에게 맡긴 사람. 기안자이거나 이 차수 결재선에 내가
     * 있으면 대리결재가 없다({@code InformalSanctionService#substitutableLines} 와 같은 판정).
     */
    private static Optional<String> resolveSubstitutablePrincipal(InformalSanction sanction, boolean owner,
                                                                    boolean ownCurrentLine,
                                                                    List<InformalSanctionDetail> currentLines,
                                                                    Set<String> delegators) {
        if (!"A".equals(sanction.getAprvYn()) || owner || ownCurrentLine || delegators.isEmpty()) {
            return Optional.empty();
        }
        return currentLines.stream()
                .filter(d -> d.status() == ApprovalStatus.ACTIVE && delegators.contains(d.getId().getUserId()))
                .map(d -> d.getId().getUserId())
                .sorted()
                .findFirst();
    }

    private static void applyHistoricalRevision(InformalSanctionDto dto, InformalSanctionMapper mapper,
                                                BigDecimal visibleCycle, List<InformalSanctionHistory> revisions,
                                                List<InformalSanctionDetail> lines) {
        InformalSanctionHistory visible = revisions.stream()
                .filter(h -> h.getId().getAtrzCycl().compareTo(visibleCycle) == 0).findFirst()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        dto.setDocTtl(visible.getDocTtl());
        dto.setDocCn(visible.getDocCn());
        dto.setTaskSeCd(visible.getTaskSeCd());
        dto.setReqYmd(visible.getReqYmd());
        dto.setAprvYn(visible.getAprvYn());
        dto.setAtrzDt(visible.getAtrzDt());
        dto.setRjctRsnCn(visible.getRjctRsnCn());
        dto.setVersion(null);
        // 그 차수에 올린 첨부(V2_151) — 매퍼가 이력의 묶음을 옮긴다.
        mapper.applyRevisionAttachment(visible, dto);
        dto.setAprvrId(lines.stream()
                .filter(d -> isCycle(d, visibleCycle))
                .sorted(Comparator.comparing((InformalSanctionDetail d) -> d.getId().getAtrzSeq())
                        .thenComparing(d -> d.getId().getUserId()))
                .map(d -> d.getId().getUserId())
                .findFirst()
                .orElse(null));
    }

    private static boolean applyDecisionHints(InformalSanctionDto dto, InformalSanction sanction, String actor,
                                                boolean owner, boolean current, Optional<String> principal,
                                                List<InformalSanctionDetail> visibleLines, Map<String, String> users) {
        boolean ownApprovable = current && "A".equals(sanction.getAprvYn()) && SecurityUtil.hasPermission(APPROVE_PERMISSION)
                && visibleLines.stream()
                        .anyMatch(d -> actor.equals(d.getId().getUserId()) && d.status() == ApprovalStatus.ACTIVE);
        // [V2_151] 대리결재자는 맡긴 사람의 줄을 대신 결정한다. 결정 요청에 onBehalfOf 로 돌려보낼 원결재자를 싣는다.
        boolean substituteApprovable = principal.isPresent() && SecurityUtil.hasPermission(APPROVE_PERMISSION);
        dto.setCanApprove(ownApprovable || substituteApprovable);
        dto.setOnBehalfOfId(substituteApprovable ? principal.get() : null);
        dto.setOnBehalfOfNm(substituteApprovable ? users.getOrDefault(principal.get(), "") : null);
        dto.setCanWithdraw(current && owner && "A".equals(sanction.getAprvYn())
                && SecurityUtil.hasPermission(WITHDRAW_PERMISSION));
        dto.setCanResubmit(current && owner && List.of("R", "W").contains(sanction.getAprvYn())
                && SecurityUtil.hasPermission(DRAFT_PERMISSION));
        return ownApprovable;
    }

    private static void applyProgressHints(InformalSanctionDto dto, InformalSanction sanction, boolean owner,
                                           boolean current, boolean ownApprovable,
                                           List<InformalSanctionDetail> visibleLines,
                                           List<InformalSanctionHistory> revisions,
                                           List<InformalSanctionProcess> processes, Map<String, String> users) {
        boolean inProgress = current && "A".equals(sanction.getAprvYn());
        List<InformalSanctionProcess> cycleProcesses = processes.stream()
                .filter(p -> p.getAtrzCycl().compareTo(sanction.getAtrzCycl()) == 0).toList();
        InformalSanctionProcess openAsk = inProgress ? openSupplement(visibleLines, cycleProcesses) : null;
        dto.setOpenSupplement(openAsk == null ? null : new ApprovalSupplementDto(openAsk.getChgUserIdntfr(),
                users.getOrDefault(openAsk.getChgUserIdntfr(), ""), openAsk.getPrcsCn(), openAsk.getCrtDt()));
        dto.setCurrentStageSince(inProgress ? stageSince(visibleLines, revisions, sanction) : null);
        boolean drafter = inProgress && owner && SecurityUtil.hasPermission(DRAFT_PERMISSION);
        boolean remindedToday = cycleProcesses.stream().anyMatch(InformalSanctionReadAssembler::remindedToday);
        dto.setRemindedToday(inProgress && owner && remindedToday);
        dto.setCanRemind(drafter && !remindedToday);
        dto.setCanReplaceApprover(drafter && visibleLines.stream()
                .anyMatch(d -> d.status() == ApprovalStatus.WAITING || d.status() == ApprovalStatus.ACTIVE));
        dto.setCanAnswerSupplement(drafter && openAsk != null);
        dto.setCanRequestSupplement(ownApprovable && openAsk == null);
    }

    private static ApprovalFormDto formOf(InformalSanctionHistory revision, boolean detail) {
        ApprovalFormDto form = ApprovalFormDto.of(revision.getFormSeCd(), revision.getInptCn());
        if (form == null) {
            return null;
        }
        return detail ? form.withConfirmToken(ApprovalForms.confirmToken(revision)) : form.nameOnly();
    }

    static List<ApprovalRevisionDto> revisions(List<InformalSanctionHistory> revisions,
            Set<BigDecimal> allowed, List<InformalSanctionDetail> lines, Map<String, String> users,
            Set<String> absent) {
        return revisions.stream().filter(h -> allowed.contains(h.getId().getAtrzCycl()))
                .sorted(Comparator.comparing((InformalSanctionHistory h) -> h.getId().getAtrzCycl()).reversed())
                .map(h -> new ApprovalRevisionDto(h.getId().getAtrzCycl().intValueExact(), h.getDocTtl(), h.getDocCn(),
                        h.getAprvYn(), h.getReqYmd(), h.getAtrzDt(), stages(lines.stream()
                                .filter(d -> isCycle(d, h.getId().getAtrzCycl())).toList(), users, absent),
                        h.getAtchFileSn(), ApprovalFormDto.of(h.getFormSeCd(), h.getInptCn())))
                .toList();
    }

    static List<ApprovalProcessDto> processes(List<InformalSanctionProcess> processes,
            Set<BigDecimal> allowed, Map<String, String> users) {
        return processes.stream().filter(p -> allowed.contains(p.getAtrzCycl()))
                .map(p -> new ApprovalProcessDto(p.getPrcsTypeCd(), p.getAtrzCycl().intValueExact(),
                        users.getOrDefault(p.getChgUserIdntfr(), ""),
                        p.getTrgtUserId() == null ? null : users.getOrDefault(p.getTrgtUserId(), ""),
                        p.getBfrUserId() == null ? null : users.getOrDefault(p.getBfrUserId(), ""),
                        p.getPrcsCn(), p.getCrtDt()))
                .toList();
    }

    /**
     * 보는 사람에게 보이는 참조자 — 지정 차수가 그 사람이 볼 수 있는 가장 높은 차수 이하인 행이다(신청자·
     * 참조자는 지금 차수까지 모두 본다). 지정은 차수 단위라 한 사람이 여러 행일 수 있어, 사람마다 한 줄로 묶고 그 사람에게 보이는
     * 가장 최근 지정(가장 높은 차수)을 싣는다. 순서는 그 사람이 처음 지정된 순서다(다시 지정돼도 자리가 바뀌지 않는다).
     */
    static List<ApprovalReferenceDto> references(List<InformalSanctionReference> references,
            Set<BigDecimal> allowed, InformalSanction sanction, Map<String, UserSearchDto> profiles) {
        // 볼 수 있는 차수가 없으면 0 — 차수는 1 부터라 아무 행도 보이지 않는다.
        BigDecimal horizon = allowed.stream().max(BigDecimal::compareTo).orElse(BigDecimal.ZERO);
        Map<String, InformalSanctionReference> latest = new LinkedHashMap<>();
        references.stream().filter(r -> r.getAtrzCycl().compareTo(horizon) <= 0)
                .forEach(r -> latest.merge(r.getId().getUserId(), r,
                        (kept, next) -> next.getAtrzCycl().compareTo(kept.getAtrzCycl()) > 0 ? next : kept));
        return latest.values().stream().map(r -> toReferenceDto(r, sanction, profiles)).toList();
    }

    /** 참조자 한 사람 — 이름·부서만 싣고 연락처는 싣지 않는다. 지정한 사람이 기안자면 기안자 지정이다. */
    private static ApprovalReferenceDto toReferenceDto(InformalSanctionReference reference, InformalSanction sanction,
            Map<String, UserSearchDto> profiles) {
        UserSearchDto profile = profiles.get(reference.getId().getUserId());
        return new ApprovalReferenceDto(reference.getId().getUserId(),
                profile == null || profile.userNm() == null ? "" : profile.userNm(),
                profile == null ? null : profile.deptNm(), reference.getAtrzCycl().intValueExact(),
                ApprovalReferenceDesignator.of(reference, sanction.getAplcntId()), reference.getCrtDt());
    }

    static List<ApprovalStageDto> stages(List<InformalSanctionDetail> lines, Map<String, String> users,
            Set<String> absent) {
        Map<BigDecimal, List<InformalSanctionDetail>> stages = lines.stream().collect(Collectors.groupingBy(
                d -> d.getId().getAtrzSeq(), TreeMap::new, Collectors.toList()));
        return stages.entrySet().stream().map(entry -> {
            List<InformalSanctionDetail> group = entry.getValue().stream()
                    .sorted(Comparator.comparing(d -> d.getId().getUserId())).toList();
            return new ApprovalStageDto(entry.getKey().intValueExact(), group.getFirst().kind(), stageStatus(group),
                    group.stream().map(d -> toApproverDto(d, users, absent)).toList());
        }).toList();
    }

    private static ApprovalStatus stageStatus(List<InformalSanctionDetail> group) {
        if (group.stream().anyMatch(d -> d.status() == ApprovalStatus.REJECTED)) return ApprovalStatus.REJECTED;
        if (group.stream().anyMatch(d -> d.status() == ApprovalStatus.ACTIVE)) return ApprovalStatus.ACTIVE;
        if (group.stream().allMatch(d -> d.status() == ApprovalStatus.APPROVED)) return ApprovalStatus.APPROVED;
        if (group.stream().anyMatch(d -> d.status() == ApprovalStatus.CANCELLED)) return ApprovalStatus.CANCELLED;
        return ApprovalStatus.WAITING;
    }

    private static ApprovalApproverDto toApproverDto(InformalSanctionDetail d, Map<String, String> users,
                                                     Set<String> absent) {
        String userId = d.getId().getUserId();
        String substituteId = d.getSbtAprvrId();
        return new ApprovalApproverDto(userId, users.getOrDefault(userId, ""), d.status(), d.getAtrzOpnnCn(),
                d.getAtrzDt(), absent.contains(userId), substituteId,
                substituteId == null ? null : users.getOrDefault(substituteId, ""));
    }

    /**
     * 보완 요청이 열려 있는가 — 같은 차수의 마지막 ASK 뒤에 ANSWER 가 없고, 요청한 결재자가 아직 차례일 때다.
     * 요청한 사람이 승인·반려했거나 결재선에서 빠지면 요청은 닫힌다. 결재선에서 빠지면(REPLACE 의 변경 전 사람) 그
     * 요청은 영영 닫힌다 — 기안자가 같은 사람을 다시 넣어도 앞 자리의 요청이 되살아나지 않는다.
     */
    static InformalSanctionProcess openSupplement(List<InformalSanctionDetail> currentLines,
                                                  List<InformalSanctionProcess> cycleProcesses) {
        InformalSanctionProcess lastAsk = null;
        for (InformalSanctionProcess process : cycleProcesses) {
            switch (process.getPrcsTypeCd()) {
                case ASK -> lastAsk = process;
                case ANSWER -> lastAsk = null;
                case REPLACE -> {
                    if (lastAsk != null && lastAsk.getChgUserIdntfr().equals(process.getBfrUserId())) {
                        lastAsk = null;
                    }
                }
                default -> { }
            }
        }
        if (lastAsk == null) return null;
        String asker = lastAsk.getChgUserIdntfr();
        return currentLines.stream().anyMatch(d -> asker.equals(d.getId().getUserId()) && d.status() == ApprovalStatus.ACTIVE)
                ? lastAsk : null;
    }

    /** 지금 단계가 시작된 시각 — 앞 단계의 마지막 결정 시각, 첫 단계면 이 차수를 올린 시각. */
    static LocalDateTime stageSince(List<InformalSanctionDetail> lines, List<InformalSanctionHistory> revisions,
                                    InformalSanction sanction) {
        Optional<BigDecimal> activeStage = lines.stream().filter(d -> d.status() == ApprovalStatus.ACTIVE)
                .map(d -> d.getId().getAtrzSeq()).min(BigDecimal::compareTo);
        if (activeStage.isEmpty()) return null;
        Optional<LocalDateTime> previous = lines.stream()
                .filter(d -> d.getId().getAtrzSeq().compareTo(activeStage.get()) < 0)
                .map(InformalSanctionDetail::getAtrzDt).filter(Objects::nonNull).max(Comparator.naturalOrder());
        if (previous.isPresent()) return previous.get();
        return revisions.stream().filter(h -> h.getId().getAtrzCycl().compareTo(sanction.getAtrzCycl()) == 0)
                .map(InformalSanctionHistory::getCrtDt).filter(Objects::nonNull).findFirst().orElse(null);
    }

    /**
     * 재알림의 '하루' 는 한국 날짜다. 기록 시각은 다른 이력과 같이 JVM 시계로 남으므로 그 순간을 한국 날짜로 옮겨 비교한다 —
     * 서버가 UTC 면 JVM 날짜는 한국 오전 9시에 바뀌어, 같은 날 두 번 보내거나 다음 날 보내지 못한다.
     */
    static boolean remindedToday(InformalSanctionProcess process) {
        return process.getPrcsTypeCd() == ApprovalProcessType.REMIND
                && process.getCrtDt().atZone(ZoneId.systemDefault()).withZoneSameInstant(BUSINESS_ZONE).toLocalDate()
                        .equals(LocalDate.now(BUSINESS_ZONE));
    }

    /** 기안자가 지금 차수에 참조자를 지정했는가 — 지정했으면 결재자는 더할 수 없다. */
    static boolean drafterDesignated(InformalSanction sanction, List<InformalSanctionReference> references) {
        return references.stream().anyMatch(r -> r.designatedIn(sanction.getAtrzCycl())
                && r.designatedBy(sanction.getAplcntId()));
    }

    /**
     * 이 차수에 참조자를 더 지정할 자리가 있는가 — 쓰기 검사(validateReferences)와 같은 판정이다. 20명은 서로 다른 사람 수라,
     * 다 찼어도 이전 차수에만 지정된 사람은 이 차수에 다시 지정할 수 있다(자리를 더 차지하지 않는다). 다만 이 차수 결재선에 든
     * 사람과 기안자는 참조자가 될 수 없다.
     */
    static boolean referenceRoomLeft(InformalSanction sanction, List<InformalSanctionReference> references,
                                     List<InformalSanctionDetail> currentLines) {
        if (references.stream().map(r -> r.getId().getUserId()).distinct().count() < MAX_REFERENCES) return true;
        Set<String> inCycle = references.stream().filter(r -> r.designatedIn(sanction.getAtrzCycl()))
                .map(r -> r.getId().getUserId()).collect(Collectors.toSet());
        Set<String> lineUsers = lineParticipants(currentLines);
        return references.stream().map(r -> r.getId().getUserId())
                .anyMatch(user -> !inCycle.contains(user) && !lineUsers.contains(user) && !user.equals(sanction.getAplcntId()));
    }

    static String requiredText(String value, String message) {
        String text = value == null ? "" : value.trim();
        if (text.isEmpty() || text.length() > 4000) throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message);
        return text;
    }

    /** 진행 중(A)이 아닌 문서를 처리·회수하려는 것은 먼저 일어난 처리와의 충돌이다 — 무슨 일이 있었는지 말한다. */
    static void assertInProgress(InformalSanction sanction, String action) {
        String status = sanction.getAprvYn();
        if ("A".equals(status)) return;
        String reason = switch (status == null ? "" : status) {
            case "C" -> "이미 승인이 끝난 결재입니다.";
            case "R" -> "이미 반려된 결재입니다.";
            case "W" -> "신청자가 회수한 결재입니다.";
            default -> "진행 중인 결재가 아닙니다.";
        };
        throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                reason + " " + action + "할 수 없습니다. 최신 상태를 확인해 주세요.");
    }

    /** 모든 쓰기는 상세에서 읽은 버전을 싣는다. 버전이 없으면 대조를 건너뛰지 않고 거부한다 — 낡은 화면이 최신 결정을 덮지 않게. */
    static void assertVersion(InformalSanction sanction, Integer expectedVersion) {
        if (expectedVersion == null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "상세에서 받은 문서 버전을 함께 보내 주세요.");
        }
        if (expectedVersion < 0 || !expectedVersion.equals(sanction.getVersion())) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "다른 사용자가 문서를 변경했습니다. 최신 상태를 확인해 주세요.");
        }
    }

    /**
     * 결재 알림은 문서로 바로 간다 — 결재함이 탭과 문서 번호만 읽는다(구조 키, 자유 입력 아님).
     * 처리할 필요가 없는 알림(회수·병렬 반려·결재선에서 빠짐)은 결재함으로만 간다.
     */
    static String pendingLink(Long id) { return "/approvals?tab=PENDING&doc=" + id; }

    static String submittedLink(Long id) { return "/approvals?tab=SUBMITTED&doc=" + id; }

    static String processedLink(Long id) { return "/approvals?tab=PROCESSED&doc=" + id; }

    /** 참조자에게 가는 알림(지정·최종 결과)은 '참조된 결재' 의 그 문서로 간다. */
    static String referencedLink(Long id) { return "/approvals?tab=REFERENCED&doc=" + id; }

    /** 알림 본문에서 문서를 가리키는 말. 제목이 있으면 제목으로, 번호는 결재함 목록에서 찾는 열쇠로 함께 싣는다. */
    static String documentLabel(InformalSanction sanction) {
        String title = sanction.getDocTtl();
        String number = "결재(번호 " + sanction.getIfmlAtrzSn() + ")";
        return title == null || title.isBlank() ? number : "「" + title.trim() + "」 " + number;
    }

    static Set<String> lineUsers(List<ApprovalStageRequest> stages) {
        return stages.stream().flatMap(stage -> stage.approverIds().stream()).collect(Collectors.toSet());
    }

    static List<ApprovalStageRequest> legacyStages(InformalSanctionDto dto) {
        String approver = dto.getAprvrId();
        if (approver == null || approver.isBlank()) throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                "결재자를 지정해 주세요.");
        return List.of(new ApprovalStageRequest(ApprovalStageKind.APPROVAL, List.of(approver)));
    }

    static boolean isInvalidUserId(String user) {
        return user == null || user.isBlank() || user.length() > 20 || !user.equals(user.trim());
    }

    static boolean isParticipantOnLine(InformalSanctionDetail detail, String userId) {
        return userId.equals(detail.getId().getUserId()) || userId.equals(detail.getSbtAprvrId());
    }

    /** 결재선 줄에 참여한 원결재자와 대리결재 실결재자(sbtAprvrId)를 모두 모은다. */
    static Set<String> lineParticipants(java.util.Collection<InformalSanctionDetail> lines) {
        Set<String> participants = new LinkedHashSet<>();
        for (InformalSanctionDetail detail : lines) {
            if (detail.getId().getUserId() != null && !detail.getId().getUserId().isBlank()) {
                participants.add(detail.getId().getUserId());
            }
            if (detail.getSbtAprvrId() != null && !detail.getSbtAprvrId().isBlank()) {
                participants.add(detail.getSbtAprvrId());
            }
        }
        return participants;
    }

    static boolean isCycle(InformalSanctionDetail detail, BigDecimal cycle) {
        return detail.getId().getAtrzCycl().compareTo(cycle) == 0;
    }

    static List<ApprovalStageRequest> parseSavedStages(List<ApprovalStageRequest> requests, String duplicateMessage) {
        Set<String> participants = new HashSet<>();
        List<ApprovalStageRequest> stages = new ArrayList<>();
        for (ApprovalStageRequest request : requests) {
            if (request == null || request.kind() == null || request.approverIds() == null
                    || request.approverIds().isEmpty() || request.approverIds().size() > MAX_STAGE_APPROVERS) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "결재자가 없는 단계는 저장하지 않습니다. 단계마다 결재자를 1명 이상 10명 이하로 지정해 주세요.");
            }
            for (String user : request.approverIds()) {
                if (isInvalidUserId(user)) {
                    throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "결재자를 지정해 주세요.");
                }
                if (!participants.add(user)) {
                    throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, duplicateMessage);
                }
            }
            stages.add(new ApprovalStageRequest(request.kind(), List.copyOf(request.approverIds())));
        }
        if (participants.size() > MAX_APPROVERS) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "전체 결재자는 50명 이하로 지정해 주세요.");
        }
        return List.copyOf(stages);
    }

    static String requestDate(String requestDate) {
        if (requestDate == null || requestDate.isBlank()) {
            return LocalDate.now(ServiceTime.clock()).format(DateTimeFormatter.BASIC_ISO_DATE);
        }
        try {
            return Ymd.compact(requestDate);
        } catch (BusinessException e) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "유효한 신청 일자를 지정해 주세요.");
        }
    }

    static ReferencePlan parseReferenceStructure(String applicant, BigDecimal cycle, Set<String> lineUsers,
                                                 List<String> requested, List<InformalSanctionReference> existing) {
        if (requested == null || requested.isEmpty()) return ReferencePlan.NONE;
        if (requested.size() > MAX_REFERENCES) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "참조자는 한 번에 " + MAX_REFERENCES + "명까지 지정할 수 있습니다.");
        }
        Set<String> unique = new LinkedHashSet<>();
        for (String user : requested) {
            if (isInvalidUserId(user)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "참조자를 지정해 주세요.");
            }
            if (!unique.add(user)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "같은 참조자를 중복 지정할 수 없습니다.");
            }
        }
        if (unique.contains(applicant)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "기안자 본인은 참조자로 지정할 수 없습니다.");
        }
        if (unique.stream().anyMatch(lineUsers::contains)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "결재선에 있는 사람은 참조자로 지정할 수 없습니다.");
        }
        Set<String> inCycle = existing.stream().filter(r -> r.designatedIn(cycle)).map(r -> r.getId().getUserId())
                .collect(Collectors.toSet());
        List<String> fresh = unique.stream().filter(user -> !inCycle.contains(user)).toList();
        if (fresh.isEmpty()) return ReferencePlan.NONE;
        Set<String> already = existing.stream().map(r -> r.getId().getUserId()).collect(Collectors.toSet());
        List<String> firstTime = fresh.stream().filter(user -> !already.contains(user)).sorted().toList();
        if (already.size() + firstTime.size() > MAX_REFERENCES) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "참조자는 한 문서에 " + MAX_REFERENCES
                    + "명까지 지정할 수 있습니다. 지금 " + already.size() + "명이 지정돼 있습니다.");
        }
        return new ReferencePlan(fresh, firstTime);
    }

    static List<ApprovalStageRequest> parseStageStructure(String applicant, List<ApprovalStageRequest> requests,
                                                          Set<String> participants) {
        if (requests == null || requests.isEmpty() || requests.size() > 10) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "결재 단계는 1개 이상 10개 이하로 지정해 주세요.");
        }
        List<ApprovalStageRequest> stages = new ArrayList<>();
        for (ApprovalStageRequest request : requests) {
            if (request == null || request.kind() == null || request.approverIds() == null
                    || request.approverIds().isEmpty() || request.approverIds().size() > MAX_STAGE_APPROVERS) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "각 단계의 결재자는 1명 이상 10명 이하로 지정해 주세요.");
            }
            List<String> users = new ArrayList<>();
            for (String user : request.approverIds()) {
                if (isInvalidUserId(user)) {
                    throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "결재자를 지정해 주세요.");
                }
                if (user.equals(applicant)) {
                    throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "본인에게 결재를 요청할 수 없습니다.");
                }
                if (!participants.add(user)) {
                    throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "같은 결재자를 한 문서에 중복 지정할 수 없습니다.");
                }
                users.add(user);
            }
            users.sort(String::compareTo);
            stages.add(new ApprovalStageRequest(request.kind(), List.copyOf(users)));
        }
        if (participants.size() > MAX_APPROVERS) throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                "전체 결재자는 50명 이하로 지정해 주세요.");
        return List.copyOf(stages);
    }
}
