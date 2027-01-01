package nuri.business.service.event;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.event.EventInfo;
import nuri.business.domain.event.EventInfoRepository;
import nuri.business.service.event.dto.EventInfoDto;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;
import java.util.Optional;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.times;

@ExtendWith(MockitoExtension.class)
@DisplayName("EventInfoService 단위 테스트")
class EventInfoServiceTest {

    @org.mockito.Spy
    nuri.business.service.event.dto.EventInfoMapper eventInfoMapper = new nuri.business.service.event.dto.EventInfoMapperImpl();

    @InjectMocks
    private EventInfoService eventInfoService;

    @Mock
    private EventInfoRepository eventInfoRepository;

    @Mock
    private nuri.business.domain.event.ExternalHrRepository externalHrRepository;

    @Mock
    private nuri.business.domain.event.EventApplicationRepository eventApplicationRepository;

    @BeforeEach
    @AfterEach
    void clearAuthentication() {
        SecurityContextHolder.clearContext();
    }

    private static void authorize(String permission) {
        authenticate(List.of(permission), List.of());
    }

    private static void authenticate(List<String> permissions, List<String> groups) {
        var principal = CustomUserDetails.builder().userId("operator").esntlId("OPERATOR")
                .enabled(true).permissions(permissions).groups(groups).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, groups.isEmpty()
                        ? principal.getAuthorities() : groups.stream().map(SimpleGrantedAuthority::new).toList()));
    }

    static Stream<Arguments> deniedWrites() {
        return Stream.of("CREATE", "UPDATE", "DELETE").flatMap(operation ->
                Stream.of("NONE", "ANONYMOUS", "USER", "WRONG", "ROLE")
                        .map(identity -> Arguments.of(operation, identity)));
    }

    @ParameterizedTest
    @MethodSource("deniedWrites")
    void managementWriteRequiresItsExactPermissionBeforeDependencies(String operation, String identity) {
        switch (identity) {
            case "ANONYMOUS" -> SecurityContextHolder.getContext().setAuthentication(
                    new AnonymousAuthenticationToken("fixture", "anonymous",
                            List.of(new SimpleGrantedAuthority("EVENT_" + operation))));
            case "USER" -> authenticate(List.of(), List.of());
            case "WRONG" -> authorize(operation.equals("CREATE") ? "EVENT_UPDATE" : "EVENT_CREATE");
            case "ROLE" -> authenticate(List.of(), List.of("ROLE_ADMIN", "ROLE_SYSTEM"));
            default -> SecurityContextHolder.clearContext();
        }
        EventInfo foreign = EventInfo.builder().evntSn(1L).evntNm("foreign event").build();
        foreign.setFrstRgtrId("foreign-writer");
        if (operation.equals("UPDATE")) {
            org.mockito.Mockito.lenient().when(eventInfoRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(foreign));
        } else if (operation.equals("DELETE")) {
            org.mockito.Mockito.lenient().when(eventInfoRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(foreign));
        }
        Runnable write = switch (operation) {
            case "CREATE" -> () -> eventInfoService.createEvent("foreign-writer", EventInfoDto.builder().evntNm("new").build());
            case "UPDATE" -> () -> eventInfoService.updateEvent(1L, "foreign-writer", EventInfoDto.builder().evntNm("changed").build());
            default -> () -> eventInfoService.deleteEvent(1L, null);
        };
        org.assertj.core.api.Assertions.assertThatThrownBy(write::run)
                .isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        org.mockito.Mockito.verifyNoInteractions(eventInfoRepository, externalHrRepository);
        assertThat(foreign.getEvntNm()).isEqualTo("foreign event");
    }

    /**
     * [2026-10-19] 행사 승인 처리 흐름이 제품에 없어 승인 여부·승인일을 API 에서 걷었다. 종전에는 새 행사를 언제나
     * 대기('N')로 적고 편집에서 승인 값을 바꾸면 400 이었다 — 아무도 승인할 수 없는 대기와 그것을 지키는 검사였다.
     * 남은 물리 컬럼은 앱이 쓰지 않으므로(읽기 전용 매핑) 수정의 재빌드-merge 도 그 값을 덮지 않는다.
     */
    @Test
    @DisplayName("승인 필드는 API 계약에 없고 남은 물리 컬럼의 매핑은 읽기 전용이다 — 없는 승인 절차를 약속하지 않는다")
    void approvalSurfaceIsRetiredAndRetainedColumnsAreReadOnly() throws Exception {
        assertThat(java.util.Arrays.stream(EventInfoDto.class.getDeclaredFields()).map(java.lang.reflect.Field::getName))
                .doesNotContain("evntAprvYn", "evntAprvYmd");
        for (String column : List.of("evntAprvYn", "evntAprvYmd")) {
            jakarta.persistence.Column mapping =
                    EventInfo.class.getDeclaredField(column).getAnnotation(jakarta.persistence.Column.class);
            assertThat(mapping).as(column + " 매핑").isNotNull();
            assertThat(mapping.insertable()).as(column + " 은 앱이 쓰지 않는다(insertable)").isFalse();
            assertThat(mapping.updatable()).as(column + " 은 앱이 쓰지 않는다(updatable)").isFalse();
        }
    }

    @Test
    void createAndUpdateDoNotCarryApproval() {
        authenticate(List.of("EVENT_CREATE", "EVENT_UPDATE"), List.of());
        given(eventInfoRepository.save(any(EventInfo.class))).willAnswer(invocation -> invocation.getArgument(0));
        eventInfoService.createEvent("writer", EventInfoDto.builder().evntNm("새 행사").build());
        EventInfo existing = EventInfo.builder().evntSn(1L).evntNm("기존").build();
        existing.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existing));
        eventInfoService.updateEvent(1L, "writer", EventInfoDto.builder().evntNm("정정").version(0).build());

        var saved = org.mockito.ArgumentCaptor.forClass(EventInfo.class);
        verify(eventInfoRepository, times(1)).save(saved.capture());
        assertThat(saved.getValue().getEvntAprvYn()).isNull();
        assertThat(saved.getValue().getEvntAprvYmd()).isNull();
        assertThat(saved.getValue().getEvntNm()).isEqualTo("새 행사");
        assertThat(existing.getEvntAprvYn()).isNull();
        assertThat(existing.getEvntAprvYmd()).isNull();
        assertThat(existing.getEvntNm()).isEqualTo("정정");
    }

    @Test
    @DisplayName("[V2_152] 신청 정원·마감일을 저장하고, 마감일이 오늘 이전이거나 행사 시작일(없으면 종료일)보다 늦으면 400 이며 저장하지 않는다")
    void capacityAndDeadlineAreSavedAndValidated() {
        authenticate(List.of("EVENT_CREATE", "EVENT_UPDATE"), List.of());
        given(eventInfoRepository.save(any(EventInfo.class))).willAnswer(invocation -> invocation.getArgument(0));
        java.time.LocalDate today = java.time.LocalDate.now(nuri.foundation.core.util.ServiceTime.clock());
        java.time.format.DateTimeFormatter ymd = java.time.format.DateTimeFormatter.BASIC_ISO_DATE;
        String deadline = today.plusDays(1).format(java.time.format.DateTimeFormatter.ISO_LOCAL_DATE);
        String deadlineCompact = today.plusDays(1).format(ymd);
        String begin = today.plusDays(2).format(ymd);
        String end = today.plusDays(5).format(ymd);

        eventInfoService.createEvent("writer", EventInfoDto.builder().evntNm("워크숍").evntBgngYmd(begin)
                .evntEndYmd(end).pscpNope(40).aplyDdlnYmd(deadline).build());
        var saved = org.mockito.ArgumentCaptor.forClass(EventInfo.class);
        verify(eventInfoRepository).save(saved.capture());
        assertThat(saved.getValue().getPscpNope()).isEqualTo(40);
        assertThat(saved.getValue().getAplyDdlnYmd()).isEqualTo(deadlineCompact);

        // 당일 마감은 허용한다.
        eventInfoService.createEvent("writer", EventInfoDto.builder().evntNm("당일 마감")
                .evntBgngYmd(begin).evntEndYmd(end).aplyDdlnYmd(today.format(ymd)).build());

        BusinessException past = assertThrows(BusinessException.class, () -> eventInfoService.createEvent("writer",
                EventInfoDto.builder().evntNm("과거 마감").evntBgngYmd(begin).evntEndYmd(end)
                        .aplyDdlnYmd(today.minusDays(1).format(ymd)).build()));
        assertThat(past.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        BusinessException afterBegin = assertThrows(BusinessException.class, () -> eventInfoService.createEvent("writer",
                EventInfoDto.builder().evntNm("시작 뒤 마감").evntBgngYmd(begin).evntEndYmd(end)
                        .aplyDdlnYmd(today.plusDays(3).format(ymd)).build()));
        assertThat(afterBegin.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        BusinessException late = assertThrows(BusinessException.class, () -> eventInfoService.createEvent("writer",
                EventInfoDto.builder().evntNm("늦은 마감").evntEndYmd(end)
                        .aplyDdlnYmd(today.plusDays(6).format(ymd)).build()));
        assertThat(late.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        BusinessException invalidCalendar = assertThrows(BusinessException.class, () -> eventInfoService.createEvent("writer",
                EventInfoDto.builder().evntNm("없는 날짜").evntBgngYmd("20260230").evntEndYmd("20260301").build()));
        assertThat(invalidCalendar.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        BusinessException reversed = assertThrows(BusinessException.class, () -> eventInfoService.createEvent("writer",
                EventInfoDto.builder().evntNm("역전 기간").evntBgngYmd(end).evntEndYmd(begin).build()));
        assertThat(reversed.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        verify(eventInfoRepository, times(2)).save(any(EventInfo.class));

        // 수정 시 기존 과거 마감일을 유지하는 것은 허용하고, 새로운 과거 마감일로 바꾸는 것은 거부한다.
        String oldDeadline = today.minusDays(5).format(ymd);
        EventInfo existing = EventInfo.builder().evntSn(10L).evntNm("기존 행사")
                .evntBgngYmd(today.minusDays(3).format(ymd)).evntEndYmd(today.minusDays(1).format(ymd))
                .aplyDdlnYmd(oldDeadline).build();
        existing.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(10L)).willReturn(Optional.of(existing));

        eventInfoService.updateEvent(10L, "writer", EventInfoDto.builder().evntNm("제목 수정")
                .evntBgngYmd(existing.getEvntBgngYmd()).evntEndYmd(existing.getEvntEndYmd())
                .aplyDdlnYmd(oldDeadline).version(0).build());
        assertThat(existing.getEvntNm()).isEqualTo("제목 수정");

        BusinessException changedPast = assertThrows(BusinessException.class, () -> eventInfoService.updateEvent(10L, "writer",
                EventInfoDto.builder().evntNm("마감일 과거 변경")
                        .evntBgngYmd(existing.getEvntBgngYmd()).evntEndYmd(existing.getEvntEndYmd())
                        .aplyDdlnYmd(today.minusDays(4).format(ymd)).version(0).build()));
        assertThat(changedPast.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        // 마감 경과 후에도 기존 과거 마감일을 유지하면서 시작일·종료일을 연기하는 것은 허용한다.
        eventInfoService.updateEvent(10L, "writer", EventInfoDto.builder().evntNm("시작일 연기")
                .evntBgngYmd(today.plusDays(2).format(ymd)).evntEndYmd(today.plusDays(5).format(ymd))
                .aplyDdlnYmd(oldDeadline).version(0).build());
        assertThat(existing.getEvntBgngYmd()).isEqualTo(today.plusDays(2).format(ymd));
        assertThat(existing.getAplyDdlnYmd()).isEqualTo(oldDeadline);

        // 다만 시작일을 기존 과거 마감일보다 앞당기는 수정(마감일 > 시작일)은 거부한다.
        BusinessException beginBeforePastDeadline = assertThrows(BusinessException.class, () -> eventInfoService.updateEvent(10L, "writer",
                EventInfoDto.builder().evntNm("시작일 앞당김")
                        .evntBgngYmd(today.minusDays(6).format(ymd)).evntEndYmd(today.plusDays(5).format(ymd))
                        .aplyDdlnYmd(oldDeadline).version(0).build()));
        assertThat(beginBeforePastDeadline.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        // 예전 규칙으로 저장된 행(시작일 < 마감일 ≤ 종료일, 진행 중 행사)은 날짜를 유지하면 제목 수정이 가능하고,
        // 시작일이나 마감일을 바꾸어 여전히 시작일 < 마감일이면 400 으로 거부한다.
        EventInfo legacyInProgress = EventInfo.builder().evntSn(11L).evntNm("진행 중 행사")
                .evntBgngYmd(today.minusDays(5).format(ymd)).evntEndYmd(today.plusDays(11).format(ymd))
                .aplyDdlnYmd(today.plusDays(5).format(ymd)).build();
        legacyInProgress.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(legacyInProgress, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(11L)).willReturn(Optional.of(legacyInProgress));

        eventInfoService.updateEvent(11L, "writer", EventInfoDto.builder().evntNm("진행 중 행사(정정)")
                .evntBgngYmd(legacyInProgress.getEvntBgngYmd()).evntEndYmd(legacyInProgress.getEvntEndYmd())
                .aplyDdlnYmd(legacyInProgress.getAplyDdlnYmd()).version(0).build());
        assertThat(legacyInProgress.getEvntNm()).isEqualTo("진행 중 행사(정정)");

        BusinessException shiftBegin = assertThrows(BusinessException.class, () -> eventInfoService.updateEvent(11L, "writer",
                EventInfoDto.builder().evntNm("시작일 변경")
                        .evntBgngYmd(today.minusDays(4).format(ymd)).evntEndYmd(legacyInProgress.getEvntEndYmd())
                        .aplyDdlnYmd(legacyInProgress.getAplyDdlnYmd()).version(0).build()));
        assertThat(shiftBegin.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        BusinessException shiftDeadline = assertThrows(BusinessException.class, () -> eventInfoService.updateEvent(11L, "writer",
                EventInfoDto.builder().evntNm("마감일 변경")
                        .evntBgngYmd(legacyInProgress.getEvntBgngYmd()).evntEndYmd(legacyInProgress.getEvntEndYmd())
                        .aplyDdlnYmd(today.plusDays(6).format(ymd)).version(0).build()));
        assertThat(shiftDeadline.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("행사 수정 시 유효하지 않은 달력 날짜와 시작일>종료일 역전 기간을 거부한다")
    void updateEventRejectsInvalidCalendarAndReversedRange() {
        authenticate(List.of("EVENT_UPDATE"), List.of());
        EventInfo existing = EventInfo.builder().evntSn(1L).evntNm("워크숍").evntBgngYmd("20261201").evntEndYmd("20261202").build();
        existing.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existing));

        assertThrows(BusinessException.class, () -> eventInfoService.updateEvent(1L, "writer",
                EventInfoDto.builder().evntNm("워크숍").evntBgngYmd("2026-02-30").evntEndYmd("2026-03-01").version(0).build()));
        assertThrows(BusinessException.class, () -> eventInfoService.updateEvent(1L, "writer",
                EventInfoDto.builder().evntNm("워크숍").evntBgngYmd("20261205").evntEndYmd("20261202").version(0).build()));
        assertThat(existing.getEvntBgngYmd()).isEqualTo("20261201");
    }

    @Test
    @DisplayName("[V2_152] 정원을 이미 자리를 차지한 신청 수보다 작게 줄이면 400 — 같거나 크면 바꾼다")
    void capacityCannotDropBelowOccupiedSeats() {
        authenticate(List.of("EVENT_UPDATE"), List.of());
        EventInfo existing = EventInfo.builder().evntSn(1L).evntNm("워크숍").pscpNope(10).build();
        existing.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existing));
        given(eventApplicationRepository.countSeats(1L)).willReturn(5L);

        BusinessException shrink = assertThrows(BusinessException.class, () -> eventInfoService.updateEvent(1L, "writer",
                EventInfoDto.builder().evntNm("워크숍").pscpNope(4).version(0).build()));
        assertThat(shrink.getErrorCode()).isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(existing.getPscpNope()).isEqualTo(10);

        eventInfoService.updateEvent(1L, "writer", EventInfoDto.builder().evntNm("워크숍").pscpNope(5).version(0).build());
        assertThat(existing.getPscpNope()).isEqualTo(5);
    }

    @Test
    @DisplayName("[V2_152] 승인 대기·승인 신청이 남은 행사는 지우지 않는다(409) — 신청과 같은 행 잠금 뒤에 세어 신청이 행사와 함께 조용히 사라지지 않게")
    void eventWithOccupiedSeatsIsNotDeleted() {
        authenticate(List.of("EVENT_DELETE"), List.of());
        EventInfo existing = EventInfo.builder().evntSn(1L).evntNm("워크숍").build();
        existing.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existing));
        given(eventApplicationRepository.countSeats(1L)).willReturn(2L);

        BusinessException inUse = assertThrows(BusinessException.class, () -> eventInfoService.deleteEvent(1L, 0));
        assertThat(inUse.getErrorCode()).isEqualTo(CommonErrorCode.RESOURCE_IN_USE);
        verify(eventInfoRepository, org.mockito.Mockito.never()).delete(any(EventInfo.class));
        // 잠그지 않은 조회로 세면 센 뒤에 들어온 신청이 삭제와 함께 지워진다.
        verify(eventInfoRepository, org.mockito.Mockito.never()).findById(any());
    }

    @Test
    @DisplayName("[V2_152] 남은 신청이 없는 행사는 행 잠금 뒤에 세고 지운다")
    void emptyEventIsDeletedUnderTheRowLock() {
        authenticate(List.of("EVENT_DELETE"), List.of());
        EventInfo existing = EventInfo.builder().evntSn(1L).evntNm("워크숍").build();
        existing.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(existing, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existing));
        given(eventApplicationRepository.countSeats(1L)).willReturn(0L);

        eventInfoService.deleteEvent(1L, 0);

        org.mockito.InOrder order = org.mockito.Mockito.inOrder(eventInfoRepository, eventApplicationRepository);
        order.verify(eventInfoRepository).findByIdForUpdate(1L);
        order.verify(eventApplicationRepository).countSeats(1L);
        order.verify(eventInfoRepository).delete(existing);
    }

    @Test
    @DisplayName("이벤트 목록 조회")
    void getEventList() {
        // given
        Pageable pageable = PageRequest.of(0, 10);
        Pageable expectedOrdered = PageRequest.of(0, 10, org.springframework.data.domain.Sort.by(org.springframework.data.domain.Sort.Direction.DESC, "evntSn"));
        EventInfo eventInfo = EventInfo.builder().evntSn(1L).evntCn("Test Event").build();
        Page<EventInfo> page = new PageImpl<>(List.of(eventInfo));
        
        given(eventInfoRepository.findAll(expectedOrdered)).willReturn(page);

        // when
        Page<EventInfoDto> result = eventInfoService.getEventList(null, pageable);


        // then
        assertThat(result).isNotNull();
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getEvntSn()).isEqualTo(1L);
        assertThat(result.getContent().get(0).getEvntCn()).isEqualTo("Test Event");
    }

    @Test
    @DisplayName("이벤트 목록 조회는 호출부가 정렬을 주면 기본 정렬로 덮어쓰지 않는다")
    void getEventList_preservesExplicitSort() {
        Pageable explicitSort = PageRequest.of(0, 10, org.springframework.data.domain.Sort.by("evntNm").ascending());
        given(eventInfoRepository.findAll(org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<EventInfo>>any(), org.mockito.ArgumentMatchers.eq(explicitSort))).willReturn(Page.empty(explicitSort));

        eventInfoService.getEventList("Spring", explicitSort);

        verify(eventInfoRepository).findAll(org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<EventInfo>>any(), org.mockito.ArgumentMatchers.eq(explicitSort));
    }

    @Test
    @DisplayName("이벤트 상세 조회 - 성공")
    void getEvent_Success() {
        // given
        EventInfo eventInfo = EventInfo.builder().evntSn(1L).evntCn("Test Event").build();
        given(eventInfoRepository.findById(1L)).willReturn(Optional.of(eventInfo));

        // when
        EventInfoDto result = eventInfoService.getEvent(1L);

        // then
        assertThat(result).isNotNull();
        assertThat(result.getEvntSn()).isEqualTo(1L);
        assertThat(result.getEvntCn()).isEqualTo("Test Event");
    }

    @Test
    @DisplayName("이벤트 상세 조회 - 실패 (존재하지 않음)")
    void getEvent_Fail_NotFound() {
        // given
        given(eventInfoRepository.findById(99L)).willReturn(Optional.empty());

        // when & then
        assertThrows(BusinessException.class, () -> eventInfoService.getEvent(99L));
    }

    @Test
    @DisplayName("이벤트 생성 - 성공")
    void createEvent() {
        authorize("EVENT_CREATE");
        // given
        String userId = "user1";
        EventInfoDto dto = EventInfoDto.builder().evntCn("New Event").bizYr("2024").build();
        
        EventInfo saved = EventInfo.builder().evntSn(1L).evntCn("New Event").bizYr("2024").build();
        given(eventInfoRepository.save(any(EventInfo.class))).willReturn(saved);

        // when
        Long createdEventSn = eventInfoService.createEvent(userId, dto);

        // then
        assertThat(createdEventSn).isEqualTo(1L);
        verify(eventInfoRepository, times(1)).save(any(EventInfo.class));
    }

    @Test
    @DisplayName("이벤트 수정 - 성공(대행 권한)")
    void updateEvent() {
        authenticate(List.of("EVENT_UPDATE", "EVENT_UPDATE_ALL"), List.of());
        // given
        EventInfo existingEvent = EventInfo.builder().evntSn(1L).evntCn("Old Event").build();
        org.springframework.test.util.ReflectionTestUtils.setField(existingEvent, "version", 0);
        existingEvent.setFrstRgtrId("foreign-writer");
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existingEvent));

        EventInfoDto updateDto = EventInfoDto.builder().evntCn("Updated Event").bizYr("2025").version(0).build();

        // when
        eventInfoService.updateEvent(1L, "user1", updateDto);

        // then
        verify(eventInfoRepository, org.mockito.Mockito.never()).save(any(EventInfo.class));
        assertThat(existingEvent.getEvntCn()).isEqualTo("Updated Event");
        assertThat(existingEvent.getBizYr()).isEqualTo("2025");
        assertThat(existingEvent.getFrstRgtrId()).isEqualTo("foreign-writer");
    }

    @Test
    @DisplayName("H5 부정 증명: 타인 행사를 EVENT_UPDATE 만으로 수정하려 하면 403 이며 버전·정원 검증에 닿지 않는다")
    void updateEvent_RejectsNonOwnerWithoutOverridePermission() {
        authorize("EVENT_UPDATE");
        EventInfo foreign = EventInfo.builder().evntSn(1L).evntCn("Old Event").pscpNope(10).build();
        org.springframework.test.util.ReflectionTestUtils.setField(foreign, "version", 99);
        foreign.setFrstRgtrId("foreign-writer");
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(foreign));

        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                        eventInfoService.updateEvent(1L, "operator",
                                EventInfoDto.builder().evntCn("Hijacked").pscpNope(1).version(0).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verify(eventApplicationRepository, org.mockito.Mockito.never()).countSeats(any());
        assertThat(foreign.getEvntCn()).isEqualTo("Old Event");
    }

    @Test
    @DisplayName("이벤트 수정 - 버전 누락(400)·낡은 버전(409)은 거부한다")
    void updateEvent_RejectsMissingOrStaleVersion() {
        authorize("EVENT_UPDATE");
        EventInfo existingEvent = EventInfo.builder().evntSn(1L).evntCn("Old Event").build();
        existingEvent.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(existingEvent, "version", 2);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existingEvent));

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> eventInfoService.updateEvent(1L, "user1", EventInfoDto.builder().evntCn("NoVer").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> eventInfoService.updateEvent(1L, "user1", EventInfoDto.builder().evntCn("Stale").version(1).build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(existingEvent.getEvntCn()).isEqualTo("Old Event");
    }

    @Test
    @DisplayName("이벤트 수정 - 실패 (존재하지 않음)")
    void updateEvent_Fail_NotFound() {
        authorize("EVENT_UPDATE");
        // given
        given(eventInfoRepository.findByIdForUpdate(99L)).willReturn(Optional.empty());
        EventInfoDto updateDto = EventInfoDto.builder().evntCn("Updated Event").build();

        // when & then
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> eventInfoService.updateEvent(99L, "user1", updateDto))
                .isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("이벤트 삭제 - 성공(대행 권한)")
    void deleteEvent() {
        authenticate(List.of("EVENT_DELETE", "EVENT_DELETE_ALL"), List.of());
        // given
        EventInfo existingEvent = EventInfo.builder().evntSn(1L).build();
        existingEvent.setFrstRgtrId("foreign-writer");
        org.springframework.test.util.ReflectionTestUtils.setField(existingEvent, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existingEvent));

        // when
        eventInfoService.deleteEvent(1L, 0);

        // then
        verify(eventInfoRepository, times(1)).delete(existingEvent);
    }

    @Test
    @DisplayName("H5 부정 증명: 타인 행사를 EVENT_DELETE 만으로 삭제하려 하면 403 이며 외부인사·신청 수 조회에 닿지 않는다")
    void deleteEvent_RejectsNonOwnerWithoutOverridePermission() {
        authorize("EVENT_DELETE");
        EventInfo foreign = EventInfo.builder().evntSn(1L).build();
        foreign.setFrstRgtrId("foreign-writer");
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(foreign));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> eventInfoService.deleteEvent(1L, null))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verify(externalHrRepository, org.mockito.Mockito.never()).countByEvntSn(any());
        verify(eventApplicationRepository, org.mockito.Mockito.never()).countSeats(any());
        verify(eventInfoRepository, org.mockito.Mockito.never()).delete(any(EventInfo.class));
    }

    @Test
    @DisplayName("🚨 외부인사가 등록된 행사는 건수를 밝혀 409 로 거부하고 지우지 않는다 (DIP V9)")
    void deleteEvent_rejectsWhenExternalHrExists() {
        authorize("EVENT_DELETE");
        EventInfo existingEvent = EventInfo.builder().evntSn(1L).build();
        existingEvent.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(existingEvent, "version", 0);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(existingEvent));
        given(externalHrRepository.countByEvntSn(1L)).willReturn(3L);

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> eventInfoService.deleteEvent(1L, 0))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_IN_USE)
                .hasMessageContaining("외부인사 3명");
        verify(eventInfoRepository, org.mockito.Mockito.never()).delete(any(EventInfo.class));
    }

    @Test
    @DisplayName("행사 목록은 신청 좌석 수를 단건 배치 집계로 채우고, 빈 목록이면 집계 쿼리를 호출하지 않는다")
    void getEventList_batchesSeatsTakenAndSkipsWhenEmpty() {
        EventInfo e1 = EventInfo.builder().evntSn(1L).evntNm("행사1").build();
        EventInfo e2 = EventInfo.builder().evntSn(2L).evntNm("행사2").build();
        Pageable pageable = PageRequest.of(0, 10);
        given(eventInfoRepository.findAll(any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(e1, e2)));
        given(eventApplicationRepository.countSeatsByEvent(List.of(1L, 2L)))
                .willReturn(List.<Object[]>of(new Object[]{1L, 5L}));

        Page<EventInfoDto> page = eventInfoService.getEventList(null, pageable);
        assertThat(page.getContent().get(0).getSeatsTaken()).isEqualTo(5L);
        assertThat(page.getContent().get(1).getSeatsTaken()).isEqualTo(0L);
        verify(eventApplicationRepository, times(1)).countSeatsByEvent(List.of(1L, 2L));

        org.mockito.Mockito.clearInvocations(eventApplicationRepository);
        given(eventInfoRepository.findAll(org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<EventInfo>>any(),
                any(Pageable.class))).willReturn(Page.empty(pageable));
        assertThat(eventInfoService.getEventList("none", pageable)).isEmpty();
        verify(eventApplicationRepository, org.mockito.Mockito.never()).countSeatsByEvent(any());
    }

    @Test
    void deleteEvent_rejectsStaleOrMissingVersion() {
        authorize("EVENT_DELETE");
        EventInfo entity = EventInfo.builder().evntSn(1L).build();
        entity.setFrstRgtrId("operator");
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 2);
        given(eventInfoRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> eventInfoService.deleteEvent(1L, 1))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.CONCURRENT_MODIFICATION);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> eventInfoService.deleteEvent(1L, null))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verify(eventInfoRepository, org.mockito.Mockito.never()).delete(any(EventInfo.class));
        org.mockito.Mockito.verifyNoInteractions(externalHrRepository, eventApplicationRepository);
    }

    @Test
    @SuppressWarnings("unchecked")
    @DisplayName("관리자 행사 목록 필터 — 어휘 밖 status 는 400 이고, RECRUITING/CLOSED/OFFLINE 및 와일드카드는 Specification 경로를 탄다")
    void getEventList_statusValidationAndSpecBranches() {
        Pageable pageable = PageRequest.of(0, 10);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> eventInfoService.getEventList(null, "INVALID", pageable))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        given(eventInfoRepository.findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<EventInfo>>any(),
                any(Pageable.class))).willReturn(Page.empty(pageable));
        assertThat(eventInfoService.getEventList("100%_test", null, pageable)).isEmpty();
        assertThat(eventInfoService.getEventList(null, "recruiting", pageable)).isEmpty();
        verify(eventInfoRepository, times(2)).findAll(
                org.mockito.ArgumentMatchers.<org.springframework.data.jpa.domain.Specification<EventInfo>>any(),
                any(Pageable.class));

        for (String status : List.of("RECRUITING", "CLOSED", "OFFLINE")) {
            var cb = org.mockito.Mockito.mock(jakarta.persistence.criteria.CriteriaBuilder.class,
                    org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.Root<EventInfo> root = org.mockito.Mockito.mock(
                    jakarta.persistence.criteria.Root.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
            jakarta.persistence.criteria.CriteriaQuery<EventInfo> query = org.mockito.Mockito.mock(
                    jakarta.persistence.criteria.CriteriaQuery.class);
            assertThat(EventInfoService.buildAdminEventSpec("a%b_c\\d", status, "20261227")
                    .toPredicate(root, query, cb)).isNotNull();
            verify(cb, times(2)).like(any(), org.mockito.ArgumentMatchers.eq("%a\\%b\\_c\\\\d%"),
                    org.mockito.ArgumentMatchers.eq('\\'));
            if ("RECRUITING".equals(status)) {
                verify(cb).greaterThanOrEqualTo(
                        org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                        org.mockito.ArgumentMatchers.eq("20261227"));
            }
            if ("CLOSED".equals(status)) {
                verify(cb).lessThan(
                        org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any(),
                        org.mockito.ArgumentMatchers.eq("20261227"));
            }
            if ("OFFLINE".equals(status)) {
                verify(cb).trim(org.mockito.ArgumentMatchers.<jakarta.persistence.criteria.Expression<String>>any());
            }
        }
    }
}
