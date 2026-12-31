package nuri.business.service.sms;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.sms.Sms;
import nuri.business.domain.sms.SmsRecptn;
import nuri.business.domain.sms.SmsRecptnRepository;
import nuri.business.domain.sms.SmsRepository;
import nuri.business.service.sms.dto.SmsDto;
import nuri.business.service.sms.dto.SmsRecptnDto;
import nuri.business.service.sms.dto.SmsRecptnResponseDto;
import nuri.business.service.sms.dto.SmsResponseDto;
import nuri.business.service.sms.dto.SmsMapper;
import nuri.business.service.sms.dto.SmsMapperImpl;
import nuri.business.service.sms.dto.SmsRecptnMapper;
import nuri.business.service.sms.dto.SmsRecptnMapperImpl;
import nuri.business.service.user.UserContactService;
import nuri.business.support.AuthorizationTestPrincipal;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("SmsService 테스트")
class SmsServiceTest {

    @Mock
    private SmsRepository smsRepository;

    @Mock
    private SmsRecptnRepository smsRecptnRepository;

    @Mock
    private nuri.foundation.core.job.DurableWorkPort durableWork;

    @Mock
    private SmsSender smsSender;

    @Mock
    private UserContactService userContactService;

    // 실제 MapStruct 생성 구현체를 주입해 필드 변환 커버리지를 그대로 유지한다 (mock 대체 아님).
    private final SmsMapper smsMapper = new SmsMapperImpl();
    private final SmsRecptnMapper smsRecptnMapper = new SmsRecptnMapperImpl();

    private SmsService smsService;

    @BeforeEach
    void setUp() {
        smsService = new SmsService(smsRepository, smsRecptnRepository, durableWork,
                smsMapper, smsRecptnMapper, smsSender, userContactService);
        lenient().when(smsRepository.save(any(Sms.class))).thenAnswer(invocation -> {
            Sms saved = invocation.getArgument(0);
            ReflectionTestUtils.setField(saved, "smsTrsmSn", 101L);
            return saved;
        });
    }

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    private static void authenticateAs(String loginId, String role) {
        CustomUserDetails principal = AuthorizationTestPrincipal.principal(loginId, "ESNTL_" + loginId, role);
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
        SecurityContextHolder.setContext(context);
    }

    @Test
    @DisplayName("[2026-11-14] 게이트웨이가 보낼 수 없는 본문은 접수하지 않는다 — 발송 헤더·수신자·작업을 남기지 않는다")
    void sendSms_rejectsAMessageTheGatewayCannotSend() {
        when(smsSender.rejectsMessage("보낼 수 없는 본문")).thenReturn(true);
        SmsDto dto = SmsDto.builder().sndngTelno("01011112222").sndngCn("보낼 수 없는 본문")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01012345678").build())).build();

        assertThatThrownBy(() -> smsService.sendSms("user01", dto))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasMessageContaining("게이트웨이가 보낼 수 없는 내용");
        verify(smsRepository, never()).save(any());
        verify(smsRecptnRepository, never()).save(any());
        verifyNoInteractions(durableWork, userContactService);
    }

