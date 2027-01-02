package nuri.business.service.informalsanction;

import nuri.business.service.informalsanction.dto.ApprovalFormDto;
import nuri.business.service.informalsanction.form.ApprovalForms;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.informalsanction.ApprovalTemporaryDraft;
import nuri.business.domain.informalsanction.ApprovalTemporaryDraftLine;
import nuri.business.domain.informalsanction.ApprovalTemporaryDraftLineId;
import nuri.business.domain.informalsanction.ApprovalTemporaryDraftLineRepository;
import nuri.business.domain.informalsanction.ApprovalTemporaryDraftReference;
import nuri.business.domain.informalsanction.ApprovalTemporaryDraftReferenceId;
import nuri.business.domain.informalsanction.ApprovalTemporaryDraftReferenceRepository;
import nuri.business.domain.informalsanction.ApprovalTemporaryDraftRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.informalsanction.dto.ApprovalLineStageDto;
import nuri.business.service.informalsanction.dto.ApprovalStageRequest;
import nuri.business.service.informalsanction.dto.ApprovalTemporaryDraftDto;
import nuri.business.service.informalsanction.dto.ApprovalTemporaryDraftRequest;
import nuri.business.service.informalsanction.dto.ApprovalTemporaryDraftSummaryDto;
import nuri.business.service.informalsanction.dto.ApproverProfileDto;
import nuri.business.service.informalsanction.dto.InformalSanctionDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Function;
import java.util.stream.Collectors;

import static nuri.business.service.informalsanction.InformalSanctionReadAssembler.isInvalidUserId;
import static nuri.business.service.informalsanction.InformalSanctionReadAssembler.parseSavedStages;

