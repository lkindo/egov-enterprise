package nuri.business.service.report;

import nuri.business.core.service.BaseAbstractService;
import nuri.business.domain.report.WorkReport;
import nuri.business.domain.report.WorkReportReceiver;
import nuri.business.domain.report.WorkReportReceiverRepository;
import nuri.business.domain.report.WorkReportRepository;
import nuri.business.domain.report.WorkReportTally;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.report.dto.WorkReportDto;
import nuri.business.service.report.dto.WorkReportReceiverDto;
import nuri.business.service.user.NotificationReceivers.LockedUsers;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.jspecify.annotations.NonNull;
import org.springframework.orm.ObjectRetrievalFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class WorkReportService extends BaseAbstractService {

    private final WorkReportRepository workReportRepository;
    private final UserRepository userRepository;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final WorkReportReceiverRepository receiverRepository;
    private final ApplicationEventPublisher eventPublisher;

    private static final Pattern STORAGE_DATE = Pattern.compile(Ymd.OPTIONAL_PATTERN);

    private static String requireReportTitle(WorkReportDto dto) {
        if (dto.getRptTtl() == null || dto.getRptTtl().isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "보고 제목을 입력해 주세요.");
        }
        return dto.getRptTtl().trim();
    }

    private static String normalizeAndValidateDate(String value) {
        if (value == null || value.isEmpty()) {
            return null;
        }
        if (!STORAGE_DATE.matcher(value).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "유효하지 않은 날짜 형식입니다: " + value);
        }
        return value;
    }

    /** 받는 사람을 정하면 보내는 보고이고, 정하지 않으면 업무 기록이다. 받는 사람은 여기서만 정한다(ADR-0073). */
    @Transactional
    public Long createWorkReport(WorkReportDto dto) {
        String actorLoginId = currentLoginId();
        String rptTtl = requireReportTitle(dto);
        String rptYmd = normalizeAndValidateDate(dto.getRptYmd());
        List<String> receiverIds = WorkReportNotices.receiversOf(dto.getReceiverIds(), SecurityUtil.getCurrentEsntlId().orElse(null));
        WorkReportNotices notices = notices();
        Long atchFileSn = dto.getAtchFileSn();
        LockedUsers receivers = lockAttachments(null, atchFileSn, !receiverIds.isEmpty(), () -> notices.lock(receiverIds));
        notices.assertReceivable(receiverIds, receivers);
        WorkReport entity = WorkReport.builder()
                .rptTtl(rptTtl)
                .rptCn(dto.getRptCn())
                .rptSeCd(dto.getRptSeCd())
                .rptYmd(rptYmd)
                // 작성자는 인증 주체로 고정한다 — 요청 값(dto.getUserId())을 쓰면 비어 오거나 타인 명의로 위조할 수 있다
                //   (Schedule·Board 와 동일 패턴).
                .userId(actorLoginId)
                .atchFileSn(atchFileSn)
                .build();
        workReportRepository.save(entity);
        receiverRepository.saveAll(receiverIds.stream().map(id -> WorkReportReceiver.of(entity.getRptpSn(), id)).toList());
        notices.arrived(entity, receiverIds, receivers);
        return entity.getRptpSn();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void updateWorkReport(WorkReportDto dto) {
        java.util.function.Consumer<WorkReport> authorize = target ->
                // 소유권 검증(IDOR 방어): 작성자(frstRgtrId=loginId) 본인 또는 관리자만 수정 가능.
                SecurityUtil.assertOwnerOrPermission(target.getFrstRgtrId(), "WORK_RPT_UPDATE_ALL");
        Runnable action = () -> {
            WorkReport entity = findWorkReport(Objects.requireNonNull(dto.getRptpSn()));
            authorize.accept(entity);
            String rptTtl = requireReportTitle(dto);
            String rptYmd = normalizeAndValidateDate(dto.getRptYmd());
            Long previousAtchFileSn = entity.getAtchFileSn();
            Long atchFileSn = dto.getAtchFileSn();
            // 받는 사람은 등록할 때만 정하므로 잠그기 전에 본 답이 뒤집히지 않는다. 행은 잠근 뒤에 읽는다.
            boolean sent = receiverRepository.existsByRptpSn(entity.getRptpSn());
            String editor = sent ? currentLoginId() : null;
            lockAttachments(previousAtchFileSn, atchFileSn, sent, () -> null);
            lockReport(entity);
            authorize.accept(entity);
            // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다(인가 판정 뒤). 잠그기 전에 본 첨부가
            // 바뀐 경우도 여기서 걸린다.
            EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
            assertChangeable(entity, dto.getReceiverIds());
            boolean changed = !Objects.equals(entity.getRptTtl(), rptTtl) || !Objects.equals(entity.getRptCn(), dto.getRptCn())
                    || (rptYmd != null && !rptYmd.equals(entity.getRptYmd())) || !Objects.equals(previousAtchFileSn, atchFileSn);

            entity.update(rptTtl, dto.getRptCn(), atchFileSn, dto.getRptSeCd(), rptYmd);
            // lastMdfrId 는 @LastModifiedBy 감사자가 loginId 로 기록한다.
            // 클라이언트 DTO 값(dto.getUserId())으로 세팅하면 감사자 위조가 되므로 수동 설정하지 않는다.
            workReportRepository.flush();
            if (sent && changed) {
                receiverRepository.forgetReads(entity.getRptpSn(), editor, ServiceTime.now());
            }
            if (previousAtchFileSn != null && !Objects.equals(previousAtchFileSn, atchFileSn)) {
                attachmentAssignmentPolicy.releaseIfUnreferenced(previousAtchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                WorkReport existing = findWorkReport(Objects.requireNonNull(dto.getRptpSn()));
                authorize.accept(existing);
                Long previous = existing.getAtchFileSn();
                return previous != null && !Objects.equals(previous, dto.getAtchFileSn()) ? previous : null;
            }, action);
            return;
        }
        action.run();
    }

    /** 의견이 달린 보고는 전체 삭제 권한자만 지우고, 작성자와 의견을 남긴 사람에게 알린다. */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteWorkReport(@NonNull Long rptpSn, Integer version) {
        java.util.function.Consumer<WorkReport> authorize = target ->
                // 소유권 검증(IDOR 방어): 작성자 본인 또는 관리자만 삭제 가능.
                SecurityUtil.assertOwnerOrPermission(target.getFrstRgtrId(), "WORK_RPT_DELETE_ALL");
        Runnable action = () -> {
            WorkReport entity = findWorkReport(rptpSn);
            authorize.accept(entity);
            Long atchFileSn = entity.getAtchFileSn();
            WorkReportNotices notices = notices();
            LockedUsers people = lockAttachments(atchFileSn, null, false, () -> notices.lockThoseWhoAnswered(entity, receiverRepository.findAnswererIds(rptpSn)));
            lockReport(entity);
            authorize.accept(entity);
            EntityVersions.assertCurrent(version, entity.getVersion());
            List<String> answererIds = receiverRepository.findAnswererIds(rptpSn);
            if (!answererIds.isEmpty()) {
                if (!SecurityUtil.hasPermission("WORK_RPT_DELETE_ALL")) {
                    throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "의견이 달린 보고는 지울 수 없습니다. 의견을 받은 뒤의 기록이라 그대로 둡니다.");
                }
                notices.removed(entity, answererIds, people);
            }
            workReportRepository.delete(entity);
            if (atchFileSn != null) {
                workReportRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                WorkReport existing = findWorkReport(rptpSn);
                authorize.accept(existing);
                return existing.getAtchFileSn();
            }, action);
            return;
        }
        action.run();
    }

    /**
     * 첨부 → 사용자 순으로 잠근다. 바뀌지 않는 첨부는 잠그지 않는다. 보고 행은 그다음이다.
     *
     * @param sent 받는 사람이 있는 보고인가. 그 보고의 묶음은 다른 업무와 함께 쓰지 않는다
     */
    private <T> T lockAttachments(Long previous, Long next, boolean sent, java.util.function.Supplier<T> lockUsers) {
        boolean attached = next != null && !next.equals(previous);
        if (attached) {
            attachmentAssignmentPolicy.assertAssignable(next);
        }
        if (!Objects.equals(previous, next)) {
            attachmentAssignmentPolicy.lockMastersInOrder(previous, next);
        }
        T locked = lockUsers.get();
        if (attached) {
            attachmentAssignmentPolicy.assertLockedAssignable(next);
            if (sent) {
                attachmentAssignmentPolicy.assertLockedUnused(next);
            }
        }
        return locked;
    }

    /** 의견 저장과 수정·삭제가 겹치면 하나만 되게 보고 행을 잠근다. 기다리는 사이 지워졌으면 404 다. */
    private void lockReport(WorkReport entity) {
        try {
            workReportRepository.refreshForUpdate(entity);
        } catch (ObjectRetrievalFailureException deletedWhileWaiting) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }

    private List<WorkReportReceiver> receiversOf(WorkReport entity) {
        return receiverRepository.findByRptpSnOrderByRcvrSnAsc(entity.getRptpSn());
    }

    /**
     * 받는 사람이 있는 보고는 작성자만, 의견이 달리기 전에만 고친다. 화면이 본 받는 사람을 함께 보내지 않으면 받는 사람이 있다는 것을
     * 모르고 고친 것이다 — 개인 기록으로 알고 쓴 내용이 그 사람들에게 보이지 않게 거절한다.
     */
    private void assertChangeable(WorkReport entity, List<String> receiverIds) {
        List<WorkReportReceiver> receivers = receiversOf(entity);
        if (receivers.isEmpty()) {
            if (receiverIds != null && !receiverIds.isEmpty()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "받는 사람은 등록할 때만 정할 수 있습니다. 보내려면 새 보고를 써 주세요.");
            }
            return;
        }
        if (!ownedByMe(entity)) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "받는 사람이 있는 보고는 작성자만 고칠 수 있습니다.");
        }
        if (receivers.stream().anyMatch(WorkReportReceiver::answered)) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "의견이 달린 보고는 고칠 수 없습니다. 새 보고로 올려 주세요.");
        }
        // 받는 사람의 계정이 모두 지워진 보고도 보낸 보고다. 빈 목록을 보낸 것과 아예 보내지 않은 것을 가른다.
        if (receiverIds == null || !Set.copyOf(receiverIds).equals(receivers.stream().map(WorkReportReceiver::getRcvrId).filter(Objects::nonNull).collect(Collectors.toSet()))) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "받는 사람이 있는 보고입니다. 받는 사람은 바꿀 수 없으니 화면을 새로고침한 뒤 다시 저장해 주세요.");
        }
    }

    private WorkReportNotices notices() {
        return new WorkReportNotices(userRepository, eventPublisher);
    }

    private WorkReport findWorkReport(Long rptpSn) {
        return workReportRepository.findById(rptpSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    /**
     * 업무보고 목록 — <b>작성자 본인, 관리자({@code WORK_RPT_READ_ALL})는 전체</b>(IDOR 방어). 같은 엔티티의 수정·삭제가
     * {@link SecurityUtil#assertOwnerOrPermission(String, String)} 로 작성자에 묶여 있어(대체 권한
     * {@code WORK_RPT_UPDATE_ALL}·{@code WORK_RPT_DELETE_ALL}) 읽기도 같은 경계로 둔다.
     *
     * <p>⚠ 축 정합: {@code searchId} 는 리포지토리에서 {@code userId.eq(...)} 로 쓰이고 그 {@code userId} 는
     * 등록 시 {@code getCurrentLoginId()} 로 고정된다. 쓰기 가드가 보는 {@code frstRgtrId} 도 loginId 축이라
     * 두 축이 일치한다(정체성 축 혼용 함정 없음).
     *
     * <p>부서 단위 열람이 필요해지면 dept-jobs 처럼 <b>명시적 스코프 파라미터</b>로 넓혀야 한다.
     * 무제한 공개로 되돌리지 말 것.
     */
    public Page<WorkReportDto> getWorkReportList(String searchId, String searchSe, String searchWrd, @NonNull Pageable pageable) {
        return getWorkReportList(searchId, searchSe, null, searchWrd, false, pageable);
    }

    public Page<WorkReportDto> getWorkReportList(String searchId, String searchSe, String searchCnd, String searchWrd,
            @NonNull Pageable pageable) {
        return getWorkReportList(searchId, searchSe, searchCnd, searchWrd, false, pageable);
    }

    public Page<WorkReportDto> getWorkReportList(String searchId, String searchSe, String searchCnd, String searchWrd,
            boolean mineOnly, @NonNull Pageable pageable) {
        String normalizedCnd = normalizeSearchCondition(searchCnd);
        String scopedId = searchId;
        if (mineOnly || !SecurityUtil.hasPermission("WORK_RPT_READ_ALL")) {
            scopedId = SecurityUtil.getCurrentLoginId().orElse(null);
            if (scopedId == null) {
                // 인증 주체를 알 수 없으면 열지 않는다(무인증 전량 조회 방지).
                return Page.empty(pageable);
            }
        }
        Page<WorkReport> page = workReportRepository.searchWorkReports(
                scopedId, normalizedCnd, searchWrd, searchSe, Objects.requireNonNull(pageable));
        Map<String, String> authorNames = resolveAuthorNames(page.getContent());
        Map<Long, WorkReportTally> tallies = tallies(page.getContent());
        return page.map(entity -> toDto(entity, lookupName(authorNames, entity.getUserId()), tallies));
    }

    private static String normalizeSearchCondition(String searchCnd) {
        if (searchCnd == null || searchCnd.isBlank()) {
            return null;
        }
        String trimmed = searchCnd.trim();
        if ("0".equals(trimmed) || "1".equals(trimmed) || "2".equals(trimmed)) {
            return trimmed;
        }
        throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                "검색 기준은 0(제목), 1(내용), 2(제목+내용) 중 하나여야 합니다.");
    }

    /**
     * 로그인 ID → 사용자 이름 사전.
     *
     * <p>행마다 조회하면 페이지당 N 회 쿼리가 나가므로 한 번에 모아 받는다. 축 정합: 이
     * {@code userId} 는 등록 시 {@code getCurrentLoginId()} 로 고정되므로
     * {@code tb_user_info.user_id}(loginId) 와 같은 축이다 — esntlId 로 join 하면 조용히 0건이 된다.
     */
    private Map<String, String> resolveAuthorNames(List<WorkReport> entities) {
        Set<String> loginIds = entities.stream()
                .map(WorkReport::getUserId)
                .filter(id -> id != null && !id.isBlank())
                .collect(Collectors.toSet());
        if (loginIds.isEmpty()) return Map.of();

        return userRepository.findByUserIdIn(loginIds).stream()
                .filter(user -> user.getUserId() != null && user.getUserNm() != null)
                .collect(Collectors.toMap(
                        user -> user.getUserId(),
                        user -> user.getUserNm(),
                        (first, second) -> first));
    }

    /**
     * 업무보고 상세. 같은 엔티티의 update·delete 가 쓰는 소유 가드를 읽기에도 적용해, 임의 {@code rptpSn} 으로 타인의
     * 보고 본문을 읽지 못하게 한다(IDOR 방어). 관리자 대리 열람은 허용한다 — 쓰기와 같은 판정.
     */
    public WorkReportDto getWorkReport(@NonNull Long rptpSn) {
        return workReportRepository.findById(rptpSn)
                .map(entity -> {
                    SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "WORK_RPT_READ_ALL");
                    WorkReportDto dto = toDto(entity, lookupName(resolveAuthorNames(List.of(entity)), entity.getUserId()), tallies(List.of(entity)));
                    if (ownedByMe(entity) && dto.getReceiverCount() > 0) {
                        dto.setReceivers(receiverDtos(entity));
                    }
                    return dto;
                })
                .orElseThrow(() -> new BusinessException(
                        CommonErrorCode.RESOURCE_NOT_FOUND, "업무보고를 찾을 수 없습니다: " + rptpSn));
    }

    /**
     * 사전 조회를 null 키에 안전하게 감싼다.
     *
     * <p>{@code Map.of()} 는 불변 맵이라 {@code get(null)} 에서 NPE 를 던진다. 작성자 없는 행이
     * 하나만 섞여도 목록 조회 전체가 500 으로 죽는다.
     */
    private static String lookupName(Map<String, String> names, String loginId) {
        return loginId == null ? null : names.get(loginId);
    }

    /**
     * @param authorName 사전에서 찾은 작성자 이름. 못 찾으면 {@code null} 로 두고 화면이 로그인 ID 를
     *                   그대로 보여 준다 — 이름을 지어내거나 '알 수 없음' 으로 덮지 않는다.
     */
    private WorkReportDto toDto(WorkReport entity, String authorName, Map<Long, WorkReportTally> tallies) {
        WorkReportTally tally = tallies.getOrDefault(entity.getRptpSn(), WorkReportTally.none(entity.getRptpSn()));
        boolean sent = tallies.containsKey(entity.getRptpSn());
        boolean answered = tally.opinions() > 0;
        return WorkReportDto.builder()
                .rptpSn(entity.getRptpSn())
                .rptTtl(entity.getRptTtl())
                .rptCn(entity.getRptCn())
                .rptSeCd(entity.getRptSeCd())
                .rptYmd(entity.getRptYmd())
                .userId(entity.getUserId())
                .userNm(authorName)
                .atchFileSn(entity.getAtchFileSn())
                .version(entity.getVersion())
                .editable(!answered && (!sent || ownedByMe(entity)) && canModify(entity, "WORK_RPT_UPDATE", "WORK_RPT_UPDATE_ALL"))
                .deletable(canModify(entity, "WORK_RPT_DELETE", "WORK_RPT_DELETE_ALL")
                        && (!answered || SecurityUtil.hasPermission("WORK_RPT_DELETE_ALL")))
                .receiverCount(Math.toIntExact(tally.receivers()))
                // 전체 조회 권한자에게는 받는 사람의 수만 보인다. 의견이 있는지도 작성자에게만 말한다.
                .answered(ownedByMe(entity) ? answered : null)
                .build();
    }

    /**
     * 수정·삭제 가능 여부 — 컨트롤러의 기능 권한과 {@code assertOwnerOrPermission(frstRgtrId, 전체권한)} 을 예외 대신 boolean 으로
     * 계산한다(일정의 수정·삭제 힌트와 같은 규칙). 전체 열람 권한자는 남의 보고도 보지만 고칠 수 있는 사람은 작성자와
     * 전체 권한자뿐이라, 화면이 소유를 모르고 버튼을 그리면 누를 때마다 403 이 난다. 표시용 힌트이고 인가는 쓰기 경로가 집행한다.
     */
    private static boolean canModify(WorkReport entity, String operationPermission, String overridePermission) {
        if (!SecurityUtil.hasPermission(operationPermission)) {
            return false;
        }
        if (SecurityUtil.hasPermission(overridePermission)) {
            return true;
        }
        return ownedByMe(entity);
    }

    private static boolean ownedByMe(WorkReport entity) {
        String owner = entity.getFrstRgtrId();
        return StringUtils.hasText(owner)
                && SecurityUtil.getCurrentLoginId().filter(owner::equals).isPresent();
    }

    /** 받는 사람이 있는 보고만 들어 있다. */
    private Map<Long, WorkReportTally> tallies(List<WorkReport> entities) {
        if (entities.isEmpty()) {
            return Map.of();
        }
        return workReportRepository.tally(entities.stream().map(WorkReport::getRptpSn).toList()).stream()
                .collect(Collectors.toMap(WorkReportTally::rptpSn, Function.identity()));
    }

    /** 수정 창이 보여 주고 그대로 돌려보낼 받는 사람. 계정이 지워진 사람은 빠진다. */
    private List<WorkReportReceiverDto> receiverDtos(WorkReport entity) {
        List<String> ids = receiversOf(entity).stream().map(WorkReportReceiver::getRcvrId).filter(Objects::nonNull).toList();
        Map<String, String> names = userRepository.findByEsntlIdIn(ids).stream().filter(user -> user.getUserNm() != null)
                .collect(Collectors.toMap(User::getEsntlId, User::getUserNm));
        return ids.stream().map(id -> new WorkReportReceiverDto(id, names.get(id))).toList();
    }

    /** 인증 주체의 loginId가 없으면 가짜 소유자를 만들지 않고 저장 전에 거부한다. */
    private String currentLoginId() {
        return SecurityUtil.getCurrentLoginId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
    }
}
