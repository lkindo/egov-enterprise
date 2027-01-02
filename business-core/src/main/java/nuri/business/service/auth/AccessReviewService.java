package nuri.business.service.auth;

import static nuri.business.service.auth.AuthorizationAdministrationSupport.pagination;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.stream.Collectors;
import nuri.business.domain.auth.AccessReview;
import nuri.business.domain.auth.AccessReviewDecision;
import nuri.business.domain.auth.AccessReviewRepository;
import nuri.business.domain.auth.AccessReviewStatus;
import nuri.business.domain.auth.AccessReviewTarget;
import nuri.business.domain.auth.AccessReviewTargetRepository;
import nuri.business.domain.auth.AccessReviewTargetRepository.DecisionCount;
import nuri.business.domain.auth.AccessReviewType;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.auth.AuthorizationAdministrationService.ReviewedAssignment;
import nuri.business.service.auth.dto.AccessReviewDto.*;
import nuri.business.service.auth.dto.AuthorizationDto.DepartmentChoice;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 권한과 개인정보 조회 기록의 정기 점검(ADR-0084). 시작한 때의 사본을 두고 줄마다 판정하며, 회수로 판정하면 같은 트랜잭션에서 실제 배정을
 * 거둔다.
 *
 * <p>개인정보 조회 점검은 개인정보 조회 기록을 보는 권한을 함께 요구하고 시스템 운영 그룹을 뺀다. 그 기록 화면과 같은 경계다. 볼 수 없는
 * 종류의 점검은 없는 점검과 같은 404 다.</p>
 */
@Service
@Transactional(readOnly = true)
public class AccessReviewService {

    /** 한 점검에 담는 줄 수. 사람이 하나씩 판정할 수 있는 양을 넘으면 범위를 좁히게 한다. */
    static final int MAX_TARGETS = 5_000;
    private static final int MAX_MONTHS = 3;
    /** 이보다 짧은 보존기간은 지우지 않는 설정이다({@link nuri.business.service.log.LogRetentionScheduler}). */
    private static final int MIN_RETENTION_MONTHS = 12;
    private static final int MAX_SCOPE_LENGTH = 3_900;
    private static final int MAX_NAME_LENGTH = 100;
    private static final Sort NEWEST_FIRST = Sort.by(Sort.Direction.DESC, "acsChckSn");
    private static final Sort COPIED_ORDER = Sort.by("acsChckTrgtSn");

    private final AccessReviewRepository reviews;
    private final AccessReviewTargetRepository targets;
    private final AuthorizationAdministrationService administration;
    private final SensitiveAuditPort audit;
    private final AccessReviewDao dao;
    private final AuthorizationAdministrationDao authorizationDao;
    private final int privacyLogMonths;

    public AccessReviewService(AccessReviewRepository reviews, AccessReviewTargetRepository targets,
                               AuthorizationAdministrationService administration,
                               SensitiveAuditPort audit, JdbcTemplate jdbc, VendorSqlDialect vendorSql,
                               @Value("${nuri.log.retention.privacy-months:0}") int privacyLogMonths) {
        this.reviews = reviews;
        this.targets = targets;
        this.administration = administration;
        this.audit = audit;
        this.dao = new AccessReviewDao(jdbc);
        this.authorizationDao = new AuthorizationAdministrationDao(jdbc, vendorSql);
        this.privacyLogMonths = privacyLogMonths;
    }

    /** 권한 점검을 시작할 때 고를 그룹과 부서. */
    public AccessReviewScope scope() {
        assertCanChange();
        Set<String> sensitive = dao.findGroupsHolding(AuthorizationAdministrationService.sensitiveAdministrationPermissions());
        return new AccessReviewScope(dao.findAssignedGroups().stream()
                .map(group -> new AccessReviewGroupChoice(group.code(), group.name(), group.members(), sensitive.contains(group.code()))).toList(),
                authorizationDao.findDepartments());
    }

    public Page<AccessReviewSummary> reviews(AccessReviewType type, AccessReviewStatus status, int page, int size) {
        Set<AccessReviewType> types = visibleTypes();
        if (type != null) types.retainAll(Set.of(type));
        PageRequest paging = pagination(page, size);
        if (types.isEmpty()) return Page.empty(paging);
        Collection<AccessReviewStatus> statuses = status == null ? List.of(AccessReviewStatus.values()) : List.of(status);
        var found = reviews.search(types, statuses, PageRequest.of(paging.getPageNumber(), paging.getPageSize(), NEWEST_FIRST));
        Map<Long, List<DecisionCount>> counts = countDecisions(found.map(AccessReview::getAcsChckSn).toList());
        return found.map(review -> summary(review, counts.getOrDefault(review.getAcsChckSn(), List.of())));
    }