    @Test
    @DisplayName("미등록 발신 번호는 한도 소모·저장·작업 적재 전에 400 으로 거절한다")
    void sendSms_rejectsUnregisteredSenderBeforeRateLimitOrWrites() {
        authenticateAs("sender-unreg", "USER");
        SmsUserRateLimiter rateLimiter = spy(new SmsUserRateLimiter(1));
        smsService.setSmsUserRateLimiter(rateLimiter);
        when(smsSender.rejectsSender("0319998888")).thenReturn(true);
        SmsDto dto = SmsDto.builder().sndngTelno("0319998888").sndngCn("Hello")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01012345678").build())).build();

        assertThatThrownBy(() -> smsService.sendSms("sender-unreg", dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> smsService.sendSmsOnce(java.util.UUID.randomUUID(), "SANCTIONER_001", dto))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verifyNoInteractions(smsRepository, smsRecptnRepository, durableWork, userContactService, rateLimiter);
    }

    @Test
    @DisplayName("사용자·직접 입력의 하이픈 차이는 정규화 후 한 수신자로 저장한다")
    void sendSms_normalizesBeforeDeduplication() {
        SmsDto dto = SmsDto.builder().sndngTelno("01011112222").sndngCn("Hello")
                .recipients(List.of(SmsRecptnDto.builder().esntlId("USR_A").build(),
                        SmsRecptnDto.builder().rcptnTelno("01012345678").build(),
                        SmsRecptnDto.builder().rcptnTelno("010-1234-5678").build()))
                .build();
        when(userContactService.resolve(List.of("USR_A"))).thenReturn(List.of(
                new UserContactService.UserContact("USR_A", "테스트", null, "010-1234-5678")));
        when(smsRecptnRepository.save(any(SmsRecptn.class))).thenAnswer(i -> i.getArgument(0));

        smsService.sendSms("user01", dto);

        verify(smsRecptnRepository).save(argThat(r -> "01012345678".equals(r.getRcptnTelno())));
        verify(durableWork).enqueue(argThat(work -> work.type().equals(SmsDeliveryWorkHandler.TYPE)
                && work.payload().contains("101") && !work.payload().contains("01012345678")));
    }

    @Test
    @DisplayName("잘못된 번호나 12자리 이상 번호는 발송 헤더 저장 전에 거절한다")
    void sendSms_rejectsInvalidCanonicalNumberBeforeWrites() {
        for (String phone : List.of("---", "010ABC12345", "123456789012", "+821012345678")) {
            SmsDto dto = SmsDto.builder().sndngTelno("01011112222").sndngCn("Hello")
                    .recipients(List.of(SmsRecptnDto.builder().rcptnTelno(phone).build())).build();
            assertThatThrownBy(() -> smsService.sendSms("user01", dto)).isInstanceOf(BusinessException.class);
        }
        verify(smsRepository, never()).save(any());
        verify(smsRecptnRepository, never()).save(any());
        verifyNoInteractions(durableWork);
    }

    @Test
    @DisplayName("SMS 목록 조회 테스트")
    void getSmsListTest() {
        // Given
        authenticateAs("sender01", "ADMIN");
        Pageable pageable = PageRequest.of(0, 10);
        Sms sms = sms(101L, "01011112222", "Hello");
        ReflectionTestUtils.setField(sms, "frstRgtrId", "sender01");
        Page<Sms> page = new PageImpl<>(List.of(sms), pageable, 1);
        when(smsRepository.searchSms(anyString(), anyString(), eq("sender01"), any(Pageable.class))).thenReturn(page);

        // When
        Page<SmsResponseDto> result = smsService.getSmsList("Hello", pageable);

        // Then
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getSmsTrsmSn()).isEqualTo(101L);
        assertThat(result.getContent().get(0).getSndngTelno()).isEqualTo("01011112222");
        assertThat(result.getContent().get(0).getSndngCn()).isEqualTo("Hello");
    }

    @Test
    @DisplayName("목록은 발송 건마다 수신자 수와 결과별 수를 한 번의 집계로 싣는다 — 수신자가 없으면 0 이다")
    void getSmsList_attachesResultCounts() {
        Pageable pageable = PageRequest.of(0, 10);
        Page<Sms> page = new PageImpl<>(List.of(sms(101L, "01011112222", "Hello"), sms(102L, "01011112222", "Bye")),
                pageable, 2);
        when(smsRepository.searchSms(anyString(), nullable(String.class), nullable(String.class), any(Pageable.class))).thenReturn(page);
        when(smsRecptnRepository.countByResult(List.of(101L, 102L))).thenReturn(List.of(
                resultCount(101L, "S", 2), resultCount(101L, "F", 1), resultCount(101L, "P", 1)));

        List<SmsResponseDto> rows = smsService.getSmsList("1", "", pageable).getContent();

        assertThat(rows.get(0)).extracting(SmsResponseDto::getRecptnCnt, SmsResponseDto::getSuccessCnt,
                SmsResponseDto::getFailureCnt, SmsResponseDto::getPendingCnt).containsExactly(4, 2, 1, 1);
        assertThat(rows.get(1)).extracting(SmsResponseDto::getRecptnCnt, SmsResponseDto::getSuccessCnt,
                SmsResponseDto::getFailureCnt, SmsResponseDto::getPendingCnt).containsExactly(0, 0, 0, 0);
        verify(smsRecptnRepository, times(1)).countByResult(any());
    }

    @Test
    @DisplayName("타인이 발송한 SMS 목록·상세 조회는 발신번호를 마스킹하고 본문을 감추며 검색에는 현재 로그인 ID 를 넘긴다")
    void getSmsListAndDetail_maskForNonSender() {
        authenticateAs("other_admin", "ADMIN");
        Sms sms = sms(101L, "01011112222", "Secret Body");
        ReflectionTestUtils.setField(sms, "frstRgtrId", "sender01");
        Pageable pageable = PageRequest.of(0, 10);
        when(smsRepository.searchSms(anyString(), nullable(String.class), eq("other_admin"), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(sms), pageable, 1));
        when(smsRepository.findById(101L)).thenReturn(Optional.of(sms));

        SmsResponseDto listRow = smsService.getSmsList("", pageable).getContent().get(0);
        SmsResponseDto detail = smsService.getSms(101L);

        assertThat(listRow.getSndngTelno()).isEqualTo("010****2222");
        assertThat(listRow.getSndngCn()).isNull();
        assertThat(detail.getSndngTelno()).isEqualTo("010****2222");
        assertThat(detail.getSndngCn()).isNull();
        verify(smsRepository).searchSms(eq("1"), isNull(), eq("other_admin"), eq(pageable));
    }

    private static SmsRecptnRepository.ResultCount resultCount(Long sn, String code, long cnt) {
        return new SmsRecptnRepository.ResultCount() {
            @Override public Long getSmsTrsmSn() { return sn; }
            @Override public String getRsltCd() { return code; }
            @Override public long getCnt() { return cnt; }
        };
    }

