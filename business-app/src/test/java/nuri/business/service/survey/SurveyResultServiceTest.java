package nuri.business.service.survey;

import nuri.business.domain.survey.*;
import nuri.business.service.survey.dto.SurveyResponseSubmitDto;
import nuri.business.service.survey.dto.SurveyResultDto;
import nuri.business.service.survey.dto.SurveyStatsDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;

@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
@DisplayName("SurveyResultService 단위 테스트")
class SurveyResultServiceTest {

    /** 정렬 없는 목록 요청은 최신순(일련번호 역순)으로 저장소에 간다(2026-11-21). */
    private static final org.springframework.data.domain.Pageable NEWEST =
            PageRequest.of(0, 10, Sort.by(Sort.Direction.DESC, "srvyRspnsSn"));


    @Mock private SurveyResultRepository resultRepository;
    @Mock private SurveyQuestionRepository questionRepository;
    @Mock private SurveyArticleRepository articleRepository;
    @Mock private SurveyInfoRepository infoRepository;

    @InjectMocks private SurveyResultService service;

    @SuppressWarnings("unchecked")
    private List<SurveyResult> captureBatchInsert() {
        org.mockito.ArgumentCaptor<List<SurveyResult>> rows = org.mockito.ArgumentCaptor.forClass(List.class);
        verify(resultRepository).saveSubmissionBatch(rows.capture(), eq("user1"), any(java.time.LocalDateTime.class));
        return rows.getValue();
    }

    private static SurveyQuestion question(Long sn, String cn, String type) {
        return SurveyQuestion.builder()
                .srvyQstnSn(sn).srvySn(201L).srvyTmpltSn(101L).qstnSn(1L).qstnCn(cn).qstnTypeCd(type).build();
    }

    private static SurveyArticle article(Long sn, Long qstnSn, String cn) {
        return SurveyArticle.builder()
                .srvyArtclSn(sn).srvyQstnSn(qstnSn).srvySn(201L).srvyTmpltSn(101L).artclSn(1L).artclCn(cn).build();
    }

    /** 기간이 열려 있는 공개 설문 — 경계가 넓어 오늘이 언제든 안에 든다. */
    private static SurveyInfo openSurvey() {
        return surveyWithPeriod("20000101", "29991231");
    }

    /** 끝난 공개 설문 — 결과를 누구에게나 보인다(진행 중 결과 은닉 밖). */
    private static SurveyInfo endedSurvey() {
        return surveyWithPeriod("20000101", "20000131");
    }

    /** 공개된 설문(2026-10-01 결정 21 — 작성 중 설문에는 응답하지 않는다). */
    private static SurveyInfo surveyWithPeriod(String bgng, String end) {
        SurveyInfo survey = SurveyInfo.builder()
                .srvySn(201L).srvyTtl("만족도 조사").srvyTmpltSn(101L)
                .srvyBgngYmd(bgng).srvyEndYmd(end).build();
        org.springframework.test.util.ReflectionTestUtils.setField(survey, "version", 0);
        survey.changeRelease(true);
        return survey;
    }

    @Test
    @DisplayName("🚨 작성 중인 설문에는 응답하지 않는다 — 없는 설문과 같다 (2026-10-01 결정 21)")
    void submitResponse_rejectsDraftSurvey() {
        SurveyInfo draft = SurveyInfo.builder().srvySn(201L).srvyTtl("작성 중").srvyTmpltSn(101L)
                .srvyBgngYmd("20000101").srvyEndYmd("29991231").build();
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(draft));

