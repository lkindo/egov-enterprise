package nuri.business.service.survey;
import nuri.business.domain.survey.OnlinePollArticle;
import nuri.business.domain.survey.OnlinePollArticleRepository;
import nuri.business.domain.survey.OnlinePollManage;
import nuri.business.domain.survey.OnlinePollManageRepository;
import nuri.business.domain.survey.OnlinePollResult;
import nuri.business.domain.survey.OnlinePollResultRepository;
import nuri.business.domain.survey.exception.PollErrorCode;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.survey.dto.OnlinePollArticleDto;
import nuri.business.service.survey.dto.OnlinePollArticleMapper;
import nuri.business.service.survey.dto.OnlinePollManageDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.YmdPredicates;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.LikePatterns;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataIntegrityViolationException;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Predicate;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class OnlinePollService {

    private final OnlinePollManageRepository pollManageRepository;
    private final OnlinePollArticleRepository pollItemRepository;
    private final OnlinePollResultRepository pollResultRepository;
    private final OnlinePollArticleMapper onlinePollArticleMapper;

    /** 만족도 조사의 종류 코드 — 만족도 조사 관리 화면이 등록하는 값이다(001 일반 설문·002 투표). */
    public static final List<String> SATISFACTION_KIND_CODES = List.of("001", "002");
    private static final Set<String> POLL_STATUSES = Set.of("ACTIVE", "SCHEDULED", "CLOSED", "SUSPENDED");

    /**
     * 투표 목록. kind 가 SATISFACTION 이면 만족도 조사만, POLL 이면 온라인 투표만, 비면 전부다 — 두 관리 화면이 같은 표를
     * 쓰므로 kind 로 갈라 서로의 항목이 섞이지 않게 한다.
     */
    public Page<OnlinePollManageDto> getPollList(String keyword, String kind, Pageable request) {
        return getPollList(keyword, kind, null, request);
    }

    public Page<OnlinePollManageDto> getPollList(String keyword, String kind, String status, Pageable request) {
        String today = SurveyService.todaySeoulYmd();
        Page<OnlinePollManage> entities = loadPollPage(keyword, kind, status, today,
                SurveyPageSort.newestFirst(Objects.requireNonNull(request), "pollSn"));

        // from() 은 스칼라 필드만 채우고, 항목(pollArticles)은 OnlinePollArticleMapper 로 매핑한다.
        Page<OnlinePollManageDto> dtoPage = entities.map(entity -> {
            OnlinePollManageDto dto = OnlinePollManageDto.from(entity);
            if (entity.getPollArticles() != null) {
                dto.setPollArticles(entity.getPollArticles().stream()
                        .map(onlinePollArticleMapper::toDto)
                        .collect(Collectors.toList()));
            }
            return dto;
        });
        // 페이지 내 모든 항목의 투표수를 단일 배치 쿼리로 채운다(항목마다 count 하는 N+1 방지).
        List<OnlinePollArticleDto> allItems = dtoPage.getContent().stream()
                .map(OnlinePollManageDto::getPollArticles)
                .filter(Objects::nonNull)
                .flatMap(Collection::stream)
                .collect(Collectors.toList());
        applyItemVoteCounts(allItems);

        String currentLoginId = SecurityUtil.getCurrentLoginId().orElse(null);
        boolean isAdmin = SecurityUtil.hasPermission("POLL_READ_ALL");

        // hasVoted 는 '내가 참여했는가' 이므로 관리자에게도 사실대로 채운다. 관리자 여부는
        // 득표수 은닉에만 쓰인다 — 두 축을 묶으면 관리자의 hasVoted 가 항상 false 인 거짓이 된다.
        Set<Long> votedPollSns = findVotedPollSns(dtoPage.getContent(), currentLoginId);

        Map<Long, OnlinePollManage> entityByPollSn = new HashMap<>();
        entities.getContent().forEach(entity -> entityByPollSn.put(entity.getPollSn(), entity));

        for (OnlinePollManageDto dto : dtoPage.getContent()) {
            boolean hasVoted = votedPollSns.contains(dto.getPollSn());
            dto.setHasVoted(hasVoted);
            if (hidesVoteCounts(entityByPollSn.get(dto.getPollSn()), hasVoted, isAdmin, today)) {
                maskVoteCounts(dto.getPollArticles());
            }
        }

        return dtoPage;
    }

    private Page<OnlinePollManage> loadPollPage(String keyword, String kind, String status, String today, Pageable pageable) {
        String searchKeyword = (keyword == null) ? "" : keyword;
        if (kind != null && !kind.isBlank() && !"SATISFACTION".equals(kind) && !"POLL".equals(kind)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "종류 조건은 SATISFACTION 또는 POLL 이어야 합니다.");
        }
        String normalizedStatus = normalizePollStatus(status);
        boolean hasLikeWildcard = searchKeyword.indexOf('%') >= 0
                || searchKeyword.indexOf('_') >= 0
                || searchKeyword.indexOf('\\') >= 0;
        if (normalizedStatus == null && !hasLikeWildcard) {
            if (kind != null && !kind.isBlank()) {
                return pollManageRepository.findByKind("SATISFACTION".equals(kind), SATISFACTION_KIND_CODES, searchKeyword, pageable);
            }
            return searchKeyword.isEmpty()
                    ? pollManageRepository.findAll(pageable)
                    : pollManageRepository.findByPollNmContaining(searchKeyword, pageable);
        }
        String normalizedKind = (kind != null && !kind.isBlank()) ? kind : null;
        return pollManageRepository.findAll(
                buildPollSpec(searchKeyword, normalizedKind, normalizedStatus, today), pageable);
    }

    private static String normalizePollStatus(String status) {
        if (status == null || status.isBlank()) {
            return null;
        }
        String normalized = status.trim().toUpperCase(Locale.ROOT);
        if (!POLL_STATUSES.contains(normalized)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "상태 조건은 ACTIVE, SCHEDULED, CLOSED, SUSPENDED 중 하나여야 합니다.");
        }
        return normalized;
    }

    static Specification<OnlinePollManage> buildPollSpec(String keyword, String kind, String status, String today) {
        return (root, query, cb) -> {
            List<Predicate> predicates = new ArrayList<>();
            if ("SATISFACTION".equals(kind)) {
                predicates.add(root.get("pollKndCd").in(SATISFACTION_KIND_CODES));
            } else if ("POLL".equals(kind)) {
                predicates.add(cb.or(
                        cb.isNull(root.get("pollKndCd")),
                        cb.not(root.get("pollKndCd").in(SATISFACTION_KIND_CODES))));
            }
            if (keyword != null && !keyword.isEmpty()) {
                predicates.add(cb.like(cb.lower(root.get("pollNm")),
                        "%" + LikePatterns.literal(keyword.toLowerCase(Locale.ROOT)) + "%", LikePatterns.ESCAPE));
            }
            Expression<String> dsuse = root.get("pollDsuseYn");
            Expression<String> bgng = root.get("pollBgngYmd");
            Expression<String> end = root.get("pollEndYmd");
            if (status != null) {
                if ("SUSPENDED".equals(status)) {
                    predicates.add(cb.equal(dsuse, "Y"));
                } else {
                    predicates.add(cb.or(cb.isNull(dsuse), cb.notEqual(dsuse, "Y")));
                    predicates.add(YmdPredicates.isValid(cb, bgng));
                    predicates.add(YmdPredicates.isValid(cb, end));
                    switch (status) {
                        case "ACTIVE" -> {
                            predicates.add(cb.lessThanOrEqualTo(bgng, today));
                            predicates.add(cb.greaterThanOrEqualTo(end, today));
                        }
                        case "SCHEDULED" -> predicates.add(cb.greaterThan(bgng, today));
                        case "CLOSED" -> {
                            predicates.add(cb.lessThanOrEqualTo(bgng, today));
                            predicates.add(cb.lessThan(end, today));
                        }
                        default -> throw new IllegalStateException("Unexpected poll status: " + status);
                    }
                }
            }
            return cb.and(predicates.toArray(Predicate[]::new));
        };
    }

    private Set<Long> findVotedPollSns(List<OnlinePollManageDto> content, String currentLoginId) {
        if (currentLoginId == null) {
            return Set.of();
        }
        List<Long> pollSns = content.stream()
                .map(OnlinePollManageDto::getPollSn)
                .filter(Objects::nonNull)
                .collect(Collectors.toList());
        return pollSns.isEmpty() ? Set.of()
                : new HashSet<>(pollResultRepository.findVotedPollSnsByLoginId(pollSns, currentLoginId));
    }

    /** 항목별 투표수(pollIemCo)를 단일 배치 집계로 채운다. */
    private void applyItemVoteCounts(List<OnlinePollArticleDto> items) {
        if (items == null || items.isEmpty()) {
            return;
        }
        List<Long> artclSns = items.stream()
                .map(OnlinePollArticleDto::getPollArtclSn)
                .filter(Objects::nonNull)
                .collect(Collectors.toList());
        if (artclSns.isEmpty()) {
            return;
        }
        Map<Long, Long> countByArtcl = new HashMap<>();
        for (Object[] row : pollResultRepository.countByPollArtclSnIn(artclSns)) {
            countByArtcl.put((Long) row[0], (Long) row[1]);
        }
        items.forEach(item -> item.setPollIemCo(countByArtcl.getOrDefault(item.getPollArtclSn(), 0L)));
    }

    public OnlinePollManageDto getPoll(Long pollSn) {
        OnlinePollManage entity = pollManageRepository.findById(Objects.requireNonNull(pollSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        OnlinePollManageDto dto = OnlinePollManageDto.from(entity);

        boolean hasVoted = hasVoted(pollSn);
        dto.setHasVoted(hasVoted);

        List<OnlinePollArticleDto> items = loadPollItems(pollSn);
        if (hidesVoteCounts(entity, hasVoted, SecurityUtil.hasPermission("POLL_READ_ALL"), SurveyService.todaySeoulYmd())) {
            maskVoteCounts(items);
        }
        dto.setPollArticles(items);
        return dto;
    }

    @Transactional
    public Long insertPoll(OnlinePollManageDto dto) {
        SecurityUtil.assertPermission("POLL_CREATE");
        assertManagementReadPermissions();
        
        String beginDe = normalizeDate(dto.getPollBgngYmd());
        String endDe = normalizeDate(dto.getPollEndYmd());
        validatePollDates(beginDe, endDe);
        
        OnlinePollManage pollManage = OnlinePollManage.builder()
                .pollNm(truncateRequired(dto.getPollNm(), 100))
                .pollBgngYmd(beginDe)
                .pollEndYmd(endDe)
                .pollKndCd(truncate(dto.getPollKndCd(), 12))
                .pollDsuseYn(dto.getPollDsuseYn() != null ? dto.getPollDsuseYn() : "N")
                .pollAtmcDsuseYn(dto.getPollAtmcDsuseYn() != null ? dto.getPollAtmcDsuseYn() : "N")
                .pollArticles(new ArrayList<>())
                .build();

        String currentUserId = currentActorId();
        pollManage.setFrstRgtrId(currentUserId);

        if (dto.getPollArticles() != null) {
            for (OnlinePollArticleDto itemDto : dto.getPollArticles()) {
                OnlinePollArticle item = OnlinePollArticle.builder()
                        .pollManage(pollManage)
                        .pollArtclNm(pollArticleName(itemDto))
                        .build();
                item.setFrstRgtrId(currentUserId);
                pollManage.getPollArticles().add(item);
            }
        }

        pollManageRepository.save(pollManage);
        return pollManage.getPollSn();
    }

    @Transactional
    public void updatePoll(OnlinePollManageDto dto) {
        SecurityUtil.assertPermission("POLL_UPDATE");
        assertManagementReadPermissions();

        String beginDe = normalizeDate(dto.getPollBgngYmd());
        String endDe = normalizeDate(dto.getPollEndYmd());
        validatePollDates(beginDe, endDe);

        OnlinePollManage entity = pollManageRepository.findByIdForUpdate(Objects.requireNonNull(dto.getPollSn()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        
        /*
         * 폐기 여부(pollDsuseYn)와 자동폐기 여부(pollAtmcDsuseYn)는 **요청에 없으면 기존 값을 유지한다**(GAP-POLL-001).
         * 자동폐기 여부는 화면이 묻지 않아 늘 빠지고, 폐기 여부도 직접 API 호출에서 생략될 수 있는데, update 가 전체 치환이라
         * 그대로 넘기면 저장할 때마다 NULL 이 되어(CHECK IN ('Y','N') 는 NULL 을 통과) 폐기 투표가 다시 열리거나 자동폐기가 소실된다.
         *
         * ⚠ insert 와 같은 "null → N" 보정을 하면 안 된다 — 값을 생략한 저장마다 'Y' 가 'N' 으로 뒤집힌다.
         */
        String dsuseYn = dto.getPollDsuseYn() != null
                ? dto.getPollDsuseYn()
                : entity.getPollDsuseYn();
        String atmcDsuseYn = dto.getPollAtmcDsuseYn() != null
                ? dto.getPollAtmcDsuseYn()
                : entity.getPollAtmcDsuseYn();

        entity.update(truncateRequired(dto.getPollNm(), 100),
                beginDe, endDe,
                truncate(dto.getPollKndCd(), 12),
                dsuseYn, atmcDsuseYn);
        
        String currentUserId = currentActorId();
        entity.setLastMdfrId(currentUserId);

        if (dto.getPollArticles() != null) {
            updatePollArticles(entity, dto.getPollArticles(), currentUserId);
            // 문항 이름만 바뀌어도 상위 설문 엔티티의 @Version 이 증가하도록 수정 시각을 명시 갱신한다.
            entity.setMdfcnDt(ServiceTime.now());
        }
    }

    private void updatePollArticles(OnlinePollManage poll, List<OnlinePollArticleDto> incoming, String currentUserId) {
        List<OnlinePollArticle> existing = poll.getPollArticles();
        Map<Long, OnlinePollArticle> byId = existing.stream()
                .collect(Collectors.toMap(OnlinePollArticle::getPollArtclSn, item -> item));
        if (!existing.isEmpty() && !incoming.isEmpty() && incoming.stream().allMatch(item -> item.getPollArtclSn() == null)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "기존 투표 항목을 수정할 때는 항목 일련번호가 필요합니다.");
        }
        Set<Long> retained = new HashSet<>();
        Map<Long, String> names = new HashMap<>();
        for (OnlinePollArticleDto item : incoming) {
            Long id = item.getPollArtclSn();
            if ((item.getPollSn() != null && !Objects.equals(item.getPollSn(), poll.getPollSn()))
                    || (id != null && (!byId.containsKey(id) || !retained.add(id)))) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "투표 항목의 일련번호가 중복되거나 해당 투표에 속하지 않습니다.");
            }
            if (id != null) names.put(id, pollArticleName(item));
        }
        boolean changed = incoming.size() != existing.size() || existing.stream()
                .anyMatch(item -> !retained.contains(item.getPollArtclSn())
                        || !Objects.equals(item.getPollArtclNm(), names.get(item.getPollArtclSn())));
        if (!changed) return;
        // vote 도 같은 설문 행에 공유 잠금을 건다. 배타 잠금 안에서 첫 응답을 확인해야
        // 표가 없는 선택지를 바꾸거나 새 항목을 추가해도 동일한 응답 조건이 유지된다.
        if (pollResultRepository.existsByPollSn(poll.getPollSn())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "이미 응답이 있는 설문의 선택지는 추가·삭제하거나 변경할 수 없습니다.");
        }
        existing.removeIf(item -> !retained.contains(item.getPollArtclSn()));
        for (OnlinePollArticleDto item : incoming) {
            if (item.getPollArtclSn() != null) {
                OnlinePollArticle retainedItem = byId.get(item.getPollArtclSn());
                retainedItem.update(names.get(item.getPollArtclSn()));
                retainedItem.setLastMdfrId(currentUserId);
            } else {
                OnlinePollArticle added = OnlinePollArticle.builder().pollManage(poll).pollArtclNm(pollArticleName(item)).build();
                added.setFrstRgtrId(currentUserId);
                existing.add(added);
            }
        }
    }

    private static String pollArticleName(OnlinePollArticleDto item) {
        return truncateRequired(item.getPollArtclNm(), 100);
    }

    private static String currentActorId() {
        return truncateRequired(SecurityUtil.getCurrentLoginId().orElse("SYSTEM"), 20);
    }

    private static String truncate(String value, int maxLength) {
        return value == null || value.length() <= maxLength ? value : value.substring(0, maxLength);
    }

    private static String truncateRequired(String value, int maxLength) {
        return value.length() > maxLength ? value.substring(0, maxLength) : value;
    }

    @Transactional
    public void deletePoll(Long pollSn, Integer version) {
        SecurityUtil.assertPermission("POLL_DELETE");
        assertManagementReadPermissions();

        // 수정/투표와 같은 부모→자식 순서로 잠근다. 없는 ID 삭제는 no-op 이다.
        Optional<OnlinePollManage> poll = pollManageRepository.findByIdForUpdate(Objects.requireNonNull(pollSn));
        if (poll.isEmpty()) return;
        EntityVersions.assertCurrent(version, poll.get().getVersion());
        // 투표 결과를 먼저 지운다 — fk_tb_onln_poll_rslt_*(V2_6 도입, 현 정의 V2_67, NO ACTION) 때문에 결과가 있는 투표는
        // 그대로 지울 수 없다(항목은 pollArticles cascade 가 정리).
        pollResultRepository.deleteByPollSn(pollSn);
        pollManageRepository.deleteById(Objects.requireNonNull(pollSn));
    }

    /**
     * 항목 목록 공개 조회. <b>득표수 은닉이 여기에도 걸린다</b> — 사용자가 실제로 투표하는 화면
     * ({@code /admin/survey/polls/participate})이 항목을 읽는 경로가 바로 이 엔드포인트({@code GET /api/v1/polls/{pollSn}/items})다.
     */
    public List<OnlinePollArticleDto> getPollItemList(Long pollSn) {
        List<OnlinePollArticleDto> items = loadPollItems(pollSn);
        boolean hasVoted = hasVoted(pollSn);
        OnlinePollManage poll = pollManageRepository.findById(Objects.requireNonNull(pollSn)).orElse(null);
        if (hidesVoteCounts(poll, hasVoted, SecurityUtil.hasPermission("POLL_READ_ALL"), SurveyService.todaySeoulYmd())) {
            maskVoteCounts(items);
        }
        return items;
    }

    /** 은닉 없이 항목+득표수를 읽는 내부 로더. 공개 경로는 반드시 {@link #getPollItemList} 를 쓴다. */
    private List<OnlinePollArticleDto> loadPollItems(Long pollSn) {
        List<OnlinePollArticleDto> items = pollItemRepository.findByPollManagePollSn(Objects.requireNonNull(pollSn)).stream()
                .map(onlinePollArticleMapper::toDto)
                .collect(Collectors.toList());
        applyItemVoteCounts(items);
        return items;
    }

    /** 현재 인증 주체가 이 투표에 이미 참여했는가. 미인증이면 false. */
    private boolean hasVoted(Long pollSn) {
        return SecurityUtil.getCurrentLoginId()
                .map(loginId -> pollResultRepository.countByPollSnAndFrstRegisterId(pollSn, loginId) > 0)
                .orElse(false);
    }

    /**
     * [밴드웨건 효과 방지] 득표수를 숨길지 판정한다 — <b>진행 중</b>이고, 관리자가 아니며,
     * 아직 참여하지 않았을 때만 숨긴다.
     *
     * <p><b>종료·폐기·시작 전 투표는 숨기지 않는다.</b> 끝난 투표의 결과는 참여하지 않은 사람도
     * 볼 수 있어야 한다 — 여기서 숨기면 미참여자가 결과를 영영 못 보는 회귀가 된다.
     * 기간 판정은 {@link #vote} 와 같은 규칙·같은 시간대(Asia/Seoul)를 쓴다.
     *
     * @param poll 대상 투표(조회 실패 시 {@code null} — 판정 불가이므로 숨기지 않는다)
     */
    private boolean hidesVoteCounts(OnlinePollManage poll, boolean hasVoted, boolean isAdmin, String today) {
        if (isAdmin || hasVoted || poll == null) {
            return false;
        }
        if ("Y".equals(poll.getPollDsuseYn())) {
            return false;
        }
        boolean notStarted = poll.getPollBgngYmd() != null && poll.getPollBgngYmd().compareTo(today) > 0;
        boolean ended = poll.getPollEndYmd() != null && poll.getPollEndYmd().compareTo(today) < 0;
        return !notStarted && !ended;
    }

    /**
     * 득표수를 <b>{@code null}</b> 로 지운다 — 0 이 아니다.
     *
     * <p>0 은 "아무도 고르지 않았다" 는 사실 주장이라, 은닉을 0 으로 표현하면 화면이
     * 전원 0표라고 <b>거짓말</b>하게 된다(만족도 평균이 '평가 없음'을 0.0 이 아니라 null 로 두는 것과 같은 구분,
     * GAP-API-001). {@code null} 은 "말하지 않았다" 이며, 응답 zod 계약이
     * non-required 응답 필드를 nullable 로 받는다.
     */
    private void maskVoteCounts(List<OnlinePollArticleDto> items) {
        if (items == null) {
            return;
        }
        items.forEach(item -> item.setPollIemCo(null));
    }

    @Transactional
    public void vote(Long pollSn, Long pollArtclSn, String userId, Integer version) {
        OnlinePollManage poll = pollManageRepository.findByIdForShare(pollSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "투표를 찾을 수 없습니다."));

        // 편집과 같은 행을 잠근 뒤 대조해야 선택지 이름이 바뀐 표를 막을 수 있다.
        EntityVersions.assertCurrent(version, poll.getVersion());
        // 참여 화면이 '투표'라 오류도 '투표'라 부른다('설문'이라 하면 문항형 설문조사와 헷갈린다).
        if ("Y".equals(poll.getPollDsuseYn())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "종료되었거나 폐기된 투표입니다.");
        }

        // 과거 저장분에도 기간을 확인한다. 잘린 값은 문자열 순서만으로 개방할 수 없다.
        validatePollDates(poll.getPollBgngYmd(), poll.getPollEndYmd());
        String today = SurveyService.todaySeoulYmd();
        if (poll.getPollBgngYmd().compareTo(today) > 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "투표 시작 전입니다.");
        }
        if (poll.getPollEndYmd().compareTo(today) < 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이미 종료된 투표입니다.");
        }

        // 빠른 경로(fast-path): 이미 참여한 사용자면 굳이 INSERT 를 시도하지 않는다.
        // ⚠ 이 검사만으로는 동시 요청 경합(TOCTOU)을 막을 수 없다. 권위 있는 방어는 아래 유니크 제약(V2_4)이다.
        // 식별자 정합: userId 는 컨트롤러가 loginId(SecurityUtil.getCurrentLoginId())를 전달한다.
        // LoginUserAuditorAware 가 감사 컬럼(frstRgtrId)에 기록하는 값도 loginId 이므로,
        // 이 중복 검사와 DB 유니크 제약(V2_4)이 동일한 식별자를 기준으로 동작한다.
        if (!pollItemRepository.existsByPollArtclSnAndPollManagePollSn(pollArtclSn, pollSn)) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "투표 항목을 찾을 수 없습니다.");
        }

        if (pollResultRepository.countByPollSnAndFrstRegisterId(pollSn, userId) > 0) {
            throw new BusinessException(PollErrorCode.ALREADY_VOTED, "이미 참여한 투표입니다.");
        }

        OnlinePollResult result = OnlinePollResult.builder()
                .pollSn(pollSn)
                .pollArtclSn(pollArtclSn)
                .build();

        result.setFrstRgtrId(truncateRequired(userId, 20));

        // saveAndFlush 로 즉시 flush 하여 유니크 제약 위반을 이 트랜잭션 내부에서 잡는다.
        // (save 는 flush 를 커밋 시점까지 지연시켜 예외가 메서드 밖 커밋 단계에서 터진다 → catch 불가.)
        // 경합으로 pre-check 를 통과한 두 번째 INSERT 는 여기서 제약 위반 → 멱등하게 "이미 참여" 로 변환한다.
        // ⚠ 이중투표 유니크 제약 위반만 "이미 참여" 로 변환한다. value-too-long 등 다른 무결성 오류는
        //    그대로 전파하여 "이미 참여" 로 오분류·은폐하지 않는다.
        try {
            pollResultRepository.saveAndFlush(Objects.requireNonNull(result));
        } catch (DataIntegrityViolationException e) {
            if (isDuplicateVoteViolation(e)) {
                throw new BusinessException(PollErrorCode.ALREADY_VOTED, "이미 참여한 투표입니다.");
            }
            throw e;
        }
    }

    /** 예외 원인 체인에서 이중투표 유니크 제약({@code uk_tb_onln_poll_rslt_poll_voter}) 위반인지 식별한다. */
    private boolean isDuplicateVoteViolation(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            String msg = t.getMessage();
            if (msg != null && msg.toLowerCase(Locale.ROOT).contains("uk_tb_onln_poll_rslt_poll_voter")) {
                return true;
            }
        }
        return false;
    }

    private static void assertManagementReadPermissions() {
        SecurityUtil.assertPermission("POLL_READ");
        SecurityUtil.assertPermission("POLL_READ_ALL");
    }

    private static void validatePollDates(String beginDe, String endDe) {
        if (beginDe == null || endDe == null || beginDe.length() != 8 || endDe.length() != 8) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "시작일과 종료일을 모두 확인해 주세요.");
        }
        Ymd.validateCompatible(beginDe);
        Ymd.validateCompatible(endDe);
        if (beginDe.compareTo(endDe) > 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "시작일은 종료일보다 빨라야 합니다.");
        }
    }

    private String normalizeDate(String date) {
        if (date == null || date.isEmpty()) return null;
        return date.replace("-", "").replace(".", "").replace("/", "");
    }
}