    @Test
    @DisplayName("SMS 단건 조회 테스트")
    void getSmsTest() {
        // Given
        authenticateAs("sender01", "ADMIN");
        Sms sms = sms(101L, "01011112222", "Hello");
        ReflectionTestUtils.setField(sms, "frstRgtrId", "sender01");
        when(smsRepository.findById(101L)).thenReturn(Optional.of(sms));
        when(smsRecptnRepository.countByResult(List.of(101L))).thenReturn(List.of(
                resultCount(101L, "S", 2), resultCount(101L, "F", 1), resultCount(101L, "P", 3)));

        // When
        SmsResponseDto result = smsService.getSms(101L);

        // Then
        assertThat(result.getSmsTrsmSn()).isEqualTo(101L);
        assertThat(result.getSndngTelno()).isEqualTo("01011112222");
        assertThat(result.getSndngCn()).isEqualTo("Hello");
        // 목록과 같은 수신자 결과 수를 싣는다 — 단건만 0 이면 같은 발송이 목록과 다르게 읽힌다.
        assertThat(result.getRecptnCnt()).isEqualTo(6);
        assertThat(result.getSuccessCnt()).isEqualTo(2);
        assertThat(result.getFailureCnt()).isEqualTo(1);
        assertThat(result.getPendingCnt()).isEqualTo(3);
    }

    @Test
    @DisplayName("SMS 단건 조회 실패 테스트")
    void getSmsFailTest() {
        // Given
        when(smsRepository.findById(999L)).thenReturn(Optional.empty());

        // When & Then
        assertThatThrownBy(() -> smsService.getSms(999L))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
    }

    @Test
    @DisplayName("SMS 발송 테스트")
    void sendSmsTest() {
        // Given
        SmsDto dto = SmsDto.builder()
                .sndngTelno("01011112222")
                .sndngCn("Test Message")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01033334444").build()))
                .build();
        
        when(smsRecptnRepository.save(any(SmsRecptn.class))).thenAnswer(i -> i.getArgument(0));

        // When
        Long smsTrsmSn = smsService.sendSms("user01", dto);

        // Then
        assertThat(smsTrsmSn).isEqualTo(101L);
        verify(smsRepository).save(any(Sms.class));
        verify(smsRecptnRepository).save(any(SmsRecptn.class));
        verify(durableWork).enqueue(argThat(work -> work.type().equals(SmsDeliveryWorkHandler.TYPE)
                && work.payload().contains(smsTrsmSn.toString()) && !work.payload().contains("Test Message")));
    }

    @Test
    @DisplayName("[2026-11-25] 의도 키 발송은 처음 키에서만 헤더·수신자·발송 작업을 만들고, 같은 키의 다시 요청은 처음 전송 번호를 돌려준다")
    void sendSmsOnce_acceptsOncePerIntentKey() {
        java.util.UUID intent = java.util.UUID.fromString("00000000-0000-0000-0000-000000000041");
        java.util.Map<java.util.UUID, nuri.foundation.core.job.DurableWork> stored = new java.util.HashMap<>();
        when(durableWork.enqueueOnce(any(), anyString(), any())).thenAnswer(call -> stored.computeIfAbsent(
                call.getArgument(0), k -> new nuri.foundation.core.job.DurableWork(k, call.getArgument(1),
                        call.<java.util.function.Supplier<String>>getArgument(2).get())));
        when(smsRecptnRepository.save(any(SmsRecptn.class))).thenAnswer(i -> i.getArgument(0));
        SmsDto dto = SmsDto.builder().sndngTelno("01011112222").sndngCn("결재 결과")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01033334444").build())).build();

        Long first = smsService.sendSmsOnce(intent, "SANCTIONER_001", dto);
        Long replay = smsService.sendSmsOnce(intent, "SANCTIONER_001", dto);

        assertThat(first).isEqualTo(101L);
        assertThat(replay).isEqualTo(101L);
        verify(smsRepository, times(1)).save(any(Sms.class));
        verify(smsRecptnRepository, times(1)).save(any(SmsRecptn.class));
        verify(durableWork, never()).enqueue(any());
        nuri.foundation.core.job.DurableWork work = stored.get(intent);
        assertThat(work.type()).isEqualTo(SmsDeliveryWorkHandler.TYPE);
        assertThat(work.payload()).contains("101").doesNotContain("결재 결과", "01033334444");
    }

    @Test
    @DisplayName("[2026-11-25] 의도 키 발송도 게이트웨이가 보낼 수 없는 본문은 작업 저장 전에 거부한다")
    void sendSmsOnce_rejectsUndeliverableMessageBeforeStoringIntent() {
        when(smsSender.rejectsMessage("보낼 수 없는 본문")).thenReturn(true);
        SmsDto dto = SmsDto.builder().sndngTelno("01011112222").sndngCn("보낼 수 없는 본문")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01012345678").build())).build();

        assertThatThrownBy(() -> smsService.sendSmsOnce(java.util.UUID.randomUUID(), "SANCTIONER_001", dto))
                .isInstanceOf(BusinessException.class);
        verifyNoInteractions(durableWork, smsRepository, smsRecptnRepository);
    }