/**
 * 결재 기안 서버 임시저장.
 *
 * <p>기안자 본인만 자기 임시저장을 읽고 고친다 — 관리자 열람 경로는 없다(메일 본문을 발신자 본인 응답에만 싣는 것과 같은 방향). 남의 임시저장 번호는
 * 없는 번호와 같이 404 다(존재를 드러내지 않는다). 한 사람이 20건까지 두며, 만료는 없고 사용자 행이 지워지면 함께 지워진다
 * (V2_122 의 ON DELETE CASCADE).
 *
 * <p>저장은 형식만 본다(단계 10개·단계마다 1~10명·전체 50명·중복·길이). 결재자 자격(본인·사용 중·결재 권한)은 보지 않는다 —
 * 미완성 기안을 받아야 하고, 자격은 다시 열 때 지금 기준으로 판정한다. 그때 이름은 사전 확인과 같이 사용 중인 계정에만
 * 싣는다 — 저장은 임의 식별자를 받으므로, 저장했다가 다시 여는 것으로 비활성 계정의 이름을 알아내지 못하게 한다.
 * 임시저장은 결재 표에 들어가지 않으므로 대기함·알림·통계·결재선 제안에 섞이지 않고, 저장해도 알림이 나가지 않는다.
 *
 * <p>상신은 임시저장을 같은 트랜잭션에서 소비한다 — 상신 <b>앞에</b> 번호·기안자·버전이 모두 맞는 행만 지우고, 지운 행이
 * 없으면 409 로 거부한다. 상신이 실패하면 트랜잭션이 되돌아가 임시저장도 되살아난다.
 *
 * <p>참조자도 함께 저장한다. 결재선과 같이 형식(20명·중복·결재선과 겹침)만 보고, 자격(사용 중·결재 조회 권한)은
 * 다시 열 때 지금 기준으로 판정하며 같은 공개 수준을 지킨다. 상신하면 참조자가 상신 검사를 다시 지난다.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class ApprovalTemporaryDraftService {

    /** 한 사람이 둘 수 있는 임시저장 수 — 기안 화면이 한 번에 읽는 목록이라 상한을 둔다. */
    static final int MAX_DRAFTS = 20;
    private static final int MAX_STAGES = 10;
    /** 참조자 상한 — 상신 검사의 문서당 상한({@link InformalSanctionService#MAX_REFERENCES})과 같다. */
    private static final int MAX_REFERENCES = InformalSanctionService.MAX_REFERENCES;

    private final ApprovalTemporaryDraftRepository draftRepository;
    private final ApprovalTemporaryDraftLineRepository lineRepository;
    private final ApprovalTemporaryDraftReferenceRepository referenceRepository;
    private final UserRepository userRepository;
    private final ApprovalLineAssistService lineAssistService;
    private final InformalSanctionService informalSanctionService;
    /** [V2_151] 첨부 묶음 할당은 원 업로더만, 임시저장을 지우면 남은 참조가 없는 묶음을 수거한다. */
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final ApprovalForms approvalForms;

    /** 형식을 확인하고 빈 문자열을 비운 저장 내용. [V2_151] 첨부 묶음은 저장할 때 원 업로더인지 따로 확인한다. */
    private record Content(String taskSeCd, String docTtl, String docCn, List<ApprovalStageRequest> stages,
                           List<String> references, Long attachment, String formSeCd, String inptCn) {
        int approverCount() {
            return stages.stream().mapToInt(stage -> stage.approverIds().size()).sum();
        }
    }

    /** 내 임시저장 목록 — 최근에 고친 순서, 최대 20건. 본문·결재선·참조자는 싣지 않고 사람 수만 싣는다. */
    public List<ApprovalTemporaryDraftSummaryDto> getTemporaryDrafts(String applicant) {
        assertApplicant(applicant);
        List<ApprovalTemporaryDraft> drafts =
                draftRepository.findTop20ByAplcntIdOrderByMdfcnDtDescIfmlAtrzTmprStrgSnDesc(applicant);
        if (drafts.isEmpty()) return List.of();
        List<Long> sns = drafts.stream().map(ApprovalTemporaryDraft::getIfmlAtrzTmprStrgSn).toList();
        Map<Long, Long> approverCounts = lineRepository.findForDrafts(sns).stream()
                .collect(Collectors.groupingBy(line -> line.getId().getIfmlAtrzTmprStrgSn(), Collectors.counting()));
        Map<Long, Long> referenceCounts = referenceRepository.findForDrafts(sns).stream()
                .collect(Collectors.groupingBy(reference -> reference.getId().getIfmlAtrzTmprStrgSn(),
                        Collectors.counting()));
        Map<String, String> tasks = taskTypeNames();
        return drafts.stream().map(draft -> summary(draft,
                approverCounts.getOrDefault(draft.getIfmlAtrzTmprStrgSn(), 0L).intValue(),
                referenceCounts.getOrDefault(draft.getIfmlAtrzTmprStrgSn(), 0L).intValue(), tasks)).toList();
    }

    /** '이어 쓰기' — 본문과 결재선을 지금 자격과 함께 돌려준다. */
    public ApprovalTemporaryDraftDto getTemporaryDraft(String applicant, Long temporaryDraftSn) {
        assertApplicant(applicant);
        ApprovalTemporaryDraft draft = draftRepository
                .findByIfmlAtrzTmprStrgSnAndAplcntId(Objects.requireNonNull(temporaryDraftSn), applicant)
                .orElseThrow(ApprovalTemporaryDraftService::notFound);
        List<ApprovalTemporaryDraftLine> lines = lineRepository.findForDrafts(List.of(draft.getIfmlAtrzTmprStrgSn()));
        // 사전 확인과 같은 판정·같은 공개 수준이다 — 저장한 결재선이라도 비활성 계정의 이름은 싣지 않는다.
        List<String> approverIds = lines.stream().map(line -> line.getId().getUserId()).distinct().toList();
        Map<String, ApproverProfileDto> profiles = lineAssistService.checkApprovers(applicant, approverIds).stream()
                .collect(Collectors.toMap(ApproverProfileDto::esntlId, Function.identity()));
        Map<BigDecimal, List<ApprovalTemporaryDraftLine>> stages = lines.stream().collect(Collectors.groupingBy(
                line -> line.getId().getAtrzSeq(), TreeMap::new, Collectors.toList()));
        List<ApprovalLineStageDto> stageDtos = stages.values().stream().map(group -> new ApprovalLineStageDto(
                group.getFirst().kind(), group.stream().map(line -> profiles.get(line.getId().getUserId())).toList()))
                .toList();
        // 참조자도 같은 사전 확인으로 판정한다 — 참조 자격(referenceEligible)을 쓰고, 비활성 계정의 이름은 싣지 않는다.
        List<String> referenceIds = referenceRepository.findForDrafts(List.of(draft.getIfmlAtrzTmprStrgSn())).stream()
                .map(reference -> reference.getId().getUserId()).toList();
        List<ApproverProfileDto> references = referenceIds.isEmpty() ? List.of()
                : lineAssistService.checkApprovers(applicant, referenceIds);
        return new ApprovalTemporaryDraftDto(draft.getIfmlAtrzTmprStrgSn(), draft.getTaskSeCd(),
                taskTypeNames().getOrDefault(draft.getTaskSeCd(), ""), draft.getDocTtl(), draft.getDocCn(), stageDtos,
                references, draft.getVersion(), draft.getMdfcnDt(), draft.getAtchFileSn(),
                ApprovalFormDto.of(draft.getFormSeCd(), draft.getInptCn()));
    }

    @Transactional
    public ApprovalTemporaryDraftSummaryDto createTemporaryDraft(String applicant, ApprovalTemporaryDraftRequest request) {
        assertApplicant(applicant);
        Content content = content(request);
        // 첨부 묶음은 원 업로더만 붙인다. 첨부 → 사용자 순으로 잠가 파일 추가·업무 보고 등록과 서로 기다리지 않게 한다.
        Long atchFileSn = content.attachment();
        if (atchFileSn != null) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
        }
        lockDraftOwner(applicant);
        if (draftRepository.countByAplcntId(applicant) >= MAX_DRAFTS) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "임시저장은 " + MAX_DRAFTS + "건까지 둘 수 있습니다. 쓰지 않는 임시저장을 지워 주세요.");
        }
        ApprovalTemporaryDraft created = ApprovalTemporaryDraft.create(applicant, content.taskSeCd(), content.docTtl(),
                content.docCn());
        created.replaceAttachment(atchFileSn);
        created.replaceForm(content.formSeCd(), content.inptCn());
        ApprovalTemporaryDraft draft = draftRepository.save(created);
        lineRepository.saveAll(lines(draft.getIfmlAtrzTmprStrgSn(), content.stages()));
        referenceRepository.saveAll(references(draft.getIfmlAtrzTmprStrgSn(), content.references()));
        return summary(draft, content.approverCount(), content.references().size(), taskTypeNames());
    }

    /**
     * 내용과 결재선을 통째로 바꾼다. 읽은 버전이 필수이며 다르면 409 다 — 다른 화면에서 고친 내용을 옛 내용으로 덮지 않는다.
     * 결재선은 지운 뒤 다시 넣는다(같은 단계·사람이어도 기본 키가 부딪히지 않게 삭제를 먼저 실행한다).
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public ApprovalTemporaryDraftSummaryDto updateTemporaryDraft(String applicant, Long temporaryDraftSn,
                                                                 ApprovalTemporaryDraftRequest request) {
        java.util.function.Supplier<ApprovalTemporaryDraftSummaryDto> action = () -> {
            Content content = content(request);
            Integer expectedVersion = request.getVersion();
            if (expectedVersion == null) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "고치려는 임시저장의 버전을 함께 보내 주세요.");
            }
            ApprovalTemporaryDraft draft = lockOwnedDraft(applicant, temporaryDraftSn);
            if (!expectedVersion.equals(draft.getVersion())) {
                throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                        "다른 곳에서 임시저장을 고쳤습니다. 최신 내용을 다시 불러와 주세요.");
            }
            ApprovalForms.assertStated(draft.getFormSeCd(), request.getFormSeCd());
            // [V2_151] 새로 붙이는 묶음만 원 업로더인지 확인한다(이미 붙어 있던 묶음은 그대로 둘 수 있다).
            Long atchFileSn = content.attachment();
            Long previousAttachment = draft.getAtchFileSn();
            boolean attachmentChanged = !Objects.equals(previousAttachment, atchFileSn);
            if (attachmentChanged && atchFileSn != null) {
                attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            }
            if (attachmentChanged) {
                // 옛 묶음과 새 묶음의 마스터를 식별자 오름차순으로 함께 잠근다 — 수거가 옛 묶음을 뒤늦게 잠그면, 서로의 묶음을 맞바꾸는
                // 두 저장이 상대가 쥔 행을 기다리며 교착한다(메모 보고의 교체와 같은 순서).
                attachmentAssignmentPolicy.lockMastersInOrder(previousAttachment, atchFileSn);
            }
            if (attachmentChanged && atchFileSn != null) {
                attachmentAssignmentPolicy.assertLockedAssignable(atchFileSn);
            }
            draft.replaceAttachment(atchFileSn);
            draft.replaceForm(content.formSeCd(), content.inptCn());
            draft.revise(content.taskSeCd(), content.docTtl(), content.docCn());
            lineRepository.deleteForDraft(draft.getIfmlAtrzTmprStrgSn());
            lineRepository.saveAll(lines(draft.getIfmlAtrzTmprStrgSn(), content.stages()));
            referenceRepository.deleteForDraft(draft.getIfmlAtrzTmprStrgSn());
            referenceRepository.saveAll(references(draft.getIfmlAtrzTmprStrgSn(), content.references()));
            // 올라간 버전과 수정 시각을 응답에 싣는다 — 화면은 이 버전으로 다음 저장·상신을 한다.
            draftRepository.flush();
            // 바꾸거나 뗀 묶음이 어느 업무에도 남지 않으면 수거한다(임시저장 삭제와 같다) — 남겨 두면 되찾을 화면 없이 기안자의 저장 한도만
            // 차지한다. 갱신을 먼저 내보내야 참조 판정이 이 임시저장의 옛 묶음을 세지 않는다.
            if (attachmentChanged && previousAttachment != null) {
                attachmentAssignmentPolicy.releaseIfUnreferenced(previousAttachment);
            }
            return summary(draft, content.approverCount(), content.references().size(), taskTypeNames());
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            return attachmentAssignmentPolicy.callWithPreparedDiscard(() -> {
                assertApplicant(applicant);
                ApprovalTemporaryDraft existing = draftRepository
                        .findByIfmlAtrzTmprStrgSnAndAplcntId(Objects.requireNonNull(temporaryDraftSn), applicant)
                        .orElseThrow(ApprovalTemporaryDraftService::notFound);
                Long previous = existing.getAtchFileSn();
                return previous != null && !Objects.equals(previous, request.getAtchFileSn()) ? previous : null;
            }, action);
        }
        return action.get();
    }

    /**
     * 결재선 행은 FK(ON DELETE CASCADE)가 함께 지운다. [V2_151] 지운 뒤 다른 업무 참조가 남지 않은 첨부 묶음을 수거한다
     * — 행 삭제를 먼저 내보내야 참조 판정이 이 임시저장을 세지 않는다.
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteTemporaryDraft(String applicant, Long temporaryDraftSn) {
        Runnable action = () -> {
            ApprovalTemporaryDraft draft = lockOwnedDraft(applicant, temporaryDraftSn);
            Long attachment = draft.getAtchFileSn();
            draftRepository.delete(draft);
            draftRepository.flush();
            attachmentAssignmentPolicy.releaseIfUnreferenced(attachment);
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                assertApplicant(applicant);
                return draftRepository
                        .findByIfmlAtrzTmprStrgSnAndAplcntId(Objects.requireNonNull(temporaryDraftSn), applicant)
                        .orElseThrow(ApprovalTemporaryDraftService::notFound)
                        .getAtchFileSn();
            }, action);
            return;
        }
        action.run();
    }

    /**
     * 임시저장을 소비하며 상신한다. 기안자는 상신 문서의 신청자(컨트롤러가 인증 주체로 채운다)이며, 소비가 상신보다 먼저다 —
     * 상신 검사가 실패하면 트랜잭션이 되돌아가 임시저장이 남는다. 참조자는 상신 요청의 것을 쓴다(임시저장 참조자는 함께 지워진다).
     *
     * <p>[V2_151] 첨부도 상신 요청의 것을 쓴다 — 보통 임시저장의 묶음을 그대로 보내 문서로 옮긴다. 다른 묶음을 보내 임시저장의 묶음이
     * 어느 업무에도 남지 않으면 상신을 내보낸 뒤 수거한다(임시저장 삭제와 같다).
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public Long submitWithTemporaryDraft(InformalSanctionDto dto, List<ApprovalStageRequest> stages,
                                         List<String> references, Long temporaryDraftSn, Integer temporaryDraftVersion) {
        java.util.function.Supplier<Long> action = () -> {
            Long draftAttachment = consumeForSubmit(Objects.requireNonNull(dto).getAplcntId(), temporaryDraftSn,
                    temporaryDraftVersion, dto.getFormSeCd());
            // 수거가 옛 묶음을 상신 뒤에 잠그면, 그 묶음으로 올리며 같은 결재자·참조자를 기다리는 다른 상신과 교착한다 — 상신이 사람을 잠그기
            // 전에 두 묶음을 함께 잠근다.
            attachmentAssignmentPolicy.lockMastersInOrder(draftAttachment, dto.getAtchFileSn());
            Long id = informalSanctionService.registerInformalSanction(dto, stages, references);
            draftRepository.flush();
            attachmentAssignmentPolicy.releaseIfUnreferenced(draftAttachment);
            return id;
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            return attachmentAssignmentPolicy.callWithPreparedDiscard(() -> {
                String applicant = Objects.requireNonNull(dto).getAplcntId();
                assertApplicant(applicant);
                if (temporaryDraftSn == null || temporaryDraftSn <= 0) {
                    return null;
                }
                Long previous = draftRepository.findAttachmentOfOwnedDraft(temporaryDraftSn, applicant).orElse(null);
                return previous != null && !Objects.equals(previous, dto.getAtchFileSn()) ? previous : null;
            }, action);
        }
        return action.get();
    }

    /** 임시저장을 지우고 그 첨부 묶음 번호를 돌려준다(없으면 {@code null}). */
    private Long consumeForSubmit(String applicant, Long temporaryDraftSn, Integer temporaryDraftVersion, String formSeCd) {
        assertApplicant(applicant);
        if (temporaryDraftSn == null || temporaryDraftVersion == null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "상신할 임시저장의 번호와 버전을 함께 보내 주세요.");
        }
        if (temporaryDraftSn <= 0 || temporaryDraftVersion < 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "임시저장 번호와 버전이 올바르지 않습니다.");
        }
        ApprovalForms.assertStated(draftRepository.findFormOfOwnedDraft(temporaryDraftSn, applicant).orElse(null), formSeCd);
        Long attachment = draftRepository.findAttachmentOfOwnedDraft(temporaryDraftSn, applicant).orElse(null);
        if (draftRepository.deleteOwnedVersion(temporaryDraftSn, applicant, temporaryDraftVersion) == 0) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "임시저장이 이미 상신되었거나 다른 곳에서 바뀌었습니다. 최신 내용을 다시 불러와 주세요.");
        }
        return attachment;
    }

    private void lockDraftOwner(String applicant) {
        assertApplicant(applicant);
        // 사용자 행을 잠가 개수 확인과 저장을 한 줄로 세운다 — 두 화면이 동시에 저장해도 상한을 넘지 않는다
        // (MenuBookmarkService 와 같은 방식, 임시저장이 한 건도 없을 때도 잠글 행이 있다).
        userRepository.findByEsntlIdForUpdate(applicant)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    private ApprovalTemporaryDraft lockOwnedDraft(String applicant, Long temporaryDraftSn) {
        assertApplicant(applicant);
        return draftRepository.findOwnedForUpdate(Objects.requireNonNull(temporaryDraftSn), applicant)
                .orElseThrow(ApprovalTemporaryDraftService::notFound);
    }

    /** 요청한 사람 본인만 — 관리자도 남의 임시저장을 대신 다루지 못한다. */
    private static void assertApplicant(String applicant) {
        if (applicant == null || applicant.isBlank() || applicant.length() > 20) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        SecurityUtil.assertOwnerByEsntlId(applicant);
    }

    private static BusinessException notFound() {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "임시저장한 기안을 찾을 수 없습니다.");
    }

    private Content content(ApprovalTemporaryDraftRequest request) {
        Objects.requireNonNull(request);
        String taskSeCd = blankToNull(request.getTaskSeCd());
        String docTtl = blankToNull(request.getDocTtl());
        String docCn = blankToNull(request.getDocCn());
        if (taskSeCd != null && taskSeCd.length() > 12 || docTtl != null && docTtl.length() > 256
                || docCn != null && docCn.length() > 4000) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        List<ApprovalStageRequest> stages = stages(request.getStages());
        List<String> references = references(request.getReferences(), stages);
        Long attachment = request.getAtchFileSn();
        if (attachment != null && attachment <= 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "첨부파일 번호가 올바르지 않습니다.");
        }
        String formSeCd = blankToNull(request.getFormSeCd());
        String inptCn = approvalForms.partial(formSeCd, request.getFormValues());
        if (taskSeCd == null && docTtl == null && docCn == null && stages.isEmpty() && references.isEmpty()
                && attachment == null && formSeCd == null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "저장할 내용이 없습니다. 업무 구분·입력 양식·제목·본문·결재선·참조자·첨부 중 하나는 채워 주세요.");
        }
        return new Content(taskSeCd, docTtl, docCn, stages, references, attachment, formSeCd, inptCn);
    }

    /**
     * 참조자의 형식만 본다 — 20명·빈 값·길이·중복, 그리고 결재선과 겹치지 않는가(한 사람이 결재자이면서
     * 참조자일 수는 없다). 사람의 자격(본인·사용 중·결재 조회 권한)은 상신 때 서버가 보고, 다시 열 때 사전 확인이 보여 준다.
     */
    private static List<String> references(List<String> requests, List<ApprovalStageRequest> stages) {
        if (requests == null || requests.isEmpty()) return List.of();
        if (requests.size() > MAX_REFERENCES) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "참조자는 " + MAX_REFERENCES + "명까지 저장할 수 있습니다.");
        }
        Set<String> approvers = new HashSet<>();
        stages.forEach(stage -> approvers.addAll(stage.approverIds()));
        Set<String> references = new LinkedHashSet<>();
        for (String user : requests) {
            if (isInvalidUserId(user)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "참조자를 지정해 주세요.");
            }
            if (!references.add(user)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "같은 참조자를 중복 지정할 수 없습니다.");
            }
            if (approvers.contains(user)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "결재선에 있는 사람은 참조자로 저장할 수 없습니다.");
            }
        }
        return List.copyOf(references);
    }

    /**
     * 결재선의 형식만 본다. 결재자가 없는 단계는 받지 않는다 — 화면이 저장 전에 그 단계를 빼고 알린다. 사람의 자격(본인·
     * 사용 중·결재 권한)은 상신 때 서버가 보고, 다시 열 때 사전 확인이 보여 준다.
     */
    private static List<ApprovalStageRequest> stages(List<ApprovalStageRequest> requests) {
        if (requests == null || requests.isEmpty()) return List.of();
        if (requests.size() > MAX_STAGES) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "결재 단계는 10개까지 저장할 수 있습니다.");
        }
        return parseSavedStages(requests, "같은 결재자를 한 문서에 중복 지정할 수 없습니다.");
    }

    private static List<ApprovalTemporaryDraftLine> lines(Long temporaryDraftSn, List<ApprovalStageRequest> stages) {
        List<ApprovalTemporaryDraftLine> lines = new ArrayList<>();
        for (int i = 0; i < stages.size(); i++) {
            ApprovalStageRequest stage = stages.get(i);
            for (String userId : stage.approverIds()) {
                lines.add(ApprovalTemporaryDraftLine.create(new ApprovalTemporaryDraftLineId(
                        temporaryDraftSn, BigDecimal.valueOf(i + 1L), userId), stage.kind()));
            }
        }
        return lines;
    }

    private static List<ApprovalTemporaryDraftReference> references(Long temporaryDraftSn, List<String> userIds) {
        return userIds.stream().map(userId -> ApprovalTemporaryDraftReference.create(
                new ApprovalTemporaryDraftReferenceId(temporaryDraftSn, userId))).toList();
    }

    private static ApprovalTemporaryDraftSummaryDto summary(ApprovalTemporaryDraft draft, int approverCount,
                                                            int referenceCount, Map<String, String> tasks) {
        return new ApprovalTemporaryDraftSummaryDto(draft.getIfmlAtrzTmprStrgSn(), draft.getTaskSeCd(),
                tasks.getOrDefault(draft.getTaskSeCd(), ""), draft.getDocTtl(), approverCount, referenceCount,
                draft.getVersion(), draft.getMdfcnDt());
    }

    /** 업무 구분 이름. 상신 화면과 같은 공통코드(COM075)를 같은 도메인 서비스로 읽는다. 지금 쓰지 않는 코드는 이름이 없다. */
    private Map<String, String> taskTypeNames() {
        Map<String, String> names = new HashMap<>();
        informalSanctionService.getTaskTypes().forEach(code -> {
            if (code.dtlCd() != null) names.putIfAbsent(code.dtlCd(), code.dtlCdNm() == null ? "" : code.dtlCdNm());
        });
        return names;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }
}
