package nuri.business.service.survey;

import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.domain.survey.*;
import nuri.business.service.survey.dto.SurveyArticleDto;
import nuri.business.service.survey.dto.SurveyInfoDto;
import nuri.business.service.survey.dto.SurveyQuestionDto;
import nuri.business.service.survey.dto.SurveyTemplateDto;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.domain.Pageable;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@org.mockito.junit.jupiter.MockitoSettings(strictness = org.mockito.quality.Strictness.LENIENT)
@DisplayName("SurveyService 단위 테스트 (Full Coverage)")
class SurveyServiceTest {

    /** 정렬 없는 목록 요청은 최신순(일련번호 역순)으로 저장소에 간다(2026-11-21). */
    private static final Pageable NEWEST_SURVEY = PageRequest.of(0, 10, Sort.by(Sort.Direction.DESC, "srvySn"));
    private static final Pageable NEWEST_TEMPLATE = PageRequest.of(0, 10, Sort.by(Sort.Direction.DESC, "srvyTmpltSn"));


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

    @org.mockito.Spy
    nuri.business.service.survey.dto.SurveyTemplateMapper surveyTemplateMapper = new nuri.business.service.survey.dto.SurveyTemplateMapperImpl();

    @org.mockito.Spy
    nuri.business.service.survey.dto.SurveyInfoMapper surveyInfoMapper = new nuri.business.service.survey.dto.SurveyInfoMapperImpl();

    @org.mockito.Spy
    nuri.business.service.survey.dto.SurveyQuestionMapper surveyQuestionMapper = new nuri.business.service.survey.dto.SurveyQuestionMapperImpl();

    @org.mockito.Spy
    nuri.business.service.survey.dto.SurveyArticleMapper surveyArticleMapper = new nuri.business.service.survey.dto.SurveyArticleMapperImpl();

    @InjectMocks
    private SurveyService surveyService;

    @Mock
    private SurveyTemplateRepository tmplatRepository;
    @Mock
    private SurveyInfoRepository infoRepository;
    @Mock
    private SurveyQuestionRepository qesitmRepository;
    @Mock
    private SurveyArticleRepository iemRepository;
    @Mock
    private SurveyResultRepository rsltRepository;
    @Mock
    private SurveyRespondentRepository rspdntRepository;

    // ==========================================
    // 1. 설문 템플릿 테스트
    // ==========================================

    @Test
    @DisplayName("설문 템플릿 목록 조회 - 키워드 없음")
    void getTmplatList_NoKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        SurveyTemplate tmplat = SurveyTemplate.builder().srvyTmpltSn(101L).srvyTmpltTypeCd("Type1").build();
        given(tmplatRepository.findAll(NEWEST_TEMPLATE)).willReturn(new PageImpl<>(List.of(tmplat)));