    @Test
    @DisplayName("영속 발송 의도 저장 실패는 성공 접수로 반환하지 않는다")
    void sendSms_durableEnqueueFailurePropagatesForRollback() {
        SmsDto dto = SmsDto.builder()
                .sndngTelno("01011112222")
                .sndngCn("Test Message")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01033334444").build()))
                .build();
        doThrow(new org.springframework.dao.DataAccessResourceFailureException("unavailable"))
                .when(durableWork).enqueue(any());

        assertThatThrownBy(() -> smsService.sendSms("user01", dto))
                .isInstanceOf(org.springframework.dao.DataAccessResourceFailureException.class);
    }

    /*
     * 수신자 피커 공용화 — recipients(esntlId|rcptnTelno) 계약.
     */
    @Test
    @DisplayName("🔐 사용자를 골라 보낸 수신자는 식별자를 남기고, 직접 입력한 번호는 사람을 추정하지 않는다")
    void sendSms_recordsReceiverOnlyWhenChosenAsAUser() {
        SmsDto dto = SmsDto.builder().sndngTelno("0212345678").sndngCn("hi")
                .recipients(List.of(SmsRecptnDto.builder().esntlId("USR_A").build(),
                        SmsRecptnDto.builder().rcptnTelno("01099998888").build()))
                .build();
        when(userContactService.resolve(any())).thenReturn(List.of(
                new nuri.business.service.user.UserContactService.UserContact("USR_A", "갑", null, "01012345678")));
        when(smsRepository.save(any(nuri.business.domain.sms.Sms.class))).thenAnswer(invocation -> {
            nuri.business.domain.sms.Sms saved = invocation.getArgument(0);
            org.springframework.test.util.ReflectionTestUtils.setField(saved, "smsTrsmSn", 7L);
            return saved;
        });

        smsService.sendSms("sender", dto);

        org.mockito.ArgumentCaptor<SmsRecptn> saved = org.mockito.ArgumentCaptor.forClass(SmsRecptn.class);
        verify(smsRecptnRepository, org.mockito.Mockito.times(2)).save(saved.capture());
        assertThat(saved.getAllValues()).extracting(SmsRecptn::getRcptnTelno, SmsRecptn::getRcvrId)
                .containsExactly(org.assertj.core.groups.Tuple.tuple("01012345678", "USR_A"),
                        org.assertj.core.groups.Tuple.tuple("01099998888", null));
    }

    @Test
    @DisplayName("🔐 한 번호에 수신자가 겹치면 한 사람으로 특정하지 않는다 — 감사 기록에 다른 사람을 남기지 않는다")
    void sendSms_leavesReceiverEmptyWhenANumberIsShared() {
        SmsDto dto = SmsDto.builder().sndngTelno("0212345678").sndngCn("hi")
                .recipients(List.of(SmsRecptnDto.builder().esntlId("USR_A").build(),
                        SmsRecptnDto.builder().esntlId("USR_B").build()))
                .build();
        when(userContactService.resolve(any())).thenReturn(List.of(
                new nuri.business.service.user.UserContactService.UserContact("USR_A", "갑", null, "01012345678"),
                new nuri.business.service.user.UserContactService.UserContact("USR_B", "을", null, "01012345678")));
        when(smsRepository.save(any(nuri.business.domain.sms.Sms.class))).thenAnswer(invocation -> {
            nuri.business.domain.sms.Sms saved = invocation.getArgument(0);
            org.springframework.test.util.ReflectionTestUtils.setField(saved, "smsTrsmSn", 8L);
            return saved;
        });

        smsService.sendSms("sender", dto);

        org.mockito.ArgumentCaptor<SmsRecptn> saved = org.mockito.ArgumentCaptor.forClass(SmsRecptn.class);
        verify(smsRecptnRepository).save(saved.capture());
        assertThat(saved.getValue().getRcvrId()).isNull();
    }

    @Test
    @DisplayName("사용자(esntlId) 수신자는 서버가 휴대전화 번호로 해석해 수신자 행을 만든다 — 번호 직접 입력과 섞어도 순서 보존")
    void sendSms_resolvesUserRecipientsToPhoneNumbers() {
        SmsDto dto = SmsDto.builder()
                .sndngTelno("01011112222").sndngCn("Hello")
                .recipients(List.of(
                        SmsRecptnDto.builder().esntlId("USR_A").build(),
                        SmsRecptnDto.builder().rcptnTelno("01099998888").build()))
                .build();
        when(userContactService.resolve(List.of("USR_A"))).thenReturn(List.of(
                new UserContactService.UserContact("USR_A", "갑", null, "01033334444")));
        when(smsRecptnRepository.save(any(SmsRecptn.class))).thenAnswer(i -> i.getArgument(0));

        smsService.sendSms("user01", dto);

        org.mockito.ArgumentCaptor<SmsRecptn> saved = org.mockito.ArgumentCaptor.forClass(SmsRecptn.class);
        verify(smsRecptnRepository, times(2)).save(saved.capture());
        assertThat(saved.getAllValues()).extracting(SmsRecptn::getRcptnTelno)
                .containsExactly("01033334444", "01099998888");
        verify(durableWork).enqueue(argThat(work -> work.type().equals(SmsDeliveryWorkHandler.TYPE)
                && !work.payload().contains("01033334444") && !work.payload().contains("Hello")));
    }

