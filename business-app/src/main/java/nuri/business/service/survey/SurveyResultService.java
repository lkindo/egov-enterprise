package nuri.business.service.survey;

import jakarta.persistence.EntityManager;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.survey.*;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.survey.dto.SurveyResponseSubmitDto;
import nuri.business.service.survey.dto.SurveyResultDto;
import nuri.business.service.survey.dto.SurveyStatsDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import org.hibernate.dialect.PostgreSQLDialect;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

/** 설문 응답(`tb_srvy_rslt`) 서비스 — 제출·관리 조회·제출 취소·문항별 분포 집계. */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class SurveyResultService {

    private final SurveyResultRepository resultRepository;
    private final SurveyQuestionRepository questionRepository;
    private final SurveyArticleRepository articleRepository;
    private final SurveyInfoRepository infoRepository;
    private final UserRepository userRepository;
    private final EntityManager entityManager;
    private final JdbcTemplate jdbc;
    private final VendorSqlDialect vendorSql;
    private static final int SUBMISSION_NAMESPACE = 0x53525659; // SRVY

    /**
     * 응답 목록(관리). 설문(선택)과 응답자명 부분일치(선택)로 좁힌다. 설문으로 좁히는 데 설문 열람 권한을 더 묻지 않는다 —
     * 응답 열람 권한은 이미 모든 설문의 응답을 본다.
     */
    public Page<SurveyResultDto> getResponseList(Long srvySn, String keyword, Pageable pageable) {
        SecurityUtil.assertPermission("SURVEY_RSP_READ");
        Page<SurveyResult> page = resultRepository.searchResponses(srvySn, keyword == null ? "" : keyword,
                SurveyPageSort.newestFirst(pageable, "srvyRspnsSn"));
        ArticleLookup articles = selectedArticles(page.getContent());
        Map<Long, String> titles = surveyTitles(page.getContent());
        return page.map(result -> toResponseDto(result, articles, titles));
    }

    public SurveyResultDto getResponse(Long srvyRspnsSn) {
        SecurityUtil.assertPermission("SURVEY_RSP_READ");
        SurveyResult result = resultRepository.findById(Objects.requireNonNull(srvyRspnsSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        List<SurveyResult> one = List.of(result);
        return toResponseDto(result, selectedArticles(one), surveyTitles(one));
    }

    /** 한 페이지에 나온 설문의 제목을 한 번에 읽는다. 응답 행은 설문 번호만 갖는다. */
    private Map<Long, String> surveyTitles(List<SurveyResult> results) {
        List<Long> surveyIds = results.stream()
                .map(SurveyResult::getSrvySn)
                .filter(Objects::nonNull)
                .distinct()
                .toList();
        if (surveyIds.isEmpty()) {
            return Map.of();
        }
        Map<Long, String> titles = new LinkedHashMap<>();
        for (SurveyInfo survey : infoRepository.findAllById(surveyIds)) {
            if (survey.getSrvyTtl() != null) {
                titles.put(survey.getSrvySn(), survey.getSrvyTtl());
            }
        }
        return titles;
    }

    private record ArticleLookup(Map<Long, SurveyArticle> byId, Map<Long, String> labels) {
        static final ArticleLookup EMPTY = new ArticleLookup(Map.of(), Map.of());
    }

    /** 문항 내 이름이 같은 기존 선택 항목에 순번 표식을 붙여 응답·결과 화면에서 구별한다(단일 항목은 원문 유지). */
    static Map<Long, String> disambiguatedArticleLabels(Collection<List<SurveyArticle>> sortedByQuestion) {
        Map<Long, String> labels = new LinkedHashMap<>();
        for (List<SurveyArticle> siblings : sortedByQuestion) {
            Map<String, Long> trimmedCounts = siblings.stream()
                    .map(SurveyArticle::getArtclCn)
                    .map(SurveyService::normalizeArticleContent)
                    .filter(s -> !s.isEmpty())
                    .collect(Collectors.groupingBy(Function.identity(), Collectors.counting()));
            for (int i = 0; i < siblings.size(); i++) {
                SurveyArticle item = siblings.get(i);
                String raw = item.getArtclCn();
                String trimmed = SurveyService.normalizeArticleContent(raw);
                String label = !trimmed.isEmpty() && trimmedCounts.getOrDefault(trimmed, 0L) > 1
                        ? trimmed + " (항목 " + (i + 1) + ")"
                        : raw;
                labels.put(item.getSrvyArtclSn(), label);
            }
        }
        return labels;
    }

    /** 글 답이 없는 선택 응답(기타 답 포함)의 문항별 선택지를 페이지 단위로 일괄 조회해 동명 항목을 구별한다. */
    private ArticleLookup selectedArticles(List<SurveyResult> results) {
        List<Long> questionIds = results.stream()
                .filter(this::needsArticle)
                .map(SurveyResult::getSrvyQstnSn)
                .filter(Objects::nonNull)
                .distinct()
                .toList();
        if (questionIds.isEmpty()) {
            return ArticleLookup.EMPTY;
        }
        Map<Long, List<SurveyArticle>> siblingsByQuestion = articleRepository
                .findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(questionIds)
                .stream()
                .filter(article -> article.getSrvyQstnSn() != null)
                .sorted(SurveyService.ARTICLE_ORDER)
                .collect(Collectors.groupingBy(SurveyArticle::getSrvyQstnSn, LinkedHashMap::new, Collectors.toList()));
        Map<Long, SurveyArticle> byId = new LinkedHashMap<>();
        for (List<SurveyArticle> siblings : siblingsByQuestion.values()) {
            for (SurveyArticle article : siblings) {
                byId.put(article.getSrvyArtclSn(), article);
            }
        }
        return new ArticleLookup(byId, disambiguatedArticleLabels(siblingsByQuestion.values()));
    }

    /** 글 답이 저장된 행은 그 글이 답이라 항목을 찾지 않는다. */
    private boolean needsArticle(SurveyResult result) {
        return !StringUtils.hasText(result.getRspdntAnsCn());
    }

    /** 응답 내용 칸은 기타 답이 없는 선택 응답만 항목 내용으로 채운다 — 기타 답의 항목은 artclCn 으로 따로 싣는다. */
    private boolean needsChoiceContent(SurveyResult result) {
        return needsArticle(result) && !StringUtils.hasText(result.getEtcAnsCn());
    }

    private SurveyResultDto toResponseDto(SurveyResult result, ArticleLookup articles, Map<Long, String> titles) {
        String answer = result.getRspdntAnsCn();
        SurveyArticle article = result.getSrvyArtclSn() == null ? null : articles.byId().get(result.getSrvyArtclSn());
        // 저장된 식별자가 잘못 연결됐어도 다른 설문·문항의 내용을 응답 열람 권한으로 노출하지 않는다.
        boolean resolved = needsArticle(result) && article != null
                && result.getSrvySn() != null && result.getSrvySn().equals(article.getSrvySn())
                && result.getSrvyQstnSn() != null && result.getSrvyQstnSn().equals(article.getSrvyQstnSn());
        String articleContent = resolved ? articles.labels().getOrDefault(article.getSrvyArtclSn(), article.getArtclCn()) : null;
        if (resolved && needsChoiceContent(result)) {
            answer = articleContent;
        }
        return SurveyResultDto.from(result, answer, articleContent,
                result.getSrvySn() == null ? null : titles.get(result.getSrvySn()));
    }

    @Transactional
    public void deleteResponse(Long srvyRspnsSn) {
        throw new BusinessException(CommonErrorCode.INVALID_STATE,
                "답변 한 건 삭제는 지원하지 않습니다. 관리자 전체 제출 취소를 사용해 주세요.");
    }

    /** 답변 ID는 묶음을 찾는 앵커일 뿐, 이름이나 요청의 작성자로 묶지 않는다. */
    @Transactional
    public void cancelSubmission(Long srvyRspnsSn) {
        SecurityUtil.assertPermission("SURVEY_RSP_DELETE");
        SurveyResult anchor = resultRepository.findById(Objects.requireNonNull(srvyRspnsSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        SurveyInfo survey = infoRepository.findByIdForSubmission(anchor.getSrvySn())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        String author = anchor.getFrstRgtrId();
        if (!StringUtils.hasText(author)) throw ambiguousSubmission();
        // 취소 중 계정 삭제/로그인 ID 재사용을 막고, 과거 재사용 여부는 아래 생성 시각으로 보수적으로 판정한다.
        var user = userRepository.findByUserIdForUpdate(author).orElseThrow(SurveyResultService::ambiguousSubmission);
        List<SurveyResult> rows = resultRepository.findBySrvySnAndFrstRgtrId(survey.getSrvySn(), author);
        // 잠금 대기 중 다른 취소가 끝났다면 새 제출을 같은 작성자라는 이유로 지우지 않는다.
        if (rows.stream().noneMatch(row -> srvyRspnsSn.equals(row.getSrvyRspnsSn()))) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        if (user.getCrtDt() == null || rows.stream().anyMatch(row -> row.getCrtDt() == null
                || row.getCrtDt().isBefore(user.getCrtDt()))) {
            throw ambiguousSubmission();
        }
        assertSingleSubmission(survey, rows);
        resultRepository.deleteAll(rows);
        resultRepository.flush();
    }

    private void assertSingleSubmission(SurveyInfo survey, List<SurveyResult> rows) {
        Map<Long, SurveyQuestion> questions = questionRepository.findBySrvySnOrderByQstnSnAsc(survey.getSrvySn())
                .stream().collect(Collectors.toMap(SurveyQuestion::getSrvyQstnSn, Function.identity()));
        Map<Long, SurveyArticle> articles = articleRepository
                .findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(questions.keySet())
                .stream().collect(Collectors.toMap(SurveyArticle::getSrvyArtclSn, Function.identity()));
        Set<String> answers = new HashSet<>();
        Map<Long, Long> perQuestion = new LinkedHashMap<>();
        for (SurveyResult row : rows) {
            SurveyQuestion question = questions.get(row.getSrvyQstnSn());
            SurveyArticle article = articles.get(row.getSrvyArtclSn());
            if (question == null || article == null
                    || !Objects.equals(survey.getSrvyTmpltSn(), row.getSrvyTmpltSn())
                    || !Objects.equals(survey.getSrvySn(), article.getSrvySn())
                    || !Objects.equals(row.getSrvyQstnSn(), article.getSrvyQstnSn())
                    || !answers.add(row.getSrvyQstnSn() + ":" + row.getSrvyArtclSn())) {
                throw ambiguousSubmission();
            }
            long count = perQuestion.merge(row.getSrvyQstnSn(), 1L, Long::sum);
            if (count > SurveyService.effectiveMaxChoice(question.getMaxChcCnt())) throw ambiguousSubmission();
        }
        Set<Long> required = articles.values().stream().map(SurveyArticle::getSrvyQstnSn).collect(Collectors.toSet());
        if (!perQuestion.keySet().equals(required)) throw ambiguousSubmission();
    }

    private static BusinessException ambiguousSubmission() {
        return new BusinessException(CommonErrorCode.INVALID_STATE,
                "제출자 또는 전체 답변 묶음을 확인할 수 없어 취소할 수 없습니다. 이전 응답을 확인해 주세요.");
    }

    private record SubmissionCatalog(Map<Long, SurveyQuestion> questions,
                                     Map<Long, SurveyQuestionRepository.SubmissionOption> articles,
                                     Set<Long> answerableQuestions) {
    }

    /**
     * 설문 응답 제출. 답변 N건이 행 N개가 된다.
     *
     * <p>먼저 설문 행을 잠가 편집·취소를 막는다. PostgreSQL에서는 제출끼리 공유하고 같은 응답자만
     * 트랜잭션 잠금으로 직렬화한다. 대기 후 중복 조회가 앞선 커밋을 보도록 READ COMMITTED를 쓴다.
     *
     * <p><b>중복 제출 방어는 두 겹이다.</b>
     * <ol>
     *   <li>잠금 안의 {@code existsBySrvySnAndFrstRgtrId} — 다른 답안을 포함한 재제출을 막는다.</li>
     *   <li>{@code V2_44} 의 {@code uk_tb_srvy_rslt_answer}
     *       ({@code srvy_id, srvy_qstn_id, srvy_artcl_id, frst_rgtr_id}) — 동일 답변 행의 중복을
     *       DB 가 막는다.</li>
     * </ol>
     *
     * <p><b>⚠ {@code (srvy_id, frst_rgtr_id)} 유니크 인덱스로는 막을 수 없다.</b> 제출 1회가 답변 수만큼 행을 만들고
     * 그 행들이 전부 같은 {@code srvy_id}·{@code frst_rgtr_id} 를 가지므로, 그 조합에 UNIQUE 를 걸면 <b>정상 제출의
     * 2번째 답변부터 거부된다</b>. 온라인 투표(V2_4)는 1인 1행이라 그 방식이 통한다.
     *
     * <p>앵커는 이미 존재하는 설문 행이므로 개인정보를 보유한 응답자 테이블을 새로 쓰지 않는다.
     * 제출이 롤백되면 답변과 잠금이 함께 해제되어 이후 정상 제출이 가능하다.
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public int submitResponse(Long srvySn, SurveyResponseSubmitDto dto) {
        Objects.requireNonNull(srvySn);
        boolean shared = vendorSql != null && entityManager.getEntityManagerFactory()
                .unwrap(SessionFactoryImplementor.class).getJdbcServices().getDialect() instanceof PostgreSQLDialect;
        SurveyInfo survey = (shared ? infoRepository.findByIdForShare(srvySn) : infoRepository.findByIdForSubmission(srvySn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // 작성 중인 설문에는 응답하지 않는다 — 없는 설문과 같다.
        if (!survey.isReleased()) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        EntityVersions.assertCurrent(dto.srvyVersion(), survey.getVersion());
        assertWithinPeriod(survey);

        String submitter = SecurityUtil.getCurrentLoginId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.UNAUTHORIZED, "로그인이 필요합니다."));
        if (shared) {
            // 충돌은 서로 다른 응답자를 대기시킬 뿐이다. 실제 중복 판정은 원래의 설문 번호와 로그인 ID로 한다.
            vendorSql.lockForTransaction(jdbc, SUBMISSION_NAMESPACE, Objects.hash(srvySn, submitter),
                    Duration.ofSeconds(5));
        }
        if (resultRepository.existsBySrvySnAndFrstRgtrId(srvySn, submitter)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이미 응답한 설문입니다.");
        }

        // 제출된 문항·항목이 정말 이 설문의 것인지 확인한다. 확인하지 않으면 다른 설문의
        // 항목 ID 를 실어 보내 통계를 오염시킬 수 있다.
        SubmissionCatalog catalog = loadSubmissionCatalog(srvySn);
        validateAnswerUniquenessAndLimits(dto.answers(), catalog.questions());

        // 응답자 이름은 인증 주체에서 온다 — 요청 본문의 이름은 위조할 수 있어 쓰지 않는다.
        //   이름이 없는 계정만 로그인 ID 를 남긴다. 컬럼은 100자다.
        String respondentName = SecurityUtil.getCurrentUserNm().orElse(submitter);
        if (respondentName.length() > 100) {
            respondentName = respondentName.substring(0, 100);
        }

        List<SurveyResult> rows = buildResultRows(srvySn, dto.answers(), catalog, respondentName);
        assertAllQuestionsAnswered(dto.answers(), catalog);

        saveSubmission(rows, submitter);
        return rows.size();
    }

    /** IDENTITY 키를 돌려받을 필요가 없는 다문항 제출은 설문 잠금 안에서 한 묶음씩 저장한다. */
    private void saveSubmission(List<SurveyResult> rows, String submitter) {
        if (rows.size() <= 1) {
            resultRepository.saveAll(rows);
            return;
        }

        // HQL 일괄 쓰기는 JPA 감사 리스너를 거치지 않는다. 중복 검사와 같은 로그인 ID와 한국 시각을 쓴다.
        var now = ServiceTime.now();
        final int batchSize = 50;
        for (int offset = 0; offset < rows.size(); offset += batchSize) {
            var batch = rows.subList(offset, Math.min(offset + batchSize, rows.size()));
            var values = new java.util.StringJoiner(", ");
            for (int i = 0; i < batch.size(); i++) {
                values.add("(:survey, :template%d, :question%d, :article%d, :answer%d, :name, :etc%d, :actor, :actor, :now, :now)"
                        .formatted(i, i, i, i, i));
            }
            var insert = entityManager.unwrap(org.hibernate.Session.class).createMutationQuery("""
                    insert into SurveyResult (srvySn, srvyTmpltSn, srvyQstnSn, srvyArtclSn, rspdntAnsCn,
                        rspnsNm, etcAnsCn, frstRgtrId, lastMdfrId, crtDt, mdfcnDt) values
                    """ + values);
            insert.setParameter("survey", batch.getFirst().getSrvySn());
            insert.setParameter("name", batch.getFirst().getRspnsNm());
            insert.setParameter("actor", submitter);
            insert.setParameter("now", now);
            for (int i = 0; i < batch.size(); i++) {
                SurveyResult row = batch.get(i);
                insert.setParameter("template" + i, row.getSrvyTmpltSn());
                insert.setParameter("question" + i, row.getSrvyQstnSn());
                insert.setParameter("article" + i, row.getSrvyArtclSn());
                insert.setParameter("answer" + i, row.getRspdntAnsCn());
                insert.setParameter("etc" + i, row.getEtcAnsCn());
            }
            if (insert.executeUpdate() != batch.size()) {
                throw new IllegalStateException("Incomplete survey submission");
            }
        }
    }

    private SubmissionCatalog loadSubmissionCatalog(Long srvySn) {
        Map<Long, SurveyQuestion> questions = new LinkedHashMap<>();
        Map<Long, SurveyQuestionRepository.SubmissionOption> articles = new LinkedHashMap<>();
        Set<Long> answerableQuestions = new HashSet<>();
        for (var option : questionRepository.findSubmissionOptions(srvySn)) {
            Long questionId = option.question().getSrvyQstnSn();
            questions.put(questionId, option.question());
            if (option.articleId() != null) {
                articles.put(option.articleId(), option);
                answerableQuestions.add(questionId);
            }
        }
        return new SubmissionCatalog(questions, articles, answerableQuestions);
    }

    private void validateAnswerUniquenessAndLimits(List<SurveyResponseSubmitDto.Answer> answers,
                                                   Map<Long, SurveyQuestion> questions) {
        Set<String> seenAnswers = new HashSet<>();
        for (SurveyResponseSubmitDto.Answer a : answers) {
            if (!seenAnswers.add(a.srvyQstnSn() + ":" + a.srvyArtclSn())) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "동일한 항목을 중복 선택할 수 없습니다.");
            }
        }
        // 문항별 선택 수 검증: maxChcCnt 가 NULL·0·음수면 화면(SurveyDetailClient)과 같이 단일선택이다.
        Map<Long, Long> countsByQuestion = answers.stream()
                .collect(Collectors.groupingBy(SurveyResponseSubmitDto.Answer::srvyQstnSn, Collectors.counting()));
        for (Map.Entry<Long, Long> entry : countsByQuestion.entrySet()) {
            SurveyQuestion q = questions.get(entry.getKey());
            if (q == null) {
                continue; // 소속 문항 검증은 아래 저장 루프가 담당한다(같은 오류를 두 번 말하지 않는다).
            }
            int maxChoice = SurveyService.effectiveMaxChoice(q.getMaxChcCnt());
            if (entry.getValue() > maxChoice) {
                throw new BusinessException(
                        CommonErrorCode.INVALID_INPUT_VALUE,
                        "문항의 최대 선택 개수를 초과했습니다 (최대 " + maxChoice + "개): " + q.getQstnCn());
            }
        }
    }

    private List<SurveyResult> buildResultRows(Long srvySn, List<SurveyResponseSubmitDto.Answer> answers,
                                             SubmissionCatalog catalog, String respondentName) {
        List<SurveyResult> rows = new ArrayList<>();
        for (SurveyResponseSubmitDto.Answer a : answers) {
            SurveyQuestion q = catalog.questions().get(a.srvyQstnSn());
            if (q == null) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "해당 설문의 문항이 아닙니다: " + a.srvyQstnSn());
            }
            var artcl = catalog.articles().get(a.srvyArtclSn());
            if (artcl == null || !q.getSrvyQstnSn().equals(artcl.question().getSrvyQstnSn())) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "해당 문항의 항목이 아닙니다: " + a.srvyArtclSn());
            }
            // 객관식의 글 답은 거부하지 않고 저장하지 않는다(옛 호출자·시험 고정물 호환). 기타 답은 '기타' 항목에서만 받는다.
            boolean etcAnswer = a.etcAnsCn() != null && !a.etcAnsCn().isBlank();
            String writtenAnswer = q.isFreeText() ? a.rspdntAnsCn() : null;
            if (etcAnswer && (q.isFreeText() || !"Y".equals(artcl.etcAnsYn()))) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "기타 답은 '기타' 항목을 고를 때만 적을 수 있습니다: " + q.getQstnCn());
            }
            // 주관식은 답변 칸을 고르는 것이 아니라 그 칸에 글로 답한다 — 빈 답은 답하지 않은 것과 같다(전 문항 필수).
            if (q.isFreeText() && (a.rspdntAnsCn() == null || a.rspdntAnsCn().isBlank())) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "주관식 문항에 답을 적어 주세요: " + q.getQstnCn());
            }
            rows.add(SurveyResult.builder()
                    .srvySn(srvySn)
                    .srvyTmpltSn(q.getSrvyTmpltSn())
                    .srvyQstnSn(a.srvyQstnSn())
                    .srvyArtclSn(a.srvyArtclSn())
                    .rspdntAnsCn(writtenAnswer)
                    .rspnsNm(respondentName)
                    .etcAnsCn(a.etcAnsCn())
                    .build());
        }
        return rows;
    }

    private void assertAllQuestionsAnswered(List<SurveyResponseSubmitDto.Answer> answers, SubmissionCatalog catalog) {
        // 전 문항 응답이 필수다(소속 검증 뒤 — 남의 문항·항목은 먼저 그 사유로 거부한다).
        Set<Long> answeredQuestions = answers.stream()
                .map(SurveyResponseSubmitDto.Answer::srvyQstnSn)
                .collect(Collectors.toSet());
        List<String> unanswered = catalog.questions().values().stream()
                .filter(q -> catalog.answerableQuestions().contains(q.getSrvyQstnSn()))
                .filter(q -> !answeredQuestions.contains(q.getSrvyQstnSn()))
                .sorted(Comparator.comparing(SurveyQuestion::getQstnSn, Comparator.nullsLast(Comparator.naturalOrder())))
                .map(SurveyQuestion::getQstnCn)
                .toList();
        if (!unanswered.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "모든 문항에 답해 주세요. 답하지 않은 문항: " + String.join(", ", unanswered));
        }
    }

    /**
     * 설문 기간 밖의 응답을 막는다 — 시작 전·종료 후 응답은 통계를 오염시킨다. 투표({@code OnlinePollService.vote})도
     * 시작 전·종료 후 참여를 막지만, 아래의 8자리 형식 판정은 설문만 한다.
     *
     * <p>경계가 비어 있으면 그쪽은 열려 있다(시작일 없음 = 즉시, 종료일 없음 = 무기한). 값이 있는데
     * 8자리 날짜가 아니면 판정 불가이므로 <b>열지 않는다</b> — 화면의 {@code survey-status} 판정과 같다.
     */
    private void assertWithinPeriod(SurveyInfo survey) {
        String today = SurveyService.todaySeoulYmd();
        String begin = normalizeStorageYmd(survey.getSrvyBgngYmd());
        String end = normalizeStorageYmd(survey.getSrvyEndYmd());
        if (begin != null && today.compareTo(begin) < 0) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE,
                    "아직 시작되지 않은 설문입니다. " + displayYmd(begin) + "부터 응답할 수 있습니다.");
        }
        if (end != null && today.compareTo(end) > 0) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE,
                    "이미 종료된 설문입니다. (" + displayYmd(end) + " 종료)");
        }
    }

    /** 진행 중인 설문의 결과를 숨길 때의 안내. 화면은 이 거부(C012)를 오류가 아니라 안내로 보인다. */
    public static final String IN_PROGRESS_RESULTS_HIDDEN = "진행 중인 설문의 결과는 응답한 뒤나 설문이 끝난 뒤에 볼 수 있습니다.";

    /**
     * 진행 중인 설문의 결과를 아직 응답하지 않은 사람에게 숨긴다 — 응답 전에 분포를 보면 응답이 그쪽으로 쏠린다. 투표의 득표 은닉
     * ({@code OnlinePollService.hidesVoteCounts})과 같은 규칙이다: 설문 관리자(전체 열람·전체 수정)와 이미 응답한 사람은 보고, 시작 전·
     * 끝난 설문은 숨기지 않는다. 기간 값이 8자리 날짜가 아니면 판정할 수 없으므로 숨기지 않는다(응답 기간 검사와 달리 결과 열람을 막을
     * 이유가 되지 않는다).
     */
    private boolean hidesInProgressResults(SurveyInfo survey) {
        if (SecurityUtil.hasPermission("SURVEY_READ_ALL")
                || SecurityUtil.hasPermission("SURVEY_UPDATE_ALL")) {
            return false;
        }
        String begin = storageYmdOrBlank(survey.getSrvyBgngYmd());
        String end = storageYmdOrBlank(survey.getSrvyEndYmd());
        if (begin == null || end == null) {
            return false;
        }
        String today = SurveyService.todaySeoulYmd();
        boolean inProgress = (begin.isEmpty() || today.compareTo(begin) >= 0) && (end.isEmpty() || today.compareTo(end) <= 0);
        if (!inProgress) {
            return false;
        }
        return SecurityUtil.getCurrentLoginId()
                .map(loginId -> !resultRepository.existsBySrvySnAndFrstRgtrId(survey.getSrvySn(), loginId))
                .orElse(true);
    }

    /** 저장된 날짜를 8자리로 바꾼다. 비어 있으면 빈 문자열(열린 경계), 8자리 날짜가 아니면 null(판정 불가)이다. */
    private static String storageYmdOrBlank(String value) {
        if (value == null || value.isBlank()) {
            return "";
        }
        String digits = value.replace("-", "").trim();
        return digits.matches("\\d{8}") ? digits : null;
    }

    private static String normalizeStorageYmd(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String digits = value.replace("-", "").trim();
        if (!digits.matches("\\d{8}")) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE,
                    "설문 기간 정보를 확인할 수 없어 응답할 수 없습니다.");
        }
        return digits;
    }

    private static String displayYmd(String ymd) {
        return ymd.substring(0, 4) + "-" + ymd.substring(4, 6) + "-" + ymd.substring(6, 8);
    }

    /**
     * 문항별 항목 응답 분포.
     *
     * <p>응답이 0건인 항목도 0% 행으로 내보낸다 — 화면이 "아무도 고르지 않은 선택지" 를
     * 보여줘야 분포를 읽을 수 있기 때문이다. 집계는 group by 로 끝내고(N+1 회피),
     * 비율은 <b>그 문항에 응답한 사람 수</b>로 나눈다(설문 전체가 아니다 — 문항마다 응답 수가 다르다).
     *
     * <p>문항의 선택 합계를 분모로 쓰지 않는다 — 복수선택 문항에서 응답자 10명이 두 개씩 고르면 합계가 20 이라,
     * 10명 모두 고른 항목도 50% 로 보인다. 단일선택이면 두 분모는 같다.
     */
    // 두 집계 사이에 제출·취소가 커밋되어도 분자와 분모는 같은 시점의 응답에서 읽는다.
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<SurveyStatsDto> getStats(Long srvySn) {
        SurveyInfo survey = infoRepository.findById(Objects.requireNonNull(srvySn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // 작성 중인 설문은 설문을 고치는 사람에게만 보인다.
        if (!survey.isReleased() && !SecurityUtil.hasPermission("SURVEY_UPDATE_ALL")) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
        if (hidesInProgressResults(survey)) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, IN_PROGRESS_RESULTS_HIDDEN);
        }

        List<SurveyQuestion> questions = questionRepository.findBySrvySnOrderByQstnSnAsc(srvySn);
        if (questions.isEmpty()) {
            return List.of();
        }
        Map<Long, Long> countByArticle = resultRepository.countGroupedByArticle(srvySn).stream()
                .collect(Collectors.toMap(SurveyResultRepository.ArticleCount::getSrvyArtclSn,
                        SurveyResultRepository.ArticleCount::getCnt));

        Map<Long, Long> respondentsByQuestion = resultRepository.countRespondentsGroupedByQuestion(srvySn).stream()
                .collect(Collectors.toMap(SurveyResultRepository.QuestionRespondentCount::getSrvyQstnSn,
                        SurveyResultRepository.QuestionRespondentCount::getCnt));

        Map<Long, List<SurveyArticle>> articlesByQuestion = articleRepository
                .findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(
                        questions.stream().map(SurveyQuestion::getSrvyQstnSn).toList())
                .stream()
                .sorted(SurveyService.ARTICLE_ORDER)
                .collect(Collectors.groupingBy(SurveyArticle::getSrvyQstnSn, LinkedHashMap::new, Collectors.toList()));

        Map<Long, String> articleLabels = disambiguatedArticleLabels(articlesByQuestion.values());
        List<SurveyStatsDto> stats = new ArrayList<>();
        for (SurveyQuestion q : questions) {
            List<SurveyArticle> articles = articlesByQuestion.getOrDefault(q.getSrvyQstnSn(), List.of());
            long respondents = respondentsByQuestion.getOrDefault(q.getSrvyQstnSn(), 0L);
            for (SurveyArticle a : articles) {
                long count = countByArticle.getOrDefault(a.getSrvyArtclSn(), 0L);
                stats.add(SurveyStatsDto.builder()
                        .srvyQstnSn(q.getSrvyQstnSn())
                        .qstnCn(q.getQstnCn())
                        .qstnTypeCd(q.getQstnTypeCd())
                        .srvyArtclSn(a.getSrvyArtclSn())
                        .artclCn(articleLabels.getOrDefault(a.getSrvyArtclSn(), a.getArtclCn()))
                        .count(count)
                        .percentage(respondents == 0 ? 0.0
                                : Math.round(count * 1000.0 / respondents) / 10.0)
                        .respondentCount(respondents)
                        .build());
            }
        }
        return stats;
    }
}