    /** 볼 수 있는 종류마다 마지막으로 완료한 때. */
    public List<AccessReviewLastCompletion> lastCompletions() {
        Set<AccessReviewType> types = visibleTypes();
        Map<AccessReviewType, LocalDateTime> completed = reviews.findLastCompletions(types).stream()
                .collect(Collectors.toMap(AccessReviewRepository.LastCompletion::type, AccessReviewRepository.LastCompletion::completedAt));
        return types.stream().map(type -> new AccessReviewLastCompletion(type, completed.get(type))).toList();
    }

    public AccessReviewDetail review(long id) {
        return detail(visible(reviews.findById(id).orElse(null)));
    }

    /**
     * 점검의 줄.
     *
     * @param pending 참이면 끝내려면 손대야 하는 줄만 고른다
     */
    public Page<AccessReviewTargetRow> targets(long id, boolean pending, AccessReviewDecision decision, String keyword, int page, int size) {
        visible(reviews.findById(id).orElse(null));
        String text = keyword == null ? "" : keyword.strip().toLowerCase(Locale.ROOT);
        String pattern = text.isEmpty() ? null : "%" + text.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
        PageRequest paging = pagination(page, size);
        return targets.search(id, pending, decision, pattern, PageRequest.of(paging.getPageNumber(), paging.getPageSize(), COPIED_ORDER))
                .map(AccessReviewService::row);
    }

    @Transactional
    public AccessReviewDetail startAuthorizationReview(StartAuthorizationReview request) {
        assertCanChange();
        Set<String> groups = new TreeSet<>(request.groupCodes());
        Map<String, String> names = dao.findAssignedGroups().stream()
                .collect(Collectors.toMap(AccessReviewDao.GroupMembers::code, AccessReviewDao.GroupMembers::name));
        if (!names.keySet().containsAll(groups)) throw invalid("고른 그룹에 지금 배정된 사람이 없습니다. 그룹을 다시 골라 주세요.");
        String departmentId = request.departmentId() == null || request.departmentId().isBlank() ? null : request.departmentId();
        String department = departmentId == null ? "모든 부서" : authorizationDao.findDepartments().stream()
                .filter(choice -> choice.id().equals(departmentId)).map(DepartmentChoice::name).findFirst()
                .orElseThrow(() -> invalid("없는 부서입니다. 부서를 다시 골라 주세요."));
        assertCopyable(dao.countAssignments(groups, departmentId), "그룹이나 부서를 줄여 주세요.");

        AccessReview review = reviews.saveAndFlush(AccessReview.start(AccessReviewType.AUTHRT, requireText(request.name(), 1, MAX_NAME_LENGTH, "점검 이름"),
                describeGroups(groups, names) + " · " + department, null, null, actorName(), nowSeconds()));
        int copied = dao.copyAssignments(review.getAcsChckSn(), groups, departmentId, actorLogin(), review.getChckBgngDt());
        if (copied == 0) throw invalid("고른 그룹과 부서에 점검할 배정이 없습니다.");
        assertCopyable(copied, "그룹이나 부서를 줄여 주세요.");
        return finishStart(review, copied);
    }

    @Transactional
    public AccessReviewDetail startPrivacyReview(StartPrivacyReview request) {
        assertCanChange();
        assertCanSeePrivacy();
        LocalDate from = date(request.fromYmd()), to = date(request.toYmd());
        LocalDate today = ServiceTime.now().toLocalDate();
        if (from.isAfter(to)) throw invalid("기간의 첫날이 마지막 날보다 늦습니다.");
        if (!to.isBefore(today)) throw invalid("아직 끝나지 않은 날은 점검할 수 없습니다. 어제까지의 기간을 골라 주세요.");
        if (to.isAfter(from.plusMonths(MAX_MONTHS).minusDays(1))) throw invalid("한 번에 " + MAX_MONTHS + "개월까지 점검할 수 있습니다.");
        if (privacyLogMonths >= MIN_RETENTION_MONTHS && from.isBefore(today.minusMonths(privacyLogMonths).plusDays(1))) {
            throw invalid("조회 기록은 " + privacyLogMonths + "개월 동안 보관합니다. 그보다 앞선 기간은 점검할 수 없습니다.");
        }
        var inquiries = dao.countInquiries(from, to);
        assertCopyable(inquiries.size(), "기간을 줄여 주세요.");

        AccessReview review = reviews.saveAndFlush(AccessReview.start(AccessReviewType.PRIVACY, requireText(request.name(), 1, MAX_NAME_LENGTH, "점검 이름"),
                from + " ~ " + to, request.fromYmd(), request.toYmd(), actorName(), nowSeconds()));
        dao.copyInquiries(review.getAcsChckSn(), inquiries, actorLogin(), review.getChckBgngDt());
        return finishStart(review, inquiries.size());
    }