    @Test
    @DisplayName("🚨 등록된 휴대전화 번호가 없는 사용자가 있으면 이름을 밝히고 전체를 거부한다 — 발송 헤더도 남기지 않는다")
    void sendSms_rejectsUserWithoutPhoneBeforeSavingHeader() {
        SmsDto dto = SmsDto.builder()
                .sndngTelno("01011112222").sndngCn("Hello")
                .recipients(List.of(SmsRecptnDto.builder().esntlId("USR_NOPHONE").build()))
                .build();
        when(userContactService.resolve(List.of("USR_NOPHONE"))).thenReturn(List.of(
                new UserContactService.UserContact("USR_NOPHONE", "병", "b@example.com", null)));

        assertThatThrownBy(() -> smsService.sendSms("user01", dto))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("병");
        verify(smsRepository, never()).save(any(Sms.class));
        verify(smsRecptnRepository, never()).save(any());
    }

    @Test
    @DisplayName("번호가 없는 수신자가 여럿이면 한 번에 모두 밝히고 발송 헤더를 남기지 않는다")
    void sendSms_namesEveryUserWithoutPhone() {
        SmsDto dto = SmsDto.builder()
                .sndngTelno("01011112222").sndngCn("Hello")
                .recipients(List.of(SmsRecptnDto.builder().esntlId("USR_B").build(),
                        SmsRecptnDto.builder().esntlId("USR_C").build()))
                .build();
        when(userContactService.resolve(List.of("USR_B", "USR_C"))).thenReturn(List.of(
                new UserContactService.UserContact("USR_B", "병", null, null),
                new UserContactService.UserContact("USR_C", "정", null, null)));

        assertThatThrownBy(() -> smsService.sendSms("user01", dto))
                .isInstanceOf(BusinessException.class)
                .hasMessage("등록된 휴대전화 번호가 없는 수신자가 2명 있어 문자를 보낼 수 없습니다: 병, 정. 이 수신자를 빼고 다시 보내 주세요.");
        verify(smsRepository, never()).save(any(Sms.class));
    }

    @Test
    @DisplayName("한 수신자 항목에 사용자와 번호가 둘 다 있거나 둘 다 없으면 거부한다")
    void sendSms_rejectsAmbiguousRecipient() {
        SmsDto both = SmsDto.builder().sndngTelno("01011112222").sndngCn("Hello")
                .recipients(List.of(SmsRecptnDto.builder().esntlId("USR_A").rcptnTelno("01099998888").build()))
                .build();
        assertThatThrownBy(() -> smsService.sendSms("user01", both))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("중 하나");

        SmsDto neither = SmsDto.builder().sndngTelno("01011112222").sndngCn("Hello")
                .recipients(List.of(SmsRecptnDto.builder().build()))
                .build();
        assertThatThrownBy(() -> smsService.sendSms("user01", neither))
                .isInstanceOf(BusinessException.class);
        verify(smsRepository, never()).save(any(Sms.class));
    }

    @Test
    @DisplayName("SMS 수신자 목록 조회 테스트 — 발신자는 원문을 본다")
    void getSmsRecipientsTest() {
        // Given
        authenticateAs("sender01", "ADMIN");
        Sms header = sms(101L, "01011112222", "Hello");
        ReflectionTestUtils.setField(header, "frstRgtrId", "sender01");
        when(smsRepository.findById(101L)).thenReturn(Optional.of(header));
        SmsRecptn recptn = SmsRecptn.builder().smsTrsmSn(101L).rcptnTelno("01033334444").rcvrId("USR_1").rsltCd("S").build();
        when(smsRecptnRepository.findByIdSmsTrsmSn(101L)).thenReturn(List.of(recptn));

        // When
        List<SmsRecptnResponseDto> result = smsService.getSmsRecipients(101L);

        // Then
        assertThat(result).hasSize(1);
        assertThat(result.get(0).getRcptnTelno()).isEqualTo("01033334444");
        assertThat(result.get(0).getEsntlId()).isEqualTo("USR_1");
    }

