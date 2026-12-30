package nuri.business.service.survey;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.survey.*;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.survey.dto.SurveyArticleDto;
import nuri.business.service.survey.dto.SurveyArticleMapper;
import nuri.business.service.survey.dto.SurveyChildWriteResult;
import nuri.business.service.survey.dto.SurveyCopyRequest;
import nuri.business.service.survey.dto.SurveyInfoDto;
import nuri.business.service.survey.dto.SurveyInfoMapper;
import nuri.business.service.survey.dto.SurveyQuestionDto;
import nuri.business.service.survey.dto.SurveyQuestionMapper;
import nuri.business.service.survey.dto.SurveyTemplateDto;
import nuri.business.service.survey.dto.SurveyTemplateMapper;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.YmdPredicates;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.LikePatterns;
import org.jspecify.annotations.Nullable;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Subquery;
import java.util.ArrayList;
import java.util.Locale;
import java.util.Set;
import org.springframework.data.jpa.domain.Specification;
import java.util.function.Predicate;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class SurveyService {

    private static final ZoneId SEOUL_ZONE = ZoneId.of("Asia/Seoul");

    private static boolean isEdgeWhitespace(int codePoint) {
        return Character.isWhitespace(codePoint) || Character.isSpaceChar(codePoint) || codePoint == '\uFEFF';
    }

    /** JS `.trim()` 과 동일한 경계 공백(NBSP·전각 공백·BOM 포함) 제거. 정규식 대신 단일 선형 스캔을 쓴다. */
    static String normalizeArticleContent(@Nullable String value) {
        if (value == null || value.isEmpty()) {
            return "";
        }
        int start = 0;
        int end = value.length();
        while (start < end && isEdgeWhitespace(value.codePointAt(start))) {
            start += Character.charCount(value.codePointAt(start));
        }
        while (end > start && isEdgeWhitespace(value.codePointBefore(end))) {
            end -= Character.charCount(value.codePointBefore(end));
        }
        return value.substring(start, end);
    }

    private final SurveyTemplateRepository tmplatRepository;
    private final SurveyInfoRepository infoRepository;
    private final SurveyQuestionRepository qesitmRepository;
    private final SurveyArticleRepository iemRepository;
    private final SurveyResultRepository rsltRepository;
    private final SurveyRespondentRepository rspdntRepository;
    private final SurveyTemplateMapper surveyTemplateMapper;
    private final SurveyInfoMapper surveyInfoMapper;
    private final SurveyQuestionMapper surveyQuestionMapper;
    private final SurveyArticleMapper surveyArticleMapper;

    /**
     * 선택지 순서 — 순번, 순번이 비면 뒤, 같으면 등록 순(PK). DB 의 NULL 정렬은 벤더마다 달라(PostgreSQL·Oracle 은 뒤,
     * MySQL·SQL Server 는 앞) 저장소 정렬만 믿으면 순번이 빈 옛 선택지와 번호 있는 선택지가 섞인 문항의 순서가 벤더마다 갈리고, 다시
     * 매기면 그 차이가 저장된다. 조회·다시 매김·복사·통계가 이 한 규칙을 쓴다.
     */
    static final Comparator<SurveyArticle> ARTICLE_ORDER = Comparator
            .comparing(SurveyArticle::getArtclSn, Comparator.nullsLast(Comparator.<Long>naturalOrder()))
            .thenComparing(SurveyArticle::getSrvyArtclSn, Comparator.nullsLast(Comparator.<Long>naturalOrder()));

    // 설문 템플릿
    public Page<SurveyTemplateDto> getTmplatList(String keyword, Pageable pageable) {
        Pageable page = SurveyPageSort.newestFirst(Objects.requireNonNull(pageable), "srvyTmpltSn");
        if (keyword == null || keyword.isEmpty()) {
            return tmplatRepository.findAll(page).map(surveyTemplateMapper::toDto);
        }
        return tmplatRepository.findBySrvyTmpltTypeCdContaining(keyword, page)
                .map(surveyTemplateMapper::toDto);
    }

    public SurveyTemplateDto getTmplat(Long srvyTmpltSn) {
        return tmplatRepository.findById(Objects.requireNonNull(srvyTmpltSn))
                .map(surveyTemplateMapper::toDto)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional
    public Long insertTmplat(SurveyTemplateDto dto) {
        SecurityUtil.assertPermission("SURVEY_CREATE_ALL");
        SurveyTemplate template = Objects.requireNonNull(SurveyTemplate.builder()
                .srvyTmpltTypeCd(dto.getSrvyTmpltTypeCd())
                .srvyTmpltPathNm(dto.getSrvyTmpltPathNm())
                .srvyTmpltExpln(dto.getSrvyTmpltExpln())
                .build());
        tmplatRepository.save(template);
        return template.getSrvyTmpltSn();
    }

    @Transactional
    public void updateTmplat(SurveyTemplateDto dto) {
        SecurityUtil.assertPermission("SURVEY_UPDATE_ALL");
        SurveyTemplate entity = tmplatRepository.findById(Objects.requireNonNull(dto.getSrvyTmpltSn()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        entity.update(dto.getSrvyTmpltTypeCd(), dto.getSrvyTmpltPathNm(), dto.getSrvyTmpltExpln());
    }

    /**
     * 템플릿 삭제. 없는 번호는 404 이고, 이 템플릿으로 만든 설문이 있으면 외래 키의 사유 없는 409 대신 건수를 밝혀 거부한다.
     * 설문이 템플릿을 가리키므로 설문 건수를 말한다(문항·선택지·응답은 그 설문에 딸려 있다).
     */
    @Transactional
    public void deleteTmplat(Long srvyTmpltSn) {
        SecurityUtil.assertPermission("SURVEY_DELETE_ALL");
        Long id = Objects.requireNonNull(srvyTmpltSn);
        if (!tmplatRepository.existsById(id)) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        long surveys = infoRepository.countBySrvyTmpltSn(id);
        if (surveys > 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "이 템플릿으로 만든 설문이 " + surveys + "건 있어 삭제할 수 없습니다. 그 설문을 먼저 삭제하거나 다른 템플릿으로 바꿔 주세요.");
        }
        tmplatRepository.deleteById(id);
    }

    private static final Set<String> SURVEY_STATUSES = Set.of("ACTIVE", "SCHEDULED", "CLOSED", "DRAFT");

    // 설문 정보
    public Page<SurveyInfoDto> getSurveyList(String keyword, Pageable pageable) {
        return getSurveyList(keyword, null, null, pageable);
    }

    public Page<SurveyInfoDto> getSurveyList(String keyword, String status, Boolean responded, Pageable pageable) {
        // 작성 중인 설문은 설문을 고치는 사람(SURVEY_UPDATE_ALL)에게만 보인다.
        boolean editor = canEditSurveys();
        boolean noKeyword = keyword == null || keyword.isEmpty();
        Pageable page0 = SurveyPageSort.newestFirst(Objects.requireNonNull(pageable), "srvySn");
        String normalizedStatus = normalizeSurveyStatus(status);
        if (normalizedStatus == null && responded == null) {
            Page<SurveyInfoDto> page = (editor
                    ? (noKeyword ? infoRepository.findAll(page0) : infoRepository.findBySrvyTtlContaining(keyword, page0))
                    : (noKeyword ? infoRepository.findByRlsYn("Y", page0) : infoRepository.findByRlsYnAndSrvyTtlContaining("Y", keyword, page0)))
                    .map(surveyInfoMapper::toDto);
            markResponded(page.getContent());
            return page;
        }
        // H3: 작성 중(DRAFT) 설문은 비편집자에게 목록·건수 모두 비워 존재 여부를 드러내지 않는다.
        if (!editor && "DRAFT".equals(normalizedStatus)) {
            return Page.empty(page0);
        }
        Optional<String> loginId = SecurityUtil.getCurrentLoginId();
        if (Boolean.TRUE.equals(responded) && loginId.isEmpty()) {
            return Page.empty(page0);
        }
        String today = todaySeoulYmd();
        Specification<SurveyInfo> spec = buildSurveySpec(editor, noKeyword ? null : keyword,
                normalizedStatus, responded, loginId.orElse(null), today);
        Page<SurveyInfoDto> page = infoRepository.findAll(spec, page0).map(surveyInfoMapper::toDto);
        markResponded(page.getContent());
        return page;
    }

    private static String normalizeSurveyStatus(String status) {
        if (status == null || status.isBlank()) {
            return null;
        }
        String normalized = status.trim().toUpperCase(Locale.ROOT);
        if (!SURVEY_STATUSES.contains(normalized)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "상태 조건은 ACTIVE, SCHEDULED, CLOSED, DRAFT 중 하나여야 합니다.");
        }
        return normalized;
    }

    static Specification<SurveyInfo> buildSurveySpec(boolean editor, String keyword,
            String status, Boolean responded, String loginId, String today) {
        return (root, query, cb) -> {
            List<jakarta.persistence.criteria.Predicate> predicates = new ArrayList<>();
            if (!editor) {
                predicates.add(cb.equal(root.get("rlsYn"), "Y"));
            }
            if (keyword != null) {
                predicates.add(cb.like(root.get("srvyTtl"), "%" + LikePatterns.literal(keyword) + "%", LikePatterns.ESCAPE));
            }
            if (status != null) {
                Expression<String> bgng = root.get("srvyBgngYmd");
                Expression<String> end = root.get("srvyEndYmd");
                jakarta.persistence.criteria.Predicate openOrValidBgng = cb.or(
                        YmdPredicates.isBlank(cb, bgng),
                        cb.and(YmdPredicates.isValid(cb, bgng), cb.lessThanOrEqualTo(bgng, today)));
                jakarta.persistence.criteria.Predicate openOrValidEnd = cb.or(
                        YmdPredicates.isBlank(cb, end),
                        cb.and(YmdPredicates.isValid(cb, end), cb.greaterThanOrEqualTo(end, today)));
                switch (status) {
                    case "DRAFT" -> predicates.add(cb.equal(root.get("rlsYn"), "N"));
                    case "ACTIVE" -> {
                        predicates.add(cb.equal(root.get("rlsYn"), "Y"));
                        predicates.add(openOrValidBgng);
                        predicates.add(openOrValidEnd);
                    }
                    case "SCHEDULED" -> {
                        predicates.add(cb.equal(root.get("rlsYn"), "Y"));
                        predicates.add(YmdPredicates.isValid(cb, bgng));
                        predicates.add(cb.greaterThan(bgng, today));
                        predicates.add(cb.or(YmdPredicates.isBlank(cb, end), YmdPredicates.isValid(cb, end)));
                    }
                    case "CLOSED" -> {
                        predicates.add(cb.equal(root.get("rlsYn"), "Y"));
                        predicates.add(openOrValidBgng);
                        predicates.add(YmdPredicates.isValid(cb, end));
                        predicates.add(cb.lessThan(end, today));
                    }
                    default -> throw new IllegalStateException("Unexpected survey status: " + status);
                }
            }
            if (responded != null && loginId != null) {
                Subquery<Long> sub = Objects.requireNonNull(query).subquery(Long.class);
                var resultRoot = sub.from(SurveyResult.class);
                sub.select(resultRoot.get("srvySn"))
                        .where(cb.equal(resultRoot.get("srvySn"), root.get("srvySn")),
                                cb.equal(resultRoot.get("frstRgtrId"), loginId));
                predicates.add(responded ? cb.exists(sub) : cb.not(cb.exists(sub)));
            }
            return cb.and(predicates.toArray(jakarta.persistence.criteria.Predicate[]::new));
        };
    }

    /**
     * 목록에서도 이미 응답한 설문을 알린다. 판정 축은 제출 중복 검사와 같은 로그인 ID 이고, 한 페이지를 한 번의 조회로 채운다. 모르면 null 이다.
     */
    private void markResponded(List<SurveyInfoDto> surveys) {
        Optional<String> loginId = SecurityUtil.getCurrentLoginId();
        if (loginId.isEmpty() || surveys.isEmpty()) {
            return;
        }
        List<Long> srvySns = surveys.stream().map(SurveyInfoDto::getSrvySn).filter(Objects::nonNull).toList();
        Set<Long> responded = srvySns.isEmpty() ? Set.of()
                : new HashSet<>(rsltRepository.findRespondedSurveySns(loginId.get(), srvySns));
        surveys.forEach(dto -> dto.setResponded(responded.contains(dto.getSrvySn())));
    }

    /** 작성 중인 설문을 볼 수 있는 사람 — 설문을 고치는 권한자. */
    private static boolean canEditSurveys() {
        return SecurityUtil.hasPermission("SURVEY_UPDATE_ALL");
    }

    private SurveyInfo loadVisibleSurvey(Long srvySn) {
        SurveyInfo survey = infoRepository.findById(Objects.requireNonNull(srvySn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // 작성 중인 설문은 응답자에게 없는 설문과 같다(404).
        if (!survey.isReleased() && !canEditSurveys()) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        return survey;
    }

    static String todaySeoulYmd() {
        return LocalDate.now(SEOUL_ZONE).format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    public SurveyInfoDto getSurvey(Long srvySn) {
        SurveyInfo survey = loadVisibleSurvey(srvySn);
        SurveyInfoDto dto = surveyInfoMapper.toDto(survey);
        // 화면을 열 때 이미 응답했는지 알린다(다 고른 뒤 제출에서야 거부되지 않게). 판정 축은 제출 중복 검사와 같은
        //   로그인 ID 다.
        dto.setResponded(SecurityUtil.getCurrentLoginId()
                .map(loginId -> rsltRepository.existsBySrvySnAndFrstRgtrId(srvySn, loginId))
                .orElse(null));
        return dto;
    }

    @Transactional
    public Long insertSurvey(SurveyInfoDto dto) {
        SecurityUtil.assertPermission("SURVEY_CREATE_ALL");
        validateSurveyDates(dto.getSrvyBgngYmd(), dto.getSrvyEndYmd());
        if (!tmplatRepository.existsById(Objects.requireNonNull(dto.getSrvyTmpltSn()))) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        SurveyInfo survey = Objects.requireNonNull(SurveyInfo.builder()
                .srvyTtl(dto.getSrvyTtl())
                .srvyPrps(dto.getSrvyPrps())
                .srvyWrtGdCn(dto.getSrvyWrtGdCn())
                .srvyBgngYmd(dto.getSrvyBgngYmd())
                .srvyEndYmd(dto.getSrvyEndYmd())
                .srvyTrgt(dto.getSrvyTrgt())
                .srvyTmpltSn(dto.getSrvyTmpltSn())
                .build());
        infoRepository.save(survey);
        return survey.getSrvySn();
    }

    @Transactional
    public void updateSurvey(SurveyInfoDto dto) {
        SecurityUtil.assertPermission("SURVEY_UPDATE_ALL");
        validateSurveyDates(dto.getSrvyBgngYmd(), dto.getSrvyEndYmd());
        if (!tmplatRepository.existsById(Objects.requireNonNull(dto.getSrvyTmpltSn()))) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        SurveyInfo entity = lockSurvey(dto.getSrvySn());
        // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다(제목·기간·공개 전환 모두) — 덮지 않고 409.
        EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
        if (!Objects.equals(entity.getSrvyTmpltSn(), dto.getSrvyTmpltSn())
                && (qesitmRepository.existsBySrvySn(entity.getSrvySn())
                        || rspdntRepository.existsBySrvySn(entity.getSrvySn()))) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "문항 또는 응답자가 있는 설문의 템플릿은 변경할 수 없습니다.");
        }
        if ("Y".equals(dto.getRlsYn()) && !entity.isReleased()) {
            requireAnswerableQuestion(entity, option -> true);
        }
        entity.update(dto.getSrvyTtl(), dto.getSrvyPrps(), dto.getSrvyWrtGdCn(),
                dto.getSrvyBgngYmd(), dto.getSrvyEndYmd(), dto.getSrvyTrgt(), dto.getSrvyTmpltSn());
        // 공개 여부는 값이 올 때만 바꾼다 — 제목만 고치는 저장이 공개 상태를 되돌리지 않는다.
        if (dto.getRlsYn() != null) {
            entity.changeRelease("Y".equals(dto.getRlsYn()));
        }
    }

    /**
     * 설문을 문항·선택 항목까지 복제한다. 응답·응답자·결과는 복제하지 않는다 — 사본은 새 조사다.
     *
     * <p>제목과 기간은 요청에서 받는다({@link SurveyCopyRequest} — 원본 기간을 복사하면 같은 설문이 둘 열리고, 비우면
     * 무기한 열린다). 목적·작성 안내·대상·템플릿은 원본을 따른다. 문항 번호·선택 항목 번호·복수 선택 수는 그대로 둔다.
     * 기존 설문의 동명 선택 항목도 복제 시 원형대로 승계하며, 응답·조회·통계 화면이 순번 표식("(항목 N)")으로 구별한다.
     *
     * @return 사본의 설문 일련번호
     */
    @Transactional
    public Long copySurvey(Long srvySn, SurveyCopyRequest request) {
        SecurityUtil.assertPermission("SURVEY_CREATE_ALL");
        SurveyInfo source = lockSurvey(srvySn);
        validateSurveyDates(request.getSrvyBgngYmd(), request.getSrvyEndYmd());
        SurveyInfo copy = infoRepository.save(Objects.requireNonNull(SurveyInfo.builder()
                .srvyTtl(request.getSrvyTtl().trim())
                .srvyPrps(source.getSrvyPrps())
                .srvyWrtGdCn(source.getSrvyWrtGdCn())
                .srvyBgngYmd(request.getSrvyBgngYmd())
                .srvyEndYmd(request.getSrvyEndYmd())
                .srvyTrgt(source.getSrvyTrgt())
                .srvyTmpltSn(source.getSrvyTmpltSn())
                .build()));
        Long copySn = copy.getSrvySn();

        Map<Long, Long> copiedQuestionIds = new LinkedHashMap<>();
        for (SurveyQuestion question : qesitmRepository.findBySrvySnOrderByQstnSnAsc(srvySn)) {
            SurveyQuestion copied = qesitmRepository.save(Objects.requireNonNull(SurveyQuestion.builder()
                    .srvySn(copySn)
                    .qstnSn(question.getQstnSn())
                    .qstnTypeCd(question.getQstnTypeCd())
                    .qstnCn(question.getQstnCn())
                    .maxChcCnt(question.getMaxChcCnt())
                    .srvyTmpltSn(question.getSrvyTmpltSn())
                    .build()));
            copiedQuestionIds.put(question.getSrvyQstnSn(), copied.getSrvyQstnSn());
        }
        if (copiedQuestionIds.isEmpty()) {
            return copySn;
        }
        for (SurveyArticle article : iemRepository
                .findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(copiedQuestionIds.keySet())
                .stream().sorted(ARTICLE_ORDER).toList()) {
            iemRepository.save(Objects.requireNonNull(SurveyArticle.builder()
                    .srvyQstnSn(copiedQuestionIds.get(article.getSrvyQstnSn()))
                    .srvySn(copySn)
                    .artclSn(article.getArtclSn())
                    .artclCn(article.getArtclCn())
                    .etcAnsYn(article.getEtcAnsYn())
                    .srvyTmpltSn(article.getSrvyTmpltSn())
                    .build()));
        }
        return copySn;
    }

    @Transactional
    public void deleteSurvey(Long srvySn) {
        SecurityUtil.assertPermission("SURVEY_DELETE_ALL");
        lockSurvey(srvySn);
        // 설문 참조 FK(V2_6·V2_14 도입, 현 정의 V2_68, 모두 NO ACTION) 때문에 자식→부모 순으로 연쇄 정리한다.
        rsltRepository.deleteBySrvySn(srvySn);
        iemRepository.deleteBySrvySn(srvySn);
        qesitmRepository.deleteBySrvySn(srvySn);
        rspdntRepository.deleteBySrvySn(srvySn);
        infoRepository.deleteById(srvySn);
    }

    // 설문 문항
    public List<SurveyQuestionDto> getQuestionList(Long srvySn) {
        SurveyInfo survey = loadVisibleSurvey(srvySn);
        // 설문 버전을 문항보다 먼저 읽는다. 그 사이 다른 쓰기가 끝나면 내용이 버전보다 새로울 뿐이라 다음 쓰기가 409 로 안전하게 멈춘다
        // (반대 순서면 낡은 내용에 새 버전이 붙어 앞선 저장을 덮는다).
        Integer srvyVersion = survey.getVersion();
        List<SurveyQuestion> questions = qesitmRepository.findBySrvySnOrderByQstnSnAsc(srvySn);
        List<Long> qstnSns = questions.stream().map(SurveyQuestion::getSrvyQstnSn).collect(Collectors.toList());
        // 전 문항 항목을 단일 IN 조회 후 문항ID 로 그룹핑한다(문항마다 조회하는 N+1 방지).
        Map<Long, List<SurveyArticleDto>> itemsByQstn = qstnSns.isEmpty()
                ? Collections.emptyMap()
                : iemRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(qstnSns).stream()
                        .sorted(ARTICLE_ORDER)
                        .collect(Collectors.groupingBy(SurveyArticle::getSrvyQstnSn,
                                Collectors.mapping(item -> toArticleDto(item, srvyVersion), Collectors.toList())));
        return questions.stream()
                .map(q -> {
                    SurveyQuestionDto dto = surveyQuestionMapper.toDto(q);
                    dto.setItems(itemsByQstn.getOrDefault(q.getSrvyQstnSn(), Collections.emptyList()));
                    dto.setSrvyVersion(srvyVersion);
                    return dto;
                })
                .collect(Collectors.toList());
    }

    private SurveyArticleDto toArticleDto(SurveyArticle item, Integer srvyVersion) {
        SurveyArticleDto dto = surveyArticleMapper.toDto(item);
        dto.setSrvyVersion(srvyVersion);
        return dto;
    }

    public SurveyQuestionDto getQuestion(Long srvyQstnSn) {
        Long id = Objects.requireNonNull(srvyQstnSn);
        Integer srvyVersion = surveyVersionBeforeContent(infoRepository.findSurveyIdByQuestionId(id));
        SurveyQuestionDto dto = qesitmRepository.findById(id)
                .map(surveyQuestionMapper::toDto)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        dto.setSrvyVersion(srvyVersion);
        return dto;
    }

    /**
     * 하위 항목 조회에 싣는 설문 버전({@code srvyVersion} 은 필수다). 문항 목록과 같이 내용보다 먼저 읽는다 — 그 사이 다른 쓰기가 끝나면
     * 내용이 버전보다 새로울 뿐이라 그 버전으로 보낸 쓰기는 409 로 멈춘다.
     */
    private Integer surveyVersionBeforeContent(Optional<Long> srvySn) {
        return srvySn.flatMap(infoRepository::findById)
                .map(SurveyInfo::getVersion)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional
    public SurveyChildWriteResult insertQuestion(SurveyQuestionDto dto) {
        SecurityUtil.assertPermission("SURVEY_CREATE_ALL");
        SurveyInfo survey = lockSurvey(dto.getSrvySn());
        assertSurveyVersion(survey, dto.getSrvyVersion());
        assertNoResponses(survey.getSrvySn());
        // 순번은 서버가 이 설문의 가장 큰 순번 다음으로 매긴다 — '문항 수 + 1' 은 중간 문항을 지운 뒤 추가하면 마지막
        //   문항과 순번이 겹친다.
        long nextQstnSn = qesitmRepository.findBySrvySnOrderByQstnSnAsc(survey.getSrvySn()).stream()
                .map(SurveyQuestion::getQstnSn)
                .filter(Objects::nonNull)
                .mapToLong(Long::longValue)
                .max()
                .orElse(0L) + 1;
        SurveyQuestion question = Objects.requireNonNull(SurveyQuestion.builder()
                .srvySn(survey.getSrvySn())
                .qstnSn(nextQstnSn)
                .qstnTypeCd(dto.getQstnTypeCd())
                .qstnCn(dto.getQstnCn())
                .maxChcCnt(dto.getMaxChcCnt())
                .srvyTmpltSn(survey.getSrvyTmpltSn())
                .build());
        Integer srvyVersion = bumpSurvey(survey);
        qesitmRepository.save(question);
        ensureFreeTextArticle(question);
        return new SurveyChildWriteResult(question.getSrvyQstnSn(), srvyVersion);
    }

    /**
     * 주관식 문항에 답변 칸(항목)이 없으면 하나 만든다. 응답 결과의 항목 컬럼이 NOT NULL 이라 칸이 없으면 응답자가 답할 수 없고,
     * 필수 응답 판정에서도 빠져 그 질문이 조용히 건너뛰어진다.
     */
    private void ensureFreeTextArticle(SurveyQuestion question) {
        if (!question.isFreeText() || !iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(question.getSrvyQstnSn()).isEmpty()) {
            return;
        }
        iemRepository.save(Objects.requireNonNull(SurveyArticle.builder()
                .srvyQstnSn(question.getSrvyQstnSn())
                .srvySn(question.getSrvySn())
                .artclSn(1L)
                .artclCn(SurveyQuestion.FREE_TEXT_ARTICLE_CONTENT)
                .etcAnsYn("N")
                .srvyTmpltSn(question.getSrvyTmpltSn())
                .build()));
    }

    @Transactional
    public SurveyChildWriteResult updateQuestion(SurveyQuestionDto dto) {
        SecurityUtil.assertPermission("SURVEY_UPDATE_ALL");
        Locked<SurveyQuestion> locked = questionAfterSurveyLock(dto.getSrvyQstnSn());
        SurveyQuestion entity = locked.child();
        if (dto.getSrvySn() == null || !dto.getSrvySn().equals(entity.getSrvySn())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        assertSurveyVersion(locked.survey(), dto.getSrvyVersion());
        // 응답이 모인 뒤 문구·유형·선택 수를 바꾸면 이미 받은 응답이 다른 질문에 대한 답이 된다.
        //   순번(배치)만 바꾸는 것은 허용한다.
        boolean meaningChanged = !Objects.equals(entity.getQstnCn(), dto.getQstnCn())
                || !Objects.equals(entity.getQstnTypeCd(), dto.getQstnTypeCd())
                || effectiveMaxChoice(entity.getMaxChcCnt()) != effectiveMaxChoice(dto.getMaxChcCnt());
        if (meaningChanged) {
            assertNotAnswered(rsltRepository.countBySrvyQstnSn(entity.getSrvyQstnSn()), "문항");
        }
        Integer maxChcCnt = dto.getMaxChcCnt();
        if (!entity.isFreeText() && SurveyQuestion.TYPE_FREE_TEXT.equals(dto.getQstnTypeCd())) {
            if (iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(entity.getSrvyQstnSn()).size() > 1) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "주관식으로 바꾸려면 선택 항목을 하나 이하로 줄여 주세요.");
            }
            maxChcCnt = 1;
        }
        Long qstnSn = resolveQuestionOrder(entity, dto.getQstnSn());
        Integer srvyVersion = bumpSurvey(locked.survey());
        entity.update(qstnSn, dto.getQstnTypeCd(), dto.getQstnCn(), maxChcCnt);
        // 유형을 주관식으로 바꾸면 답변 칸이 있어야 한다 — 유형 변경은 응답이 없을 때만 지나온다(위 meaningChanged).
        ensureFreeTextArticle(entity);
        return new SurveyChildWriteResult(entity.getSrvyQstnSn(), srvyVersion);
    }

    /**
     * 수정 요청의 문항 순번. 비우면 그대로 둔다 — 화면은 null 을 떨어뜨려 보내므로(omitNulls), 그대로 쓰면 NOT NULL
     * 컬럼에 null 이 들어간다. 바꿀 때만 1 이상이어야 하고 같은 설문의 다른 문항과 겹치지 않아야 한다
     * (순번만 바꾸는 것은 응답 뒤에도 허용한다). 같은 값을 다시 보내는 것은 검사하지 않는다 — 이미 겹친 옛 문항의 내용 수정을 막지
     * 않는다. 설문 행을 잠근 뒤라({@link #questionAfterSurveyLock}) 등록·다른 수정과 겹쳐 같은 순번이 생기지 않는다.
     */
    private Long resolveQuestionOrder(SurveyQuestion entity, Long requested) {
        if (requested == null || requested.equals(entity.getQstnSn())) {
            return entity.getQstnSn();
        }
        if (requested <= 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "문항 순번은 1 이상이어야 합니다.");
        }
        boolean taken = qesitmRepository.findBySrvySnOrderByQstnSnAsc(entity.getSrvySn()).stream()
                .anyMatch(other -> !other.getSrvyQstnSn().equals(entity.getSrvyQstnSn())
                        && requested.equals(other.getQstnSn()));
        if (taken) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "같은 순번의 문항이 이미 있습니다. 다른 순번을 정해 주세요.");
        }
        return requested;
    }

    /** 응답 판정과 같은 규칙 — NULL·0·음수는 하나만 고른다(SurveyResultService#submitResponse). */
    static int effectiveMaxChoice(Integer maxChcCnt) {
        return maxChcCnt == null || maxChcCnt <= 0 ? 1 : maxChcCnt;
    }

    /** 응답이 있으면 문항을 더하는 길도 막혀 있다(assertNoResponses) — 안내는 그 경로와 같은 복제를 가리킨다. */
    private static void assertNotAnswered(long responseCount, String target) {
        if (responseCount > 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "응답 " + responseCount + "건이 있는 " + target + "의 문구와 선택 방식은 바꿀 수 없습니다. 설문을 복제해 새 차수로 만드세요.");
        }
    }

    @Transactional
    public SurveyChildWriteResult deleteQuestion(Long srvySn, Long srvyQstnSn, Integer srvyVersion) {
        SecurityUtil.assertPermission("SURVEY_DELETE_ALL");
        SurveyInfo survey = lockSurvey(srvySn);
        Objects.requireNonNull(srvyQstnSn);
        SurveyQuestion question = qesitmRepository.findById(srvyQstnSn)
                .filter(candidate -> srvySn.equals(candidate.getSrvySn()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        assertSurveyVersion(survey, srvyVersion);
        assertNoResponses(rsltRepository.countBySrvyQstnSn(question.getSrvyQstnSn()), "문항");
        if (survey.isReleased()) {
            requireAnswerableQuestion(survey, option -> !srvyQstnSn.equals(option.question().getSrvyQstnSn()));
        }
        Integer newVersion = bumpSurvey(survey);
        // 응답·항목을 먼저 지워 FK(fk_tb_srvy_artcl_tb_srvy_qstn·fk_tb_srvy_rslt_tb_srvy_qstn, 현 정의 V2_68) 순서를 지킨다.
        rsltRepository.deleteBySrvyQstnSn(question.getSrvyQstnSn());
        iemRepository.deleteBySrvyQstnSn(question.getSrvyQstnSn());
        qesitmRepository.deleteById(question.getSrvyQstnSn());
        return new SurveyChildWriteResult(question.getSrvyQstnSn(), newVersion);
    }

    // 설문 항목
    public List<SurveyArticleDto> getItemList(Long srvyQstnSn) {
        Long id = Objects.requireNonNull(srvyQstnSn);
        Optional<Long> srvySn = infoRepository.findSurveyIdByQuestionId(id);
        if (srvySn.isEmpty()) {
            return List.of(); // 없는 문항의 선택 항목은 빈 목록이다 — 버전을 실을 행이 없다.
        }
        Integer srvyVersion = surveyVersionBeforeContent(srvySn);
        return iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(id).stream()
                .sorted(ARTICLE_ORDER)
                .map(item -> toArticleDto(item, srvyVersion))
                .collect(Collectors.toList());
    }

    @Transactional
    public SurveyChildWriteResult insertItem(SurveyArticleDto dto) {
        SecurityUtil.assertPermission("SURVEY_CREATE_ALL");
        Locked<SurveyQuestion> locked = questionAfterSurveyLock(dto.getSrvyQstnSn());
        SurveyQuestion question = locked.child();
        assertSurveyVersion(locked.survey(), dto.getSrvyVersion());
        assertNoResponses(question.getSrvySn());
        List<SurveyArticle> existing = iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(question.getSrvyQstnSn())
                .stream().sorted(ARTICLE_ORDER).toList();
        // 주관식은 답변 칸 하나에 글로 답한다 — 칸을 더하면 응답 화면이 어느 칸에 답을 담을지 정할 수 없다.
        if (question.isFreeText() && !existing.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "주관식 문항에는 답변 칸이 하나만 있습니다. 선택지가 필요하면 객관식 문항으로 만들어 주세요.");
        }
        if (!question.isFreeText()) {
            assertUniqueArticleContent(existing, dto.getArtclCn(), null);
        }
        Integer srvyVersion = bumpSurvey(locked.survey());
        SurveyArticle item = Objects.requireNonNull(SurveyArticle.builder()
                .srvyQstnSn(question.getSrvyQstnSn())
                .srvySn(question.getSrvySn())
                .artclSn(nextArticleSn(existing))
                .artclCn(dto.getArtclCn())
                .etcAnsYn(dto.getEtcAnsYn() == null ? "N" : dto.getEtcAnsYn())
                .srvyTmpltSn(question.getSrvyTmpltSn())
                .build());
        iemRepository.save(item);
        return new SurveyChildWriteResult(item.getSrvyArtclSn(), srvyVersion);
    }

    @Transactional
    public SurveyChildWriteResult updateItem(SurveyArticleDto dto) {
        SecurityUtil.assertPermission("SURVEY_UPDATE_ALL");
        Locked<SurveyArticle> locked = itemAfterSurveyLock(dto.getSrvyArtclSn());
        SurveyArticle entity = locked.child();
        assertSurveyVersion(locked.survey(), dto.getSrvyVersion());
        // 응답이 모인 문항의 선택지 문구나 기타 자유응답 허용 여부를 바꾸면 이미 모인 답의 뜻이 달라진다.
        boolean nameChanged = !normalizeArticleContent(entity.getArtclCn())
                .equals(normalizeArticleContent(dto.getArtclCn()));
        boolean contentOrEtcChanged = !Objects.equals(entity.getArtclCn(), dto.getArtclCn())
                || (dto.getEtcAnsYn() != null && !Objects.equals(entity.getEtcAnsYn(), dto.getEtcAnsYn()));
        if (contentOrEtcChanged) {
            assertNotAnswered(rsltRepository.countBySrvyQstnSn(entity.getSrvyQstnSn()), "문항");
            if (nameChanged) {
                boolean freeText = qesitmRepository.findById(entity.getSrvyQstnSn()).map(SurveyQuestion::isFreeText).orElse(false);
                if (!freeText) {
                    List<SurveyArticle> siblings = iemRepository
                            .findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(entity.getSrvyQstnSn());
                    assertUniqueArticleContent(siblings, dto.getArtclCn(), entity.getSrvyArtclSn());
                }
            }
        }
        // 비어 온 순번·기타 여부는 지우지 않는다 — 화면은 null 을 떨어뜨려 보내므로(omit-nulls) 빠진 값은 '그대로' 다.
        Integer srvyVersion = bumpSurvey(locked.survey());
        entity.update(dto.getArtclSn() != null ? dto.getArtclSn() : entity.getArtclSn(), dto.getArtclCn(),
                dto.getEtcAnsYn() != null ? dto.getEtcAnsYn() : entity.getEtcAnsYn());
        return new SurveyChildWriteResult(entity.getSrvyArtclSn(), srvyVersion);
    }

    /** 같은 문항 안에 공백 제거 후 이름이 같은 선택 항목을 막는다 — 응답·결과 화면에서 선택지와 '기타' 답이 섞이지 않게 한다. */
    private static void assertUniqueArticleContent(List<SurveyArticle> existing, @Nullable String candidateContent,
                                                   @Nullable Long excludeArticleId) {
        String normalized = normalizeArticleContent(candidateContent);
        if (normalized.isEmpty()) {
            return;
        }
        boolean duplicate = existing.stream()
                .filter(item -> !Objects.equals(item.getSrvyArtclSn(), excludeArticleId))
                .map(SurveyArticle::getArtclCn)
                .map(SurveyService::normalizeArticleContent)
                .anyMatch(normalized::equals);
        if (duplicate) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "같은 문항에 동일한 이름의 선택 항목이 이미 있습니다. 다른 항목명을 입력해 주세요.");
        }
    }

    /**
     * 선택지 순번은 서버가 매긴다(문항 순번과 같은 규칙). 순번이 빈 옛 선택지가 있으면 조회와 같은 순서({@link #ARTICLE_ORDER} —
     * 순번 오름차순, 빈 순번은 뒤, 같으면 등록 순)대로 1부터 다시 매긴 뒤 그다음을 준다 — 새 선택지가 옛 선택지 앞에 끼지 않는다.
     * 응답이 모인 문항은 호출 전에 거부되므로 다시 매겨도 답의 뜻은 바뀌지 않는다(답은 순번이 아니라 선택지 식별자를 가리킨다).
     */
    private static long nextArticleSn(List<SurveyArticle> existing) {
        if (existing.stream().anyMatch(item -> item.getArtclSn() == null)) {
            long sn = 0;
            for (SurveyArticle item : existing) {
                item.update(++sn, item.getArtclCn(), item.getEtcAnsYn());
            }
            return sn + 1;
        }
        return existing.stream().mapToLong(SurveyArticle::getArtclSn).max().orElse(0L) + 1;
    }

    @Transactional
    public SurveyChildWriteResult deleteItem(Long srvyArtclSn, Integer srvyVersion) {
        SecurityUtil.assertPermission("SURVEY_DELETE_ALL");
        Locked<SurveyArticle> locked = itemAfterSurveyLock(srvyArtclSn);
        SurveyArticle item = locked.child();
        assertSurveyVersion(locked.survey(), srvyVersion);
        assertNoResponses(rsltRepository.countBySrvyArtclSn(item.getSrvyArtclSn()), "선택 항목");
        // 아무도 고르지 않은 선택지도 응답이 모인 문항에서는 지우지 않는다 — 응답자가 본 선택지 구성이 달라져 분포의 뜻이 바뀐다
        //   (선택지 문구를 못 바꾸는 것과 같은 기준이다).
        long answered = rsltRepository.countBySrvyQstnSn(item.getSrvyQstnSn());
        if (answered > 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "응답 " + answered + "건이 있는 문항의 선택 항목은 삭제할 수 없습니다. 선택지를 바꾸려면 설문을 복제해 새 차수로 만드세요.");
        }
        boolean freeText = qesitmRepository.findById(item.getSrvyQstnSn()).map(SurveyQuestion::isFreeText).orElse(false);
        if (freeText && iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(item.getSrvyQstnSn()).size() <= 1) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "주관식 문항의 답변 칸은 지울 수 없습니다. 문항이 필요 없으면 문항을 삭제해 주세요.");
        }
        if (locked.survey().isReleased()) {
            requireAnswerableQuestion(locked.survey(), option -> !srvyArtclSn.equals(option.articleId()));
        }
        Integer newVersion = bumpSurvey(locked.survey());
        // 항목의 응답을 먼저 지워 FK(fk_tb_srvy_rslt_tb_srvy_artcl, 현 정의 V2_68) 순서를 지킨다.
        rsltRepository.deleteBySrvyArtclSn(srvyArtclSn);
        iemRepository.deleteById(srvyArtclSn);
        return new SurveyChildWriteResult(srvyArtclSn, newVersion);
    }

    /** 제출과 같은 앵커를 먼저 잠근다. 모든 쓰기 경로는 설문 → 자식 순서를 지킨다. */
    private SurveyInfo lockSurvey(Long srvySn) {
        return infoRepository.findByIdForSubmission(Objects.requireNonNull(srvySn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    /**
     * 하위 항목(문항·선택 항목) 쓰기에서 설문을 잠그고 대상의 소속을 확인한 직후, 업무 검증보다 먼저 부른다. 화면이 읽은 설문 버전을
     * 잠근 설문의 버전과 대조한다(없으면 400, 다르면 409). 하위 항목에는 버전이 없어 설문 머리를 대조 단위로 쓴다 — 같은 설문을 두
     * 사람이 고칠 때 낡은 화면의 저장이 앞선 저장을 조용히 덮지 않는다. 업무 검증보다 앞서야 낡은 화면의 요청이 업무 규칙의 400
     * 대신 409 를 받아 화면이 다시 읽는다(예: 다른 관리자가 먼저 만든 답변 칸).
     */
    private static void assertSurveyVersion(SurveyInfo survey, Integer expectedVersion) {
        EntityVersions.assertCurrent(expectedVersion, survey.getVersion());
    }

    /** 제출과 같은 설문 잠금 안에서 변경 후 남을 답변 칸을 검사한다. 빈 문항은 제외한다. */
    private void requireAnswerableQuestion(SurveyInfo survey, Predicate<SurveyQuestionRepository.SubmissionOption> retained) {
        if (qesitmRepository.findSubmissionOptions(survey.getSrvySn()).stream()
                .noneMatch(option -> option.articleId() != null && retained.test(option))) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, survey.isReleased()
                    ? "응답할 수 있는 문항을 하나 이상 남기거나 공개를 중단한 뒤 삭제해 주세요."
                    : "응답할 수 있는 문항을 하나 이상 추가한 뒤 공개해 주세요.");
        }
    }

    /** 검증을 모두 지나 쓰기 직전에 설문 버전을 올리고 그 값을 돌려준다 — 거부되는 요청은 버전을 올리지 않는다. */
    private Integer bumpSurvey(SurveyInfo survey) {
        infoRepository.forceIncrementVersion(survey);
        return survey.getVersion();
    }

    /** 잠근 설문과 그 안의 하위 항목. */
    private record Locked<T>(SurveyInfo survey, T child) {
    }

    private Locked<SurveyQuestion> questionAfterSurveyLock(Long srvyQstnSn) {
        Long id = Objects.requireNonNull(srvyQstnSn);
        Long srvySn = infoRepository.findSurveyIdByQuestionId(id)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        SurveyInfo survey = lockSurvey(srvySn);
        // 잠금 대기 중 다른 편집이 커밋됐을 수 있으므로 Entity는 잠금 뒤에 처음 읽는다.
        return new Locked<>(survey, qesitmRepository.findById(id)
                .filter(question -> srvySn.equals(question.getSrvySn()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND)));
    }

    private Locked<SurveyArticle> itemAfterSurveyLock(Long srvyArtclSn) {
        Long id = Objects.requireNonNull(srvyArtclSn);
        Long srvySn = infoRepository.findSurveyIdByArticleId(id)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        SurveyInfo survey = lockSurvey(srvySn);
        return new Locked<>(survey, iemRepository.findById(id)
                .filter(item -> srvySn.equals(item.getSrvySn()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND)));
    }

    /**
     * 응답이 있는 문항·항목은 지우지 않는다 — 편집 중에 문항 하나를 지워 이미 모은 응답이 경고 없이 사라지면 안 된다.
     * 템플릿 변경이 문항·응답자가 있으면 막히는 것(updateSurvey)과 같은 기준이다. 응답 채로 정리하려면 설문 전체를 삭제한다(명시적 행위).
     * 응답이 없는 문항·항목의 선정리 경로는 그대로 두어 FK 순서를 유지한다.
     */
    private static void assertNoResponses(long responseCount, String target) {
        if (responseCount > 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "응답 " + responseCount + "건이 있는 " + target + "은(는) 삭제할 수 없습니다. 응답을 보존하려면 그대로 두고, 설문을 통째로 정리하려면 설문을 삭제하세요.");
        }
    }

    private void validateSurveyDates(String beginDe, String endDe) {
        if (beginDe != null && !beginDe.isEmpty() && endDe != null && !endDe.isEmpty()) {
            String start = beginDe.replace("-", "");
            String end = endDe.replace("-", "");
            if (start.compareTo(end) > 0) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "설문 시작일은 종료일보다 빨라야 합니다.");
            }
        }
    }

    /**
     * 응답이 모인 설문에는 문항·선택 항목을 더하지 않는다. 이미 낸 응답자에게는 새 문항의 답이 없어
     * 통계의 문항별 응답 수가 어긋나고, 모든 문항에 답해야 제출되는 규칙과도 맞지 않는다.
     */
    private void assertNoResponses(Long srvySn) {
        if (srvySn != null && rsltRepository.existsBySrvySn(srvySn)) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "응답이 있는 설문에는 문항이나 선택 항목을 더할 수 없습니다. 설문을 복제해 새 차수로 만드세요.");
        }
    }
}