    private AccessReviewDetail finishStart(AccessReview review, int copied) {
        review.copied(copied);
        reviews.saveAndFlush(review);
        audit.recordMutation("ACCESS_REVIEW_START", review.getAcsChckSn().toString());
        return detail(review);
    }

    /**
     * 고른 줄을 같은 판정으로 적는다. 회수는 실제 배정을 거두고, 한 줄이라도 거둘 수 없으면 모두 저장하지 않는다.
     */
    @Transactional
    public AccessReviewDetail decide(long id, DecideAccessReview request) {
        assertCanChange();
        boolean revoking = request.decision() == AccessReviewDecision.REVOKE;
        // 배정을 바꾸는 다른 저장과 같은 차례로 잠근다. 점검을 먼저 잠그면 권한 잠금을 쥔 저장과 서로 기다릴 수 있다.
        if (revoking) {
            SecurityUtil.assertPermission("AUTHRT_READ");
            administration.lockAndAuthorize("AUTHRT_ASSIGN");
        }
        AccessReview review = openForChange(id, request.version());
        if (!request.decision().selectableFor(review.getChckSeCd())) throw invalid("이 점검에서 고를 수 없는 판정입니다.");
        Set<Long> selected = new TreeSet<>(request.targetIds());
        List<AccessReviewTarget> rows = targets.findSelected(id, selected);
        if (rows.size() != selected.size()) throw invalid("이 점검에 없는 줄이 있습니다. 목록을 다시 불러와 주세요.");
        if (rows.stream().anyMatch(target -> target.getJgmtCd() != null && target.getJgmtCd().settled())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "이미 회수한 줄은 판정을 바꿀 수 없습니다.");
        }
        boolean changing = rows.stream().anyMatch(target -> target.getJgmtCd() != null);
        String reason = request.decision().needsReason() || changing || hasText(request.reason())
                ? requireText(request.reason(), 2, 200, "사유") : null;