    @Test
    @DisplayName("SMS 수신자 목록 조회 — 비발신자는 수신번호 마스킹·esntlId 비노출")
    void getSmsRecipients_masksForNonSender() {
        authenticateAs("other_admin", "ADMIN");
        Sms header = sms(101L, "01011112222", "Hello");
        ReflectionTestUtils.setField(header, "frstRgtrId", "sender01");
        when(smsRepository.findById(101L)).thenReturn(Optional.of(header));
        SmsRecptn recptn = SmsRecptn.builder().smsTrsmSn(101L).rcptnTelno("01033334444").rcvrId("USR_1").rsltCd("S").build();
        when(smsRecptnRepository.findByIdSmsTrsmSn(101L)).thenReturn(List.of(recptn));

        List<SmsRecptnResponseDto> result = smsService.getSmsRecipients(101L);

        assertThat(result).singleElement().satisfies(row -> {
            assertThat(row.getRcptnTelno()).isEqualTo("010****4444");
            assertThat(row.getEsntlId()).isNull();
        });
    }

    @Test
    @DisplayName("H5 부정 증명: 비발신자 조회 시 7~8자리 짧은 발신·수신 번호는 *** 로 전량 마스킹하고 9자리부터 앞뒤를 남긴다")
    void shortPhoneNumbersAreFullyMaskedForNonSender() {
        authenticateAs("other_admin", "ADMIN");
        Sms sevenDigitHeader = sms(101L, "1234567", "Secret7");
        ReflectionTestUtils.setField(sevenDigitHeader, "frstRgtrId", "sender01");
        Sms eightDigitHeader = sms(102L, "12345678", "Secret8");
        ReflectionTestUtils.setField(eightDigitHeader, "frstRgtrId", "sender01");
        Sms nineDigitHeader = sms(103L, "021234567", "Secret9");
        ReflectionTestUtils.setField(nineDigitHeader, "frstRgtrId", "sender01");
        when(smsRepository.findById(101L)).thenReturn(Optional.of(sevenDigitHeader));
        when(smsRepository.findById(102L)).thenReturn(Optional.of(eightDigitHeader));
        when(smsRepository.findById(103L)).thenReturn(Optional.of(nineDigitHeader));
        when(smsRecptnRepository.findByIdSmsTrsmSn(101L)).thenReturn(List.of(
                SmsRecptn.builder().smsTrsmSn(101L).rcptnTelno("1234567").rcvrId("USR_7").rsltCd("S").build(),
                SmsRecptn.builder().smsTrsmSn(101L).rcptnTelno("12345678").rcvrId("USR_8").rsltCd("S").build(),
                SmsRecptn.builder().smsTrsmSn(101L).rcptnTelno("021234567").rcvrId("USR_9").rsltCd("S").build()));

        assertThat(smsService.getSms(101L).getSndngTelno()).isEqualTo("***");
        assertThat(smsService.getSms(102L).getSndngTelno()).isEqualTo("***");
        assertThat(smsService.getSms(103L).getSndngTelno()).isEqualTo("021****4567");
        assertThat(smsService.getSmsRecipients(101L))
                .extracting(SmsRecptnResponseDto::getRcptnTelno)
                .containsExactly("***", "***", "021****4567");
    }

    @Test
    @DisplayName("없는 발송 건의 수신자 목록 조회는 RESOURCE_NOT_FOUND — 빈 배열로 숨기지 않는다")
    void getSmsRecipients_notFoundThrows404() {
        when(smsRepository.findById(999L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> smsService.getSmsRecipients(999L))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.RESOURCE_NOT_FOUND);
        verify(smsRecptnRepository, never()).findByIdSmsTrsmSn(any());
    }

    @Test
    @DisplayName("SMS 발송 - 수신자 없음")
    void sendSms_NoRecipients() {
        SmsDto dto = SmsDto.builder()
                .sndngTelno("01011112222")
                .sndngCn("No Recipient")
                .recipients(null)
                .build();

        Long smsTrsmSn = smsService.sendSms("user01", dto);

        assertThat(smsTrsmSn).isEqualTo(101L);
        verify(smsRepository).save(any(Sms.class));
        verify(smsRecptnRepository, never()).save(any());
        verifyNoInteractions(durableWork);
    }

    @Test
    @DisplayName("SMS 목록 조회 - 조건부 검색")
    void getSmsList_WithCondition() {
        Pageable pageable = PageRequest.of(0, 10);
        when(smsRepository.searchSms(eq("0"), eq("01012345678"), nullable(String.class), eq(pageable))).thenReturn(Page.empty());

        smsService.getSmsList("0", "01012345678", pageable);

        verify(smsRepository).searchSms(eq("0"), eq("01012345678"), isNull(), eq(pageable));
    }

    @Test
    @DisplayName("SMS 목록 조회 - 미지원 searchCondition 또는 조건 누락 키워드는 400 으로 거부한다")
    void getSmsList_rejectsUnknownOrMissingSearchCondition() {
        Pageable pageable = PageRequest.of(0, 10);
        for (String invalid : List.of("2", "invalid")) {
            assertThatThrownBy(() -> smsService.getSmsList(invalid, "key", pageable))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        }
        assertThatThrownBy(() -> smsService.getSmsList(null, "key", pageable))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        assertThatThrownBy(() -> smsService.getSmsList("   ", "key", pageable))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verifyNoInteractions(smsRepository);
    }

