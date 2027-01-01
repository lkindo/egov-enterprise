package nuri.business.service.event;

import nuri.business.domain.event.EventApplication;
import nuri.business.domain.event.EventApplicationRepository;
import nuri.business.domain.event.EventApplicationStatus;
import nuri.business.domain.event.EventInfo;
import nuri.business.domain.event.EventInfoRepository;
import nuri.business.domain.user.repository.UserNameReader;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.event.dto.OpenEventDto;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.MockedStatic;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.CALLS_REAL_METHODS;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

/**
 * [V2_152] 행사 참가 신청 — 정원·마감·중복·반려 재신청 거부·본인 취소·관리 인가(H3). 신청·처리는 행사 행을 잠근 뒤 판정한다
 * ({@code findByIdForUpdate}) — 같은 행사의 쓰기가 한 줄로 서므로 자리 수가 정원을 넘지 않는다(동시성 통합 시험이 실제 DB 로 본다).
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("행사 참가 신청·정원 마감 계약")
class EventApplicationServiceTest {
    @Mock private EventInfoRepository eventInfoRepository;
    @Mock private EventApplicationRepository applicationRepository;
    @Mock private UserNameReader names;
    @Mock private ApplicationEventPublisher eventPublisher;
    @InjectMocks private EventApplicationService service;
    private MockedStatic<SecurityUtil> security;

    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;
    private static final String TODAY = LocalDate.now(ZoneId.of("Asia/Seoul")).format(YMD);
    private static final String TOMORROW = LocalDate.now(ZoneId.of("Asia/Seoul")).plusDays(1).format(YMD);
    private static final String YESTERDAY = LocalDate.now(ZoneId.of("Asia/Seoul")).minusDays(1).format(YMD);

    @BeforeEach
    void setUp() {
        security = mockStatic(SecurityUtil.class, CALLS_REAL_METHODS);
        security.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("me"));
        security.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("login-me"));
    }

    @AfterEach
    void tearDown() {
        security.close();
    }

    private EventInfo event(Integer capacity, String deadline, String begin) {
        EventInfo event = EventInfo.builder().evntSn(5L).evntNm("워크숍").evntBgngYmd(begin).evntEndYmd(begin)
                .pscpNope(capacity).aplyDdlnYmd(deadline).build();
        event.setFrstRgtrId("owner-login");
        given(eventInfoRepository.findByIdForUpdate(5L)).willReturn(Optional.of(event));
        return event;
    }

    private static BusinessException error(Runnable call) {
        try {
            call.run();
        } catch (BusinessException e) {
            return e;
        }
        throw new AssertionError("BusinessException expected");
    }

    @Test
    @DisplayName("자리가 남았으면 신청을 받는다 — 신청자는 인증 주체의 esntlId 로 고정한다")
    void appliesWhileSeatsRemain() {
        event(2, TOMORROW, TOMORROW);
        given(applicationRepository.countSeats(5L)).willReturn(1L);
        given(applicationRepository.save(any())).willAnswer(invocation -> invocation.getArgument(0));

        var result = service.apply(5L);

        assertThat(result.aplcntId()).isEqualTo("me");
        assertThat(result.aplySttsCd()).isEqualTo("APPLIED");
    }

    @Test
    @DisplayName("정원이 차면 409 — 신청 행을 만들지 않는다")
    void rejectsWhenFull() {
        event(2, TOMORROW, TOMORROW);
        given(applicationRepository.countSeats(5L)).willReturn(2L);

        assertThat(error(() -> service.apply(5L)).getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE);
        verify(applicationRepository, never()).save(any());
    }

    @Test
    @DisplayName("마감일이 지났거나 마감일이 없는 행사(신청을 받지 않는 기존 행사)는 409 — 시작일이 남아 있어도 받지 않는다")
    void rejectsAfterDeadlineOrWithoutDeadline() {
        event(null, YESTERDAY, TOMORROW);
        assertThat(error(() -> service.apply(5L)).getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE);

        org.mockito.Mockito.reset(eventInfoRepository);
        event(null, null, TOMORROW);
        assertThat(error(() -> service.apply(5L)).getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE);
        assertThat(EventApplicationService.applicationOpen(
                EventInfo.builder().evntBgngYmd(TOMORROW).build(), TODAY)).as("마감일 없는 기존 행사는 열리지 않는다").isFalse();
        assertThat(EventApplicationService.applicationOpen(
                EventInfo.builder().aplyDdlnYmd(TODAY).build(), TODAY)).as("마감일 당일까지 받는다").isTrue();
        verify(applicationRepository, never()).save(any());
    }

    @Test
    @DisplayName("이미 신청했거나 반려된 신청은 다시 신청할 수 없다(409), 취소한 신청은 같은 행으로 다시 신청한다")
    void duplicateAndRejectedCannotReapplyButCancelledCan() {
        event(null, TOMORROW, TOMORROW);
        EventApplication applied = EventApplication.apply(5L, "me", LocalDateTime.now());
        given(applicationRepository.findByEvntSnAndAplcntId(5L, "me")).willReturn(Optional.of(applied));
        BusinessException duplicate = error(() -> service.apply(5L));
        assertThat(duplicate.getErrorCode()).isEqualTo(CommonErrorCode.DUPLICATE_RESOURCE);
        assertThat(duplicate).hasMessageContaining("이미 신청한 행사입니다");

        applied.reject(LocalDateTime.now());
        BusinessException rejected = error(() -> service.apply(5L));
        assertThat(rejected.getErrorCode()).isEqualTo(CommonErrorCode.DUPLICATE_RESOURCE);
        assertThat(rejected).hasMessageContaining("반려된 신청은 다시 신청할 수 없습니다");

        EventApplication cancelled = EventApplication.apply(5L, "me", LocalDateTime.now());
        cancelled.cancel(LocalDateTime.now());
        given(applicationRepository.findByEvntSnAndAplcntId(5L, "me")).willReturn(Optional.of(cancelled));
        service.apply(5L);
        assertThat(cancelled.status()).isEqualTo(EventApplicationStatus.APPLIED);
        verify(applicationRepository, never()).save(any());
    }

    @Test
    @DisplayName("본인 신청만 취소한다 — 신청 내역이 없으면 404, 시작한 행사는 409")
    void cancelsOwnApplicationOnly() {
        event(null, TOMORROW, TOMORROW);
        given(applicationRepository.findByEvntSnAndAplcntId(5L, "me")).willReturn(Optional.empty());
        assertThat(error(() -> service.cancel(5L)).getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);

        org.mockito.Mockito.reset(eventInfoRepository);
        event(null, YESTERDAY, YESTERDAY);
        assertThat(error(() -> service.cancel(5L)).getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE);
    }

    @Test
    @DisplayName("목록의 취소 가능 표시는 본인 취소 판정과 같다 — 자리를 차지한 신청이고 시작일이 지나지 않았을 때만 참이다")
    void openEventsTellWhetherMyApplicationCanBeCancelled() {
        LocalDateTime now = LocalDateTime.now();
        EventApplication approved = EventApplication.apply(2L, "me", now);
        approved.approve(now);
        EventApplication cancelled = EventApplication.apply(4L, "me", now);
        cancelled.cancel(now);
        EventApplication rejected = EventApplication.apply(5L, "me", now);
        rejected.reject(now);
        given(eventInfoRepository.findOpenForApplication(anyString(), anyString(), any())).willReturn(new PageImpl<>(List.of(
                openEvent(1L, TOMORROW), openEvent(2L, TODAY), openEvent(3L, YESTERDAY),
                openEvent(4L, TOMORROW), openEvent(5L, TOMORROW), openEvent(6L, TOMORROW))));
        given(applicationRepository.countSeatsByEvent(any())).willReturn(List.of());
        given(applicationRepository.findByAplcntIdAndEvntSnIn(anyString(), any())).willReturn(List.of(
                EventApplication.apply(1L, "me", now), approved, EventApplication.apply(3L, "me", now), cancelled, rejected));

        var events = service.getOpenEvents(PageRequest.of(0, 20)).getContent();

        assertThat(events).extracting(OpenEventDto::evntSn, OpenEventDto::myStatus, OpenEventDto::cancellable).containsExactly(
                tuple(1L, "APPLIED", true),
                tuple(2L, "APPROVED", true),
                tuple(3L, "APPLIED", false),
                tuple(4L, "CANCELLED", false),
                tuple(5L, "REJECTED", false),
                tuple(6L, null, false));
        assertThat(EventApplicationService.cancellationOpen(EventInfo.builder().build(), TODAY))
                .as("시작일이 없으면 날짜로 막지 않는다").isTrue();
        for (String blank : List.of("", " ")) {
            assertThat(EventApplicationService.cancellationOpen(EventInfo.builder().evntBgngYmd(blank).build(), TODAY))
                    .as("비어 있는 시작일은 지난 날짜가 아니다").isTrue();
        }
    }

    private static EventInfo openEvent(Long evntSn, String begin) {
        return EventInfo.builder().evntSn(evntSn).evntNm("행사 " + evntSn).evntBgngYmd(begin).evntEndYmd(TOMORROW)
                .aplyDdlnYmd(TOMORROW).build();
    }

    @Test
    void onlyAuthorizedPageApplicantsAreResolved() {
        var event = EventInfo.builder().evntSn(5L).evntNm("워크숍").build();
        event.setFrstRgtrId("owner-login");
        given(eventInfoRepository.findById(5L)).willReturn(Optional.of(event));
        security.when(() -> SecurityUtil.hasPermission(anyString())).thenReturn(false);
        var page = PageRequest.of(0, 2);
        assertThat(error(() -> service.getApplications(5L, null, page)).getErrorCode())
                .isEqualTo(CommonErrorCode.ACCESS_DENIED);
        verifyNoInteractions(applicationRepository, names);

        security.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("owner-login"));
        var rows = List.of(EventApplication.apply(5L, "one", LocalDateTime.now()),
                EventApplication.apply(5L, "gone", LocalDateTime.now()));
        given(applicationRepository.findByEvntSn(org.mockito.ArgumentMatchers.eq(5L), any()))
                .willReturn(new PageImpl<>(rows, page, 7));
        given(names.findRecordedNames(List.of("one", "gone"))).willReturn(java.util.Map.of("one", "신청자"));

        var result = service.getApplications(5L, null, page);
        assertThat(result.getTotalElements()).isEqualTo(7);
        assertThat(result.getContent()).extracting(row -> row.aplcntNm()).containsExactly("신청자", null);
        verify(names).findRecordedNames(List.of("one", "gone"));
    }

    @Test
    @DisplayName("행사 등록자도 수정 대행 권한자도 아니면 신청자를 승인·반려하지 못한다(403)")
    void strangerCannotDecideApplications() {
        event(null, TOMORROW, TOMORROW);
        security.when(() -> SecurityUtil.hasPermission(anyString())).thenReturn(false);

        assertThatThrownBy(() -> service.approve(5L, 9L, 0)).isInstanceOf(BusinessException.class)
                .extracting(e -> ((BusinessException) e).getErrorCode()).isEqualTo(CommonErrorCode.ACCESS_DENIED);
        verify(applicationRepository, never()).findByEvntAplySnAndEvntSn(any(), any());
    }

    @Test
    @DisplayName("행사 등록자는 승인하고 신청자에게 알린다 — 읽은 버전이 다르면 409")
    void ownerApprovesWithVersion() {
        security.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("owner-login"));
        event(null, TOMORROW, TOMORROW);
        EventApplication applied = EventApplication.apply(5L, "applicant", LocalDateTime.now());
        ReflectionTestUtils.setField(applied, "version", 3);
        given(applicationRepository.findByEvntAplySnAndEvntSn(9L, 5L)).willReturn(Optional.of(applied));

        assertThat(error(() -> service.approve(5L, 9L, 2)).getErrorCode()).isEqualTo(CommonErrorCode.CONCURRENT_MODIFICATION);
        assertThat(applied.status()).isEqualTo(EventApplicationStatus.APPLIED);
        verifyNoInteractions(eventPublisher);
        service.approve(5L, 9L, 3);

        assertThat(applied.status()).isEqualTo(EventApplicationStatus.APPROVED);
        assertApplicantNotification("행사 참가 신청이 승인되었습니다", "「워크숍」 참가 신청이 승인되었습니다.");
    }

    @Test
    @DisplayName("행사 등록자는 승인된 신청을 반려하고 해당 신청자에게 반려를 알린다")
    void ownerRejectsAnApprovedApplication() {
        security.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("owner-login"));
        event(null, TOMORROW, TOMORROW);
        EventApplication application = EventApplication.apply(5L, "applicant", LocalDateTime.now());
        application.approve(LocalDateTime.now());
        ReflectionTestUtils.setField(application, "version", 3);
        given(applicationRepository.findByEvntAplySnAndEvntSn(9L, 5L)).willReturn(Optional.of(application));

        service.reject(5L, 9L, 3);

        assertThat(application.status()).isEqualTo(EventApplicationStatus.REJECTED);
        assertApplicantNotification("행사 참가 신청이 반려되었습니다", "「워크숍」 참가 신청이 반려되었습니다.");
    }

    private void assertApplicantNotification(String title, String content) {
        ArgumentCaptor<NotificationRequestedEvent> sent = ArgumentCaptor.forClass(NotificationRequestedEvent.class);
        verify(eventPublisher).publishEvent(sent.capture());
        assertThat(sent.getValue())
                .extracting(NotificationRequestedEvent::receiverEsntlId, NotificationRequestedEvent::title,
                        NotificationRequestedEvent::content, NotificationRequestedEvent::linkUrl)
                .containsExactly("applicant", title, content, "/events");
        assertThat(sent.getValue().topic().code()).isEqualTo("EVNT_RESULT");
    }

    @Test
    @SuppressWarnings("unchecked")
    @DisplayName("열린 행사 목록 필터 — 어휘 밖 scope 는 400 이고, OPEN/MINE/검색어는 Specification 경로로 인증 주체(esntlId)를 고정한다 (H3)")
    void getOpenEvents_scopeValidationAndSpecPredicates() {
        assertThatThrownBy(() -> service.getOpenEvents(null, "INVALID", PageRequest.of(0, 20)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        given(eventInfoRepository.findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<EventInfo>>any(),
                any(org.springframework.data.domain.Pageable.class)))
                .willReturn(new PageImpl<>(List.of()));
        assertThat(service.getOpenEvents("워크숍", "mine", PageRequest.of(0, 20)).getContent()).isEmpty();
        ArgumentCaptor<org.springframework.data.jpa.domain.Specification<EventInfo>> specCaptor =
                ArgumentCaptor.forClass(org.springframework.data.jpa.domain.Specification.class);
        verify(eventInfoRepository).findAll(specCaptor.capture(), any(org.springframework.data.domain.Pageable.class));

        // 서비스가 전달한 Specification 을 실행해 loginId("login-me") 가 아닌 esntlId("me") 가 바인딩되는지 검증한다.
        var capturedCb = org.mockito.Mockito.mock(jakarta.persistence.criteria.CriteriaBuilder.class,
                org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.Root<EventInfo> capturedRoot = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.CriteriaQuery<EventInfo> capturedQuery = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.CriteriaQuery.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.Subquery<Long> capturedSub = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.Subquery.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        jakarta.persistence.criteria.Root<EventApplication> capturedAppRoot = org.mockito.Mockito.mock(
                jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
        given(capturedQuery.subquery(Long.class)).willReturn(capturedSub);
        given(capturedSub.from(EventApplication.class)).willReturn(capturedAppRoot);
        given(capturedSub.select(any())).willReturn(capturedSub);
        assertThat(specCaptor.getValue().toPredicate(capturedRoot, capturedQuery, capturedCb)).isNotNull();
        verify(capturedCb).equal(capturedAppRoot.get("aplcntId"), "me");
        verify(capturedCb, never()).equal(capturedAppRoot.get("aplcntId"), "login-me");
        verify(capturedCb).exists(capturedSub);

        for (String scope : List.of("OPEN", "MINE")) {
            var cb = org.mockito.Mockito.mock(jakarta.persistence.criteria.CriteriaBuilder.class,
                    org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.Root<EventInfo> root = org.mockito.Mockito.mock(
                    jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.CriteriaQuery<EventInfo> query = org.mockito.Mockito.mock(
                    jakarta.persistence.criteria.CriteriaQuery.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.Root<EventApplication> appRoot = null;
            jakarta.persistence.criteria.Subquery<Long> sub = null;
            if ("MINE".equals(scope)) {
                sub = org.mockito.Mockito.mock(jakarta.persistence.criteria.Subquery.class,
                        org.mockito.Mockito.RETURNS_DEEP_STUBS);
                appRoot = org.mockito.Mockito.mock(jakarta.persistence.criteria.Root.class,
                        org.mockito.Mockito.RETURNS_DEEP_STUBS);
                given(query.subquery(Long.class)).willReturn(sub);
                given(sub.from(EventApplication.class)).willReturn(appRoot);
                given(sub.select(any())).willReturn(sub);
            }

            assertThat(EventApplicationService.buildOpenEventsSpec(TODAY, "me", "100%_a\\b", scope)
                    .toPredicate(root, query, cb)).isNotNull();

            verify(cb, org.mockito.Mockito.times(2)).like(any(), org.mockito.ArgumentMatchers.eq("%100\\%\\_a\\\\b%"),
                    org.mockito.ArgumentMatchers.eq('\\'));
            if ("MINE".equals(scope)) {
                verify(cb).equal(appRoot.get("aplcntId"), "me");
                verify(cb).exists(sub);
            } else {
                verify(query, never()).subquery(org.mockito.ArgumentMatchers.<Class<Object>>any());
                verify(query, never()).subquery(
                        org.mockito.ArgumentMatchers.<jakarta.persistence.metamodel.EntityType<Object>>any());
                verify(cb, never()).exists(any());
                verify(cb).greaterThanOrEqualTo(
                        org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                        org.mockito.ArgumentMatchers.eq(TODAY));
            }
        }
    }
}