        Page<SurveyTemplateDto> result = surveyService.getTmplatList(null, pageable);

        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getSrvyTmpltSn()).isEqualTo(101L);
    }

    @Test
    @DisplayName("설문 템플릿 목록 조회 - 키워드 있음")
    void getTmplatList_WithKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        SurveyTemplate tmplat = SurveyTemplate.builder().srvyTmpltSn(101L).srvyTmpltTypeCd("Type1").build();
        given(tmplatRepository.findBySrvyTmpltTypeCdContainingIgnoreCase(eq("Keyword"), any())).willReturn(new PageImpl<>(List.of(tmplat)));

        Page<SurveyTemplateDto> result = surveyService.getTmplatList("Keyword", pageable);

        assertThat(result.getContent()).hasSize(1);
        verify(tmplatRepository).findBySrvyTmpltTypeCdContainingIgnoreCase(eq("Keyword"), any());
    }

    @Test
    @DisplayName("설문 템플릿 상세 조회 - 성공")
    void getTmplat_Success() {
        SurveyTemplate tmplat = SurveyTemplate.builder().srvyTmpltSn(101L).build();
        given(tmplatRepository.findById(101L)).willReturn(Optional.of(tmplat));

        SurveyTemplateDto result = surveyService.getTmplat(101L);

        assertThat(result.getSrvyTmpltSn()).isEqualTo(101L);
    }

    @Test
    @DisplayName("설문 템플릿 상세 조회 - 자원 없음 예외")
    void getTmplat_NotFound_ShouldThrowBusinessException() {
        given(tmplatRepository.findById(101L)).willReturn(Optional.empty());

        assertThatThrownBy(() -> surveyService.getTmplat(101L))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("Resource Not Found");
    }

    @Test
    @DisplayName("설문 템플릿 등록 - 성공")
    void insertTmplat_Success() {
        SurveyTemplateDto dto = SurveyTemplateDto.builder()
                .srvyTmpltTypeCd("TYPE_A")
                .srvyTmpltPathNm("/img/test.png")
                .srvyTmpltExpln("내용")
                .build();

        surveyService.insertTmplat(dto);

        verify(tmplatRepository, times(1)).save(any(SurveyTemplate.class));
    }

    @Test
    @DisplayName("설문 템플릿 수정 - 성공")
    void updateTmplat_Success() {
        SurveyTemplate tmplat = SurveyTemplate.builder()
                .srvyTmpltSn(101L)
                .srvyTmpltTypeCd("OLD")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(tmplat, "version", 0);
        given(tmplatRepository.findById(101L)).willReturn(Optional.of(tmplat));

        SurveyTemplateDto dto = SurveyTemplateDto.builder()
                .srvyTmpltSn(101L)
                .srvyTmpltTypeCd("NEW")
                .version(0)
                .build();

        surveyService.updateTmplat(dto);

        assertThat(tmplat.getSrvyTmpltTypeCd()).isEqualTo("NEW");
    }

    @Test
    @DisplayName("설문 템플릿 수정 - 버전 누락(400)·낡은 버전(409)은 거부한다")
    void updateTmplat_RejectsMissingOrStaleVersion() {
        SurveyTemplate tmplat = SurveyTemplate.builder()
                .srvyTmpltSn(101L)
                .srvyTmpltTypeCd("OLD")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(tmplat, "version", 1);
        given(tmplatRepository.findById(101L)).willReturn(Optional.of(tmplat));

        assertThatThrownBy(() -> surveyService.updateTmplat(
                SurveyTemplateDto.builder().srvyTmpltSn(101L).srvyTmpltTypeCd("NO_VER").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        assertThatThrownBy(() -> surveyService.updateTmplat(
                SurveyTemplateDto.builder().srvyTmpltSn(101L).srvyTmpltTypeCd("STALE").version(0).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(tmplat.getSrvyTmpltTypeCd()).isEqualTo("OLD");
    }

    @Test
    @DisplayName("설문 템플릿 수정 - 자원 없음 예외")
    void updateTmplat_NotFound_ShouldThrowBusinessException() {
        given(tmplatRepository.findById(101L)).willReturn(Optional.empty());

        SurveyTemplateDto dto = SurveyTemplateDto.builder().srvyTmpltSn(101L).build();

        assertThatThrownBy(() -> surveyService.updateTmplat(dto))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("설문 템플릿 삭제 - 성공")
    void deleteTmplat_Success() {
        SurveyTemplate template = SurveyTemplate.builder().srvyTmpltSn(101L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(template, "version", 0);
        given(tmplatRepository.findById(101L)).willReturn(Optional.of(template));
        given(infoRepository.countBySrvyTmpltSn(101L)).willReturn(0L);
        surveyService.deleteTmplat(101L, 0);
        verify(tmplatRepository, times(1)).delete(template);
    }

    @Test
    @DisplayName("설문 템플릿 삭제 - 이 템플릿으로 만든 설문이 있으면 건수를 밝혀 409 로 거부한다")
    void deleteTmplat_InUse_RejectsWithCount() {
        SurveyTemplate template = SurveyTemplate.builder().srvyTmpltSn(101L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(template, "version", 0);
        given(tmplatRepository.findById(101L)).willReturn(Optional.of(template));
        given(infoRepository.countBySrvyTmpltSn(101L)).willReturn(3L);

        assertThatThrownBy(() -> surveyService.deleteTmplat(101L, 0))
                .isInstanceOfSatisfying(BusinessException.class, exception -> {
                    assertThat(exception.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE);
                    assertThat(exception.getMessage()).contains("설문이 3건 있어 삭제할 수 없습니다");
                });
        verify(tmplatRepository, never()).delete(any(SurveyTemplate.class));
    }

    @Test
    @DisplayName("설문 템플릿 삭제 - 없는 템플릿은 조용히 성공하지 않고 404 다")
    void deleteTmplat_Missing_NotFound() {
        given(tmplatRepository.findById(999L)).willReturn(Optional.empty());

        assertThatThrownBy(() -> surveyService.deleteTmplat(999L, 0))
                .isInstanceOfSatisfying(BusinessException.class, exception ->
                        assertThat(exception.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND));
        verify(tmplatRepository, never()).delete(any(SurveyTemplate.class));
    }

    // ==========================================
    // 2. 설문 정보 테스트
    // ==========================================

    @Test
    @DisplayName("설문 정보 목록 조회 - 키워드 없음")
    void getSurveyList_NoKeyword() {
        // 작성 중 설문을 함께 보는 편집자 조회가 아니라 응답자의 목록이다.
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
        Pageable pageable = PageRequest.of(0, 10);
        SurveyInfo info = SurveyInfo.builder().srvySn(201L).srvyTtl("Subject").build();
        given(infoRepository.findByRlsYn("Y", NEWEST_SURVEY)).willReturn(new PageImpl<>(List.of(info)));

        Page<SurveyInfoDto> result = surveyService.getSurveyList(null, null, null, pageable);

        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("설문 목록 검색어는 앞뒤 공백을 제거하고 공백만 있으면 전체 목록 경로로 조회한다")
    void getSurveyList_TrimsKeyword() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
        Pageable pageable = PageRequest.of(0, 10);
        SurveyInfo info = SurveyInfo.builder().srvySn(201L).srvyTtl("만족도 조사").build();
        given(infoRepository.findByRlsYn("Y", NEWEST_SURVEY)).willReturn(new PageImpl<>(List.of(info)));
        given(infoRepository.findAll(org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<SurveyInfo>>any(), eq(NEWEST_SURVEY)))
                .willReturn(new PageImpl<>(List.of(info)));

        surveyService.getSurveyList("   ", null, null, pageable);
        verify(infoRepository).findByRlsYn("Y", NEWEST_SURVEY);
        verify(infoRepository, never()).findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<SurveyInfo>>any(), eq(NEWEST_SURVEY));

        surveyService.getSurveyList("  만족도  ", null, null, pageable);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<org.springframework.data.jpa.domain.Specification<SurveyInfo>> specCaptor =
                ArgumentCaptor.forClass(org.springframework.data.jpa.domain.Specification.class);
        verify(infoRepository).findAll(specCaptor.capture(), eq(NEWEST_SURVEY));

        @SuppressWarnings("unchecked")
        jakarta.persistence.criteria.Root<SurveyInfo> root = mock(jakarta.persistence.criteria.Root.class);
        jakarta.persistence.criteria.CriteriaQuery<?> query = mock(jakarta.persistence.criteria.CriteriaQuery.class);
        jakarta.persistence.criteria.CriteriaBuilder cb = mock(jakarta.persistence.criteria.CriteriaBuilder.class);
        @SuppressWarnings("unchecked")
        jakarta.persistence.criteria.Path<String> titlePath = mock(jakarta.persistence.criteria.Path.class);
        @SuppressWarnings("unchecked")
        jakarta.persistence.criteria.Expression<String> lowerExpr = mock(jakarta.persistence.criteria.Expression.class);
        given(root.<String>get("srvyTtl")).willReturn(titlePath);
        given(cb.lower(titlePath)).willReturn(lowerExpr);
        given(cb.equal(any(), any())).willReturn(mock(jakarta.persistence.criteria.Predicate.class));
        given(cb.like(eq(lowerExpr), eq("%만족도%"), anyChar())).willReturn(mock(jakarta.persistence.criteria.Predicate.class));
        given(cb.and(any(jakarta.persistence.criteria.Predicate[].class))).willReturn(mock(jakarta.persistence.criteria.Predicate.class));

        specCaptor.getValue().toPredicate(root, query, cb);
        verify(cb).like(eq(lowerExpr), eq("%만족도%"), eq(nuri.foundation.core.util.LikePatterns.ESCAPE));
    }

    @Test
    @DisplayName("🚨 설문 목록은 현재 사용자의 응답 여부를 한 번의 조회로 싣는다 (2026-10-01)")
    void getSurveyList_marksResponded() {
        Pageable pageable = PageRequest.of(0, 10);
        given(infoRepository.findByRlsYn("Y", NEWEST_SURVEY)).willReturn(new PageImpl<>(List.of(
                SurveyInfo.builder().srvySn(201L).build(), SurveyInfo.builder().srvySn(202L).build())));
        given(rsltRepository.findRespondedSurveySns("user1", List.of(201L, 202L))).willReturn(List.of(202L));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("user1"));
            assertThat(surveyService.getSurveyList(null, null, null, pageable).getContent())
                    .extracting(SurveyInfoDto::getResponded).containsExactly(false, true);

            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(Optional.empty());
            assertThat(surveyService.getSurveyList(null, null, null, pageable).getContent())
                    .extracting(SurveyInfoDto::getResponded).containsOnlyNulls();
        }
    }

    @Test
    @DisplayName("🚨 작성 중인 설문은 응답자 목록·상세에서 빠지고, 설문을 고치는 권한자에게만 보인다 (2026-10-01 결정 21)")
    void draftSurveyVisibleOnlyToEditors() {
        Pageable pageable = PageRequest.of(0, 10);
        SurveyInfo draft = SurveyInfo.builder().srvySn(301L).srvyTtl("작성 중").build();
        given(infoRepository.findById(301L)).willReturn(Optional.of(draft));
        given(infoRepository.findAll(NEWEST_SURVEY)).willReturn(new PageImpl<>(List.of(draft)));
        given(infoRepository.findByRlsYn("Y", NEWEST_SURVEY)).willReturn(new PageImpl<>(List.of()));

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(Optional.empty());
            assertThat(surveyService.getSurveyList(null, null, null, pageable).getContent()).isEmpty();
            assertThatThrownBy(() -> surveyService.getSurvey(301L))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("SURVEY_UPDATE_ALL")).thenReturn(true);
            assertThat(surveyService.getSurveyList(null, null, null, pageable).getContent()).extracting(SurveyInfoDto::getRlsYn).containsExactly("N");
            assertThat(surveyService.getSurvey(301L).getRlsYn()).isEqualTo("N");
        }
    }

    @Test
    void releaseRequiresAnAnswerableQuestion() {
        SurveyInfo entity = SurveyInfo.builder().srvySn(201L).srvyTtl("제목").srvyTmpltSn(101L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(tmplatRepository.existsById(101L)).willReturn(true);
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(entity));
        SurveyInfoDto publish = SurveyInfoDto.builder().srvySn(201L).srvyTtl("제목").srvyTmpltSn(101L).rlsYn("Y").version(0).build();
        assertThatThrownBy(() -> surveyService.updateSurvey(publish)).isInstanceOf(BusinessException.class)
                .hasMessageContaining("응답할 수 있는 문항");
        given(qesitmRepository.findSubmissionOptions(201L)).willReturn(List.of(
                new SurveyQuestionRepository.SubmissionOption(SurveyQuestion.builder().srvyQstnSn(1L).build(), null, null)));
        assertThatThrownBy(() -> surveyService.updateSurvey(publish)).isInstanceOf(BusinessException.class)
                .hasMessageContaining("응답할 수 있는 문항");
        assertThat(entity.isReleased()).isFalse();
    }

    @Test
    @DisplayName("공개 여부는 값이 올 때만 바뀐다 — 제목만 고치는 저장은 공개 상태를 되돌리지 않는다")
    void updateSurvey_changesReleaseOnlyWhenGiven() {
        SurveyInfo entity = SurveyInfo.builder().srvySn(201L).srvyTtl("제목").srvyTmpltSn(101L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(tmplatRepository.existsById(101L)).willReturn(true);
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(entity));

        SurveyInfoDto publish = SurveyInfoDto.builder().srvySn(201L).srvyTtl("제목").srvyTmpltSn(101L).rlsYn("Y").version(0).build();
        given(qesitmRepository.findSubmissionOptions(201L)).willReturn(List.of(
                new SurveyQuestionRepository.SubmissionOption(SurveyQuestion.builder().srvyQstnSn(1L).build(), 101L, null)));
        surveyService.updateSurvey(publish);
        assertThat(entity.isReleased()).isTrue();

        // 단위 시험은 flush 가 없어 버전이 오르지 않는다 — 같은 버전으로 다시 저장한다(실제 화면은 다시 읽은 버전을 보낸다).
        SurveyInfoDto titleOnly = SurveyInfoDto.builder().srvySn(201L).srvyTtl("새 제목").srvyTmpltSn(101L).version(0).build();
        surveyService.updateSurvey(titleOnly);
        assertThat(entity.isReleased()).isTrue();
    }

    @Test
    @DisplayName("🚨 응답이 있는 설문에는 문항·선택 항목을 더하지 않는다(409) (2026-10-01 결정 21)")
    void insertQuestionAndItem_rejectedAfterResponses() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(versioned(SurveyInfo.builder().srvySn(201L).srvyTmpltSn(101L).build())));
        given(infoRepository.findSurveyIdByQuestionId(401L)).willReturn(Optional.of(201L));
        given(qesitmRepository.findById(401L)).willReturn(Optional.of(SurveyQuestion.builder().srvyQstnSn(401L).srvySn(201L).build()));
        given(rsltRepository.existsBySrvySn(201L)).willReturn(true);

        assertThatThrownBy(() -> surveyService.insertQuestion(SurveyQuestionDto.builder().srvyVersion(0).srvySn(201L).qstnCn("새 문항").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        assertThatThrownBy(() -> surveyService.insertItem(SurveyArticleDto.builder().srvyVersion(0).srvyQstnSn(401L).artclCn("새 항목").build()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
        verify(qesitmRepository, never()).save(any());
        verify(iemRepository, never()).save(any());
    }

    @Test
    @DisplayName("설문 정보 목록 조회 - 키워드 있음")
    void getSurveyList_WithKeyword() {
        // 작성 중 설문을 함께 보는 편집자 조회가 아니라 응답자의 목록이다.
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
        Pageable pageable = PageRequest.of(0, 10);
        SurveyInfo info = SurveyInfo.builder().srvySn(201L).srvyTtl("Subject").build();
        given(infoRepository.findAll(org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<SurveyInfo>>any(), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(info)));

        Page<SurveyInfoDto> result = surveyService.getSurveyList("Keyword", null, null, pageable);

        assertThat(result.getContent()).hasSize(1);
        verify(infoRepository, never()).findByRlsYn(any(), any());
    }

    @Test
    @DisplayName("설문 정보 상세 조회 - 성공")
    void getSurvey_Success() {
        SurveyInfo info = SurveyInfo.builder().srvySn(201L).build();
        info.changeRelease(true);
        given(infoRepository.findById(201L)).willReturn(Optional.of(info));

        SurveyInfoDto result = surveyService.getSurvey(201L);

        assertThat(result.getSrvySn()).isEqualTo(201L);
    }

    @Test
    @DisplayName("🚨 설문 상세는 현재 사용자의 응답 여부를 싣는다 — 로그인 ID 축 (DIP V8)")
    void getSurvey_carriesRespondedForViewer() {
        SurveyInfo released = SurveyInfo.builder().srvySn(201L).build();
        released.changeRelease(true);
        given(infoRepository.findById(201L)).willReturn(Optional.of(released));
        given(rsltRepository.existsBySrvySnAndFrstRgtrId(201L, "user1")).willReturn(true);

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId)
                    .thenReturn(Optional.of("user1"));
            assertThat(surveyService.getSurvey(201L).getResponded()).isTrue();

            // 인증 주체가 없으면 판정하지 않는다(null) — false 로 '응답하지 않았다' 고 말하지 않는다.
            mocked.when(nuri.business.security.util.SecurityUtil::getCurrentLoginId).thenReturn(Optional.empty());
            assertThat(surveyService.getSurvey(201L).getResponded()).isNull();
        }
    }

    @Test
    @DisplayName("설문 정보 상세 조회 - 자원 없음 예외")
    void getSurvey_NotFound_ShouldThrowBusinessException() {
        given(infoRepository.findById(201L)).willReturn(Optional.empty());

        assertThatThrownBy(() -> surveyService.getSurvey(201L))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("설문 정보 등록 - 성공")
    void insertSurvey_Success() {
        SurveyInfoDto dto = SurveyInfoDto.builder()
                .srvyTtl("Subject")
                .srvyTmpltSn(101L)
                .srvyBgngYmd("2026-01-01")
                .srvyEndYmd("2026-01-31")
                .build();
        given(tmplatRepository.existsById(101L)).willReturn(true);

        surveyService.insertSurvey(dto);

        verify(infoRepository, times(1)).save(any(SurveyInfo.class));
    }

    @Test
    @DisplayName("설문 정보 등록 - 기간 역전 시 예외 검증")
    void insertSurvey_InvalidDates_ShouldThrowException() {
        SurveyInfoDto dto = SurveyInfoDto.builder()
                .srvyTtl("Subject")
                .srvyTmpltSn(101L)
                .srvyBgngYmd("2026-01-31") // 시작일이 더 늦음
                .srvyEndYmd("2026-01-01")
                .build();

        assertThatThrownBy(() -> surveyService.insertSurvey(dto))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("설문 시작일은 종료일보다 빨라야 합니다.");
    }

    @Test
    @DisplayName("설문 정보 수정 - 성공")
    void updateSurvey_Success() {
        SurveyInfo info = SurveyInfo.builder()
                .srvySn(201L)
                .srvyTtl("OLD")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(info, "version", 0);
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(info));
        given(tmplatRepository.existsById(101L)).willReturn(true);

        SurveyInfoDto dto = SurveyInfoDto.builder()
                .srvySn(201L)
                .srvyTmpltSn(101L)
                .srvyTtl("NEW")
                .srvyBgngYmd("2026-01-01")
                .srvyEndYmd("2026-01-10")
                .version(0)
                .build();

        surveyService.updateSurvey(dto);

        assertThat(info.getSrvyTtl()).isEqualTo("NEW");
    }

    @Test
    @DisplayName("[2026-10-18] 설문 정보 수정 - 읽은 버전이 다르면 409(공개 전환도 같다), 버전이 없으면 400 이고 바꾸지 않는다")
    void updateSurvey_rejectsStaleOrMissingVersion() {
        SurveyInfo info = SurveyInfo.builder().srvySn(201L).srvyTtl("CURRENT").srvyTmpltSn(101L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(info, "version", 2);
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(info));
        given(tmplatRepository.existsById(101L)).willReturn(true);

        assertThatThrownBy(() -> surveyService.updateSurvey(SurveyInfoDto.builder()
                .srvySn(201L).srvyTmpltSn(101L).srvyTtl("STALE").rlsYn("Y").version(1).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThatThrownBy(() -> surveyService.updateSurvey(SurveyInfoDto.builder()
                .srvySn(201L).srvyTmpltSn(101L).srvyTtl("NO VERSION").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(info.getSrvyTtl()).isEqualTo("CURRENT");
        assertThat(info.isReleased()).isFalse();
    }

    @Test
    @DisplayName("설문 정보 수정 - 자원 없음 예외")
    void updateSurvey_NotFound_ShouldThrowBusinessException() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.empty());
        given(tmplatRepository.existsById(101L)).willReturn(true);

        SurveyInfoDto dto = SurveyInfoDto.builder().srvySn(201L).srvyTmpltSn(101L).build();

        assertThatThrownBy(() -> surveyService.updateSurvey(dto))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("설문 정보 수정 - 문항이 있으면 템플릿 변경 거부")
    void updateSurvey_WithQuestions_ShouldRejectTemplateChange() {
        SurveyInfo info = SurveyInfo.builder()
                .srvySn(201L)
                .srvyTmpltSn(101L)
                .srvyTtl("OLD")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(info, "version", 0);
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(info));
        given(tmplatRepository.existsById(102L)).willReturn(true);
        given(qesitmRepository.existsBySrvySn(201L)).willReturn(true);

        SurveyInfoDto dto = SurveyInfoDto.builder()
                .srvySn(201L)
                .srvyTmpltSn(102L)
                .srvyTtl("NEW")
                .version(0)
                .build();

        assertThatThrownBy(() -> surveyService.updateSurvey(dto))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("템플릿은 변경할 수 없습니다");
        assertThat(info.getSrvyTmpltSn()).isEqualTo(101L);
    }

    @Test
    @DisplayName("설문 정보 삭제 - 성공")
    void deleteSurvey_Success() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(versioned(SurveyInfo.builder().srvySn(201L).build())));
        surveyService.deleteSurvey(201L, 0);
        verify(infoRepository, times(1)).deleteById(201L);
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.NullSource
    @org.junit.jupiter.params.provider.ValueSource(ints = 1)
    @DisplayName("설문 삭제 - 화면이 읽은 버전이 없거나(400) 낡았으면(409) 지우지 않는다")
    void deleteSurvey_rejectsMissingOrStaleVersion(Integer read) {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(versioned(SurveyInfo.builder().srvySn(201L).build())));

        assertThatThrownBy(() -> surveyService.deleteSurvey(201L, read))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", read == null
                        ? CommonErrorCode.INVALID_INPUT_VALUE : CommonErrorCode.CONCURRENT_MODIFICATION);
        verify(infoRepository, never()).deleteById(any());
        verifyNoInteractions(rsltRepository, iemRepository, qesitmRepository, rspdntRepository);
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.NullSource
    @org.junit.jupiter.params.provider.ValueSource(ints = 1)
    @DisplayName("설문 템플릿 삭제 - 화면이 읽은 버전이 없거나(400) 낡았으면(409) 지우지 않는다")
    void deleteTmplat_rejectsMissingOrStaleVersion(Integer read) {
        SurveyTemplate template = SurveyTemplate.builder().srvyTmpltSn(101L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(template, "version", 0);
        given(tmplatRepository.findById(101L)).willReturn(Optional.of(template));

        assertThatThrownBy(() -> surveyService.deleteTmplat(101L, read))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", read == null
                        ? CommonErrorCode.INVALID_INPUT_VALUE : CommonErrorCode.CONCURRENT_MODIFICATION);
        verify(tmplatRepository, never()).delete(any(SurveyTemplate.class));
    }

    // ==========================================
    // 3. 설문 문항 테스트
    // ==========================================

    @Test
    @DisplayName("설문 문항 목록 조회")
    void getQuestionList() {
        SurveyInfo released = SurveyInfo.builder().srvySn(201L).srvyTtl("공개 설문").build();
        released.changeRelease(true);
        given(infoRepository.findById(201L)).willReturn(Optional.of(released));

        SurveyQuestion question = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).qstnSn(1L).build();
        given(qesitmRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of(question));

        SurveyArticle item = SurveyArticle.builder().srvyArtclSn(401L).srvyQstnSn(301L).artclSn(1L).build();
        given(iemRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(anyList())).willReturn(List.of(item));

        List<SurveyQuestionDto> result = surveyService.getQuestionList(201L);

        assertThat(result).hasSize(1);
        assertThat(result.get(0).getSrvyQstnSn()).isEqualTo(301L);
        assertThat(result.get(0).getItems()).hasSize(1);
    }

    @Test
    @DisplayName("문항 목록은 문항보다 먼저 읽은 설문 버전을 모든 문항과 선택 항목에 싣는다 — 편집은 내용과 같은 응답의 버전을 쓴다")
    void getQuestionList_carriesTheSurveyVersionReadBeforeTheQuestions() {
        SurveyInfo released = SurveyInfo.builder().srvySn(201L).srvyTtl("공개 설문").build();
        released.changeRelease(true);
        org.springframework.test.util.ReflectionTestUtils.setField(released, "version", 7);
        given(infoRepository.findById(201L)).willReturn(Optional.of(released));
        given(qesitmRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of(
                SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).qstnSn(1L).build(),
                SurveyQuestion.builder().srvyQstnSn(302L).srvySn(201L).qstnSn(2L).build()));
        given(iemRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(anyList())).willReturn(List.of(
                SurveyArticle.builder().srvyArtclSn(401L).srvyQstnSn(301L).artclSn(1L).build(),
                SurveyArticle.builder().srvyArtclSn(402L).srvyQstnSn(302L).artclSn(1L).build()));

        List<SurveyQuestionDto> result = surveyService.getQuestionList(201L);

        assertThat(result).extracting(SurveyQuestionDto::getSrvyVersion).containsExactly(7, 7);
        assertThat(result).flatExtracting(SurveyQuestionDto::getItems)
                .extracting(SurveyArticleDto::getSrvyVersion).containsExactly(7, 7);
        org.mockito.InOrder order = inOrder(infoRepository, qesitmRepository);
        order.verify(infoRepository).findById(201L);
        order.verify(qesitmRepository).findBySrvySnOrderByQstnSnAsc(201L);
    }

    @Test
    @DisplayName("🔒 작성 중인 설문의 문항 목록은 편집 권한 없는 사용자에게 404 로 숨긴다")
    void getQuestionList_draftSurveyRejectedForNonEditors() {
        SurveyInfo draft = SurveyInfo.builder().srvySn(301L).srvyTtl("작성 중").build();
        given(infoRepository.findById(301L)).willReturn(Optional.of(draft));
        given(qesitmRepository.findBySrvySnOrderByQstnSnAsc(301L)).willReturn(List.of());

        try (var mocked = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class)) {
            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("SURVEY_UPDATE_ALL")).thenReturn(false);
            assertThatThrownBy(() -> surveyService.getQuestionList(301L))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

            mocked.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("SURVEY_UPDATE_ALL")).thenReturn(true);
            assertThat(surveyService.getQuestionList(301L)).isEmpty();
        }
    }

    @Test
    @DisplayName("설문 문항 상세 조회 - 성공")
    void getQuestion_Success() {
        SurveyQuestion question = SurveyQuestion.builder().srvyQstnSn(301L).build();
        givenSurveyOfQuestionAtVersion(301L, 5);
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));

        SurveyQuestionDto result = surveyService.getQuestion(301L);

        assertThat(result.getSrvyQstnSn()).isEqualTo(301L);
        assertThat(result.getSrvyVersion()).isEqualTo(5);
        var order = org.mockito.Mockito.inOrder(infoRepository, qesitmRepository);
        order.verify(infoRepository).findById(201L);
        order.verify(qesitmRepository).findById(301L);
    }

    /** 문항 301 이 버전 {@code version} 인 설문 201 에 속한다. */
    private void givenSurveyOfQuestionAtVersion(Long questionId, int version) {
        SurveyInfo survey = SurveyInfo.builder().srvySn(201L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(survey, "version", version);
        given(infoRepository.findSurveyIdByQuestionId(questionId)).willReturn(Optional.of(201L));
        given(infoRepository.findById(201L)).willReturn(Optional.of(survey));
    }

    @Test
    @DisplayName("설문 문항 상세 조회 - 자원 없음 예외")
    void getQuestion_NotFound_ShouldThrowBusinessException() {
        givenSurveyOfQuestionAtVersion(301L, 5);
        given(qesitmRepository.findById(301L)).willReturn(Optional.empty());

        assertThatThrownBy(() -> surveyService.getQuestion(301L))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("설문 문항 등록 - 성공")
    void insertQuestion_Success() {
        SurveyQuestionDto dto = SurveyQuestionDto.builder().srvyVersion(0)
                .srvySn(201L)
                .qstnSn(2L)
                .qstnTypeCd("CHOICE")
                .qstnCn("질문")
                .maxChcCnt(1)
                .build();
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(
                versioned(SurveyInfo.builder().srvySn(201L).srvyTmpltSn(101L).build())));

        surveyService.insertQuestion(dto);

        verify(qesitmRepository, times(1)).save(any(SurveyQuestion.class));
    }

    @Test
    @DisplayName("설문 문항 수정 - 성공")
    void updateQuestion_Success() {
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L)
                .srvySn(201L)
                .qstnCn("OLD")
                .build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        givenQuestionSurvey(301L);

        SurveyQuestionDto dto = SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L)
                .srvySn(201L)
                .qstnCn("NEW")
                .qstnSn(5L)
                .qstnTypeCd("TEXT")
                .maxChcCnt(1)
                .build();

        surveyService.updateQuestion(dto);

        assertThat(question.getQstnCn()).isEqualTo("NEW");
        assertThat(question.getQstnSn()).isEqualTo(5L);
        assertThat(question.getSrvySn()).isEqualTo(201L);
        assertThat(question.getQstnTypeCd()).isEqualTo("TEXT");
        assertThat(question.getMaxChcCnt()).isEqualTo(1);
    }

    @org.junit.jupiter.api.Nested
    @DisplayName("문항 수정의 순번(2026-11-16)")
    class QuestionOrderOnUpdate {

        private SurveyQuestion question(long id, long order) {
            return SurveyQuestion.builder().srvyQstnSn(id).srvySn(201L).qstnSn(order).qstnTypeCd("1").qstnCn("문항 " + id).build();
        }

        private SurveyQuestionDto edit(Long order) {
            return SurveyQuestionDto.builder().srvyVersion(0).srvyQstnSn(301L).srvySn(201L).qstnSn(order).qstnTypeCd("1").qstnCn("고친 문항").build();
        }

        @Test
        @DisplayName("순번을 비워 보내면 그대로 둔다 — null 이 NOT NULL 컬럼에 들어가 500 이 되지 않는다")
        void blankOrderKeepsTheCurrentOrder() {
            SurveyQuestion target = question(301L, 2L);
            given(qesitmRepository.findById(301L)).willReturn(Optional.of(target));
            givenQuestionSurvey(301L);

            surveyService.updateQuestion(edit(null));

            assertThat(target.getQstnSn()).isEqualTo(2L);
            assertThat(target.getQstnCn()).isEqualTo("고친 문항");
        }

        @ParameterizedTest
        @ValueSource(longs = {0, -1})
        @DisplayName("1 미만의 순번으로는 바꾸지 못한다(400)")
        void rejectsNonPositiveOrder(long order) {
            SurveyQuestion target = question(301L, 2L);
            given(qesitmRepository.findById(301L)).willReturn(Optional.of(target));
            givenQuestionSurvey(301L);

            assertThatThrownBy(() -> surveyService.updateQuestion(edit(order)))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
            assertThat(target.getQstnSn()).isEqualTo(2L);
            assertThat(target.getQstnCn()).isEqualTo("문항 301");
        }

        @Test
        @DisplayName("같은 설문의 다른 문항이 쓰는 순번으로는 바꾸지 못한다(400)")
        void rejectsAnOrderTakenByAnotherQuestion() {
            SurveyQuestion target = question(301L, 2L);
            given(qesitmRepository.findById(301L)).willReturn(Optional.of(target));
            givenQuestionSurvey(301L);
            given(qesitmRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of(question(300L, 1L), target));

            assertThatThrownBy(() -> surveyService.updateQuestion(edit(1L)))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
            assertThat(target.getQstnSn()).isEqualTo(2L);
        }

        @Test
        @DisplayName("이미 겹친 옛 문항도 같은 순번을 다시 보내는 내용 수정은 막지 않는다")
        void resendingTheSameOrderIsNotChecked() {
            SurveyQuestion target = question(301L, 1L);
            given(qesitmRepository.findById(301L)).willReturn(Optional.of(target));
            givenQuestionSurvey(301L);

            surveyService.updateQuestion(edit(1L));

            assertThat(target.getQstnCn()).isEqualTo("고친 문항");
            verify(qesitmRepository, never()).findBySrvySnOrderByQstnSnAsc(any());
        }
    }

    @ParameterizedTest
    @ValueSource(longs = {0, 3})
    @DisplayName("다른 설문 경로로 문항을 수정하면 응답 유무와 무관하게 404이며 모든 문항 필드를 보존한다")
    void updateQuestion_wrongParentPreservesQuestion(long responseCount) {
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                .qstnSn(2L).qstnTypeCd("1").qstnCn("원래 문항").maxChcCnt(3).build();
        givenQuestionSurvey(301L);
        given(infoRepository.findByIdForSubmission(999L)).willReturn(Optional.of(
                SurveyInfo.builder().srvySn(999L).srvyTmpltSn(901L).build()));
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(responseCount);

        assertThatThrownBy(() -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L).srvySn(999L).srvyTmpltSn(901L)
                .qstnSn(8L).qstnTypeCd("2").qstnCn("다른 설문에서 보낸 수정").maxChcCnt(1).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

        assertThat(question).extracting("srvyQstnSn", "srvySn", "srvyTmpltSn",
                        "qstnSn", "qstnTypeCd", "qstnCn", "maxChcCnt")
                .containsExactly(301L, 201L, 101L, 2L, "1", "원래 문항", 3);
        verify(qesitmRepository, never()).save(any());
        verify(iemRepository, never()).save(any());
        verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
        verify(rsltRepository, never()).deleteBySrvyQstnSn(anyLong());
        verify(rsltRepository, never()).countBySrvyQstnSn(anyLong());
    }

    @Test
    @DisplayName("부모 설문 번호가 없는 문항 수정은 응답 여부를 확인하기 전에 404로 거부한다")
    void updateQuestion_missingParentPreservesQuestion() {
        givenQuestionSurvey(301L);
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                .qstnSn(2L).qstnTypeCd("1").qstnCn("원래 문항").maxChcCnt(3).build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));

        assertThatThrownBy(() -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L).qstnSn(8L).qstnTypeCd("2")
                .qstnCn("변경 요청 문항").maxChcCnt(1).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

        assertThat(question).extracting("srvyQstnSn", "srvySn", "srvyTmpltSn",
                        "qstnSn", "qstnTypeCd", "qstnCn", "maxChcCnt")
                .containsExactly(301L, 201L, 101L, 2L, "1", "원래 문항", 3);
        verify(rsltRepository, never()).countBySrvyQstnSn(anyLong());
        verify(iemRepository, never()).save(any());
        verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
    }

    @Test
    @DisplayName("[DIP B4 P6] 문항 순번은 서버가 가장 큰 순번 다음으로 매긴다 — 화면이 보낸 '문항 수 + 1' 은 쓰지 않는다")
    void insertQuestion_assignsNextOrder() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(
                versioned(SurveyInfo.builder().srvySn(201L).srvyTmpltSn(101L).build())));
        given(qesitmRepository.findBySrvySnOrderByQstnSnAsc(201L)).willReturn(List.of(
                SurveyQuestion.builder().srvyQstnSn(1L).srvySn(201L).qstnSn(1L).build(),
                SurveyQuestion.builder().srvyQstnSn(3L).srvySn(201L).qstnSn(3L).build()));

        surveyService.insertQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvySn(201L).qstnSn(3L).qstnTypeCd("1").qstnCn("새 문항").maxChcCnt(2).build());

        org.mockito.ArgumentCaptor<SurveyQuestion> saved = org.mockito.ArgumentCaptor.forClass(SurveyQuestion.class);
        verify(qesitmRepository).save(saved.capture());
        assertThat(saved.getValue().getQstnSn()).isEqualTo(4L);
        assertThat(saved.getValue().getMaxChcCnt()).isEqualTo(2);
    }

    @Test
    @DisplayName("[DIP B4 P6] 응답이 모인 문항은 문구·선택 수를 바꿀 수 없고(409) 순번만 바꿀 수 있다")
    void updateQuestion_lockedAfterResponses() {
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).qstnSn(1L).qstnTypeCd("1").qstnCn("원래 문항").maxChcCnt(null).build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        givenQuestionSurvey(301L);
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(3L);

        assertThatThrownBy(() -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L).srvySn(201L).qstnSn(1L).qstnTypeCd("1").qstnCn("바꾼 문항").maxChcCnt(1).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE)
                // 응답이 있는 설문은 문항을 더할 수도 없다 — '새 문항으로 추가'를 권하면 그 길도 막힌다.
                .hasMessageContaining("설문을 복제해 새 차수로 만드세요")
                .hasMessageNotContaining("새 문항으로 추가");
        assertThatThrownBy(() -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L).srvySn(201L).qstnSn(1L).qstnTypeCd("1").qstnCn("원래 문항").maxChcCnt(3).build()))
                .isInstanceOf(BusinessException.class);
        assertThat(question.getQstnCn()).isEqualTo("원래 문항");

        // 순번만 바꾸는 것은 응답의 뜻을 바꾸지 않는다 — NULL 과 1 은 같은 '하나만 고르기' 다.
        surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L).srvySn(201L).qstnSn(5L).qstnTypeCd("1").qstnCn("원래 문항").maxChcCnt(1).build());
        assertThat(question.getQstnSn()).isEqualTo(5L);
    }

    @ParameterizedTest
    @CsvSource({",Y", "N,Y", "Y,N"})
    @DisplayName("응답이 모인 문항의 선택지 문구나 직접 입력 허용 여부는 바꿀 수 없다(409)")
    void updateItem_lockedAfterResponses(String original, String requested) {
        SurveyArticle item = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L).srvyQstnSn(301L)
                .artclCn("예").etcAnsYn(original).build();
        given(iemRepository.findById(401L)).willReturn(Optional.of(item));
        givenItemSurvey(401L);
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(2L);

        assertThatThrownBy(() -> surveyService.updateItem(SurveyArticleDto.builder().srvyVersion(0)
                .srvyArtclSn(401L).artclSn(1L).artclCn("아니오").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE);
        assertThat(item.getArtclCn()).isEqualTo("예");

        assertThatThrownBy(() -> surveyService.updateItem(SurveyArticleDto.builder().srvyVersion(0)
                .srvyArtclSn(401L).artclSn(1L).artclCn("예").etcAnsYn(requested).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE);
        assertThat(item.getEtcAnsYn()).isEqualTo(original);
    }

    @Test
    @DisplayName("설문 문항 수정 - 자원 없음 예외")
    void updateQuestion_NotFound_ShouldThrowBusinessException() {
        given(infoRepository.findSurveyIdByQuestionId(301L)).willReturn(Optional.empty());

        SurveyQuestionDto dto = SurveyQuestionDto.builder().srvyVersion(0).srvyQstnSn(301L).srvySn(201L).build();

        assertThatThrownBy(() -> surveyService.updateQuestion(dto))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("설문 문항 삭제 - 성공")
    void deleteQuestion_Success() {
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L)
                .srvySn(201L)
                .srvyTmpltSn(101L)
                .build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(versioned(SurveyInfo.builder().srvySn(201L).build())));

        surveyService.deleteQuestion(201L, 301L, 0);

        verify(qesitmRepository, times(1)).deleteById(301L);
    }

    @Test
    @DisplayName("설문 문항 삭제 - 다른 설문의 문항이면 거부")
    void deleteQuestion_WrongSurvey_ShouldThrowBusinessException() {
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L)
                .srvySn(999L)
                .srvyTmpltSn(101L)
                .build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(versioned(SurveyInfo.builder().srvySn(201L).build())));

        assertThatThrownBy(() -> surveyService.deleteQuestion(201L, 301L, 0))
                .isInstanceOf(BusinessException.class);
        verify(qesitmRepository, never()).deleteById(anyLong());
    }

    /**
     * 응답이 있는 문항·항목을 지우면 이미 모은 응답이 경고 없이 사라졌다(V2_13 의 FK 선정리).
     * 응답이 있으면 409 로 막고 응답·항목·문항을 하나도 지우지 않는다.
     */
    @Test
    @DisplayName("응답이 있는 문항은 삭제하지 않고 응답도 보존한다")
    void deleteQuestion_WithResponses_IsBlocked() {
        SurveyQuestion question = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(versioned(SurveyInfo.builder().srvySn(201L).build())));
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(3L);

        assertThatThrownBy(() -> surveyService.deleteQuestion(201L, 301L, 0))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE);
        verify(rsltRepository, never()).deleteBySrvyQstnSn(anyLong());
        verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
        verify(qesitmRepository, never()).deleteById(anyLong());
    }

    @Test
    @DisplayName("응답이 있는 선택 항목은 삭제하지 않고 응답도 보존한다")
    void deleteItem_WithResponses_IsBlocked() {
        givenItemSurvey(401L);
        given(iemRepository.findById(401L)).willReturn(Optional.of(SurveyArticle.builder()
                .srvyArtclSn(401L).srvySn(201L).srvyQstnSn(301L).build()));
        given(rsltRepository.countBySrvyArtclSn(401L)).willReturn(1L);

        assertThatThrownBy(() -> surveyService.deleteItem(401L, 0))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE);
        verify(rsltRepository, never()).deleteBySrvyArtclSn(anyLong());
        verify(iemRepository, never()).deleteById(anyLong());
    }

    @Test
    @DisplayName("아무도 고르지 않은 선택 항목도 응답이 모인 문항에서는 삭제하지 않는다 — 응답자가 본 선택지 구성을 지킨다")
    void deleteItem_UnchosenItemOfAnsweredQuestion_IsBlocked() {
        givenItemSurvey(401L);
        given(iemRepository.findById(401L)).willReturn(Optional.of(SurveyArticle.builder()
                .srvyArtclSn(401L).srvySn(201L).srvyQstnSn(301L).build()));
        given(rsltRepository.countBySrvyArtclSn(401L)).willReturn(0L);
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(4L);

        assertThatThrownBy(() -> surveyService.deleteItem(401L, 0))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE)
                .hasMessageContaining("응답 4건이 있는 문항의 선택 항목은 삭제할 수 없습니다");
        verify(rsltRepository, never()).deleteBySrvyArtclSn(anyLong());
        verify(iemRepository, never()).deleteById(anyLong());
        verify(infoRepository, never()).forceIncrementVersion(any());
    }

    // ==========================================
    // 4. 설문 항목 테스트
    // ==========================================

    @Test
    @DisplayName("설문 항목 등록 - 성공")
    void insertItem_Success() {
        givenQuestionSurvey(301L);
        SurveyArticleDto dto = SurveyArticleDto.builder().srvyVersion(0)
                .srvyQstnSn(301L)
                .artclSn(3L)
                .artclCn("항목 3")
                .etcAnsYn("N")
                .build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(
                SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).build()));

        surveyService.insertItem(dto);

        verify(iemRepository, times(1)).save(any(SurveyArticle.class));
    }

    /**
     * [2026-11-19] 선택지 순번은 서버가 매긴다 — 화면은 순번을 보내지 않아 NULL 로 저장됐고 NULL 끼리는 DB 가 순서를 보장하지 않았다.
     * 요청에 순번이 실려 와도 따르지 않는다(문항 순번과 같은 규칙).
     */
    @Test
    @DisplayName("선택지 등록 — 순번은 서버가 이 문항의 가장 큰 순번 다음으로 매기고 기타 여부는 비면 N")
    void insertItem_assignsNextArticleSnOnServer() {
        givenQuestionSurvey(301L);
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(
                SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).build()));
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(
                SurveyArticle.builder().srvyArtclSn(1L).srvyQstnSn(301L).artclSn(1L).artclCn("가").build(),
                SurveyArticle.builder().srvyArtclSn(2L).srvyQstnSn(301L).artclSn(4L).artclCn("나").build()));

        surveyService.insertItem(SurveyArticleDto.builder().srvyVersion(0).srvyQstnSn(301L).artclSn(99L).artclCn("다").build());

        ArgumentCaptor<SurveyArticle> saved = ArgumentCaptor.forClass(SurveyArticle.class);
        verify(iemRepository).save(saved.capture());
        assertThat(saved.getValue().getArtclSn()).isEqualTo(5L);
        assertThat(saved.getValue().getEtcAnsYn()).isEqualTo("N");
    }

    @Test
    @DisplayName("선택지 등록 — 순번이 빈 옛 선택지는 보이는 순서대로 1부터 다시 매기고 새 선택지는 맨 뒤에 붙는다")
    void insertItem_renumbersLegacyNullArticleSnBeforeAppending() {
        givenQuestionSurvey(301L);
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(
                SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).build()));
        SurveyArticle first = SurveyArticle.builder().srvyArtclSn(11L).srvyQstnSn(301L).artclCn("가").build();
        SurveyArticle second = SurveyArticle.builder().srvyArtclSn(12L).srvyQstnSn(301L).artclCn("나").build();
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(first, second));

        surveyService.insertItem(SurveyArticleDto.builder().srvyVersion(0).srvyQstnSn(301L).artclCn("다").etcAnsYn("Y").build());

        assertThat(first.getArtclSn()).isEqualTo(1L);
        assertThat(second.getArtclSn()).isEqualTo(2L);
        ArgumentCaptor<SurveyArticle> saved = ArgumentCaptor.forClass(SurveyArticle.class);
        verify(iemRepository).save(saved.capture());
        assertThat(saved.getValue().getArtclSn()).isEqualTo(3L);
        assertThat(saved.getValue().getEtcAnsYn()).isEqualTo("Y");
    }

    /**
     * [2026-11-19 Codex 검토] 순번이 빈 선택지와 번호 있는 선택지가 섞이면 DB 의 NULL 정렬이 벤더마다 다르다(PostgreSQL 은 뒤,
     * MySQL 은 앞). 저장소가 어느 순서로 주든 '순번, 빈 순번은 뒤, 같으면 등록 순' 한 규칙으로 다시 매겨 같은 번호가 저장된다.
     */
    @ParameterizedTest(name = "저장소가 NULL 을 {0} 에 둘 때")
    @ValueSource(strings = {"앞", "뒤"})
    @DisplayName("선택지 등록 — NULL 과 번호가 섞여도 벤더의 NULL 정렬과 관계없이 같은 순번으로 다시 매긴다")
    void insertItem_renumbersMixedNullsWithOneRuleRegardlessOfVendorOrder(String nullPosition) {
        givenQuestionSurvey(301L);
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(
                SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L).build()));
        SurveyArticle unnumbered = SurveyArticle.builder().srvyArtclSn(11L).srvyQstnSn(301L).artclCn("가").build();
        SurveyArticle numbered = SurveyArticle.builder().srvyArtclSn(12L).srvyQstnSn(301L).artclSn(1L).artclCn("나").build();
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L))
                .willReturn("앞".equals(nullPosition) ? List.of(unnumbered, numbered) : List.of(numbered, unnumbered));

        surveyService.insertItem(SurveyArticleDto.builder().srvyVersion(0).srvyQstnSn(301L).artclCn("다").build());

        assertThat(numbered.getArtclSn()).isEqualTo(1L);
        assertThat(unnumbered.getArtclSn()).isEqualTo(2L);
        ArgumentCaptor<SurveyArticle> saved = ArgumentCaptor.forClass(SurveyArticle.class);
        verify(iemRepository).save(saved.capture());
        assertThat(saved.getValue().getArtclSn()).isEqualTo(3L);
    }

    @Test
    @DisplayName("선택지 수정 — 비어 온 순번·기타 여부는 지우지 않는다(화면은 null 을 떨어뜨려 보낸다)")
    void updateItem_keepsArticleSnAndOtherAnswerWhenOmitted() {
        SurveyArticle item = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L)
                .artclSn(3L).artclCn("OLD").etcAnsYn("Y").build();
        given(iemRepository.findById(401L)).willReturn(Optional.of(item));
        givenItemSurvey(401L);

        surveyService.updateItem(SurveyArticleDto.builder().srvyVersion(0).srvyArtclSn(401L).artclCn("NEW").build());

        assertThat(item.getArtclCn()).isEqualTo("NEW");
        assertThat(item.getArtclSn()).isEqualTo(3L);
        assertThat(item.getEtcAnsYn()).isEqualTo("Y");
    }

    @Test
    @DisplayName("🚨 주관식 문항을 만들면 답변 칸 하나를 함께 만든다 — 칸이 없으면 응답자가 답할 수 없다 (2026-10-27)")
    void insertQuestion_freeTextCreatesAnswerSlot() {
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(
                versioned(SurveyInfo.builder().srvySn(201L).srvyTmpltSn(101L).build())));
        given(qesitmRepository.save(any(SurveyQuestion.class))).willAnswer(inv -> {
            SurveyQuestion saved = inv.getArgument(0);
            org.springframework.test.util.ReflectionTestUtils.setField(saved, "srvyQstnSn", 501L);
            return saved;
        });

        surveyService.insertQuestion(SurveyQuestionDto.builder().srvyVersion(0).srvySn(201L).qstnTypeCd("2").qstnCn("개선할 점").build());

        org.mockito.ArgumentCaptor<SurveyArticle> captor = org.mockito.ArgumentCaptor.forClass(SurveyArticle.class);
        verify(iemRepository).save(captor.capture());
        assertThat(captor.getValue().getSrvyQstnSn()).isEqualTo(501L);
        assertThat(captor.getValue().getArtclCn()).isEqualTo(SurveyQuestion.FREE_TEXT_ARTICLE_CONTENT);
        assertThat(captor.getValue().getSrvyTmpltSn()).isEqualTo(101L);

        org.mockito.Mockito.clearInvocations(iemRepository);
        surveyService.insertQuestion(SurveyQuestionDto.builder().srvyVersion(0).srvySn(201L).qstnTypeCd("1").qstnCn("만족하십니까").build());
        verify(iemRepository, never()).save(any());
    }

    @Test
    @DisplayName("🚨 유형을 주관식으로 바꾸면 답변 칸이 없을 때 하나 만든다")
    void updateQuestion_toFreeTextCreatesAnswerSlot() {
        givenQuestionSurvey(301L);
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).qstnTypeCd("1").qstnCn("질문")
                .qstnSn(2L).maxChcCnt(3).srvyTmpltSn(101L).build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of());

        surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0).srvyQstnSn(301L).srvySn(201L)
                .qstnSn(2L).qstnTypeCd("2").qstnCn("질문").maxChcCnt(3).build());

        assertThat(question.isFreeText()).isTrue();
        assertThat(question.getMaxChcCnt()).isEqualTo(1);
        org.mockito.ArgumentCaptor<SurveyArticle> slot = org.mockito.ArgumentCaptor.forClass(SurveyArticle.class);
        verify(iemRepository).save(slot.capture());
        assertThat(slot.getValue()).extracting("srvySn", "srvyQstnSn", "srvyTmpltSn",
                        "artclSn", "artclCn", "etcAnsYn")
                .containsExactly(201L, 301L, 101L, 1L, SurveyQuestion.FREE_TEXT_ARTICLE_CONTENT, "N");
    }

    @ParameterizedTest
    @ValueSource(ints = {2, 3})
    @DisplayName("선택 항목이 둘 이상인 문항은 주관식으로 바꾸지 않고 400으로 거부하며 문항과 항목을 보존한다")
    void updateQuestion_toFreeTextRejectsMultipleItemsBeforeChangingQuestion(int itemCount) {
        givenQuestionSurvey(301L);
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                .qstnSn(2L).qstnTypeCd("1").qstnCn("원래 문항").maxChcCnt(3).build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        List<SurveyArticle> items = java.util.stream.LongStream.rangeClosed(1, itemCount)
                .mapToObj(order -> SurveyArticle.builder().srvyArtclSn(400L + order)
                        .srvySn(201L).srvyQstnSn(301L).srvyTmpltSn(101L)
                        .artclSn(order).artclCn("항목 " + order).etcAnsYn("N").build())
                .toList();
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(items);

        assertThatThrownBy(() -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L).srvySn(201L).qstnSn(8L).qstnTypeCd("2")
                .qstnCn("변경 요청 문항").maxChcCnt(1).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        assertThat(question).extracting("srvyQstnSn", "srvySn", "srvyTmpltSn",
                        "qstnSn", "qstnTypeCd", "qstnCn", "maxChcCnt")
                .containsExactly(301L, 201L, 101L, 2L, "1", "원래 문항", 3);
        for (int index = 0; index < itemCount; index++) {
            long order = index + 1L;
            assertThat(items.get(index)).extracting("srvyArtclSn", "srvySn", "srvyQstnSn",
                            "srvyTmpltSn", "artclSn", "artclCn", "etcAnsYn")
                    .containsExactly(400L + order, 201L, 301L, 101L, order, "항목 " + order, "N");
        }
        verify(iemRepository, never()).save(any());
        verify(iemRepository, never()).deleteById(any());
        verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
        verify(rsltRepository, never()).deleteBySrvyQstnSn(anyLong());
    }

    @Test
    @DisplayName("선택 항목 하나를 주관식으로 바꾸면 기존 항목을 그대로 쓰고 최대 답변 수는 하나가 된다")
    void updateQuestion_toFreeTextKeepsExistingSlotAndLimitsAnswerCount() {
        givenQuestionSurvey(301L);
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                .qstnSn(2L).qstnTypeCd("1").qstnCn("질문").maxChcCnt(3).build();
        SurveyArticle item = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L)
                .srvyQstnSn(301L).srvyTmpltSn(101L).artclSn(4L).artclCn("기존 항목").etcAnsYn("Y").build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(item));

        surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0).srvyQstnSn(301L).srvySn(201L)
                .qstnSn(2L).qstnTypeCd("2").qstnCn("질문").maxChcCnt(3).build());

        assertThat(question.isFreeText()).isTrue();
        assertThat(question.getMaxChcCnt()).isEqualTo(1);
        assertThat(item).extracting("srvyArtclSn", "srvySn", "srvyQstnSn", "srvyTmpltSn",
                        "artclSn", "artclCn", "etcAnsYn")
                .containsExactly(401L, 201L, 301L, 101L, 4L, "기존 항목", "Y");
        verify(iemRepository, never()).save(any());
        verify(iemRepository, never()).deleteById(any());
        verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
    }

    @Test
    @DisplayName("미응답 주관식을 선택형으로 되돌리면 기존 항목을 보존하고 요청한 선택 수를 쓴다")
    void updateQuestion_fromFreeTextPreservesItemAndRequestedChoiceCount() {
        givenQuestionSurvey(301L);
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                .qstnSn(2L).qstnTypeCd("2").qstnCn("질문").maxChcCnt(1).build();
        SurveyArticle item = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L)
                .srvyQstnSn(301L).srvyTmpltSn(101L).artclSn(1L)
                .artclCn(SurveyQuestion.FREE_TEXT_ARTICLE_CONTENT).etcAnsYn("N").build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(item));

        surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0).srvyQstnSn(301L).srvySn(201L)
                .qstnSn(2L).qstnTypeCd("1").qstnCn("질문").maxChcCnt(3).build());

        assertThat(question.getQstnTypeCd()).isEqualTo("1");
        assertThat(question.getMaxChcCnt()).isEqualTo(3);
        assertThat(item).extracting("srvyArtclSn", "srvySn", "srvyQstnSn", "srvyTmpltSn",
                        "artclSn", "artclCn", "etcAnsYn")
                .containsExactly(401L, 201L, 301L, 101L, 1L, SurveyQuestion.FREE_TEXT_ARTICLE_CONTENT, "N");
        verify(iemRepository, never()).save(any());
        verify(iemRepository, never()).deleteById(any());
        verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
    }

    @ParameterizedTest
    @CsvSource({"1, 2", "2, 1"})
    @DisplayName("응답이 있는 문항은 양방향 유형 전환을 409로 막고 문항과 응답을 보존한다")
    void updateQuestion_answeredTypeConversionPreservesMeaning(String originalType, String requestedType) {
        givenQuestionSurvey(301L);
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                .qstnSn(2L).qstnTypeCd(originalType).qstnCn("질문").maxChcCnt(1).build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(3L);

        // 선택 항목이 둘 이상이어도 응답된 문항의 의미 보호(409)가 전환 형상 검사(400)보다 먼저다.
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(
                SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L).srvyQstnSn(301L).build(),
                SurveyArticle.builder().srvyArtclSn(402L).srvySn(201L).srvyQstnSn(301L).build()));

        assertThatThrownBy(() -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L).srvySn(201L).qstnSn(8L).qstnTypeCd(requestedType)
                .qstnCn("질문").maxChcCnt(1).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);

        assertThat(question).extracting("srvyQstnSn", "srvySn", "srvyTmpltSn",
                        "qstnSn", "qstnTypeCd", "qstnCn", "maxChcCnt")
                .containsExactly(301L, 201L, 101L, 2L, originalType, "질문", 1);
        verify(iemRepository, never()).save(any());
        verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
        verify(rsltRepository, never()).deleteBySrvyQstnSn(anyLong());
        verify(rsltRepository, never()).save(any());
    }

    @ParameterizedTest
    @CsvSource({"1, 3", "3, 1"})
    @DisplayName("응답된 주관식의 최대 선택 수 변경은 정규화를 이유로 허용하지 않고 409로 거부한다")
    void updateQuestion_answeredFreeTextChoiceCountChangePreservesMeaning(int originalMax, int requestedMax) {
        givenQuestionSurvey(301L);
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                .qstnSn(2L).qstnTypeCd("2").qstnCn("질문").maxChcCnt(originalMax).build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(3L);

        assertThatThrownBy(() -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0)
                .srvyQstnSn(301L).srvySn(201L).qstnSn(8L).qstnTypeCd("2")
                .qstnCn("질문").maxChcCnt(requestedMax).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);

        assertThat(question).extracting("qstnSn", "qstnTypeCd", "qstnCn", "maxChcCnt")
                .containsExactly(2L, "2", "질문", originalMax);
        verify(iemRepository, never()).save(any());
        verify(rsltRepository, never()).deleteBySrvyQstnSn(anyLong());
    }

    @ParameterizedTest
    @ValueSource(ints = {1, 3})
    @DisplayName("응답된 주관식의 순번만 바꾸면 과거 최대 선택 수를 조용히 정규화하지 않는다")
    void updateQuestion_answeredFreeTextOrderOnlyPreservesLegacyChoiceCount(int originalMax) {
        givenQuestionSurvey(301L);
        SurveyQuestion question = SurveyQuestion.builder()
                .srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                .qstnSn(2L).qstnTypeCd("2").qstnCn("질문").maxChcCnt(originalMax).build();
        SurveyArticle item = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L)
                .srvyQstnSn(301L).srvyTmpltSn(101L).artclSn(1L).artclCn("기존 답변 칸").etcAnsYn("N").build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(item));
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(3L);

        surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(0).srvyQstnSn(301L).srvySn(201L)
                .qstnSn(8L).qstnTypeCd("2").qstnCn("질문").maxChcCnt(originalMax).build());

        assertThat(question).extracting("srvyQstnSn", "srvySn", "srvyTmpltSn",
                        "qstnSn", "qstnTypeCd", "qstnCn", "maxChcCnt")
                .containsExactly(301L, 201L, 101L, 8L, "2", "질문", originalMax);
        assertThat(item.getArtclCn()).isEqualTo("기존 답변 칸");
        verify(iemRepository, never()).save(any());
        verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
        verify(rsltRepository, never()).deleteBySrvyQstnSn(anyLong());
    }

    @Test
    @DisplayName("🚨 주관식 문항의 답변 칸은 하나다 — 더 만들거나 마지막 칸을 지우면 400")
    void freeTextAnswerSlotIsExactlyOne() {
        givenQuestionSurvey(301L);
        SurveyQuestion freeText = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).qstnTypeCd("2").srvyTmpltSn(101L).build();
        SurveyArticle slot = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L).srvyQstnSn(301L).build();
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(freeText));
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(slot));

        assertThatThrownBy(() -> surveyService.insertItem(SurveyArticleDto.builder().srvyVersion(0).srvyQstnSn(301L).artclCn("둘째 칸").build()))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("답변 칸이 하나만");

        givenItemSurvey(401L);
        given(iemRepository.findById(401L)).willReturn(Optional.of(slot));
        assertThatThrownBy(() -> surveyService.deleteItem(401L, 0))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("답변 칸은 지울 수 없습니다");
        verify(iemRepository, never()).save(any());
        verify(iemRepository, never()).deleteById(any());
    }

    @Test
    @DisplayName("설문 항목 수정 - 성공")
    void updateItem_Success() {
        SurveyArticle item = SurveyArticle.builder()
                .srvyArtclSn(401L)
                .srvySn(201L)
                .artclCn("OLD")
                .build();
        given(iemRepository.findById(401L)).willReturn(Optional.of(item));
        givenItemSurvey(401L);

        SurveyArticleDto dto = SurveyArticleDto.builder().srvyVersion(0)
                .srvyArtclSn(401L)
                .artclCn("NEW")
                .artclSn(2L)
                .etcAnsYn("Y")
                .build();

        surveyService.updateItem(dto);

        assertThat(item.getArtclCn()).isEqualTo("NEW");
        assertThat(item.getArtclSn()).isEqualTo(2L);
        assertThat(item.getEtcAnsYn()).isEqualTo("Y");
    }

    @Test
    @DisplayName("설문 항목 수정 - 자원 없음 예외")
    void updateItem_NotFound_ShouldThrowBusinessException() {
        given(infoRepository.findSurveyIdByArticleId(401L)).willReturn(Optional.empty());

        SurveyArticleDto dto = SurveyArticleDto.builder().srvyVersion(0).srvyArtclSn(401L).build();

        assertThatThrownBy(() -> surveyService.updateItem(dto))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("설문 항목 삭제 - 성공")
    void deleteItem_Success() {
        givenItemSurvey(401L);
        given(iemRepository.findById(401L)).willReturn(Optional.of(SurveyArticle.builder()
                .srvyArtclSn(401L).srvySn(201L).srvyQstnSn(301L).build()));
        surveyService.deleteItem(401L, 0);
        verify(iemRepository, times(1)).deleteById(401L);
    }

    @Test
    @DisplayName("[DIP B5 F6] 설문 복제는 요청의 제목·기간으로 새 설문을 만들고 문항·선택 항목을 새 번호로 옮긴다 — 응답은 옮기지 않는다")
    void copySurvey_copiesQuestionsAndItemsWithRequestedTitleAndPeriod() {
        SurveyInfo source = SurveyInfo.builder().srvySn(10L).srvyTtl("원본").srvyPrps("목적").srvyWrtGdCn("안내")
                .srvyBgngYmd("20260901").srvyEndYmd("20260930").srvyTrgt("전 직원").srvyTmpltSn(3L).build();
        given(infoRepository.findByIdForSubmission(10L)).willReturn(Optional.of(source));
        given(infoRepository.save(any(SurveyInfo.class))).willAnswer(inv -> {
            SurveyInfo saved = inv.getArgument(0);
            org.springframework.test.util.ReflectionTestUtils.setField(saved, "srvySn", 20L);
            return saved;
        });
        SurveyQuestion q1 = SurveyQuestion.builder().srvyQstnSn(101L).srvySn(10L).qstnSn(1L).qstnTypeCd("1").qstnCn("만족하십니까").maxChcCnt(1).srvyTmpltSn(3L).build();
        SurveyQuestion q2 = SurveyQuestion.builder().srvyQstnSn(102L).srvySn(10L).qstnSn(2L).qstnTypeCd("2").qstnCn("복수").maxChcCnt(2).srvyTmpltSn(3L).build();
        given(qesitmRepository.findBySrvySnOrderByQstnSnAsc(10L)).willReturn(List.of(q1, q2));
        java.util.concurrent.atomic.AtomicLong questionSerial = new java.util.concurrent.atomic.AtomicLong(200L);
        given(qesitmRepository.save(any(SurveyQuestion.class))).willAnswer(inv -> {
            SurveyQuestion saved = inv.getArgument(0);
            org.springframework.test.util.ReflectionTestUtils.setField(saved, "srvyQstnSn", questionSerial.incrementAndGet());
            return saved;
        });
        given(iemRepository.findBySrvyQstnSnInOrderBySrvyQstnSnAscArtclSnAscSrvyArtclSnAsc(any())).willReturn(List.of(
                SurveyArticle.builder().srvyArtclSn(501L).srvyQstnSn(101L).srvySn(10L).artclSn(1L).artclCn("예").etcAnsYn("N").srvyTmpltSn(3L).build(),
                SurveyArticle.builder().srvyArtclSn(502L).srvyQstnSn(102L).srvySn(10L).artclSn(1L).artclCn("기타").etcAnsYn("Y").srvyTmpltSn(3L).build()));

        Long copySn = surveyService.copySurvey(10L, nuri.business.service.survey.dto.SurveyCopyRequest.builder()
                .srvyTtl("  2차 조사 ").srvyBgngYmd("20261001").srvyEndYmd("20261031").build());

        assertThat(copySn).isEqualTo(20L);
        org.mockito.ArgumentCaptor<SurveyInfo> info = org.mockito.ArgumentCaptor.forClass(SurveyInfo.class);
        verify(infoRepository).save(info.capture());
        assertThat(info.getValue().getSrvyTtl()).isEqualTo("2차 조사");
        assertThat(info.getValue().getSrvyBgngYmd()).isEqualTo("20261001");
        assertThat(info.getValue().getSrvyEndYmd()).isEqualTo("20261031");
        assertThat(info.getValue().getSrvyPrps()).isEqualTo("목적");
        assertThat(info.getValue().getSrvyTmpltSn()).isEqualTo(3L);

        org.mockito.ArgumentCaptor<SurveyQuestion> questions = org.mockito.ArgumentCaptor.forClass(SurveyQuestion.class);
        verify(qesitmRepository, times(2)).save(questions.capture());
        assertThat(questions.getAllValues()).extracting(SurveyQuestion::getSrvySn).containsOnly(20L);
        assertThat(questions.getAllValues()).extracting(SurveyQuestion::getQstnCn).containsExactly("만족하십니까", "복수");
        assertThat(questions.getAllValues()).extracting(SurveyQuestion::getMaxChcCnt).containsExactly(1, 2);

        org.mockito.ArgumentCaptor<SurveyArticle> items = org.mockito.ArgumentCaptor.forClass(SurveyArticle.class);
        verify(iemRepository, times(2)).save(items.capture());
        // 선택 항목은 원본 문항이 아니라 사본 문항(201·202)에 붙는다.
        assertThat(items.getAllValues()).extracting(SurveyArticle::getSrvyQstnSn).containsExactly(201L, 202L);
        assertThat(items.getAllValues()).extracting(SurveyArticle::getSrvySn).containsOnly(20L);
        assertThat(items.getAllValues()).extracting(SurveyArticle::getEtcAnsYn).containsExactly("N", "Y");
        verifyNoInteractions(rsltRepository, rspdntRepository);
    }

    @Test
    @DisplayName("[DIP B5 F6] 없는 설문은 404, 시작일이 종료일보다 늦은 사본 기간은 400 이고 아무것도 만들지 않는다")
    void copySurvey_rejectsMissingSourceOrReversedPeriod() {
        given(infoRepository.findByIdForSubmission(99L)).willReturn(Optional.empty());
        assertThatThrownBy(() -> surveyService.copySurvey(99L, nuri.business.service.survey.dto.SurveyCopyRequest.builder()
                .srvyTtl("사본").srvyBgngYmd("20261001").srvyEndYmd("20261031").build()))
                .isInstanceOf(BusinessException.class);

        given(infoRepository.findByIdForSubmission(10L)).willReturn(Optional.of(SurveyInfo.builder().srvySn(10L).srvyTtl("원본").srvyTmpltSn(3L).build()));
        assertThatThrownBy(() -> surveyService.copySurvey(10L, nuri.business.service.survey.dto.SurveyCopyRequest.builder()
                .srvyTtl("사본").srvyBgngYmd("20261031").srvyEndYmd("20261001").build()))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("시작일");
        verify(infoRepository, never()).save(any(SurveyInfo.class));
    }

    /** 설문 버전을 대조하는 하위 항목 쓰기 여섯 가지. */
    private enum ChildWrite { INSERT_QUESTION, UPDATE_QUESTION, DELETE_QUESTION, INSERT_ITEM, UPDATE_ITEM, DELETE_ITEM }

    /**
     * 문항·선택 항목에는 버전이 없어 설문 머리의 버전으로 대조한다. 두 관리자가 같은 설문을 열어 두고 한쪽이 먼저 고치면 다른 쪽의
     * 낡은 화면 저장은 409 다. 거부한 요청은 아무것도 쓰지 않고 버전도 올리지 않으며, 받아들인 요청은 오른 버전을 돌려준다.
     */
    @org.junit.jupiter.api.Nested
    @DisplayName("하위 항목 쓰기의 설문 버전 대조")
    class SurveyVersionOnChildWrites {

        private SurveyInfo survey;
        private SurveyQuestion question;
        private SurveyArticle item;

        @org.junit.jupiter.api.BeforeEach
        void arrange() {
            survey = versioned(SurveyInfo.builder().srvySn(201L).srvyTmpltSn(101L).build());
            question = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).srvyTmpltSn(101L)
                    .qstnSn(1L).qstnTypeCd("1").qstnCn("문항").maxChcCnt(1).build();
            item = SurveyArticle.builder().srvyArtclSn(401L).srvySn(201L).srvyQstnSn(301L).srvyTmpltSn(101L)
                    .artclSn(1L).artclCn("예").etcAnsYn("N").build();
            given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(survey));
            given(infoRepository.findSurveyIdByQuestionId(301L)).willReturn(Optional.of(201L));
            given(infoRepository.findSurveyIdByArticleId(401L)).willReturn(Optional.of(201L));
            given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
            given(iemRepository.findById(401L)).willReturn(Optional.of(item));
            given(qesitmRepository.save(any(SurveyQuestion.class))).willAnswer(inv -> {
                SurveyQuestion saved = inv.getArgument(0);
                org.springframework.test.util.ReflectionTestUtils.setField(saved, "srvyQstnSn", 501L);
                return saved;
            });
            given(iemRepository.save(any(SurveyArticle.class))).willAnswer(inv -> {
                SurveyArticle saved = inv.getArgument(0);
                org.springframework.test.util.ReflectionTestUtils.setField(saved, "srvyArtclSn", 601L);
                return saved;
            });
            // Hibernate 는 PESSIMISTIC_FORCE_INCREMENT 잠금에서 버전을 올리고 엔티티에 새 값을 쓴다(PostgreSQL 시험이 실제 값을 본다).
            doAnswer(inv -> {
                SurveyInfo locked = inv.getArgument(0);
                org.springframework.test.util.ReflectionTestUtils.setField(locked, "version", locked.getVersion() + 1);
                return null;
            }).when(infoRepository).forceIncrementVersion(any());
        }

        private nuri.business.service.survey.dto.SurveyChildWriteResult write(ChildWrite kind, Integer srvyVersion) {
            return switch (kind) {
                case INSERT_QUESTION -> surveyService.insertQuestion(SurveyQuestionDto.builder().srvyVersion(srvyVersion)
                        .srvySn(201L).qstnTypeCd("1").qstnCn("새 문항").maxChcCnt(1).build());
                case UPDATE_QUESTION -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyVersion(srvyVersion)
                        .srvyQstnSn(301L).srvySn(201L).qstnSn(1L).qstnTypeCd("1").qstnCn("고친 문항").maxChcCnt(1).build());
                case DELETE_QUESTION -> surveyService.deleteQuestion(201L, 301L, srvyVersion);
                case INSERT_ITEM -> surveyService.insertItem(SurveyArticleDto.builder().srvyVersion(srvyVersion)
                        .srvyQstnSn(301L).artclCn("아니오").build());
                case UPDATE_ITEM -> surveyService.updateItem(SurveyArticleDto.builder().srvyVersion(srvyVersion)
                        .srvyArtclSn(401L).artclCn("고친 항목").build());
                case DELETE_ITEM -> surveyService.deleteItem(401L, srvyVersion);
            };
        }

        @ParameterizedTest
        @org.junit.jupiter.params.provider.EnumSource(value = ChildWrite.class, names = {"DELETE_QUESTION", "DELETE_ITEM"})
        void releasedSurveyMustKeepAnAnswerableQuestion(ChildWrite kind) {
            survey.changeRelease(true);
            var empty = SurveyQuestion.builder().srvyQstnSn(302L).build();
            given(qesitmRepository.findSubmissionOptions(201L)).willReturn(List.of(
                    new SurveyQuestionRepository.SubmissionOption(question, 401L, null),
                    new SurveyQuestionRepository.SubmissionOption(empty, null, null)));

            assertThatThrownBy(() -> write(kind, 0)).isInstanceOf(BusinessException.class)
                    .hasMessageContaining("응답할 수 있는 문항");
            assertNothingWritten(0);
            assertThat(survey.isReleased()).isTrue();
        }

        @Test
        void releasedSurveyCanLoseOneChoiceButNotTheWholeQuestion() {
            survey.changeRelease(true);
            given(qesitmRepository.findSubmissionOptions(201L)).willReturn(List.of(
                    new SurveyQuestionRepository.SubmissionOption(question, 401L, null),
                    new SurveyQuestionRepository.SubmissionOption(question, 402L, null)));

            assertThatThrownBy(() -> write(ChildWrite.DELETE_QUESTION, 0)).isInstanceOf(BusinessException.class)
                    .hasMessageContaining("응답할 수 있는 문항");
            assertNothingWritten(0);
            assertThat(write(ChildWrite.DELETE_ITEM, 0).srvyVersion()).isEqualTo(1);
            verify(iemRepository).deleteById(401L);
        }

        private void assertNothingWritten(int surveyVersion) {
            verify(qesitmRepository, never()).save(any());
            verify(qesitmRepository, never()).deleteById(any());
            verify(iemRepository, never()).save(any());
            verify(iemRepository, never()).deleteById(any());
            verify(iemRepository, never()).deleteBySrvyQstnSn(anyLong());
            verify(rsltRepository, never()).deleteBySrvyQstnSn(anyLong());
            verify(rsltRepository, never()).deleteBySrvyArtclSn(anyLong());
            verify(infoRepository, never()).forceIncrementVersion(any());
            assertThat(question.getQstnCn()).isEqualTo("문항");
            assertThat(item.getArtclCn()).isEqualTo("예");
            assertThat(survey.getVersion()).isEqualTo(surveyVersion);
        }

        @ParameterizedTest
        @org.junit.jupiter.params.provider.EnumSource(ChildWrite.class)
        @DisplayName("설문 버전 없이 보내면 400 이고 아무것도 바꾸지 않는다")
        void missingVersionIsRejected(ChildWrite kind) {
            assertThatThrownBy(() -> write(kind, null))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE)
                    .hasMessage(nuri.foundation.core.util.EntityVersions.MISSING_VERSION_MESSAGE);
            assertNothingWritten(0);
        }

        @ParameterizedTest
        @org.junit.jupiter.params.provider.EnumSource(ChildWrite.class)
        @DisplayName("다른 관리자가 먼저 고쳐 버전이 오른 뒤의 낡은 요청은 409 이고 아무것도 바꾸지 않는다")
        void staleVersionIsRejected(ChildWrite kind) {
            org.springframework.test.util.ReflectionTestUtils.setField(survey, "version", 3);

            assertThatThrownBy(() -> write(kind, 2))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION)
                    .hasMessage(nuri.foundation.core.util.EntityVersions.STALE_VERSION_MESSAGE);
            assertNothingWritten(3);
        }

        @ParameterizedTest
        @org.junit.jupiter.params.provider.EnumSource(ChildWrite.class)
        @DisplayName("읽은 버전이 맞으면 설문 버전을 올리고 대상 번호와 오른 버전을 돌려준다")
        void currentVersionRaisesTheSurveyVersion(ChildWrite kind) {
            var result = write(kind, 0);

            verify(infoRepository).forceIncrementVersion(survey);
            assertThat(result.srvyVersion()).isEqualTo(1);
            assertThat(result.id()).isEqualTo(switch (kind) {
                case INSERT_QUESTION -> 501L;
                case UPDATE_QUESTION, DELETE_QUESTION -> 301L;
                case INSERT_ITEM -> 601L;
                case UPDATE_ITEM, DELETE_ITEM -> 401L;
            });
        }

        /*
          다른 관리자가 먼저 쓴 결과가 업무 규칙에 걸리게 만들 수 있다(먼저 모인 응답, 먼저 만든 답변 칸). 낡은 화면의 요청이 그 규칙의
          400 을 받으면 화면은 다시 읽지 않아 이미 바뀐 내용을 계속 모른다 — 버전 대조가 업무 검증보다 앞서 409 를 낸다.
        */
        @ParameterizedTest
        @org.junit.jupiter.params.provider.EnumSource(ChildWrite.class)
        @DisplayName("업무 규칙에도 걸리는 낡은 요청은 그 규칙보다 먼저 409 로 거부한다")
        void staleVersionIsRejectedBeforeBusinessRules(ChildWrite kind) {
            org.springframework.test.util.ReflectionTestUtils.setField(survey, "version", 3);
            given(rsltRepository.existsBySrvySn(201L)).willReturn(true);
            given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(5L);
            given(rsltRepository.countBySrvyArtclSn(401L)).willReturn(5L);

            assertThatThrownBy(() -> write(kind, 2))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
            assertNothingWritten(3);
        }

        @Test
        @DisplayName("응답이 모여 거부한 요청은 버전이 맞아도 설문 버전을 올리지 않는다")
        void refusedWriteDoesNotRaiseTheVersion() {
            given(rsltRepository.existsBySrvySn(201L)).willReturn(true);

            assertThatThrownBy(() -> write(ChildWrite.INSERT_QUESTION, 0))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_IN_USE);
            assertNothingWritten(0);
        }
    }

    /** 하위 항목 쓰기는 설문 버전을 대조한다 — 시험의 설문은 버전 0 에서 시작한다(요청은 srvyVersion(0)). */
    private static SurveyInfo versioned(SurveyInfo survey) {
        org.springframework.test.util.ReflectionTestUtils.setField(survey, "version", 0);
        return survey;
    }

    private void givenQuestionSurvey(Long questionId) {
        given(infoRepository.findSurveyIdByQuestionId(questionId)).willReturn(Optional.of(201L));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(versioned(SurveyInfo.builder().srvySn(201L).build())));
    }

    private void givenItemSurvey(Long articleId) {
        given(infoRepository.findSurveyIdByArticleId(articleId)).willReturn(Optional.of(201L));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(versioned(SurveyInfo.builder().srvySn(201L).build())));
    }

    private enum SurveyWriteOp {
        INSERT_TMPLAT, UPDATE_TMPLAT, DELETE_TMPLAT,
        INSERT_SURVEY, UPDATE_SURVEY, COPY_SURVEY, DELETE_SURVEY,
        INSERT_QUESTION, UPDATE_QUESTION, DELETE_QUESTION,
        INSERT_ITEM, UPDATE_ITEM, DELETE_ITEM
    }

    static java.util.stream.Stream<org.junit.jupiter.params.provider.Arguments> deniedSurveyWrites() {
        return java.util.Arrays.stream(SurveyWriteOp.values()).flatMap(op ->
                java.util.stream.Stream.of("NONE", "WRONG_PERMISSION")
                        .map(identity -> org.junit.jupiter.params.provider.Arguments.of(op, identity)));
    }

    @ParameterizedTest(name = "{0} denies {1} before repository access")
    @org.junit.jupiter.params.provider.MethodSource("deniedSurveyWrites")
    @DisplayName("설문 쓰기 메서드 전부는 필요한 권한이 없으면 의존성 조회 전에 ACCESS_DENIED 로 거부한다")
    void allWriteOperationsRequireExactPermissionBeforeRepositoryAccess(SurveyWriteOp op, String identity) {
        if ("NONE".equals(identity)) {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
        } else {
            String wrongPermission = switch (op) {
                case INSERT_TMPLAT, INSERT_SURVEY, COPY_SURVEY, INSERT_QUESTION, INSERT_ITEM -> "SURVEY_UPDATE_ALL";
                case UPDATE_TMPLAT, UPDATE_SURVEY, UPDATE_QUESTION, UPDATE_ITEM -> "SURVEY_CREATE_ALL";
                case DELETE_TMPLAT, DELETE_SURVEY, DELETE_QUESTION, DELETE_ITEM -> "SURVEY_UPDATE_ALL";
            };
            org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                    nuri.business.support.AuthorizationTestPrincipal.authentication("viewer", "VIEWER", wrongPermission));
        }

        Runnable action = switch (op) {
            case INSERT_TMPLAT -> () -> surveyService.insertTmplat(SurveyTemplateDto.builder().srvyTmpltTypeCd("A").build());
            case UPDATE_TMPLAT -> () -> surveyService.updateTmplat(SurveyTemplateDto.builder().srvyTmpltSn(1L).version(0).build());
            case DELETE_TMPLAT -> () -> surveyService.deleteTmplat(1L, 0);
            case INSERT_SURVEY -> () -> surveyService.insertSurvey(SurveyInfoDto.builder().srvyTtl("S").srvyTmpltSn(1L).build());
            case UPDATE_SURVEY -> () -> surveyService.updateSurvey(SurveyInfoDto.builder().srvySn(1L).srvyTmpltSn(1L).version(0).build());
            case COPY_SURVEY -> () -> surveyService.copySurvey(1L, nuri.business.service.survey.dto.SurveyCopyRequest.builder().srvyTtl("Copy").build());
            case DELETE_SURVEY -> () -> surveyService.deleteSurvey(1L, 0);
            case INSERT_QUESTION -> () -> surveyService.insertQuestion(SurveyQuestionDto.builder().srvySn(1L).srvyVersion(0).build());
            case UPDATE_QUESTION -> () -> surveyService.updateQuestion(SurveyQuestionDto.builder().srvyQstnSn(1L).srvySn(1L).srvyVersion(0).build());
            case DELETE_QUESTION -> () -> surveyService.deleteQuestion(1L, 2L, 0);
            case INSERT_ITEM -> () -> surveyService.insertItem(SurveyArticleDto.builder().srvyQstnSn(1L).srvyVersion(0).build());
            case UPDATE_ITEM -> () -> surveyService.updateItem(SurveyArticleDto.builder().srvyArtclSn(1L).srvyVersion(0).build());
            case DELETE_ITEM -> () -> surveyService.deleteItem(1L, 0);
        };

        assertThatThrownBy(action::run)
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verifyNoInteractions(tmplatRepository, infoRepository, qesitmRepository, iemRepository, rsltRepository, rspdntRepository);
    }

    @Test
    @DisplayName("설문 등록·수정 — 존재하지 않는 템플릿 번호는 RESOURCE_NOT_FOUND 이고 저장·잠금하지 않는다")
    void insertAndUpdateSurvey_rejectMissingTemplate() {
        given(tmplatRepository.existsById(999L)).willReturn(false);

        assertThatThrownBy(() -> surveyService.insertSurvey(SurveyInfoDto.builder()
                .srvyTtl("제목").srvyTmpltSn(999L).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

        assertThatThrownBy(() -> surveyService.updateSurvey(SurveyInfoDto.builder()
                .srvySn(201L).srvyTtl("제목").srvyTmpltSn(999L).version(0).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);

        verify(infoRepository, never()).save(any());
        verify(infoRepository, never()).findByIdForSubmission(any());
    }

    @Test
    @DisplayName("설문 수정 — 문항이 없어도 응답자가 있으면 템플릿 변경을 거부하고 기존 템플릿을 유지한다")
    void updateSurvey_withRespondentsButNoQuestions_rejectsTemplateChange() {
        SurveyInfo info = versioned(SurveyInfo.builder().srvySn(201L).srvyTmpltSn(101L).srvyTtl("OLD").build());
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(info));
        given(tmplatRepository.existsById(102L)).willReturn(true);
        given(qesitmRepository.existsBySrvySn(201L)).willReturn(false);
        given(rspdntRepository.existsBySrvySn(201L)).willReturn(true);

        assertThatThrownBy(() -> surveyService.updateSurvey(SurveyInfoDto.builder()
                .srvySn(201L).srvyTmpltSn(102L).srvyTtl("NEW").version(0).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE)
                .hasMessageContaining("템플릿은 변경할 수 없습니다");
        assertThat(info.getSrvyTmpltSn()).isEqualTo(101L);
    }

    @Test
    @DisplayName("설문 복제 — 원본 문항이 없으면 선택 항목 저장소 조회·저장 없이 사본만 만든다")
    void copySurvey_withZeroQuestionsSkipsItemRepository() {
        SurveyInfo source = SurveyInfo.builder().srvySn(10L).srvyTtl("원본").srvyTmpltSn(3L).build();
        given(infoRepository.findByIdForSubmission(10L)).willReturn(Optional.of(source));
        given(infoRepository.save(any(SurveyInfo.class))).willAnswer(inv -> {
            SurveyInfo saved = inv.getArgument(0);
            org.springframework.test.util.ReflectionTestUtils.setField(saved, "srvySn", 25L);
            return saved;
        });
        given(qesitmRepository.findBySrvySnOrderByQstnSnAsc(10L)).willReturn(List.of());

        Long copySn = surveyService.copySurvey(10L, nuri.business.service.survey.dto.SurveyCopyRequest.builder()
                .srvyTtl("빈 설문 사본").build());

        assertThat(copySn).isEqualTo(25L);
        verify(qesitmRepository, never()).save(any());
        verifyNoInteractions(iemRepository);
    }

    @Test
    @DisplayName("선택 항목 등록 — 같은 문항에 공백 제거 후 이름이 같은 항목이 있으면 400 이고 버전을 올리지 않는다")
    void insertItem_rejectsDuplicateNameWithoutBumpingVersion() {
        SurveyInfo survey = versioned(SurveyInfo.builder().srvySn(201L).build());
        SurveyQuestion question = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).qstnTypeCd("1").build();
        SurveyArticle existing = SurveyArticle.builder().srvyArtclSn(401L).srvyQstnSn(301L).srvySn(201L)
                .artclSn(1L).artclCn("기타").etcAnsYn("Y").build();
        given(infoRepository.findSurveyIdByQuestionId(301L)).willReturn(Optional.of(201L));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(survey));
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(rsltRepository.existsBySrvySn(201L)).willReturn(false);
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(existing));

        assertThatThrownBy(() -> surveyService.insertItem(SurveyArticleDto.builder()
                .srvyQstnSn(301L).srvySn(201L).artclCn(" 기타 ").srvyVersion(0).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE)
                .hasMessageContaining("동일한 이름의 선택 항목");
        verify(iemRepository, never()).save(any());
        verify(infoRepository, never()).forceIncrementVersion(any());
    }

    @Test
    @DisplayName("선택 항목 수정 — 다른 항목과 이름이 겹치면 거부하고, 고유한 이름의 기타 허용 토글은 허용한다")
    void updateItem_rejectsDuplicateNameAndAllowsOwnToggle() {
        SurveyInfo survey = versioned(SurveyInfo.builder().srvySn(201L).build());
        SurveyQuestion question = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).qstnTypeCd("1").build();
        SurveyArticle first = SurveyArticle.builder().srvyArtclSn(401L).srvyQstnSn(301L).srvySn(201L)
                .artclSn(1L).artclCn("만족").etcAnsYn("N").build();
        SurveyArticle second = SurveyArticle.builder().srvyArtclSn(402L).srvyQstnSn(301L).srvySn(201L)
                .artclSn(2L).artclCn("기타").etcAnsYn("N").build();
        given(infoRepository.findSurveyIdByArticleId(402L)).willReturn(Optional.of(201L));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(survey));
        given(iemRepository.findById(402L)).willReturn(Optional.of(second));
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(0L);
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(first, second));

        assertThatThrownBy(() -> surveyService.updateItem(SurveyArticleDto.builder()
                .srvyArtclSn(402L).artclCn(" 만족 ").etcAnsYn("N").srvyVersion(0).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE)
                .hasMessageContaining("동일한 이름의 선택 항목");
        verify(infoRepository, never()).forceIncrementVersion(any());

        surveyService.updateItem(SurveyArticleDto.builder()
                .srvyArtclSn(402L).artclCn("기타").etcAnsYn("Y").srvyVersion(0).build());
        assertThat(second.getEtcAnsYn()).isEqualTo("Y");
        verify(infoRepository).forceIncrementVersion(survey);
    }

    @Test
    @DisplayName("선택 항목 등록·수정 — 전각/NBSP 공백 포함 중복을 막고, 기존 동명 항목의 이름 무변경 토글은 허용한다")
    void articleContentNormalizationAndUnchangedLegacyToggle() {
        SurveyInfo survey = versioned(SurveyInfo.builder().srvySn(201L).build());
        SurveyQuestion question = SurveyQuestion.builder().srvyQstnSn(301L).srvySn(201L).qstnTypeCd("1").build();
        SurveyArticle dup1 = SurveyArticle.builder().srvyArtclSn(401L).srvyQstnSn(301L).srvySn(201L)
                .artclSn(1L).artclCn("기타").etcAnsYn("N").build();
        SurveyArticle dup2 = SurveyArticle.builder().srvyArtclSn(402L).srvyQstnSn(301L).srvySn(201L)
                .artclSn(2L).artclCn("기타").etcAnsYn("N").build();
        given(infoRepository.findSurveyIdByQuestionId(301L)).willReturn(Optional.of(201L));
        given(infoRepository.findSurveyIdByArticleId(402L)).willReturn(Optional.of(201L));
        given(infoRepository.findByIdForSubmission(201L)).willReturn(Optional.of(survey));
        given(qesitmRepository.findById(301L)).willReturn(Optional.of(question));
        given(iemRepository.findById(402L)).willReturn(Optional.of(dup2));
        given(rsltRepository.existsBySrvySn(201L)).willReturn(false);
        given(rsltRepository.countBySrvyQstnSn(301L)).willReturn(0L);
        given(iemRepository.findBySrvyQstnSnOrderByArtclSnAscSrvyArtclSnAsc(301L)).willReturn(List.of(dup1, dup2));

        assertThatThrownBy(() -> surveyService.insertItem(SurveyArticleDto.builder()
                .srvyQstnSn(301L).srvySn(201L).artclCn("\u3000기타\u00A0").srvyVersion(0).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        surveyService.updateItem(SurveyArticleDto.builder()
                .srvyArtclSn(402L).artclCn("기타").etcAnsYn("Y").srvyVersion(0).build());
        assertThat(dup2.getEtcAnsYn()).isEqualTo("Y");
    }

    @Test
    @DisplayName("설문 목록 필터 — 잘못된 상태는 400이고, 비편집자의 DRAFT 요청은 저장소 조회 없이 0건을 반환한다 (H3)")
    void getSurveyList_statusValidationAndDraftVisibilityBoundary() {
        Pageable pageable = PageRequest.of(0, 10);

        assertThatThrownBy(() -> surveyService.getSurveyList(null, "INVALID", null, pageable))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        // 비편집자(SURVEY_UPDATE_ALL 없음)는 DRAFT 요청 시 빈 페이지이며 저장소조차 호출하지 않는다.
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("user1", "USER1_ESNTL", "ROLE_USER"));
        Page<SurveyInfoDto> draftForUser = surveyService.getSurveyList(null, "DRAFT", null, pageable);
        assertThat(draftForUser.getContent()).isEmpty();
        assertThat(draftForUser.getTotalElements()).isZero();
        verify(infoRepository, never()).findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<SurveyInfo>>any(),
                any(Pageable.class));

        // 익명 사용자의 responded=true 요청도 저장소 조회 없이 0건이다.
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
        Page<SurveyInfoDto> respondedAnon = surveyService.getSurveyList(null, "ACTIVE", Boolean.TRUE, pageable);
        assertThat(respondedAnon.getContent()).isEmpty();
        verify(infoRepository, never()).findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<SurveyInfo>>any(),
                any(Pageable.class));

        // 편집자는 DRAFT 및 ACTIVE + responded=false 필터를 Specification 경로로 조회한다.
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("admin1", "ADMIN1_ESNTL", "ROLE_ADMIN"));
        SurveyInfo draftSurvey = SurveyInfo.builder().srvySn(501L).srvyTtl("초안").srvyTmpltSn(1L).build();
        given(infoRepository.findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<SurveyInfo>>any(),
                eq(NEWEST_SURVEY)))
                .willReturn(new PageImpl<>(List.of(draftSurvey), NEWEST_SURVEY, 1));
        Page<SurveyInfoDto> draftForEditor = surveyService.getSurveyList("초안", "draft", Boolean.FALSE, pageable);
        assertThat(draftForEditor.getContent()).hasSize(1);
        verify(infoRepository).findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<SurveyInfo>>any(),
                eq(NEWEST_SURVEY));
    }

    @Test
    @SuppressWarnings("unchecked")
    @DisplayName("설문 목록 Specification — LIKE 이스케이프, 날짜 검증, 상태 분기(DRAFT/ACTIVE/SCHEDULED/CLOSED), 미응답 NOT EXISTS 서브쿼리")
    void buildSurveySpec_allStatusBranchesLikeEscapeAndNotExistsSubquery() {
        var cb = org.mockito.Mockito.mock(jakarta.persistence.criteria.CriteriaBuilder.class,
                org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.Root<SurveyInfo> root = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.CriteriaQuery<SurveyInfo> query = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.CriteriaQuery.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.Subquery<Long> sub = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.Subquery.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.Root<SurveyResult> resultRoot = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        given(query.subquery(Long.class)).willReturn(sub);
        given(sub.from(SurveyResult.class)).willReturn(resultRoot);
        given(sub.select(any())).willReturn(sub);

        SurveyService.buildSurveySpec(false, "100%_a\\b", "ACTIVE", Boolean.FALSE, "user1", "20261227")
                .toPredicate(root, query, cb);

        verify(cb).like(any(), eq("%100!%!_a\\b%"), eq('!'));
        // 비편집자 가드(rlsYn='Y') + ACTIVE 분기(rlsYn='Y') + 기간 검증(시작/종료 각 10회 between) + 미응답 NOT EXISTS
        verify(cb, times(2)).equal(root.get("rlsYn"), "Y");
        verify(cb, times(20)).between(
                org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                any(String.class),
                any(String.class));
        verify(cb).exists(sub);
        // invalid mmdd 부정(시작일·종료일 각 1회) + 미응답 NOT EXISTS(1회) = 3회
        verify(cb, times(3)).not(any());

        for (String status : List.of("DRAFT", "SCHEDULED", "CLOSED")) {
            var branchCb = org.mockito.Mockito.mock(jakarta.persistence.criteria.CriteriaBuilder.class,
                    org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.Root<SurveyInfo> branchRoot = org.mockito.Mockito.mock(
                    jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.CriteriaQuery<SurveyInfo> branchQuery = org.mockito.Mockito.mock(
                    jakarta.persistence.criteria.CriteriaQuery.class);
            assertThat(SurveyService.buildSurveySpec(true, null, status, null, null, "20261227")
                    .toPredicate(branchRoot, branchQuery, branchCb)).isNotNull();
            if ("DRAFT".equals(status)) {
                verify(branchCb).equal(branchRoot.get("rlsYn"), "N");
            }
            if ("SCHEDULED".equals(status)) {
                verify(branchCb).greaterThan(
                        org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                        eq("20261227"));
            }
            if ("CLOSED".equals(status)) {
                verify(branchCb).lessThan(
                        org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                        eq("20261227"));
            }
        }
    }
}