    @Test
    @DisplayName("SmsDto - null 엔티티 변환")
    void smsDto_FromNull() {
        assertThat(smsMapper.toDto(null)).isNull();
    }

    @Test
    @DisplayName("SmsRecptnDto - null 엔티티 변환")
    void smsRecptnDto_FromNull() {
        assertThat(smsRecptnMapper.toDto(null)).isNull();
    }

    /**
     * 발송 가능 상태는 <b>보내기 전에</b> 알아야 하는 배포 형상이다. 게이트웨이가 없으면 접수는
     * 성공하지만 모든 수신자 결과가 실패로 기록되므로, 화면이 그 사실을 미리 알린다.
     */
    @Test
    @DisplayName("발송 가능 상태 - 게이트웨이 미연결을 구현체명과 함께 알린다")
    void deliveryStatus_reportsUnconfigured() {
        when(smsSender.isDeliveryConfigured()).thenReturn(false);

        var status = smsService.getDeliveryStatus();

        assertThat(status.deliveryConfigured()).isFalse();
        assertThat(status.senderImplementation()).isNotBlank();
        assertThat(status.dispatchesPerHour()).isEqualTo(SmsUserRateLimiter.DEFAULT_DISPATCHES_PER_HOUR);
        assertThat(status.maxRecipientsPerRequest()).isEqualTo(SmsUserRateLimiter.DEFAULT_DISPATCHES_PER_HOUR);
    }

    @Test
    @DisplayName("발송 가능 상태 - 시간당 한도가 요청 상한(100)을 넘어도 1회 최대 수신자 수는 100 으로 제한한다")
    void deliveryStatus_capsMaxRecipientsAtRequestLimit() {
        when(smsSender.isDeliveryConfigured()).thenReturn(true);
        smsService.setSmsUserRateLimiter(new SmsUserRateLimiter(200));

        var status = smsService.getDeliveryStatus();

        assertThat(status.dispatchesPerHour()).isEqualTo(200);
        assertThat(status.maxRecipientsPerRequest()).isEqualTo(SmsDto.MAX_RECIPIENTS_PER_REQUEST);
    }

    @Test
    @DisplayName("발송 가능 상태 - 실제 게이트웨이가 연결되면 그대로 전달한다")
    void deliveryStatus_reportsConfigured() {
        when(smsSender.isDeliveryConfigured()).thenReturn(true);

        assertThat(smsService.getDeliveryStatus().deliveryConfigured()).isTrue();
    }

    @Test
    void deliveryStatusUsesTheProvidersRegisteredSenderRatherThanAnUnrelatedDefault() {
        when(smsSender.isDeliveryConfigured()).thenReturn(true);
        when(smsSender.registeredSender()).thenReturn("0212345678");
        ReflectionTestUtils.setField(smsService, "defaultSenderTel", "0299999999");
        assertThat(smsService.getDeliveryStatus().defaultSenderTelno()).isEqualTo("0212345678");
    }

    @Test
    @DisplayName("발송 가능 상태 - 배포에 등록된 발신 번호를 기본값으로 알리고, 없으면 null 이다")
    void deliveryStatus_reportsConfiguredSenderNumber() {
        when(smsSender.isDeliveryConfigured()).thenReturn(false);
        ReflectionTestUtils.setField(smsService, "defaultSenderTel", " 1588-0000 ");
        assertThat(smsService.getDeliveryStatus().defaultSenderTelno()).isEqualTo("1588-0000");

        ReflectionTestUtils.setField(smsService, "defaultSenderTel", " ");
        assertThat(smsService.getDeliveryStatus().defaultSenderTelno()).isNull();
        ReflectionTestUtils.setField(smsService, "defaultSenderTel", null);
        assertThat(smsService.getDeliveryStatus().defaultSenderTelno()).isNull();
    }