        Set<ReviewedAssignment> absent = Set.of();
        Set<ReviewedAssignment> changed = Set.of();
        if (review.getChckSeCd() == AccessReviewType.AUTHRT) {
            List<ReviewedAssignment> assignments = rows.stream().map(AccessReviewService::assignment).toList();
            if (revoking) absent = administration.revokeReviewed(id, assignments, reason);
            else changed = administration.changedAssignments(assignments);
        }
        LocalDateTime at = nowSeconds();
        for (AccessReviewTarget target : rows) {
            ReviewedAssignment assignment = assignment(target);
            target.decide(absent.contains(assignment) ? AccessReviewDecision.GONE : request.decision(), reason, changed.contains(assignment),
                    isMine(target), actorLogin(), at);
        }
        reviews.touch(review);
        targets.flush();
        audit.recordMutation("ACCESS_REVIEW_" + request.decision(), review.getAcsChckSn().toString());
        return detail(review);
    }

    /** 확인 필요로 둔 줄에 무엇을 확인하고 어떻게 했는지 적는다. */
    @Transactional
    public AccessReviewDetail recordAction(long id, long targetId, RecordAccessReviewAction request) {
        assertCanChange();
        AccessReview review = openForChange(id, request.version());
        AccessReviewTarget target = targets.findSelected(id, List.of(targetId)).stream().findFirst()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        if (target.getJgmtCd() != AccessReviewDecision.CHECK) throw invalid("확인 필요로 판정한 줄에만 조치를 적을 수 있습니다.");
        target.recordAction(requireText(request.action(), 2, 1000, "조치 내용"));
        reviews.touch(review);
        targets.flush();
        return detail(review);
    }

    @Transactional
    public AccessReviewDetail complete(long id, CompleteAccessReview request) {
        assertCanChange();
        AccessReview review = openForChange(id, request.version());
        List<AccessReviewTarget> rows = targets.findAllByAcsChckSnOrderByAcsChckTrgtSn(id);
        long unfinished = rows.stream().filter(AccessReviewTarget::unfinished).count();
        if (unfinished > 0) throw invalid("판정하지 않았거나 조치를 적지 않은 줄이 " + unfinished + "건 있습니다.");
        review.complete(requireText(request.opinion(), 2, 2000, "종합 의견"), actorName(), nowSeconds());
        review.seal(AccessReviewSeal.of(review, rows));
        reviews.saveAndFlush(review);
        audit.recordReferencedMutation("ACCESS_REVIEW_COMPLETE", review.getAcsChckSn().toString(), review.getHashVl());
        return detail(review);
    }

    /** 잘못 시작한 점검을 멈춘다. 이미 거둔 권한은 되돌리지 않는다. */
    @Transactional
    public AccessReviewDetail cancel(long id, CancelAccessReview request) {
        assertCanChange();
        AccessReview review = openForChange(id, request.version());
        review.cancel(requireText(request.reason(), 2, 200, "취소 사유"), nowSeconds());
        reviews.saveAndFlush(review);
        audit.recordMutation("ACCESS_REVIEW_CANCEL", review.getAcsChckSn().toString());
        return detail(review);
    }

    /** 완료한 점검의 증적. 확인값을 다시 계산해 완료한 뒤 표가 바뀌지 않았는지 함께 알린다. */
    public AccessReviewEvidence evidence(long id) {
        AccessReview review = visible(reviews.findById(id).orElse(null));
        if (review.getChckSeCd() == AccessReviewType.PRIVACY) SecurityUtil.assertPermission("PRIVACY_EXPORT");
        if (review.getChckSttsCd() != AccessReviewStatus.DONE) throw invalid("완료한 점검만 증적을 받을 수 있습니다.");
        List<AccessReviewTarget> rows = targets.findAllByAcsChckSnOrderByAcsChckTrgtSn(id);
        return new AccessReviewEvidence(detail(review), review.getFrstRgtrId(), AccessReviewSeal.of(review, rows).equals(review.getHashVl()),
                rows.stream().map(AccessReviewService::row).toList());
    }

    private static void assertCanChange() {
        SecurityUtil.assertPermission("ACS_CHCK_READ");
        SecurityUtil.assertPermission("ACS_CHCK_UPDATE");
    }

    private void assertCanSeePrivacy() {
        SecurityUtil.assertPermission("PRIVACY_READ");
        if (SecurityUtil.isInSystemGroup()) throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
    }

    private Set<AccessReviewType> visibleTypes() {
        SecurityUtil.assertPermission("ACS_CHCK_READ");
        Set<AccessReviewType> types = EnumSet.of(AccessReviewType.AUTHRT);
        if (SecurityUtil.hasPermission("PRIVACY_READ") && !SecurityUtil.isInSystemGroup()) types.add(AccessReviewType.PRIVACY);
        return types;
    }

    private AccessReview visible(AccessReview review) {
        Set<AccessReviewType> types = visibleTypes();
        if (review == null || !types.contains(review.getChckSeCd())) throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        return review;
    }

    /** 점검을 잠그고, 진행 중이며 화면이 읽은 뒤로 바뀌지 않았는지 본다. */
    private AccessReview openForChange(long id, Integer version) {
        AccessReview review = visible(reviews.findByIdForUpdate(id).orElse(null));
        if (!review.open()) throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "이미 끝난 점검입니다. 화면을 새로 고쳐 주세요.");
        if (!review.getVersion().equals(version)) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION, "다른 사람이 이 점검을 먼저 저장했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.");
        }
        return review;
    }

    private static ReviewedAssignment assignment(AccessReviewTarget target) {
        return new ReviewedAssignment(target.getScrtyDcsnTrgtId(), target.getAuthrtCd(), Objects.requireNonNullElse(target.getAuthrtChgHstrySn(), 0L));
    }

    private static boolean isMine(AccessReviewTarget target) {
        return target.getUserId().equals(actorLogin());
    }

    private Map<Long, List<DecisionCount>> countDecisions(List<Long> ids) {
        return ids.isEmpty() ? Map.of() : targets.countDecisions(ids).stream().collect(Collectors.groupingBy(DecisionCount::acsChckSn));
    }

    private AccessReviewDetail detail(AccessReview review) {
        List<DecisionCount> counts = countDecisions(List.of(review.getAcsChckSn())).getOrDefault(review.getAcsChckSn(), List.of());
        return new AccessReviewDetail(summary(review, counts), review.getSnthsJgmtCn(), review.getRtrcnRsn(), review.getHashVl(), review.getVersion());
    }

    private static AccessReviewSummary summary(AccessReview review, List<DecisionCount> counts) {
        Map<AccessReviewDecision, Long> byDecision = new EnumMap<>(AccessReviewDecision.class);
        long undecided = 0, withoutAction = 0, self = 0;
        for (DecisionCount count : counts) {
            if (count.decision() == null) undecided = count.count();
            else byDecision.put(count.decision(), count.count());
            withoutAction += count.withoutAction();
            self += count.self();
        }
        Function<AccessReviewDecision, Long> of = decision -> byDecision.getOrDefault(decision, 0L);
        return new AccessReviewSummary(review.getAcsChckSn(), review.getChckNm(), review.getChckSeCd(), review.getChckSttsCd(), review.getChckCrtrCn(),
                review.getTrgtNocs(), review.getChckBgngDt(), review.getChckCmptnDt(), review.getRtrcnDt(), review.getChckPicNm(),
                new AccessReviewCounts(undecided, of.apply(AccessReviewDecision.KEEP), of.apply(AccessReviewDecision.REVOKE),
                        of.apply(AccessReviewDecision.GONE), of.apply(AccessReviewDecision.CLEAR), of.apply(AccessReviewDecision.CHECK), withoutAction, self));
    }

    private static AccessReviewTargetRow row(AccessReviewTarget target) {
        return new AccessReviewTargetRow(target.getAcsChckTrgtSn(), target.getUserId(), target.getUserNm(), target.getOgnzNm(), target.getUserSttsCd(),
                target.getLastLgnDt(), target.getAuthrtCd(), target.getAuthrtNm(), target.getAuthrtEndYmd(), target.getInqNocs(), target.getDwnldCnt(),
                target.getEtcNocs(), target.getOvtmInqNocs(), target.getJgmtCd(), target.getJgmtCn(), target.getJgmtDt(), target.getJgmtUserId(),
                "Y".equals(target.getOnslfYn()), "Y".equals(target.getChgYn()), target.getActnCn());
    }

    private static void assertCopyable(long count, String advice) {
        if (count > MAX_TARGETS) throw invalid("점검할 줄이 " + count + "건이라 한 번에 담을 수 있는 " + MAX_TARGETS + "건을 넘습니다. " + advice);
    }

    private static String describeGroups(Collection<String> groups, Map<String, String> names) {
        List<String> shown = new ArrayList<>();
        int length = 0;
        for (String code : groups) {
            String text = names.get(code) + "(" + code + ")";
            if (length + text.length() > MAX_SCOPE_LENGTH - 300) return String.join(", ", shown) + " 외 " + (groups.size() - shown.size()) + "개";
            shown.add(text);
            length += text.length() + 2;
        }
        return String.join(", ", shown);
    }

    private static String requireText(String value, int min, int max, String label) {
        String text = value == null ? "" : value.strip();
        if (text.length() < min || text.length() > max) throw invalid(label + "을(를) " + min + "자에서 " + max + "자까지 적어 주세요.");
        return text;
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    private static LocalDate date(String ymd) {
        return LocalDate.parse(Ymd.compact(ymd), DateTimeFormatter.BASIC_ISO_DATE);
    }

    /** 확인값이 DB 를 거쳐도 같도록 초까지만 쓴다. */
    private static LocalDateTime nowSeconds() {
        return ServiceTime.now().truncatedTo(ChronoUnit.SECONDS);
    }

    private static String actorLogin() {
        return SecurityUtil.getCurrentLoginId().orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
    }

    /** 이름(로그인 ID). 이름은 겹치거나 바뀔 수 있어 로그인 ID 를 늘 함께 적는다. */
    private static String actorName() {
        String login = "(" + actorLogin() + ")";
        String name = SecurityUtil.getCurrentUserNm().orElse("");
        return name.substring(0, Math.min(name.length(), MAX_NAME_LENGTH - login.length())) + login;
    }

    private static BusinessException invalid(String message) {
        return new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, message);
    }
}