        assertThatThrownBy(() -> service.submitResponse(201L, new SurveyResponseSubmitDto(0, null, java.util.List.of())))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    void submitResponse_rejectsAnswersToAnOlderQuestionSetBeforeSaving() {
        var current = openSurvey();
        org.springframework.test.util.ReflectionTestUtils.setField(current, "version", 4);
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(current));
        var opened = new SurveyResponseSubmitDto(3, null, java.util.List.of(
                new SurveyResponseSubmitDto.Answer(1L, 2L, null, null)));
        assertThatThrownBy(() -> service.submitResponse(201L, opened))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        org.mockito.Mockito.verifyNoInteractions(resultRepository);
    }

    private static SurveyResultRepository.QuestionRespondentCount respondents(Long qstnSn, long cnt) {
        return new SurveyResultRepository.QuestionRespondentCount() {
            @Override public Long getSrvyQstnSn() { return qstnSn; }
            @Override public long getCnt() { return cnt; }
        };
    }

    private static SurveyResultRepository.ArticleCount count(Long artclSn, long cnt) {
        return new SurveyResultRepository.ArticleCount() {
            @Override public Long getSrvyArtclSn() { return artclSn; }
            @Override public long getCnt() { return cnt; }
        };
    }

    // ---------- 응답 표시 ----------

    @Test
    @DisplayName("응답 목록은 여러 문항의 선택 내용을 페이지당 한 번에 조회하고 중복 항목 조회를 합친다")
    void responseListEnrichesChoicesWithOneBatchWithoutMutatingStoredAnswers() {
        var first = response(1L, 201L, 301L, 401L, null, null);
        var second = response(2L, 201L, 302L, 402L, "", null);
        var duplicate = response(3L, 201L, 301L, 401L, null, null);
        var pageable = PageRequest.of(0, 10);
        given(resultRepository.searchResponses(null, "", NEWEST))
                .willReturn(new PageImpl<>(List.of(first, second, duplicate,
                        response(4L, 201L, 301L, 401L, "직접 쓴 답변", null),
                        response(5L, 201L, 302L, 402L, null, "기타 원문")), pageable, 23));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L, 302L)))
                .willReturn(List.of(article(401L, 301L, "예"), article(402L, 302L, "문화")));

        given(infoRepository.findAllById(List.of(201L))).willReturn(List.of(openSurvey()));

        authenticateWithPermissions("SURVEY_RSP_READ");
        Page<SurveyResultDto> result = service.getResponseList(null, null, pageable);

        assertThat(result.getContent()).extracting(SurveyResultDto::rspdntAnsCn)
                .containsExactly("예", "문화", "예", "직접 쓴 답변", null);
        // 기타 답 행의 항목도 같은 일괄 조회에서 해석해 따로 싣는다(402 는 이미 조회 대상이라 조회 ID 가 늘지 않는다).
        assertThat(result.getContent()).extracting(SurveyResultDto::artclCn)
                .containsExactly("예", "문화", "예", null, "문화");
        assertThat(result.getContent()).extracting(SurveyResultDto::srvyQstnSn).containsExactly(301L, 302L, 301L, 301L, 302L);
        assertThat(result.getContent().get(4).etcAnsCn()).isEqualTo("기타 원문");
        assertThat(result.getTotalElements()).isEqualTo(23);
        assertThat(first.getRspdntAnsCn()).isNull();
        assertThat(second.getRspdntAnsCn()).isEmpty();
        assertThat(result.getContent()).extracting(SurveyResultDto::srvyTtl).containsOnly("만족도 조사");
        verify(articleRepository).findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L, 302L));
        verifyNoMoreInteractions(articleRepository);
        verify(infoRepository).findAllById(List.of(201L));
        verifyNoMoreInteractions(infoRepository);
        verifyNoInteractions(questionRepository);
    }

    @Test
    @DisplayName("응답자 이름의 % 와 _ 는 글자로 찾는 값으로 넘긴다")
    void respondentKeywordIsPassedAsLiteralText() {
        given(resultRepository.searchResponses(null, "김!_!%", NEWEST)).willReturn(Page.empty());

        authenticateWithPermissions("SURVEY_RSP_READ");
        service.getResponseList(null, "김_%", PageRequest.of(0, 10));

        verify(resultRepository).searchResponses(null, "김!_!%", NEWEST);
    }

    @Test
    @DisplayName("설문으로 좁힌 조건을 저장소에 그대로 넘긴다")
    void responseListPassesTheSurveyFilterToTheRepository() {
        var pageable = PageRequest.of(0, 10);
        given(resultRepository.searchResponses(201L, "응답자", NEWEST)).willReturn(new PageImpl<>(List.of(
                response(1L, 201L, 301L, 401L, "답", null)), pageable, 1));
        given(infoRepository.findAllById(List.of(201L))).willReturn(List.of(openSurvey()));

        authenticateWithPermissions("SURVEY_RSP_READ");
        Page<SurveyResultDto> result = service.getResponseList(201L, "응답자", pageable);

        assertThat(result.getContent()).extracting(SurveyResultDto::srvyTtl).containsExactly("만족도 조사");
        verify(resultRepository).searchResponses(201L, "응답자", NEWEST);
        verifyNoMoreInteractions(resultRepository);
    }

    @Test
    @DisplayName("여러 설문의 응답이 섞인 목록은 행마다 제 설문 제목을 싣고, 지워진 설문의 응답은 제목 없이 나온다")
    void responseListCarriesEachSurveyTitle() {
        var pageable = PageRequest.of(0, 10);
        given(resultRepository.searchResponses(null, "", NEWEST)).willReturn(new PageImpl<>(List.of(
                response(1L, 201L, 301L, 401L, "답", null),
                response(2L, 202L, 311L, 411L, "답", null),
                response(3L, 203L, 321L, 421L, "답", null),
                response(4L, 201L, 301L, 401L, "답", null))));
        given(infoRepository.findAllById(List.of(201L, 202L, 203L))).willReturn(List.of(openSurvey(),
                SurveyInfo.builder().srvySn(202L).srvyTtl("복지 수요 조사").srvyTmpltSn(101L).build()));

        authenticateWithPermissions("SURVEY_RSP_READ");
        List<SurveyResultDto> result = service.getResponseList(null, "", pageable).getContent();

        assertThat(result).extracting(SurveyResultDto::srvyTtl)
                .containsExactly("만족도 조사", "복지 수요 조사", null, "만족도 조사");
        verify(infoRepository).findAllById(List.of(201L, 202L, 203L));
        verifyNoMoreInteractions(infoRepository);
    }

    @Test
    @DisplayName("글 답이 저장된 행은 원문을 보존하고 항목을 추가 조회하지 않는다")
    void responseListPreservesWrittenAnswersWithoutLookup() {
        var pageable = PageRequest.of(0, 10);
        given(resultRepository.searchResponses(null, "응답자", NEWEST)).willReturn(new PageImpl<>(List.of(
                response(1L, 201L, 301L, 401L, "  자유서술 원문  ", null),
                response(3L, 201L, 301L, 401L, "기존 답변 우선", "기타 원문"))));

        authenticateWithPermissions("SURVEY_RSP_READ");
        List<SurveyResultDto> result = service.getResponseList(null, "응답자", pageable).getContent();

        assertThat(result).extracting(SurveyResultDto::rspdntAnsCn).containsExactly("  자유서술 원문  ", "기존 답변 우선");
        assertThat(result).extracting(SurveyResultDto::etcAnsCn).containsExactly(null, "기타 원문");
        assertThat(result).extracting(SurveyResultDto::artclCn).containsExactly(null, null);
        verifyNoInteractions(articleRepository, questionRepository);
    }

    // 한 문항에 '기타' 항목이 여럿이면 관리자는 기타 답만으로 어느 항목의 글인지 알 수 없다. 응답 내용 칸은 비워 둔다 — 화면이
    //   저장된 글 답과 보강한 항목 이름을 구별할 수 없게 되기 때문이다.
    @Test
    @DisplayName("기타 답 행은 응답 내용을 비워 두고 고른 항목의 내용을 따로 싣는다")
    void responseListCarriesTheChosenArticleOfOtherAnswers() {
        var pageable = PageRequest.of(0, 10);
        given(resultRepository.searchResponses(null, "응답자", NEWEST)).willReturn(new PageImpl<>(List.of(
                response(1L, 201L, 301L, 401L, null, "비용 원문"),
                response(2L, 201L, 301L, 402L, "", "일정 원문"))));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L)))
                .willReturn(List.of(article(401L, 301L, "기타 비용"), article(402L, 301L, "기타 일정")));

        authenticateWithPermissions("SURVEY_RSP_READ");
        List<SurveyResultDto> result = service.getResponseList(null, "응답자", pageable).getContent();

        assertThat(result).extracting(SurveyResultDto::artclCn).containsExactly("기타 비용", "기타 일정");
        assertThat(result).extracting(SurveyResultDto::rspdntAnsCn).containsExactly(null, "");
        assertThat(result).extracting(SurveyResultDto::etcAnsCn).containsExactly("비용 원문", "일정 원문");
        verify(articleRepository).findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L));
        verifyNoMoreInteractions(articleRepository);
        verifyNoInteractions(questionRepository);
    }

    @Test
    @DisplayName("타설문·타문항 항목 내용과 삭제된 선택지는 응답에 보강하지 않는다")
    void responseListDoesNotExposeForeignOrDeletedArticleContent() {
        var pageable = PageRequest.of(0, 10);
        given(resultRepository.searchResponses(null, "", NEWEST)).willReturn(new PageImpl<>(List.of(
                response(1L, 201L, 301L, 401L, null, null),
                response(2L, 201L, 301L, 402L, null, null),
                response(3L, 201L, 301L, 403L, "", null),
                response(4L, 201L, 301L, 401L, null, "기타 원문"),
                response(5L, 201L, 301L, 402L, null, "기타 원문"))));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L)))
                .willReturn(List.of(
                        SurveyArticle.builder().srvyArtclSn(401L).srvySn(999L).srvyQstnSn(301L).artclCn("다른 설문의 내용").build(),
                        article(402L, 999L, "다른 문항의 내용")));

        authenticateWithPermissions("SURVEY_RSP_READ");
        List<SurveyResultDto> result = service.getResponseList(null, null, pageable).getContent();

        assertThat(result).extracting(SurveyResultDto::rspdntAnsCn).containsExactly(null, null, "", null, null);
        // 기타 답 행의 항목 칸도 같은 소속 검사를 거친다.
        assertThat(result).extracting(SurveyResultDto::artclCn).containsExactly(null, null, null, null, null);
        verifyNoInteractions(questionRepository);
    }

    @Test
    @DisplayName("응답 단건도 목록과 같은 선택 항목 내용과 설문 제목을 반환한다")
    void responseDetailUsesTheSameChoiceContent() {
        given(resultRepository.findById(1L)).willReturn(java.util.Optional.of(response(1L, 201L, 301L, 401L, null, null)));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L)))
                .willReturn(List.of(article(401L, 301L, "선택 내용")));
        given(infoRepository.findAllById(List.of(201L))).willReturn(List.of(openSurvey()));

        authenticateWithPermissions("SURVEY_RSP_READ");
        SurveyResultDto detail = service.getResponse(1L);
        assertThat(detail.rspdntAnsCn()).isEqualTo("선택 내용");
        assertThat(detail.artclCn()).isEqualTo("선택 내용");
        assertThat(detail.srvyTtl()).isEqualTo("만족도 조사");

        verify(articleRepository).findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L));
        verifyNoMoreInteractions(articleRepository);
    }

    @Test
    @DisplayName("응답 단건의 기타 답도 응답 내용은 비워 두고 고른 항목의 내용을 따로 싣는다")
    void responseDetailCarriesTheChosenArticleOfAnOtherAnswer() {
        given(resultRepository.findById(1L)).willReturn(java.util.Optional.of(response(1L, 201L, 301L, 401L, null, "비용 원문")));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L)))
                .willReturn(List.of(article(401L, 301L, "기타 비용")));
        given(infoRepository.findAllById(List.of(201L))).willReturn(List.of(openSurvey()));

        authenticateWithPermissions("SURVEY_RSP_READ");
        SurveyResultDto detail = service.getResponse(1L);
        assertThat(detail.artclCn()).isEqualTo("기타 비용");
        assertThat(detail.rspdntAnsCn()).isNull();
        assertThat(detail.etcAnsCn()).isEqualTo("비용 원문");
    }

    @Test
    @DisplayName("동명 선택 항목이 있는 기존 문항은 목록·단건·통계에서 순번 표식으로 구별한다")
    void duplicateChoiceLabelsAreDisambiguatedAcrossListDetailAndStats() {
        SurveyArticle first = SurveyArticle.builder().srvyArtclSn(401L).srvyQstnSn(301L).srvySn(201L).artclSn(1L).artclCn("만족").build();
        SurveyArticle second = SurveyArticle.builder().srvyArtclSn(402L).srvyQstnSn(301L).srvySn(201L).artclSn(2L).artclCn("기타").build();
        SurveyArticle third = SurveyArticle.builder().srvyArtclSn(403L).srvyQstnSn(301L).srvySn(201L).artclSn(3L).artclCn(" 기타 ").build();
        var pageable = PageRequest.of(0, 10);
        given(resultRepository.searchResponses(null, "", NEWEST)).willReturn(new PageImpl<>(List.of(
                response(1L, 201L, 301L, 401L, null, null),
                response(2L, 201L, 301L, 402L, null, "첫째 기타"),
                response(3L, 201L, 301L, 403L, null, "둘째 기타"))));
        given(resultRepository.findById(3L)).willReturn(java.util.Optional.of(response(3L, 201L, 301L, 403L, null, "둘째 기타")));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(List.of(301L)))
                .willReturn(List.of(first, second, third));
        given(infoRepository.findAllById(List.of(201L))).willReturn(List.of(openSurvey()));
        given(infoRepository.findById(201L)).willReturn(java.util.Optional.of(endedSurvey()));
        given(questionRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of(question(301L, "의견", "1")));
        given(resultRepository.countGroupedByArticle(201L)).willReturn(List.of(count(401L, 1), count(402L, 1), count(403L, 1)));
        given(resultRepository.countRespondentsGroupedByQuestion(201L)).willReturn(List.of(respondents(301L, 3)));

        authenticateWithPermissions("SURVEY_RSP_READ");
        List<SurveyResultDto> list = service.getResponseList(null, "", pageable).getContent();
        assertThat(list).extracting(SurveyResultDto::artclCn).containsExactly("만족", "기타 (항목 2)", "기타 (항목 3)");
        assertThat(list.get(0).rspdntAnsCn()).isEqualTo("만족");
        assertThat(service.getResponse(3L).artclCn()).isEqualTo("기타 (항목 3)");
        assertThat(service.getStats(201L)).extracting(SurveyStatsDto::artclCn)
                .containsExactly("만족", "기타 (항목 2)", "기타 (항목 3)");
    }

    @Test
    @DisplayName("빈 응답 페이지는 선택 항목도 설문 제목도 조회하지 않는다")
    void emptyResponsePageDoesNotQueryArticles() {
        var pageable = PageRequest.of(0, 10);
        given(resultRepository.searchResponses(null, "", NEWEST)).willReturn(Page.empty(pageable));

        authenticateWithPermissions("SURVEY_RSP_READ");
        assertThat(service.getResponseList(null, null, pageable)).isEmpty();

        verifyNoInteractions(articleRepository, questionRepository, infoRepository);
    }

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    private void authenticateWithPermissions(String... permissions) {
        CustomUserDetails userDetails = CustomUserDetails.builder()
                .userId("survey-reader")
                .esntlId("USR_SURVEY_001")
                .enabled(true)
                .permissions(List.of(permissions))
                .build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(userDetails, null, userDetails.getAuthorities()));
    }

    @Test
    @DisplayName("🔒 응답 목록·단건 조회는 SURVEY_RSP_READ 권한이 없으면 저장소에 닿지 않고 ACCESS_DENIED 를 던진다")
    void responseReadRejectsCallerWithoutSurveyRspReadPermission() {
        SecurityContextHolder.clearContext();
        assertThatThrownBy(() -> service.getResponseList(201L, null, PageRequest.of(0, 10)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThatThrownBy(() -> service.getResponse(1L))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);

        authenticateWithPermissions("SURVEY_READ_ALL");
        assertThatThrownBy(() -> service.getResponseList(201L, "", PageRequest.of(0, 10)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        assertThatThrownBy(() -> service.getResponse(1L))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);

        verifyNoInteractions(resultRepository, articleRepository, questionRepository, infoRepository);
    }

    private static SurveyResult response(Long id, Long surveyId, Long questionId, Long articleId, String answer, String other) {
        return SurveyResult.builder().srvyRspnsSn(id).srvySn(surveyId).srvyQstnSn(questionId).srvyArtclSn(articleId)
                .rspdntAnsCn(answer).etcAnsCn(other).build();
    }

    // ---------- 통계 ----------

    /**
     * 비율은 <b>문항 단위 합계</b>로 나눈다. 설문 전체 응답 수로 나누면 문항마다 응답 수가 다를 때
     * 합이 100% 가 되지 않는다 — 이 테스트가 그 실수를 막는다.
     */
    @Test
    @DisplayName("통계 - 비율은 설문 전체가 아니라 문항 단위 합계로 계산된다")
    void statsPercentageIsPerQuestion() {
        given(infoRepository.findById(201L)).willReturn(java.util.Optional.of(endedSurvey()));
        given(questionRepository.findBySrvySnOrderByQstnSnAsc(201L))
                .willReturn(List.of(question(301L, "만족하십니까", "1"), question(302L, "재이용 의향", "1")));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(any()))
                .willReturn(List.of(article(401L, 301L, "예"), article(402L, 301L, "아니오"),
                        article(403L, 302L, "예")));
        // Q1 은 3+1=4건, Q2 는 1건. 설문 전체(5)로 나누면 A1 은 60% 가 되고 Q1 합계가 100% 가 안 된다.
        given(resultRepository.countGroupedByArticle(201L))
                .willReturn(List.of(count(401L, 3), count(402L, 1), count(403L, 1)));
        given(resultRepository.countRespondentsGroupedByQuestion(201L))
                .willReturn(List.of(respondents(301L, 4), respondents(302L, 1)));

        List<SurveyStatsDto> stats = service.getStats(201L);

        assertThat(stats).hasSize(3);
        assertThat(stats.get(0).respondentCount()).isEqualTo(4);
        assertThat(stats.get(0).percentage()).as("A1: 3/4 = 75%").isEqualTo(75.0);
        assertThat(stats.get(1).percentage()).as("A2: 1/4 = 25%").isEqualTo(25.0);
        assertThat(stats.get(2).percentage()).as("A3: 1/1 = 100%").isEqualTo(100.0);
        assertThat(stats.get(0).percentage() + stats.get(1).percentage())
                .as("한 문항의 항목 비율 합은 100% 여야 한다").isEqualTo(100.0);
    }

    /** 아무도 고르지 않은 선택지가 목록에서 사라지면 분포를 읽을 수 없다. */
    @Test
    @DisplayName("통계 - 응답 0건인 항목도 0% 행으로 포함된다")
    void statsIncludeZeroCountArticles() {
        given(infoRepository.findById(201L)).willReturn(java.util.Optional.of(endedSurvey()));
        given(questionRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of(question(301L, "질문", "1")));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(any()))
                .willReturn(List.of(article(401L, 301L, "예"), article(402L, 301L, "아니오")));
        given(resultRepository.countGroupedByArticle(201L)).willReturn(List.of(count(401L, 2)));
        given(resultRepository.countRespondentsGroupedByQuestion(201L)).willReturn(List.of(respondents(301L, 2)));

        List<SurveyStatsDto> stats = service.getStats(201L);

        assertThat(stats).hasSize(2);
        assertThat(stats.get(1).artclCn()).isEqualTo("아니오");
        assertThat(stats.get(1).count()).isZero();
        assertThat(stats.get(1).percentage()).isZero();
    }

    /** 응답이 하나도 없을 때 0 으로 나누면 안 된다. */
    @Test
    @DisplayName("통계 - 응답이 0건이어도 0 나눗셈 없이 0% 를 반환한다")
    void statsHandleZeroTotal() {
        given(infoRepository.findById(201L)).willReturn(java.util.Optional.of(endedSurvey()));
        given(questionRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of(question(301L, "질문", "1")));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(any()))
                .willReturn(List.of(article(401L, 301L, "예")));
        given(resultRepository.countGroupedByArticle(201L)).willReturn(List.of());

        List<SurveyStatsDto> stats = service.getStats(201L);

        assertThat(stats).hasSize(1);
        assertThat(stats.get(0).percentage()).isZero();
    }

    /**
     * 🚨 [DIP V8] 복수선택 문항은 선택 합계가 아니라 <b>응답자 수</b>로 나눈다. 10명이 두 개씩 고르면
     * 합계는 20 이라, 종전 계산은 10명 모두 고른 항목을 50% 로 보였다.
     */
    @Test
    @DisplayName("🚨 통계 - 복수선택 문항의 비율 분모는 응답자 수다 (DIP V8)")
    void statsMultiChoiceUsesRespondents() {
        given(infoRepository.findById(201L)).willReturn(java.util.Optional.of(endedSurvey()));
        given(questionRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of(question(301L, "관심 분야(복수)", "1")));
        given(articleRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(any()))
                .willReturn(List.of(article(401L, 301L, "교육"), article(402L, 301L, "복지"), article(403L, 301L, "문화")));
        given(resultRepository.countGroupedByArticle(201L))
                .willReturn(List.of(count(401L, 10), count(402L, 6), count(403L, 4)));
        given(resultRepository.countRespondentsGroupedByQuestion(201L)).willReturn(List.of(respondents(301L, 10)));

        List<SurveyStatsDto> stats = service.getStats(201L);

        assertThat(stats).extracting(SurveyStatsDto::percentage).containsExactly(100.0, 60.0, 40.0);
        assertThat(stats).allSatisfy(stat -> assertThat(stat.respondentCount()).isEqualTo(10));
    }

    @Test
    @DisplayName("통계 - 존재하지 않는 설문이면 404")
    void statsRejectUnknownSurvey() {
        given(infoRepository.findById(999L)).willReturn(java.util.Optional.empty());
        assertThatThrownBy(() -> service.getStats(999L)).isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("🔒 통계 - 진행 중인 설문의 결과는 아직 응답하지 않은 사람에게 숨긴다(C012) — 응답한 사람과 설문 관리자는 본다")
    void statsHideInProgressResultsUntilResponded() {
        given(infoRepository.findById(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(questionRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of());

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission(org.mockito.ArgumentMatchers.anyString())).thenReturn(false);
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(java.util.Optional.of("user1"));
            given(resultRepository.existsBySrvySnAndFrstRgtrId(201L, "user1")).willReturn(false);
            assertThatThrownBy(() -> service.getStats(201L)).isInstanceOf(BusinessException.class)
                    .hasMessage(SurveyResultService.IN_PROGRESS_RESULTS_HIDDEN)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_STATE);

            given(resultRepository.existsBySrvySnAndFrstRgtrId(201L, "user1")).willReturn(true);
            assertThat(service.getStats(201L)).isEmpty();

            given(resultRepository.existsBySrvySnAndFrstRgtrId(201L, "user1")).willReturn(false);
            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("SURVEY_READ_ALL")).thenReturn(true);
            assertThat(service.getStats(201L)).isEmpty();
        }
    }

    @Test
    @DisplayName("통계 - 시작 전·끝난 설문과 기간을 판정할 수 없는 설문(형식 오류)의 결과는 숨기지 않는다")
    void statsShowResultsOutsideTheResponsePeriodOrWhenPeriodIsUnreadable() {
        given(questionRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of());
        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission(org.mockito.ArgumentMatchers.anyString())).thenReturn(false);
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(java.util.Optional.of("user1"));
            for (SurveyInfo survey : List.of(endedSurvey(), surveyWithPeriod("29990101", "29991231"),
                    surveyWithPeriod("2026-11-", "29991231"))) {
                given(infoRepository.findById(201L)).willReturn(java.util.Optional.of(survey));
                assertThat(service.getStats(201L)).isEmpty();
            }
        }
        verify(resultRepository, never()).existsBySrvySnAndFrstRgtrId(any(), any());
    }

    @Test
    @DisplayName("🔒 통계 - 작성 중인(비공개) 설문 통계는 관리자·편집 권한 없이는 404 로 차단한다")
    void statsRejectDraftSurveyForGeneralRespondents() {
        SurveyInfo draft = SurveyInfo.builder().srvySn(301L).srvyTtl("비공개 설문").srvyTmpltSn(101L).build();
        given(infoRepository.findById(301L)).willReturn(java.util.Optional.of(draft));
        given(questionRepository.findBySrvySnOrderByQstnSnAsc(301L)).willReturn(List.of());

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("SURVEY_UPDATE_ALL")).thenReturn(false);
            // 결정 21 — 조회 전체 권한만으로는 작성 중인 설문을 보지 못한다.
            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("SURVEY_READ_ALL")).thenReturn(true);
            assertThatThrownBy(() -> service.getStats(301L))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);

            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("SURVEY_UPDATE_ALL")).thenReturn(true);
            assertThat(service.getStats(301L)).isEmpty();
        }
    }

    // ---------- 제출 ----------

    /**
     * 🔒 다른 설문의 항목 ID 를 실어 보내면 통계가 오염된다. 문항·항목이 정말 이 설문의 것인지
     * 검사하지 않으면 어떤 항목의 득표수든 임의로 올릴 수 있다.
     */
    private void givenOptions(List<SurveyQuestion> questions, List<SurveyArticle> articles) {
        var options = new java.util.ArrayList<SurveyQuestionRepository.SubmissionOption>();
        for (var question : questions) {
            var choices = articles.stream().filter(a -> question.getSrvyQstnSn().equals(a.getSrvyQstnSn())).toList();
            if (choices.isEmpty()) options.add(new SurveyQuestionRepository.SubmissionOption(question, null, null));
            for (var choice : choices) {
                options.add(new SurveyQuestionRepository.SubmissionOption(question, choice.getSrvyArtclSn(), choice.getEtcAnsYn()));
            }
        }
        given(questionRepository.findSubmissionOptions(201L)).willReturn(options);
    }

    @Test
    @DisplayName("🔒 제출 - 다른 설문의 문항 ID 는 거부한다 (통계 오염 차단)")
    void submitRejectsForeignQuestion() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        givenOptions(List.of(question(301L, "질문", "1")),
                List.of(article(401L, 301L, "예")));

        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "홍길동",
                List.of(new SurveyResponseSubmitDto.Answer(999L, 401L, "예", null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, dto))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("해당 설문의 문항이 아닙니다");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    /** 항목이 다른 문항 소속이면 거부한다 — 문항만 맞추고 항목을 바꿔치는 우회를 막는다. */
    @Test
    @DisplayName("🔒 제출 - 문항은 맞아도 항목이 다른 문항 소속이면 거부한다")
    void submitRejectsArticleFromAnotherQuestion() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        givenOptions(List.of(question(301L, "질문1", "1"), question(302L, "질문2", "1")),
                List.of(article(401L, 301L, "예"), article(402L, 302L, "예")));

        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "홍길동",
                List.of(new SurveyResponseSubmitDto.Answer(301L, 402L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, dto))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("해당 문항의 항목이 아닙니다");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("🔒 제출 - 같은 사용자의 재제출은 거부한다")
    void submitRejectsDuplicate() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(201L, "user1")).willReturn(true);

        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "홍길동",
                List.of(new SurveyResponseSubmitDto.Answer(301L, 401L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, dto))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("이미 응답한 설문입니다");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("🔒 제출 - 로그인하지 않으면 거부한다 (제출자 식별이 감사 컬럼뿐이다)")
    void submitRequiresLogin() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));

        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "홍길동",
                List.of(new SurveyResponseSubmitDto.Answer(301L, 401L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.empty());

            assertThatThrownBy(() -> service.submitResponse(201L, dto))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("로그인이 필요합니다");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("[DIP B4 P6, D4] 선택지가 있는 문항에 하나라도 답하지 않으면 400 이고 저장하지 않는다")
    void submitRequiresEveryAnswerableQuestion() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        givenOptions(List.of(
                question(301L, "질문1", "1"), question(302L, "질문2", "1"), question(303L, "선택지 없는 문항", "2")),
                List.of(article(401L, 301L, "예"), article(402L, 302L, "아니오")));

        SurveyResponseSubmitDto partial = new SurveyResponseSubmitDto(0, "홍길동",
                List.of(new SurveyResponseSubmitDto.Answer(301L, 401L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, partial))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("모든 문항에 답해 주세요")
                    .hasMessageContaining("질문2")
                    // 고를 선택지가 없는 문항은 답할 수 없으므로 필수가 아니다.
                    .hasMessageNotContaining("선택지 없는 문항");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("🚨 주관식 문항은 답변 칸에 글로 답한다 — 빈 답은 거부하고, 적은 답은 그 칸의 응답 내용으로 저장한다 (2026-10-27)")
    void submitFreeTextRequiresWrittenAnswer() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        givenOptions(List.of(question(301L, "만족하십니까", "1"), question(302L, "개선할 점을 적어 주세요", "2")),
                List.of(article(401L, 301L, "예"), article(402L, 302L, "자유 응답")));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            for (String blank : new String[] {null, "", "   "}) {
                SurveyResponseSubmitDto empty = new SurveyResponseSubmitDto(0, null, List.of(
                        new SurveyResponseSubmitDto.Answer(301L, 401L, null, null),
                        new SurveyResponseSubmitDto.Answer(302L, 402L, blank, null)));
                assertThatThrownBy(() -> service.submitResponse(201L, empty))
                        .isInstanceOf(BusinessException.class)
                        .hasMessageContaining("주관식 문항에 답을 적어 주세요")
                        .hasMessageContaining("개선할 점을 적어 주세요");
            }
            verify(resultRepository, never()).saveAll(any());
            verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());

            service.submitResponse(201L, new SurveyResponseSubmitDto(0, null, List.of(
                    new SurveyResponseSubmitDto.Answer(301L, 401L, null, null),
                    new SurveyResponseSubmitDto.Answer(302L, 402L, "회의를 줄였으면 합니다", null))));
        }

        List<SurveyResult> saved = captureBatchInsert();
        assertThat(saved).hasSize(2);
        assertThat(saved.get(1).getSrvyQstnSn()).isEqualTo(302L);
        assertThat(saved.get(1).getSrvyArtclSn()).isEqualTo(402L);
        assertThat(saved.get(1).getRspdntAnsCn()).isEqualTo("회의를 줄였으면 합니다");
    }

    @Test
    @DisplayName("제출 - 답변 N건이 응답 행 N개가 된다")
    void submitCreatesOneRowPerAnswer() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        givenOptions(List.of(question(301L, "질문1", "1"), question(302L, "질문2", "1")),
                List.of(article(401L, 301L, "예"), article(402L, 302L, "아니오")));

        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "홍길동", List.of(
                new SurveyResponseSubmitDto.Answer(301L, 401L, null, null),
                new SurveyResponseSubmitDto.Answer(302L, 402L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            int saved = service.submitResponse(201L, dto);
            assertThat(saved).isEqualTo(2);
        }

        verify(resultRepository, never()).saveAll(any());
        List<SurveyResult> saved = captureBatchInsert();
        assertThat(saved).hasSize(2);
        assertThat(saved.get(0).getSrvySn()).isEqualTo(201L);
        assertThat(saved.get(0).getSrvyQstnSn()).isEqualTo(301L);
        assertThat(saved.get(1).getSrvyQstnSn()).isEqualTo(302L);
        assertThat(saved.get(0).getSrvyArtclSn()).isEqualTo(401L);
        assertThat(saved.get(1).getSrvyArtclSn()).isEqualTo(402L);
        assertThat(saved.get(0).getRspdntAnsCn()).isNull();
        assertThat(saved.get(1).getRspdntAnsCn()).isNull();
        assertThat(saved.get(0).getEtcAnsCn()).isNull();
        assertThat(saved.get(1).getEtcAnsCn()).isNull();
        assertThat(saved.get(0).getSrvyTmpltSn()).isEqualTo(101L);
        assertThat(saved.get(1).getSrvyTmpltSn()).isEqualTo(101L);
        assertThat(saved.get(0).getRspnsNm()).isEqualTo("user1");
    }

    @Test
    @DisplayName("🚨 제출 - 응답자 이름은 인증 주체에서 온다, 요청 본문의 이름이 아니다 (DIP V8)")
    void submitRecordsPrincipalName() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        givenOptions(List.of(question(301L, "질문", "1")),
                List.of(article(401L, 301L, "예")));
        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "사칭한 이름",
                List.of(new SurveyResponseSubmitDto.Answer(301L, 401L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentUserNm)
                    .thenReturn(java.util.Optional.of("김응답"));

            service.submitResponse(201L, dto);
        }

        @SuppressWarnings("unchecked")
        org.mockito.ArgumentCaptor<List<SurveyResult>> captor =
                org.mockito.ArgumentCaptor.forClass(List.class);
        verify(resultRepository).saveAll(captor.capture());
        assertThat(captor.getValue()).extracting(SurveyResult::getRspnsNm).containsExactly("김응답");
    }

    @Test
    @DisplayName("🔒 제출 - 문항별 최대 선택 개수(maxChcCnt)를 초과하면 거부한다")
    void submitRejectsExceedingMaxChoiceCount() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        SurveyQuestion singleChoiceQuestion = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).qstnSn(1L).qstnCn("단일선택 질문")
                .qstnTypeCd("1").maxChcCnt(1).build();
        givenOptions(List.of(singleChoiceQuestion),
                List.of(article(401L, 301L, "항목1"), article(402L, 301L, "항목2")));

        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "홍길동", List.of(
                new SurveyResponseSubmitDto.Answer(301L, 401L, null, null),
                new SurveyResponseSubmitDto.Answer(301L, 402L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, dto))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("문항의 최대 선택 개수를 초과했습니다");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("🔒 제출 - 동일 문항 내 중복 항목을 제출하면 거부한다")
    void submitRejectsDuplicateChoiceForSameQuestion() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        SurveyQuestion multiChoiceQuestion = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).qstnSn(1L).qstnCn("복수선택 질문")
                .qstnTypeCd("1").maxChcCnt(3).build();
        givenOptions(List.of(multiChoiceQuestion),
                List.of(article(401L, 301L, "항목1")));

        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "홍길동", List.of(
                new SurveyResponseSubmitDto.Answer(301L, 401L, null, null),
                new SurveyResponseSubmitDto.Answer(301L, 401L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, dto))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("동일한 항목을 중복 선택할 수 없습니다");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("🔒 제출 - maxChcCnt 가 NULL 이면 단일선택으로 강제한다 (화면이 라디오로 그리는 문항)")
    void submitTreatsNullMaxChoiceAsSingleChoice() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        // maxChcCnt 미지정 = 물리 컬럼 NULL. 화면은 `maxChcCnt ?? 1` 로 라디오를 그린다.
        SurveyQuestion nullMaxQuestion = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).qstnSn(1L).qstnCn("최대 선택 미지정 질문")
                .qstnTypeCd("1").build();
        givenOptions(List.of(nullMaxQuestion),
                List.of(article(401L, 301L, "항목1"), article(402L, 301L, "항목2")));

        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, "홍길동", List.of(
                new SurveyResponseSubmitDto.Answer(301L, 401L, null, null),
                new SurveyResponseSubmitDto.Answer(301L, 402L, null, null)));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, dto))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("최대 1개");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    // ---------- 답 칸과 문항 유형 (2026-11-14) ----------

    /** 객관식 301(선택지 401 일반·402 기타)과 주관식 302(답 칸 403)인 열린 설문. */
    private void choiceAndFreeText() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(openSurvey()));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        givenOptions(List.of(question(301L, "선호 시간대", "1"), question(302L, "개선할 점", "2")),
                List.of(
                article(401L, 301L, "오전"),
                SurveyArticle.builder().srvyArtclSn(402L).srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).artclSn(2L)
                        .artclCn("기타").etcAnsYn("Y").build(),
                article(403L, 302L, "답")));
    }

    private void assertRejected(String expected, SurveyResponseSubmitDto.Answer... answers) {
        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(java.util.Optional.of("user1"));
            assertThatThrownBy(() -> service.submitResponse(201L, new SurveyResponseSubmitDto(0, null, List.of(answers))))
                    .isInstanceOf(BusinessException.class).hasMessageContaining(expected);
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("[2026-11-14] 객관식 문항에 실린 글 답은 저장하지 않는다 — 응답 관리 화면에 화면이 받지 않는 글이 나오지 않게")
    void choiceQuestionDropsWrittenAnswer() {
        choiceAndFreeText();
        // 옛 호출자는 고른 항목과 함께 글 칸을 채워 보낸다(원본의 실제 DB 시험 고정물도 같다) — 거부하지 않고 고른 항목만 남긴다.
        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, null, List.of(
                new SurveyResponseSubmitDto.Answer(301L, 401L, "임의 글", null),
                new SurveyResponseSubmitDto.Answer(302L, 403L, "회의를 줄였으면 합니다", null)));
        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(java.util.Optional.of("user1"));
            assertThat(service.submitResponse(201L, dto)).isEqualTo(2);
        }
        List<SurveyResult> saved = captureBatchInsert();
        assertThat(saved.get(0).getSrvyArtclSn()).isEqualTo(401L);
        assertThat(saved.get(0).getRspdntAnsCn()).isNull();
        assertThat(saved.get(1).getSrvyArtclSn()).isEqualTo(403L);
        assertThat(saved.get(1).getRspdntAnsCn()).isEqualTo("회의를 줄였으면 합니다");
    }

    @Test
    @DisplayName("[2026-11-14] 기타 답은 기타 항목을 고를 때만 받는다 — 일반 항목·주관식에 실으면 400 이다")
    void otherAnswerOnlyWithTheOtherArticle() {
        choiceAndFreeText();
        assertRejected("기타 답은",
                new SurveyResponseSubmitDto.Answer(301L, 401L, null, "임의 글"),
                new SurveyResponseSubmitDto.Answer(302L, 403L, "회의를 줄였으면 합니다", null));
        org.mockito.Mockito.reset(resultRepository);
        given(resultRepository.existsBySrvySnAndFrstRgtrId(anyLong(), anyString())).willReturn(false);
        assertRejected("기타 답은",
                new SurveyResponseSubmitDto.Answer(301L, 401L, null, null),
                new SurveyResponseSubmitDto.Answer(302L, 403L, "회의를 줄였으면 합니다", "임의 글"));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(longs = {401L, 402L})
    void blankOtherAnswersAreAbsent(long choice) {
        choiceAndFreeText();
        var dto = new SurveyResponseSubmitDto(0, null, List.of(
                new SurveyResponseSubmitDto.Answer(301L, choice, null, "  \t"),
                new SurveyResponseSubmitDto.Answer(302L, 403L, "유효한 글", " ")));
        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(java.util.Optional.of("user1"));
            assertThat(service.submitResponse(201L, dto)).isEqualTo(2);
        }
        assertThat(captureBatchInsert()).allSatisfy(row -> assertThat(row.getEtcAnsCn()).isNull());
    }

    @Test
    @DisplayName("[2026-11-14] 화면이 보내는 형태(기타 항목의 기타 답, 주관식의 글 답)는 그대로 저장한다")
    void screenShapedAnswersAreSaved() {
        choiceAndFreeText();
        SurveyResponseSubmitDto dto = new SurveyResponseSubmitDto(0, null, List.of(
                new SurveyResponseSubmitDto.Answer(301L, 402L, null, " 저녁 "),
                new SurveyResponseSubmitDto.Answer(302L, 403L, "회의를 줄였으면 합니다", null)));
        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(java.util.Optional.of("user1"));
            assertThat(service.submitResponse(201L, dto)).isEqualTo(2);
        }
        List<SurveyResult> saved = captureBatchInsert();
        assertThat(saved.get(0).getEtcAnsCn()).isEqualTo(" 저녁 ");
        assertThat(saved.get(0).getRspdntAnsCn()).isNull();
        assertThat(saved.get(1).getEtcAnsCn()).isNull();
        assertThat(saved.get(1).getRspdntAnsCn()).isEqualTo("회의를 줄였으면 합니다");
    }

    // ---------- 기간 가드 (2026-09-05) ----------
    //
    // 종전에는 존재·중복만 검사해 종료된 설문·시작 전 설문에도 응답이 저장됐다. 같은 도메인의
    // 투표(OnlinePollService.vote)는 막고 있었다. 오늘 날짜에 의존하지 않도록 경계를 멀리 둔다.

    private static SurveyResponseSubmitDto oneAnswer() {
        return new SurveyResponseSubmitDto(0, "홍길동",
                List.of(new SurveyResponseSubmitDto.Answer(301L, 401L, null, null)));
    }

    @Test
    @DisplayName("🔒 제출 - 종료된 설문에는 응답할 수 없다")
    void submitRejectsClosedSurvey() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(surveyWithPeriod("20000101", "20000131")));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, oneAnswer()))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("이미 종료된 설문입니다")
                    .hasMessageContaining("2000-01-31");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("🔒 제출 - 시작 전 설문에는 응답할 수 없다")
    void submitRejectsScheduledSurvey() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(surveyWithPeriod("29990101", "29991231")));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, oneAnswer()))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("아직 시작되지 않은 설문입니다")
                    .hasMessageContaining("2999-01-01");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }

    @Test
    @DisplayName("제출 - 비어 있는 기간 경계는 열린 것으로 본다 (기간 없는 설문은 계속 응답 가능)")
    void submitAllowsUnboundedPeriod() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(surveyWithPeriod(null, null)));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(201L, "user1")).willReturn(false);
        givenOptions(List.of(question(301L, "질문1", "1")),
                List.of(article(401L, 301L, "예")));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThat(service.submitResponse(201L, oneAnswer())).isEqualTo(1);
        }
        verify(resultRepository).saveAll(any());
    }

    @ParameterizedTest(name = "기간 {0}~{1}")
    @CsvSource({"20261119, 20261130", "20261101, 20261119"})
    @DisplayName("제출 - 서울 날짜가 시작일 또는 종료일과 같아도 응답을 저장한다")
    void submitIncludesBothPeriodBoundaries(String start, String end) {
        LocalDate today = LocalDate.of(2026, 11, 19);
        ZoneId seoul = ZoneId.of("Asia/Seoul");
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(surveyWithPeriod(start, end)));
        given(resultRepository.existsBySrvySnAndFrstRgtrId(201L, "user1")).willReturn(false);
        givenOptions(List.of(question(301L, "질문1", "1")),
                List.of(article(401L, 301L, "예")));

        try (var dates = org.mockito.Mockito.mockStatic(LocalDate.class, org.mockito.Mockito.CALLS_REAL_METHODS);
                var security = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            dates.when(() -> LocalDate.now(seoul)).thenReturn(today);
            security.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThat(service.submitResponse(201L, oneAnswer())).isEqualTo(1);
        }
        verify(resultRepository).saveAll(any());
    }

    @Test
    @DisplayName("🔒 제출 - 기간 값이 8자리 날짜가 아니면 판정 불가이며 열지 않는다")
    void submitRejectsMalformedPeriod() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(java.util.Optional.of(surveyWithPeriod("2026-09-", "20261231")));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(java.util.Optional.of("user1"));

            assertThatThrownBy(() -> service.submitResponse(201L, oneAnswer()))
                    .isInstanceOf(BusinessException.class)
                    .hasMessageContaining("설문 기간 정보를 확인할 수 없어");
        }
        verify(resultRepository, never()).saveAll(any());
        verify(resultRepository, never()).saveSubmissionBatch(any(), anyString(), any());
    }
}