    @Test
    @DisplayName("사용자별 시간당 문자 발송 한도는 정규화된 수신자 건수 기준으로 적용되며, 입력 거절에는 소모되지 않고 시스템 발송은 제외된다")
    void sendSms_enforcesPerUserRateLimitWithoutBlockingSystemNotifications() {
        authenticateAs("sender-limit", "USER");
        smsService.setSmsUserRateLimiter(new SmsUserRateLimiter(2));
        when(smsRecptnRepository.save(any(SmsRecptn.class))).thenAnswer(i -> i.getArgument(0));

        // 1. 게이트웨이 본문 거절·번호 누락 입력 오류는 한도를 소모하지 않는다.
        when(smsSender.rejectsMessage("거절 본문")).thenReturn(true);
        assertThatThrownBy(() -> smsService.sendSms("other-fallback", SmsDto.builder()
                .sndngTelno("0212345678").sndngCn("거절 본문")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01011110000").build())).build()))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        // 2. 중복 번호 정규화 뒤 실제 수신자 2건으로 2건 한도를 소진한다(SecurityContext 주체 ESNTL_sender-limit 기준).
        when(userContactService.resolve(List.of("USR_A"))).thenReturn(List.of(
                new UserContactService.UserContact("USR_A", "갑", null, "010-1111-2222")));
        smsService.sendSms("ignored-fallback-id", SmsDto.builder()
                .sndngTelno("0212345678").sndngCn("정상 발송")
                .recipients(List.of(
                        SmsRecptnDto.builder().esntlId("USR_A").build(),
                        SmsRecptnDto.builder().rcptnTelno("01011112222").build(),
                        SmsRecptnDto.builder().rcptnTelno("01033334444").build()))
                .build());
        verify(smsRepository, times(1)).save(any(Sms.class));
        verify(smsRecptnRepository, times(2)).save(any(SmsRecptn.class));

        // 3. 같은 사용자(fallback userId 를 달리 주더라도 SecurityContext ESNTL_sender-limit 로 귀속)는 한도 초과 429 거부.
        assertThatThrownBy(() -> smsService.sendSms("different-fallback", SmsDto.builder()
                .sndngTelno("0212345678").sndngCn("초과 발송")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01055556666").build())).build()))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
        verify(smsRepository, times(1)).save(any(Sms.class));
        verify(durableWork, times(1)).enqueue(any());

        // 4. 시스템 업무 이벤트 경로(sendSystemSms · sendSmsOnce)는 사용자 한도 소진 후에도 정상 발송된다.
        smsService.sendSystemSms("ESNTL_sender-limit", SmsDto.builder()
                .sndngTelno("0212345678").sndngCn("시스템 알림")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01077778888").build())).build());
        verify(smsRepository, times(2)).save(any(Sms.class));
        verify(durableWork, times(2)).enqueue(any());
    }

    @Test
    @DisplayName("발송 등록 실패 및 트랜잭션 롤백 시 예약한 문자 발송 한도를 반환한다")
    void sendSms_releasesRateLimitOnEnqueueFailureAndTransactionRollback() {
        smsService.setSmsUserRateLimiter(new SmsUserRateLimiter(1));
        when(smsRecptnRepository.save(any(SmsRecptn.class))).thenAnswer(i -> i.getArgument(0));
        SmsDto dto = SmsDto.builder().sndngTelno("0212345678").sndngCn("테스트")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01033334444").build())).build();

        // 1. durableWork.enqueue 예외 시 한도 반환
        doThrow(new IllegalStateException("enqueue error")).when(durableWork).enqueue(any());
        assertThatThrownBy(() -> smsService.sendSms("user-release", dto))
                .isInstanceOf(IllegalStateException.class);
        reset(durableWork);

        // 2. 트랜잭션 롤백(STATUS_ROLLED_BACK) 시 한도 반환, 커밋(STATUS_COMMITTED) 시 한도 유지
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        try {
            smsService.sendSms("user-release", dto);
            for (var sync : org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()) {
                sync.afterCompletion(org.springframework.transaction.support.TransactionSynchronization.STATUS_ROLLED_BACK);
            }
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }

        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        try {
            smsService.sendSms("user-release", dto);
            for (var sync : org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()) {
                sync.afterCompletion(org.springframework.transaction.support.TransactionSynchronization.STATUS_COMMITTED);
            }
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }

        assertThatThrownBy(() -> smsService.sendSms("user-release", dto))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
    }

    @Test
    @DisplayName("인증 주체와 fallback userId 가 모두 비어 있으면 401 UNAUTHORIZED 로 차단한다")
    void sendSms_rejectsUnauthenticatedBlankActor() {
        SecurityContextHolder.clearContext();
        SmsDto dto = SmsDto.builder().sndngTelno("0212345678").sndngCn("테스트")
                .recipients(List.of(SmsRecptnDto.builder().rcptnTelno("01033334444").build())).build();

        assertThatThrownBy(() -> smsService.sendSms("  ", dto))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.UNAUTHORIZED);
        verify(smsRepository, never()).save(any());
        verifyNoInteractions(durableWork);
    }

    private Sms sms(Long smsTrsmSn, String sndngTelno, String sndngCn) {
        Sms sms = Sms.builder().sndngTelno(sndngTelno).sndngCn(sndngCn).build();
        ReflectionTestUtils.setField(sms, "smsTrsmSn", smsTrsmSn);
        return sms;
    }

    @Test
    @DisplayName("발송 가능 상태는 발신번호가 고정된 게이트웨이 설정 여부에 따라 senderTelnoLocked를 채운다")
    void getDeliveryStatus_reportsSenderTelnoLocked() {
        when(smsSender.isDeliveryConfigured()).thenReturn(true);
        when(smsSender.registeredSender()).thenReturn("0212345678");
        var locked = smsService.getDeliveryStatus();
        assertThat(locked.deliveryConfigured()).isTrue();
        assertThat(locked.senderTelnoLocked()).isTrue();

        when(smsSender.registeredSender()).thenReturn(" ");
        assertThat(smsService.getDeliveryStatus().senderTelnoLocked()).isFalse();

        when(smsSender.isDeliveryConfigured()).thenReturn(false);
        assertThat(smsService.getDeliveryStatus().senderTelnoLocked()).isFalse();
    }
}
