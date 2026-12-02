package nuri.business.service.survey;

import nuri.business.domain.survey.*;
import nuri.business.service.survey.dto.SurveyArticleDto;
import nuri.business.service.survey.dto.SurveyQuestionDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

@ExtendWith(MockitoExtension.class)
class SurveyEditingConcurrencyTest {

    /** 쓰기 서비스는 현재 권한을 다시 본다(백엔드 헌법 제8조). 권한을 따로 쥐지 않은 시험은 관리자로 돈다. */
    @org.junit.jupiter.api.BeforeEach
    void authorizeServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
    }

    @org.junit.jupiter.api.AfterEach
    void clearServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Mock private SurveyTemplateRepository tmplatRepository;
    @Mock private SurveyInfoRepository infoRepository;
    @Mock private SurveyQuestionRepository qesitmRepository;
    @Mock private SurveyArticleRepository iemRepository;
    @Mock private SurveyResultRepository rsltRepository;
    @Mock private SurveyRespondentRepository rspdntRepository;
    @InjectMocks private SurveyService service;

    /** 하위 쓰기는 설문 버전을 대조한다 — 앞선 것이 제출뿐이면 버전은 그대로라(제출은 버전을 올리지 않는다) 화면이 읽은 0 이 맞다. */
    private static SurveyInfo surveyAtVersionZero() {
        SurveyInfo survey = SurveyInfo.builder().srvySn(201L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(survey, "version", 0);
        return survey;
    }

    @Test
    void questionEditorChecksResponsesCommittedWhileItWasWaitingForSurveyLock() {
        SurveyQuestion question = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L)
                .qstnSn(1L).qstnCn("원래 문항").maxChcCnt(1).build();
        var responses = new AtomicLong();
        given(infoRepository.findSurveyIdByQuestionId(301L)).willReturn(Optional.of(201L));
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(rsltRepository.countBySrvyQstnSn(301L)).willAnswer(invocation -> responses.get());
        given(infoRepository.findByIdForSubmission(201L)).willAnswer(invocation -> {
            // 선행 제출이 응답을 커밋한 뒤 잠금이 넘어온다.
            responses.set(2L);
            return Optional.of(surveyAtVersionZero());
        });

        assertThatThrownBy(() -> service.updateQuestion(SurveyQuestionDto.builder().srvyQstnSn(301L).srvySn(201L)
                .qstnSn(1L).qstnCn("바꾼 문항").maxChcCnt(1).srvyVersion(0).build()))
                .isInstanceOfSatisfying(BusinessException.class, exception ->
                        assertThat(exception.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE));
        assertThat(question.getQstnCn()).isEqualTo("원래 문항");
    }

    /**
     * 잠금 뒤에 문항을 처음 읽어야 기다리는 동안 커밋된 내용과 비교한다. 잠금 전에 읽은 내용과 비교하면 요청 문구가 그 낡은 내용과 같아
     * 의미 변경을 보지 못하고, 응답이 모인 문항의 문구를 되돌린다.
     */
    @Test
    void questionEditorLoadsCommittedMeaningAfterSurveyLockInsteadOfComparingStaleEntity() {
        SurveyQuestion before = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L)
                .qstnSn(1L).qstnTypeCd("1").qstnCn("이전 문항").maxChcCnt(1).build();
        SurveyQuestion committed = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L)
                .qstnSn(1L).qstnTypeCd("1").qstnCn("응답받은 문항").maxChcCnt(1).build();
        var currentQuestion = new AtomicReference<>(before);
        var responses = new AtomicLong();
        given(infoRepository.findSurveyIdByQuestionId(301L)).willReturn(Optional.of(201L));
        given(qesitmRepository.findById(301L)).willAnswer(invocation -> Optional.of(currentQuestion.get()));
        given(rsltRepository.countBySrvyQstnSn(301L)).willAnswer(invocation -> responses.get());
        given(infoRepository.findByIdForSubmission(201L)).willAnswer(invocation -> {
            currentQuestion.set(committed);
            responses.set(2L);
            return Optional.of(surveyAtVersionZero());
        });

        assertThatThrownBy(() -> service.updateQuestion(SurveyQuestionDto.builder().srvyQstnSn(301L).srvySn(201L)
                .qstnSn(1L).qstnTypeCd("1").qstnCn("이전 문항").maxChcCnt(1).srvyVersion(0).build()))
                .isInstanceOfSatisfying(BusinessException.class, exception ->
                        assertThat(exception.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE));
        assertThat(committed.getQstnCn()).isEqualTo("응답받은 문항");
    }

    @Test
    void itemEditorLoadsCommittedMeaningAfterSurveyLockInsteadOfComparingStaleEntity() {
        SurveyArticle before = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L)
                .srvyQstnSn(301L).artclCn("이전 선택").build();
        SurveyArticle committed = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L)
                .srvyQstnSn(301L).artclCn("응답받은 선택").build();
        var currentItem = new AtomicReference<>(before);
        var responses = new AtomicLong();
        given(infoRepository.findSurveyIdByArticleId(401L)).willReturn(Optional.of(201L));
        given(iemRepository.findById(401L)).willAnswer(invocation -> Optional.of(currentItem.get()));
        given(rsltRepository.countBySrvyQstnSn(301L)).willAnswer(invocation -> responses.get());
        given(infoRepository.findByIdForSubmission(201L)).willAnswer(invocation -> {
            currentItem.set(committed);
            responses.set(2L);
            return Optional.of(surveyAtVersionZero());
        });

        assertThatThrownBy(() -> service.updateItem(SurveyArticleDto.builder().srvyArtclSn(401L)
                .artclSn(2L).artclCn("이전 선택").etcAnsYn("N").srvyVersion(0).build()))
                .isInstanceOfSatisfying(BusinessException.class, exception ->
                        assertThat(exception.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE));
        assertThat(committed.getArtclCn()).isEqualTo("응답받은 선택");
    }

    @Test
    void questionRemovedWhileEditorWasWaitingReturnsNotFoundWithoutChangingAnything() {
        given(infoRepository.findSurveyIdByQuestionId(301L)).willReturn(Optional.of(201L));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(
                Optional.of(SurveyInfo.builder().srvySn(201L).build()));
        given(qesitmRepository.findById(301L)).willReturn(Optional.empty());

        assertThatThrownBy(() -> service.updateQuestion(SurveyQuestionDto.builder().srvyQstnSn(301L).srvySn(201L).build()))
                .isInstanceOfSatisfying(BusinessException.class, exception ->
                        assertThat(exception.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND));
        verify(rsltRepository, never()).countBySrvyQstnSn(301L);
    }
}
