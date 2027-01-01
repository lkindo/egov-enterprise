package nuri.api.schema;

import nuri.business.core.harness.QueryCountInspector;
import nuri.business.domain.survey.SurveyResult;
import nuri.business.domain.survey.SurveyResultRepository;
import nuri.business.service.survey.SurveyResultService;
import nuri.business.service.survey.SurveyService;
import nuri.business.service.survey.dto.SurveyArticleDto;
import nuri.business.service.survey.dto.SurveyInfoDto;
import nuri.business.service.survey.dto.SurveyQuestionDto;
import nuri.business.service.survey.dto.SurveyResponseSubmitDto;
import nuri.business.service.survey.dto.SurveyResultDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.util.LikePatterns;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.security.service.CustomUserDetails;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.aopalliance.intercept.MethodInterceptor;
import org.springframework.aop.framework.Advised;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("schema-validation")
@SpringBootTest
@org.springframework.context.annotation.Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class SurveySubmissionConcurrencyIntegrationTest {
    @Autowired private SurveyResultService service;
    @Autowired private SurveyService editor;
    @Autowired private SurveyResultRepository results;
    @Autowired private EntityManager entityManager;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private DataSource dataSource;
    @Autowired private PlatformTransactionManager transactionManager;

    private long template;
    private long survey;
    private long firstQuestion;
    private long secondQuestion;
    private long firstArticle;
    private long secondArticle;
    private long thirdArticle;
    private long fourthArticle;
    private Long foreignSurvey;
    private List<String> measuredSql = List.of();
    private final List<String> cancellationUsers = new ArrayList<>();

    // [2026-10-01 결정 21] 새 설문은 작성 중(rls_yn='N')으로 시작하고 작성 중 설문 응답은 404 다 — 공개된 설문을 명시한다.
    @BeforeEach
    void prepareSurvey() {
        template = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_srvy_tmplt (srvy_tmplt_sn) VALUES (DEFAULT)", "srvy_tmplt_sn");
        survey = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_info (srvy_ttl, srvy_tmplt_sn, srvy_bgng_ymd, srvy_end_ymd, rls_yn)
                VALUES ('동시 제출 검증', ?, '20000101', '29991231', 'Y')
                """, "srvy_sn", template);
        firstQuestion = question(1);
        secondQuestion = question(2);
        firstArticle = article(firstQuestion, 1);
        secondArticle = article(firstQuestion, 2);
        thirdArticle = article(secondQuestion, 1);
        fourthArticle = article(secondQuestion, 2);
    }

    @AfterEach
    void removeOwnFixture() {
        SecurityContextHolder.clearContext();
        QueryCountInspector.clear();
        removeSurveyFixture(survey);
        if (foreignSurvey != null) removeSurveyFixture(foreignSurvey);
        jdbc.update("DELETE FROM tb_srvy_info WHERE srvy_tmplt_sn=?", template);
        jdbc.update("DELETE FROM tb_srvy_tmplt WHERE srvy_tmplt_sn=?", template);
        cancellationUsers.forEach(user -> jdbc.update("DELETE FROM tb_user_info WHERE user_id=?", user));
    }

    private void removeSurveyFixture(long surveyId) {
        jdbc.update("DELETE FROM tb_srvy_rslt WHERE srvy_sn=?", surveyId);
        jdbc.update("DELETE FROM tb_srvy_artcl WHERE srvy_sn=?", surveyId);
        jdbc.update("DELETE FROM tb_srvy_qstn WHERE srvy_sn=?", surveyId);
        jdbc.update("DELETE FROM tb_srvy_info WHERE srvy_sn=?", surveyId);
    }

    @Test
    void concurrentDifferentAnswersFromSameUserCommitExactlyOneCompleteSubmission() throws Exception {
        var ready = new CountDownLatch(2);
        try (var executor = Executors.newFixedThreadPool(2);
             var blocker = dataSource.getConnection()) {
            blocker.setAutoCommit(false);
            try (var statement = blocker.prepareStatement(VendorTestSql.rowLock("SELECT srvy_sn FROM tb_srvy_info WHERE srvy_sn=? FOR UPDATE"))) {
                statement.setLong(1, survey);
                statement.executeQuery().close();
            }
            var first = executor.submit(() -> submit(answers(false), "survey-submit-first", ready));
            var second = executor.submit(() -> submit(answers(true), "survey-submit-second", ready));
            try {
                assertThat(ready.await(15, TimeUnit.SECONDS)).isTrue();
                // 양쪽 요청이 실제 DB 잠금에서 대기할 때 해제한다. 임의 sleep으로 경합을 추정하지 않는다.
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                int waiting;
                do {
                    waiting = VendorTestSql.waitingSessions(jdbc, "survey-submit-%");
                    if (waiting < 2) Thread.sleep(20);
                } while (waiting < 2 && System.nanoTime() < deadline);
                assertThat(waiting).as("두 실제 트랜잭션의 잠금 경합").isEqualTo(2);
            } finally {
                blocker.rollback();
            }
            assertThat(List.of(first.get(20, TimeUnit.SECONDS), second.get(20, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder("saved", "duplicate");
        }
        List<Long> saved = jdbc.queryForList(
                "SELECT srvy_artcl_sn FROM tb_srvy_rslt WHERE srvy_sn=? ORDER BY srvy_artcl_sn", Long.class, survey);
        assertThat(saved).isIn(List.of(firstArticle, thirdArticle), List.of(secondArticle, fourthArticle));
        assertThat(jdbc.queryForObject("SELECT count(DISTINCT frst_rgtr_id) FROM tb_srvy_rslt WHERE srvy_sn=?", Integer.class, survey))
                .isEqualTo(1);
    }

    @Test
    void differentRespondentsCanCommitIndependentlyWhileEditorsRemainExcluded() throws Exception {
        var applied = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var pid = new AtomicInteger();
        String other = "survey-other-" + survey;
        try (var executor = Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> heldAction("survey-held-" + survey, () -> {
                assertThat(service.submitResponse(survey, answers(false))).isEqualTo(2);
                return "saved";
            }, applied, release, pid));
            java.util.concurrent.Future<String> second;
            try {
                awaitApplied(applied, first, "첫 응답이 커밋 전까지 잠금을 유지한다");
                second = executor.submit(() -> transactionAction(other, () -> {
                    authenticate("survey-other-user");
                    assertThat(service.submitResponse(survey, answers(true))).isEqualTo(2);
                    return "saved";
                }));
                if (VendorTestSql.isPostgresql(jdbc)) {
                    assertThat(second.get(5, TimeUnit.SECONDS)).isEqualTo("saved");
                    assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?",
                            Integer.class, survey)).isEqualTo(2);
                } else {
                    assertWaitingOnSurvey(other, pid.get());
                }
            } finally {
                release.countDown();
            }
            assertThat(first.get(10, TimeUnit.SECONDS)).isEqualTo("saved");
            assertThat(second.get(10, TimeUnit.SECONDS)).isEqualTo("saved");
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?",
                Integer.class, survey)).isEqualTo(4);
    }

    @Test
    void submissionReadsQuestionsAndChoicesInOneStatementUnderLock() {
        authenticate("survey-lock-user");
        var payload = answers(false);
        QueryCountInspector.start();
        try {
            assertThat(service.submitResponse(survey, payload)).isEqualTo(2);
            measuredSql = QueryCountInspector.getQueries();
        } finally {
            QueryCountInspector.clear();
        }
        assertThat(measuredSql.stream().map(sql -> sql.toLowerCase(Locale.ROOT))
                .filter(sql -> sql.contains("tb_srvy_qstn") || sql.contains("tb_srvy_artcl")))
                .singleElement().asString().contains("tb_srvy_qstn", "tb_srvy_artcl");
        assertThat(measuredSql.stream().map(sql -> sql.toLowerCase(Locale.ROOT))
                .filter(sql -> sql.contains("insert") && sql.contains("tb_srvy_rslt")).count())
                .as("두 답변도 한 번의 INSERT로 저장한다").isEqualTo(1);
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=? AND frst_rgtr_id=? AND last_mdfr_id=?
                  AND crt_dt IS NOT NULL AND mdfcn_dt IS NOT NULL
                """, Integer.class, survey, "survey-lock-user", "survey-lock-user")).isEqualTo(2);
    }

    @Test
    void largeSubmissionWritesFiftyAnswersWithOneInsertAndPreservesAuditing() {
        authenticate("survey-lock-user");
        var batch = new ArrayList<>(answers(false).answers());
        for (int order = 3; order <= 50; order++) {
            long id = question(order);
            batch.add(new SurveyResponseSubmitDto.Answer(id, article(id, 1), null, null));
        }
        var payload = new SurveyResponseSubmitDto(surveyVersion(), null, batch);
        QueryCountInspector.start();
        try {
            assertThat(service.submitResponse(survey, payload)).isEqualTo(50);
            measuredSql = QueryCountInspector.getQueries();
        } finally {
            QueryCountInspector.clear();
        }
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=? AND frst_rgtr_id=? AND last_mdfr_id=?
                  AND crt_dt IS NOT NULL AND mdfcn_dt IS NOT NULL
                """, Integer.class, survey, "survey-lock-user", "survey-lock-user")).isEqualTo(50);
        assertThat(measuredSql.stream().map(sql -> sql.toLowerCase(Locale.ROOT))
                .filter(sql -> sql.contains("insert") && sql.contains("tb_srvy_rslt")).count()).isEqualTo(1);
    }

    @Test
    void rollbackCoversBothBatchesAndTheSameRespondentCanRetry() {
        authenticate("survey-lock-user");
        var batch = new ArrayList<>(answers(false).answers());
        for (int order = 3; order <= 51; order++) {
            long id = question(order);
            batch.add(new SurveyResponseSubmitDto.Answer(id, article(id, 1), null, null));
        }
        var payload = new SurveyResponseSubmitDto(surveyVersion(), null, batch);
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            assertThat(service.submitResponse(survey, payload)).isEqualTo(51);
            status.setRollbackOnly();
        });
        String count = "SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?";
        assertThat(jdbc.queryForObject(count, Integer.class, survey)).isZero();
        assertThat(service.submitResponse(survey, payload)).isEqualTo(51);
        assertThat(jdbc.queryForObject(count, Integer.class, survey)).isEqualTo(51);
    }

    @Test
    void rolledBackSubmissionCanRetryAndOtherUserCanSubmitMultipleAnswers() {
        authenticate("survey-lock-user");
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            assertThat(service.submitResponse(survey, answers(false))).isEqualTo(2);
            status.setRollbackOnly();
        });
        assertThat(service.submitResponse(survey, answers(true))).isEqualTo(2);
        authenticate("survey-other-user");
        assertThat(service.submitResponse(survey, answers(false))).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?", Integer.class, survey)).isEqualTo(4);
    }

    /** 상태를 고르면 명세로, 안 고르면 다른 질의로 찾던 때에는 같은 검색어가 화면 조건에 따라 달리 나왔다. */
    @Test
    void surveyTitleSearchIgnoresCaseWithAndWithoutAStatusFilter() {
        jdbc.update("UPDATE tb_srvy_info SET srvy_ttl=? WHERE srvy_sn=?", "Alpha " + survey, survey);
        authenticateEditor();
        for (String status : new String[] {null, "ACTIVE"}) {
            assertThat(editor.getSurveyList("aLPHA " + survey, status, null, PageRequest.of(0, 10)).getContent())
                    .extracting(SurveyInfoDto::getSrvySn).containsExactly(survey);
        }
    }

    @Test
    void statisticsKeepOneSnapshotWhenASubmissionIsCancelled() {
        String author = cancellationUser("A");
        authenticate(author);
        service.submitResponse(survey, answers(false));
        long anchor = responseAnchor(author);
        authenticate(cancellationUser("B"));
        service.submitResponse(survey, answers(false));
        authenticateEditor();

        // 항목 집계를 읽은 직후 별도 트랜잭션에서 취소를 커밋해 두 집계 사이에 변경을 확정한다.
        var cancellation = new TransactionTemplate(transactionManager);
        cancellation.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        MethodInterceptor betweenCounts = invocation -> {
            Object value = invocation.proceed();
            if (invocation.getMethod().getName().equals("countGroupedByArticle")) {
                authenticateCancellation(author);
                try {
                    cancellation.executeWithoutResult(status -> service.cancelSubmission(anchor));
                } finally {
                    authenticateEditor();
                }
            }
            return value;
        };
        Advised repository = (Advised) results;
        repository.addAdvice(0, betweenCounts);
        try {
            var article = service.getStats(survey).stream()
                    .filter(row -> row.srvyArtclSn().equals(firstArticle)).findFirst().orElseThrow();
            assertThat(article.count()).isEqualTo(2);
            assertThat(article.respondentCount()).isEqualTo(2);
            assertThat(article.percentage()).isEqualTo(100.0);
        } finally {
            repository.removeAdvice(betweenCounts);
        }
        assertThat(answerCount(author)).isZero();
        assertThat(service.getStats(survey)).allMatch(row -> row.respondentCount() == 1);
    }

    enum Edit {
        QUESTION_TEXT, ARTICLE_TEXT, QUESTION_DELETE, ARTICLE_DELETE,
        QUESTION_ADD, ARTICLE_ADD, UNPUBLISH, SURVEY_DELETE
    }

    @ParameterizedTest
    @EnumSource(Edit.class)
    void submissionFirstSerializesEverySurveyMutation(Edit edit) throws Exception {
        var applied = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var firstPid = new AtomicInteger();
        String secondApplication = "survey-edit-after-submit-" + survey;
        try (var executor = Executors.newFixedThreadPool(2)) {
            var submission = executor.submit(() -> heldAction("survey-submit-leading-" + survey,
                    () -> { assertThat(service.submitResponse(survey, answers(false))).isEqualTo(2); return "saved"; },
                    applied, release, firstPid));
            java.util.concurrent.Future<String> mutation;
            try {
                awaitApplied(applied, submission, "선행 제출이 전체 응답을 저장");
                mutation = executor.submit(() -> transactionAction(secondApplication, () -> edit(edit)));
                assertWaitingOnSurvey(secondApplication, firstPid.get());
            } finally {
                release.countDown();
            }
            assertThat(submission.get(20, TimeUnit.SECONDS)).isEqualTo("saved");
            assertThat(mutation.get(20, TimeUnit.SECONDS)).isEqualTo(
                    edit == Edit.UNPUBLISH || edit == Edit.SURVEY_DELETE ? "edited" : "rejected:RESOURCE_IN_USE");
        }
        if (edit == Edit.SURVEY_DELETE) {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?", Integer.class, survey)).isZero();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_info WHERE srvy_sn=?", Integer.class, survey)).isZero();
        } else {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?", Integer.class, survey)).isEqualTo(2);
            assertThat(jdbc.queryForObject("SELECT qstn_cn FROM tb_srvy_qstn WHERE srvy_qstn_sn=?", String.class, firstQuestion))
                    .isEqualTo("검증 문항");
            assertThat(jdbc.queryForObject("SELECT artcl_cn FROM tb_srvy_artcl WHERE srvy_artcl_sn=?", String.class, firstArticle))
                    .isEqualTo("검증 항목");
        }
    }

    @ParameterizedTest
    @EnumSource(Edit.class)
    void mutationFirstMakesSubmissionValidateTheCommittedSurvey(Edit edit) throws Exception {
        var applied = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var firstPid = new AtomicInteger();
        String secondApplication = "survey-submit-after-edit-" + survey;
        SurveyResponseSubmitDto opened = answers(false);
        try (var executor = Executors.newFixedThreadPool(2)) {
            var mutation = executor.submit(() -> heldAction("survey-edit-leading-" + survey,
                    () -> edit(edit), applied, release, firstPid));
            java.util.concurrent.Future<String> submission;
            try {
                awaitApplied(applied, mutation, "선행 편집이 검증과 변경을 완료");
                submission = executor.submit(() -> transactionAction(secondApplication, () -> {
                    assertThat(service.submitResponse(survey, opened)).isEqualTo(2);
                    return "saved";
                }));
                assertWaitingOnSurvey(secondApplication, firstPid.get());
            } finally {
                release.countDown();
            }
            assertThat(mutation.get(20, TimeUnit.SECONDS)).isEqualTo("edited");
            assertThat(submission.get(20, TimeUnit.SECONDS)).isEqualTo(switch (edit) {
                case UNPUBLISH, SURVEY_DELETE -> "rejected:RESOURCE_NOT_FOUND";
                default -> "rejected:CONCURRENT_MODIFICATION";
            });
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?", Integer.class, survey))
                .isZero();
        if (edit == Edit.QUESTION_TEXT) {
            assertThat(jdbc.queryForObject("SELECT qstn_cn FROM tb_srvy_qstn WHERE srvy_qstn_sn=?", String.class, firstQuestion))
                    .isEqualTo("수정 문항");
        } else if (edit == Edit.ARTICLE_TEXT) {
            assertThat(jdbc.queryForObject("SELECT artcl_cn FROM tb_srvy_artcl WHERE srvy_artcl_sn=?", String.class, firstArticle))
                    .isEqualTo("수정 선택");
        }
    }

    private String edit(Edit edit) {
        authenticateEditor();
        switch (edit) {
            // 문항·선택 항목 쓰기는 화면이 읽은 설문 버전을 함께 보낸다 — 편집자가 지금 읽은(커밋된) 버전을 쓴다.
            case QUESTION_TEXT -> editor.updateQuestion(SurveyQuestionDto.builder().srvyQstnSn(firstQuestion).srvySn(survey)
                    .qstnSn(1L).qstnCn("수정 문항").maxChcCnt(1).srvyVersion(surveyVersion()).build());
            case ARTICLE_TEXT -> editor.updateItem(SurveyArticleDto.builder().srvyArtclSn(firstArticle)
                    .artclSn(1L).artclCn("수정 선택").etcAnsYn("N").srvyVersion(surveyVersion()).build());
            case QUESTION_DELETE -> editor.deleteQuestion(survey, firstQuestion, surveyVersion());
            case ARTICLE_DELETE -> editor.deleteItem(firstArticle, surveyVersion());
            // 선택지가 없는 새 문항은 기존 제출 정책에서 답할 수 있는 문항에 포함되지 않는다.
            case QUESTION_ADD -> editor.insertQuestion(SurveyQuestionDto.builder().srvySn(survey)
                    .qstnCn("새 문항").maxChcCnt(1).srvyVersion(surveyVersion()).build());
            case ARTICLE_ADD -> editor.insertItem(SurveyArticleDto.builder().srvyQstnSn(firstQuestion)
                    .artclSn(3L).artclCn("새 선택").etcAnsYn("N").srvyVersion(surveyVersion()).build());
            // [2026-10-18 V2_133] 설문 머리 수정은 화면이 읽은 버전을 함께 보낸다 — 편집자가 지금 읽은 버전을 쓴다.
            case UNPUBLISH -> editor.updateSurvey(SurveyInfoDto.builder().srvySn(survey).srvyTmpltSn(template)
                    .srvyTtl("동시 제출 검증").srvyBgngYmd("20000101").srvyEndYmd("29991231").rlsYn("N")
                    .version(jdbc.queryForObject("SELECT version FROM tb_srvy_info WHERE srvy_sn=?", Integer.class, survey)).build());
            // 전체 설문 삭제는 응답을 함께 정리하는 기존 명시적 정책을 보존한다.
            case SURVEY_DELETE -> editor.deleteSurvey(survey, surveyVersion());
        }
        return "edited";
    }

    /**
     * 앞선 편집과 제출이 설문 잠금을 쥔 동안 기다린 편집은, 앞선 편집이 올린 버전과 대조돼 업무 규칙(응답 뒤 의미 변경 거부)보다 먼저
     * 409 로 거부되고 아무것도 덮지 않는다. 앞선 것이 제출뿐이라 버전이 그대로면 잠금 뒤에 읽은 응답으로 거부된다
     * ({@link #submissionFirstSerializesEverySurveyMutation}).
     */
    @Test
    void waitingEditorLoadsQuestionAfterTheLeadingEditAndSubmissionCommit() throws Exception {
        var applied = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var firstPid = new AtomicInteger();
        String secondApplication = "survey-stale-question-" + survey;
        try (var executor = Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> heldAction("survey-edit-and-submit-" + survey, () -> {
                edit(Edit.QUESTION_TEXT);
                assertThat(service.submitResponse(survey, answers(false))).isEqualTo(2);
                return "saved";
            }, applied, release, firstPid));
            java.util.concurrent.Future<String> second;
            try {
                awaitApplied(applied, first, "선행 문항 변경과 제출을 저장");
                second = executor.submit(() -> transactionAction(secondApplication, () -> {
                    authenticateEditor();
                    editor.updateQuestion(SurveyQuestionDto.builder().srvyQstnSn(firstQuestion).srvySn(survey).qstnSn(8L)
                            .qstnCn("검증 문항").maxChcCnt(1).srvyVersion(surveyVersion()).build());
                    return "edited";
                }));
                assertWaitingOnSurvey(secondApplication, firstPid.get());
            } finally {
                release.countDown();
            }
            assertThat(first.get(20, TimeUnit.SECONDS)).isEqualTo("saved");
            assertThat(second.get(20, TimeUnit.SECONDS)).isEqualTo("rejected:CONCURRENT_MODIFICATION");
        }
        assertThat(jdbc.queryForObject("SELECT qstn_cn FROM tb_srvy_qstn WHERE srvy_qstn_sn=?", String.class, firstQuestion))
                .isEqualTo("수정 문항");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?", Integer.class, survey)).isEqualTo(2);
    }

    /**
     * 두 관리자가 같은 버전의 설문을 열어 두고 하위 항목을 고친다. 먼저 저장한 쪽은 오른 버전을 돌려받고(커밋된 값과 같다), 설문
     * 잠금에서 기다리던 낡은 화면의 저장은 잠금을 얻은 뒤 오른 버전과 대조돼 409 로 거부되며 앞선 저장을 덮지 않는다.
     */
    @Test
    void staleEditorWaitingOnTheSurveyLockIsRejectedAfterTheLeadingEditRaisesTheVersion() throws Exception {
        int opened = surveyVersion();
        var applied = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var firstPid = new AtomicInteger();
        var returned = new AtomicInteger(-1);
        String secondApplication = "survey-stale-version-" + survey;
        try (var executor = Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> heldAction("survey-leading-version-" + survey, () -> {
                authenticateEditor();
                returned.set(editor.updateQuestion(SurveyQuestionDto.builder().srvyQstnSn(firstQuestion).srvySn(survey)
                        .qstnSn(1L).qstnCn("먼저 고친 문항").maxChcCnt(1).srvyVersion(opened).build()).srvyVersion());
                return "saved";
            }, applied, release, firstPid));
            java.util.concurrent.Future<String> second;
            try {
                awaitApplied(applied, first, "선행 관리자의 문항 수정");
                second = executor.submit(() -> transactionAction(secondApplication, () -> {
                    authenticateEditor();
                    editor.updateItem(SurveyArticleDto.builder().srvyArtclSn(firstArticle).artclSn(1L)
                            .artclCn("낡은 화면의 선택").etcAnsYn("N").srvyVersion(opened).build());
                    return "edited";
                }));
                assertWaitingOnSurvey(secondApplication, firstPid.get());
            } finally {
                release.countDown();
            }
            assertThat(first.get(20, TimeUnit.SECONDS)).isEqualTo("saved");
            assertThat(second.get(20, TimeUnit.SECONDS)).isEqualTo("rejected:CONCURRENT_MODIFICATION");
        }
        assertThat(returned.get()).isEqualTo(opened + 1).isEqualTo(surveyVersion());
        assertThat(jdbc.queryForObject("SELECT qstn_cn FROM tb_srvy_qstn WHERE srvy_qstn_sn=?", String.class, firstQuestion))
                .isEqualTo("먼저 고친 문항");
        assertThat(jdbc.queryForObject("SELECT artcl_cn FROM tb_srvy_artcl WHERE srvy_artcl_sn=?", String.class, firstArticle))
                .isEqualTo("검증 항목");
    }

    private int surveyVersion() {
        return jdbc.queryForObject("SELECT version FROM tb_srvy_info WHERE srvy_sn=?", Integer.class, survey);
    }

    private String heldAction(String application, Supplier<String> action, CountDownLatch applied,
                              CountDownLatch release, AtomicInteger backendPid) {
        return transactionAction(application, () -> {
            backendPid.set(VendorTestSql.sessionId(jdbc));
            String outcome = action.get();
            entityManager.flush();
            applied.countDown();
            try {
                assertThat(release.await(20, TimeUnit.SECONDS)).as("후행 요청의 실제 survey 잠금 대기 확인").isTrue();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Survey concurrency test interrupted", interrupted);
            }
            return outcome;
        });
    }

    private void awaitApplied(CountDownLatch applied, java.util.concurrent.Future<?> action, String description)
            throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (!applied.await(20, TimeUnit.MILLISECONDS) && System.nanoTime() < deadline) {
            // 선행 작업 실패를 잠금 대기 시간 초과로 숨기지 않는다.
            if (action.isDone()) action.get(1, TimeUnit.SECONDS);
        }
        assertThat(applied.getCount()).as(description).isZero();
    }

    private String transactionAction(String application, Supplier<String> action) {
        authenticate("survey-race-user");
        try {
            return new TransactionTemplate(transactionManager).execute(status -> {
                VendorTestSql.nameSession(jdbc, application);
                return action.get();
            });
        } catch (BusinessException rejected) {
            return "rejected:" + rejected.getErrorCode();
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    private void assertWaitingOnSurvey(String application, int blockerPid) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        boolean waiting;
        do {
            waiting = VendorTestSql.waitsOn(jdbc, application, blockerPid, "tb_srvy_info");
            if (!waiting) Thread.sleep(20);
        } while (!waiting && System.nanoTime() < deadline);
        assertThat(waiting).as("후행 트랜잭션은 응답 검사·자식 조회 전에 동일 survey 행에서 대기").isTrue();
    }

    @Test
    void responseListBatchesChoiceLabelsAcrossQuestionsAndDeduplicatesArticleIds() {
        String respondent = "choice-batch-" + survey;
        List<Long> articles = List.of(firstArticle, secondArticle, thirdArticle, fourthArticle);
        List<Long> questions = List.of(firstQuestion, firstQuestion, secondQuestion, secondQuestion);
        List<String> labels = List.of("첫 문항 첫 선택", "첫 문항 둘째 선택", "둘째 문항 첫 선택", "둘째 문항 둘째 선택");
        List<Long> responseIds = new ArrayList<>();
        for (int index = 0; index < articles.size(); index++) {
            jdbc.update("UPDATE tb_srvy_artcl SET artcl_cn=? WHERE srvy_artcl_sn=? AND srvy_sn=?",
                    labels.get(index), articles.get(index), survey);
            for (int respondentIndex = 0; respondentIndex < 2; respondentIndex++) {
                int answerSet = (index % 2) * 2 + respondentIndex;
                responseIds.add(response(questions.get(index), articles.get(index), respondent,
                        "choice-user-" + answerSet, null, null));
            }
        }

        Page<SurveyResultDto> page = measuredResponseList(respondent, 8);

        assertThat(page.getTotalElements()).isEqualTo(8);
        assertThat(page.getContent()).extracting(SurveyResultDto::srvyRspnsSn).containsExactlyElementsOf(responseIds);
        assertThat(page.getContent()).extracting(SurveyResultDto::srvyQstnSn)
                .containsExactly(firstQuestion, firstQuestion, firstQuestion, firstQuestion,
                        secondQuestion, secondQuestion, secondQuestion, secondQuestion);
        assertThat(page.getContent()).extracting(SurveyResultDto::rspdntAnsCn)
                .containsExactly(labels.get(0), labels.get(0), labels.get(1), labels.get(1),
                        labels.get(2), labels.get(2), labels.get(3), labels.get(3));
        assertThat(page.getContent()).extracting(SurveyResultDto::srvyTtl).containsOnly("동시 제출 검증");
        // 가득 찬 첫 페이지라 총건수 질의가 붙는다: 응답 + 총건수 + 선택 항목 + 설문 제목.
        List<String> articleQueries = measuredArticleQueries(4);
        assertThat(articleQueries).as("여러 문항의 선택 내용은 한 번에 조회").hasSize(1);
        assertThat(measuredSurveyQueries()).as("설문 제목은 페이지당 한 번에 조회").hasSize(1);
        // 동명 선택 항목 순번 표식을 위해 응답 8행(문항 2개·항목 4개)의 문항별 형제 항목을 단일 IN 조회로 읽는다 —
        // 중복 제거 후 바인드되는 고유 문항 ID 는 2개다.
        assertThat(articleQueries.getFirst().chars().filter(character -> character == '?').count())
                .as("응답 중복을 제거하지 않고 문항별 선택 조회 ID만 중복 제거").isEqualTo(2);
    }

    @Test
    void responseListPreservesTextAnswersAndLooksUpOnlyOtherAnswerArticles() {
        String respondent = "text-answers-" + survey;
        jdbc.update("UPDATE tb_srvy_artcl SET artcl_cn=? WHERE srvy_artcl_sn=? AND srvy_sn=?", "기타 의견", thirdArticle, survey);
        long textResponse = response(firstQuestion, firstArticle, respondent, "text-user", "직접 작성한 답", null);
        long otherResponse = response(secondQuestion, thirdArticle, respondent, "other-user", null, "직접 작성한 기타 답");

        Page<SurveyResultDto> page = measuredResponseList(respondent, 8);

        assertThat(page.getTotalElements()).isEqualTo(2);
        assertThat(page.getContent()).extracting(SurveyResultDto::srvyRspnsSn)
                .containsExactly(textResponse, otherResponse);
        assertThat(page.getContent()).extracting(SurveyResultDto::rspdntAnsCn).containsExactly("직접 작성한 답", null);
        assertThat(page.getContent()).extracting(SurveyResultDto::etcAnsCn).containsExactly(null, "직접 작성한 기타 답");
        // 기타 답은 어느 항목의 글인지 알리도록 항목 내용을 따로 싣는다. 글 답 행은 항목을 찾지 않는다.
        assertThat(page.getContent()).extracting(SurveyResultDto::artclCn).containsExactly(null, "기타 의견");
        List<String> articleQueries = measuredArticleQueries(3);
        assertThat(articleQueries).as("기타 답 행의 항목만 한 번에 조회").hasSize(1);
        assertThat(articleQueries.getFirst().chars().filter(character -> character == '?').count())
                .as("글 답 행의 항목은 조회 ID 에 넣지 않는다").isEqualTo(1);

        Page<SurveyResultDto> empty = measuredResponseList("no-responses-" + survey, 8);

        assertThat(empty.getTotalElements()).isZero();
        assertThat(empty.getContent()).isEmpty();
        assertThat(measuredArticleQueries(2)).as("빈 응답 페이지의 항목 조회 없음").isEmpty();
    }

    @Test
    void responseListDoesNotExposeForeignSurveyOrQuestionLabels() {
        String respondent = "choice-ownership-" + survey;
        jdbc.update("UPDATE tb_srvy_artcl SET artcl_cn=? WHERE srvy_artcl_sn=? AND srvy_sn=?",
                "열람 가능한 선택", firstArticle, survey);
        jdbc.update("UPDATE tb_srvy_artcl SET artcl_cn=? WHERE srvy_artcl_sn=? AND srvy_sn=?",
                "다른 문항의 비공개 선택", thirdArticle, survey);
        foreignSurvey = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_info (srvy_ttl, srvy_tmplt_sn, srvy_bgng_ymd, srvy_end_ymd, rls_yn)
                VALUES ('소속 혼입 검증', ?, '20000101', '29991231', 'Y')
                """, "srvy_sn", template);
        long foreignQuestion = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_qstn (srvy_sn, srvy_tmplt_sn, qstn_sn, qstn_cn, max_chc_cnt)
                VALUES (?, ?, 1, '다른 설문의 문항', 1)
                """, "srvy_qstn_sn", foreignSurvey, template);
        long foreignArticle = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_artcl (srvy_sn, srvy_tmplt_sn, srvy_qstn_sn, artcl_sn, artcl_cn, etc_ans_yn)
                VALUES (?, ?, ?, 1, '다른 설문의 비공개 선택', 'N')
                """, "srvy_artcl_sn", foreignSurvey, template, foreignQuestion);
        long ownResponse = response(firstQuestion, firstArticle, respondent, "own-user", null, null);
        // 각 FK는 유효하지만 복합 소속이 다른 실제 행이다. 물리 제약을 끄거나 없는 ID를 만들지 않는다.
        long wrongQuestionResponse = response(firstQuestion, thirdArticle, respondent, "wrong-question", null, null);
        long wrongSurveyResponse = response(foreignQuestion, foreignArticle, respondent, "wrong-survey", null, null);

        Page<SurveyResultDto> page = measuredResponseList(respondent, 8);

        assertThat(page.getTotalElements()).isEqualTo(3);
        assertThat(page.getContent()).extracting(SurveyResultDto::srvyRspnsSn)
                .containsExactly(ownResponse, wrongQuestionResponse, wrongSurveyResponse);
        assertThat(page.getContent()).extracting(SurveyResultDto::srvySn).containsOnly(survey);
        assertThat(page.getContent()).extracting(SurveyResultDto::srvyQstnSn)
                .containsExactly(firstQuestion, firstQuestion, foreignQuestion);
        assertThat(page.getContent()).extracting(SurveyResultDto::rspdntAnsCn)
                .containsExactly("열람 가능한 선택", null, null);
        assertThat(measuredArticleQueries(3)).as("소속 검증도 단일 항목 조회 결과에서 수행").hasSize(1);
    }

    @Test
    void respondentSearchTreatsBlankAndMissingKeywordAsAll() {
        String respondent = "검색응답자" + template;
        response(firstQuestion, firstArticle, respondent, "vendor-sql", null, null);
        long total = results.count();
        PageRequest page = PageRequest.of(0, 1);

        assertThat(results.searchResponses(null, "", page).getTotalElements()).as("빈 검색어").isEqualTo(total);
        assertThat(results.searchResponses(null, null, page).getTotalElements()).as("없는 검색어").isEqualTo(total);
        assertThat(results.searchResponses(null, respondent.substring(1), page).getContent())
                .extracting(SurveyResult::getRspnsNm).containsExactly(respondent);
        assertThat(results.searchResponses(null, "없는응답자" + respondent, page).getContent()).isEmpty();
    }

    @Test
    void respondentSearchFindsPatternCharactersLiterally() {
        String literal = "응답_자%" + template;
        response(firstQuestion, firstArticle, literal, "vendor-sql", null, null);
        response(firstQuestion, secondArticle, "응답하자들" + template, "vendor-sql-2", null, null);

        assertThat(results.searchResponses(null, LikePatterns.literal(literal), PageRequest.of(0, 10)).getContent())
                .extracting(SurveyResult::getRspnsNm).containsExactly(literal);
    }

    /**
     * 상태 조건은 화면의 판정(survey-status.ts)과 같은 설문을 고른다. 손상된 날짜는 어느 상태에도 넣지 않는다 — 글자 순서로만 보면
     * 잘린 시작일은 이미 시작한 것으로, 없는 날짜의 종료일은 아직 끝나지 않은 것으로 읽힌다.
     */
    @Test
    void statusConditionsFollowThePeriodAndNeverMatchBrokenDates() {
        LocalDate today = LocalDate.now(ServiceTime.clock());
        String now = today.format(DateTimeFormatter.BASIC_ISO_DATE);
        String yesterday = today.minusDays(1).format(DateTimeFormatter.BASIC_ISO_DATE);
        String tomorrow = today.plusDays(1).format(DateTimeFormatter.BASIC_ISO_DATE);
        listed("기간 안", yesterday, tomorrow, "Y");
        listed("오늘 시작", now, null, "Y");
        listed("오늘 종료", null, now, "Y");
        listed("빈 기간", "", "  ", "Y");
        listed("내일 시작", tomorrow, null, "Y");
        listed("어제 종료", null, yesterday, "Y");
        listed("작성 중", yesterday, tomorrow, "N");
        listed("잘린 시작일", "2026-05-", null, "Y");
        listed("잘린 종료일", null, "2026-05-", "Y");
        listed("없는 종료일", yesterday, "29990231", "Y");
        listed("없는 시작일", "29990231", null, "Y");

        authenticateEditor();
        assertThat(titles("", "ACTIVE")).containsExactlyInAnyOrder("기간 안", "오늘 시작", "오늘 종료", "빈 기간");
        assertThat(titles("", "SCHEDULED")).containsExactly("내일 시작");
        assertThat(titles("", "CLOSED")).containsExactly("어제 종료");
        assertThat(titles("", "DRAFT")).containsExactly("작성 중");
        authenticate("survey-list-reader");
        assertThat(titles("", "DRAFT")).as("작성 중인 설문은 고칠 수 없는 사람에게 있는지도 알리지 않는다").isEmpty();
    }

    @Test
    void statusConditionsSearchPatternCharactersLiterally() {
        listed("100%_a\\b!", null, null, "Y");
        listed("100XX_a\\b!", null, null, "Y");
        listed("100%Xa\\b!", null, null, "Y");

        authenticateEditor();
        assertThat(titles("100%_a\\b!", "ACTIVE")).containsExactly("100%_a\\b!");
    }

    /** 제목 앞에 템플릿 번호를 붙여 이 시험이 만든 설문만 찾게 한다. */
    private void listed(String title, String begin, String end, String released) {
        jdbc.update("INSERT INTO tb_srvy_info (srvy_ttl, srvy_tmplt_sn, srvy_bgng_ymd, srvy_end_ymd, rls_yn) VALUES (?, ?, ?, ?, ?)",
                listPrefix() + title, template, begin, end, released);
    }

    private List<String> titles(String keyword, String status) {
        return editor.getSurveyList(listPrefix() + keyword, status, null, PageRequest.of(0, 50)).getContent().stream()
                .map(found -> found.getSrvyTtl().substring(listPrefix().length())).toList();
    }

    private String listPrefix() {
        return "목록-" + template + "-";
    }

    /** 설문으로 좁히면 행과 총건수가 함께 줄고, 좁히지 않은 목록은 행마다 제 설문의 제목을 싣는다. */
    @Test
    void surveyFilterNarrowsRowsAndTotalTogetherAndRowsCarryTheirSurveyTitle() {
        String respondent = "survey-filter-" + survey;
        foreignSurvey = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_info (srvy_ttl, srvy_tmplt_sn, srvy_bgng_ymd, srvy_end_ymd, rls_yn)
                VALUES ('다른 설문', ?, '20000101', '29991231', 'Y')
                """, "srvy_sn", template);
        long foreignQuestion = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_qstn (srvy_sn, srvy_tmplt_sn, qstn_sn, qstn_cn, max_chc_cnt)
                VALUES (?, ?, 1, '다른 설문의 문항', 1)
                """, "srvy_qstn_sn", foreignSurvey, template);
        long foreignArticle = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_artcl (srvy_sn, srvy_tmplt_sn, srvy_qstn_sn, artcl_sn, artcl_cn, etc_ans_yn)
                VALUES (?, ?, ?, 1, '다른 설문의 선택', 'N')
                """, "srvy_artcl_sn", foreignSurvey, template, foreignQuestion);
        long own = response(firstQuestion, firstArticle, respondent, "own-user", "직접 쓴 답", null);
        long other = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_rslt (srvy_sn, srvy_tmplt_sn, srvy_qstn_sn, srvy_artcl_sn,
                                          rspdnt_ans_cn, rspns_nm, etc_ans_cn, frst_rgtr_id)
                VALUES (?, ?, ?, ?, '직접 쓴 답', ?, NULL, 'other-user')
                """, "srvy_rspns_sn", foreignSurvey, template, foreignQuestion, foreignArticle, respondent);

        Page<SurveyResultDto> all = measuredResponseList(null, respondent, 8);

        assertThat(all.getContent()).extracting(SurveyResultDto::srvyRspnsSn).containsExactly(own, other);
        assertThat(all.getContent()).extracting(SurveyResultDto::srvyTtl).containsExactly("동시 제출 검증", "다른 설문");
        assertThat(measuredSurveyQueries()).as("두 설문의 제목도 한 번에 조회").hasSize(1);

        // 한 건짜리 페이지는 가득 차므로 총건수 질의가 실제로 돈다 — 총건수가 설문 조건을 빠뜨리면 2 가 나온다.
        Page<SurveyResultDto> unfiltered = measuredResponseList(null, respondent, 1);
        assertThat(unfiltered.getTotalElements()).isEqualTo(2);
        Page<SurveyResultDto> filtered = measuredResponseList(foreignSurvey, respondent, 1);
        assertThat(filtered.getTotalElements()).isEqualTo(1);
        assertThat(filtered.getContent()).extracting(SurveyResultDto::srvyRspnsSn).containsExactly(other);
        assertThat(filtered.getContent()).extracting(SurveyResultDto::srvyTtl).containsExactly("다른 설문");

        assertThat(measuredResponseList(survey, "없는응답자" + respondent, 8).getContent()).isEmpty();
        assertThat(measuredSurveyQueries()).as("빈 페이지는 설문 제목을 조회하지 않는다").isEmpty();
    }

    private Page<SurveyResultDto> measuredResponseList(String respondent, int pageSize) {
        return measuredResponseList(null, respondent, pageSize);
    }

    private Page<SurveyResultDto> measuredResponseList(Long surveyFilter, String respondent, int pageSize) {
        var previous = SecurityContextHolder.getContext().getAuthentication();
        var principal = CustomUserDetails.builder().userId("survey-reader").esntlId("SURVEY_TEST_INTERNAL")
                .enabled(true).permissions(List.of("SURVEY_RSP_READ")).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
        QueryCountInspector.start();
        try {
            return service.getResponseList(surveyFilter, respondent, PageRequest.of(0, pageSize, Sort.by("srvyRspnsSn")));
        } finally {
            measuredSql = QueryCountInspector.getQueries();
            QueryCountInspector.clear();
            SecurityContextHolder.getContext().setAuthentication(previous);
        }
    }

    private List<String> measuredArticleQueries(int maximumQueries) {
        // JDBC seed/cleanup은 측정 밖이다. 0이면 계측 미연결이므로 성공으로 받아들이지 않는다.
        assertThat(measuredSql.size()).as("실제 응답 조회 + 선택적 count + 선택 항목 일괄 조회 + 설문 제목 일괄 조회")
                .isBetween(1, maximumQueries);
        return measuredSql.stream().filter(sql -> sql.toLowerCase(Locale.ROOT).contains("tb_srvy_artcl")).toList();
    }

    private List<String> measuredSurveyQueries() {
        return measuredSql.stream().filter(sql -> sql.toLowerCase(Locale.ROOT).contains("tb_srvy_info")).toList();
    }

    private long response(long question, long article, String respondent, String author, String answer, String otherAnswer) {
        return VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_rslt (srvy_sn, srvy_tmplt_sn, srvy_qstn_sn, srvy_artcl_sn,
                                          rspdnt_ans_cn, rspns_nm, etc_ans_cn, frst_rgtr_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, "srvy_rspns_sn", survey, template, question, article, answer, respondent, otherAnswer, author);
    }

    private String submit(SurveyResponseSubmitDto answers, String name, CountDownLatch ready) {
        authenticate("survey-lock-user");
        try {
            return new TransactionTemplate(transactionManager).execute(status -> {
                VendorTestSql.nameSession(jdbc, name);
                ready.countDown();
                assertThat(service.submitResponse(survey, answers)).isEqualTo(2);
                return "saved";
            });
        } catch (BusinessException failure) {
            assertThat(failure).hasMessage("이미 응답한 설문입니다.");
            return "duplicate";
        } finally {
            SecurityContextHolder.clearContext();
        }
    }

    @Test
    void cancellationRemovesAllQuestionsAndChoicesButPreservesOtherPeopleAndSurveys() {
        String author = cancellationUser("A");
        String other = cancellationUser("B");
        jdbc.update("UPDATE tb_srvy_qstn SET max_chc_cnt=2 WHERE srvy_qstn_sn=?", firstQuestion);
        authenticate(author);
        assertThat(service.submitResponse(survey, new SurveyResponseSubmitDto(surveyVersion(), "표시명", List.of(
                new SurveyResponseSubmitDto.Answer(firstQuestion, firstArticle, null, null),
                new SurveyResponseSubmitDto.Answer(firstQuestion, secondArticle, null, null),
                new SurveyResponseSubmitDto.Answer(secondQuestion, thirdArticle, null, null))))).isEqualTo(3);
        long anchor = responseAnchor(author);
        authenticate(other);
        service.submitResponse(survey, answers(true));
        foreignSurvey = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_srvy_info(srvy_ttl,srvy_tmplt_sn,rls_yn) VALUES ('다른 설문',?,'Y')", "srvy_sn", template);
        long foreignQuestion = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_srvy_qstn(srvy_sn,srvy_tmplt_sn,max_chc_cnt) VALUES (?,?,1)", "srvy_qstn_sn", foreignSurvey, template);
        long foreignArticle = VendorTestSql.insertKey(jdbc, "INSERT INTO tb_srvy_artcl(srvy_sn,srvy_tmplt_sn,srvy_qstn_sn) VALUES (?,?,?)", "srvy_artcl_sn", foreignSurvey, template, foreignQuestion);
        jdbc.update("INSERT INTO tb_srvy_rslt(srvy_sn,srvy_tmplt_sn,srvy_qstn_sn,srvy_artcl_sn,frst_rgtr_id) VALUES (?,?,?,?,?)", foreignSurvey, template, foreignQuestion, foreignArticle, author);

        authenticateCancellation(author);
        service.cancelSubmission(anchor);
        assertThat(answerCount(author)).isZero();
        assertThat(answerCount(other)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?", Integer.class, foreignSurvey)).isEqualTo(1);
        // 진행 중인 설문의 결과는 아직 응답하지 않은 사람에게 숨긴다 — 응답을 취소한 사람도 그렇다. 집계는 설문 관리자가 본다.
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.getStats(survey)).isInstanceOf(BusinessException.class)
                .hasMessage(nuri.business.service.survey.SurveyResultService.IN_PROGRESS_RESULTS_HIDDEN);
        authenticateEditor();
        assertThat(service.getStats(survey)).extracting(nuri.business.service.survey.dto.SurveyStatsDto::count).contains(1L);
        authenticate(author);
        assertThat(service.submitResponse(survey, answers(false))).isEqualTo(2);
        authenticateCancellation(author);
        service.cancelSubmission(responseAnchor(author));
        jdbc.update("UPDATE tb_srvy_info SET srvy_bgng_ymd='20000101',srvy_end_ymd='20000102' WHERE srvy_sn=?", survey);
        authenticate(author);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.submitResponse(survey, answers(false)))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    void cancellationRejectsUnknownIdentityAndRollsBackTheWholeGroup() {
        String author = cancellationUser("A");
        authenticate(author);
        service.submitResponse(survey, answers(false));
        long anchor = responseAnchor(author);
        authenticateCancellation(author);
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            service.cancelSubmission(anchor);
            status.setRollbackOnly();
        });
        assertThat(answerCount(author)).isEqualTo(2);
        jdbc.update("UPDATE tb_srvy_rslt SET frst_rgtr_id=NULL WHERE srvy_rspns_sn=?", anchor);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.cancelSubmission(anchor))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_STATE);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=?", Integer.class, survey)).isEqualTo(2);
    }

    @Test
    void concurrentCancellationAndResubmissionNeverLeavePartialAnswers() throws Exception {
        String author = cancellationUser("A");
        authenticate(author);
        service.submitResponse(survey, answers(false));
        long anchor = responseAnchor(author);
        String application = "survey-cancel-" + survey;
        try (var executor = Executors.newFixedThreadPool(2); var blocker = dataSource.getConnection()) {
            blocker.setAutoCommit(false);
            try (var lock = blocker.prepareStatement(VendorTestSql.rowLock("SELECT srvy_sn FROM tb_srvy_info WHERE srvy_sn=? FOR UPDATE"))) {
                lock.setLong(1, survey);
                lock.executeQuery().close();
            }
            var cancellation = executor.submit(() -> concurrentCancellationAction(author, application, () -> {
                service.cancelSubmission(anchor);
                return "cancelled";
            }));
            var submission = executor.submit(() -> {
                try { return concurrentCancellationAction(author, application, () -> {
                    service.submitResponse(survey, answers(true));
                    return "submitted";
                }); }
                catch (BusinessException rejected) {
                    assertThat(rejected).hasMessage("이미 응답한 설문입니다.");
                    return "duplicate";
                }
            });
            try {
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                int waiting;
                do {
                    waiting = VendorTestSql.waitingSessions(jdbc, application);
                    if (waiting < 2) Thread.sleep(20);
                } while (waiting < 2 && System.nanoTime() < deadline);
                assertThat(waiting).isEqualTo(2);
            } finally { blocker.rollback(); }
            assertThat(cancellation.get(20, TimeUnit.SECONDS)).isEqualTo("cancelled");
            String outcome = submission.get(20, TimeUnit.SECONDS);
            assertThat(answerCount(author)).isEqualTo(outcome.equals("submitted") ? 2 : 0);
        }
    }

    private String concurrentCancellationAction(String author, String application, java.util.function.Supplier<String> action) {
        authenticateCancellation(author);
        try {
            return new TransactionTemplate(transactionManager).execute(status -> {
                VendorTestSql.nameSession(jdbc, application);
                return action.get();
            });
        } finally { SecurityContextHolder.clearContext(); }
    }

    @Test
    void concurrentCancellationCommitsExactlyOnceAndNeverDeletesAnotherSubmission() throws Exception {
        String author = cancellationUser("A");
        authenticate(author);
        service.submitResponse(survey, answers(false));
        long anchor = responseAnchor(author);
        String application = "survey-cancel-twice-" + survey;
        try (var executor = Executors.newFixedThreadPool(2); var blocker = dataSource.getConnection()) {
            blocker.setAutoCommit(false);
            try (var lock = blocker.prepareStatement(VendorTestSql.rowLock("SELECT srvy_sn FROM tb_srvy_info WHERE srvy_sn=? FOR UPDATE"))) {
                lock.setLong(1, survey);
                lock.executeQuery().close();
            }
            java.util.concurrent.Callable<String> cancel = () -> {
                try { return concurrentCancellationAction(author, application, () -> {
                    service.cancelSubmission(anchor);
                    return "cancelled";
                }); }
                catch (BusinessException rejected) {
                    assertThat(rejected.getErrorCode()).isEqualTo(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);
                    return "already-cancelled";
                }
            };
            var first = executor.submit(cancel);
            var second = executor.submit(cancel);
            try {
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                int waiting;
                do {
                    waiting = VendorTestSql.waitingSessions(jdbc, application);
                    if (waiting < 2) Thread.sleep(20);
                } while (waiting < 2 && System.nanoTime() < deadline);
                assertThat(waiting).isEqualTo(2);
            } finally { blocker.rollback(); }
            assertThat(List.of(first.get(20, TimeUnit.SECONDS), second.get(20, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder("cancelled", "already-cancelled");
        }
        assertThat(answerCount(author)).isZero();
    }

    private String cancellationUser(String suffix) {
        String user = "SC" + survey + suffix;
        // 날짜는 ANSI 리터럴로 쓴다. 문자열 '2000-01-01' 의 암묵 변환은 Oracle 세션 지역(JVM 로캘)을 따라 영어 지역에서 ORA-01843 이 난다.
        jdbc.update(VendorTestSql.sql(jdbc, "INSERT INTO tb_user_info(esntl_id,user_id,pswd,user_nm,user_stts_cd,crt_dt) VALUES (?,?,'test-only-unusable','동명이인','P',TIMESTAMP '2000-01-01 00:00:00')"), user, user);
        cancellationUsers.add(user);
        return user;
    }

    private long responseAnchor(String author) {
        return jdbc.queryForObject("SELECT min(srvy_rspns_sn) FROM tb_srvy_rslt WHERE srvy_sn=? AND frst_rgtr_id=?", Long.class, survey, author);
    }

    private int answerCount(String author) {
        return jdbc.queryForObject("SELECT count(*) FROM tb_srvy_rslt WHERE srvy_sn=? AND frst_rgtr_id=?", Integer.class, survey, author);
    }

    private void authenticateEditor() {
        var principal = CustomUserDetails.builder().userId("survey-race-user").esntlId("SURVEY_TEST_INTERNAL").enabled(true)
                .permissions(List.of("SURVEY_CREATE_ALL", "SURVEY_UPDATE_ALL", "SURVEY_DELETE_ALL")).build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private void authenticateCancellation(String loginId) {
        var principal = CustomUserDetails.builder().userId(loginId).esntlId(loginId)
                .enabled(true).permissions(List.of("SURVEY_RSP_DELETE")).build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private void authenticate(String loginId) {
        var principal = CustomUserDetails.builder().userId(loginId).esntlId("SURVEY_TEST_INTERNAL").build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private SurveyResponseSubmitDto answers(boolean alternative) {
        return new SurveyResponseSubmitDto(surveyVersion(), "검증 응답자", List.of(
                new SurveyResponseSubmitDto.Answer(firstQuestion, alternative ? secondArticle : firstArticle, "답변", null),
                new SurveyResponseSubmitDto.Answer(secondQuestion, alternative ? fourthArticle : thirdArticle, "답변", null)));
    }

    private long question(int order) {
        return VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_qstn (srvy_sn, srvy_tmplt_sn, qstn_sn, qstn_cn, max_chc_cnt)
                VALUES (?, ?, ?, '검증 문항', 1)
                """, "srvy_qstn_sn", survey, template, order);
    }

    private long article(long question, int order) {
        return VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_srvy_artcl (srvy_sn, srvy_tmplt_sn, srvy_qstn_sn, artcl_sn, artcl_cn, etc_ans_yn)
                VALUES (?, ?, ?, ?, '검증 항목', 'N')
                """, "srvy_artcl_sn", survey, template, question, order);
    }
}
