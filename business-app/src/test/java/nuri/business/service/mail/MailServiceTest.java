package nuri.business.service.mail;

import nuri.business.domain.mail.SentMail;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import nuri.foundation.core.util.CryptoUtil;
import nuri.business.domain.mail.SentMailRepository;
import nuri.business.service.mail.dto.MailRecipientDto;
import nuri.business.service.mail.dto.SentMailDto;
import nuri.business.service.user.UserContactService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.MockedStatic;
import org.mockito.Mockito;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import nuri.business.security.util.SecurityUtil;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@org.mockito.junit.jupiter.MockitoSettings(strictness = org.mockito.quality.Strictness.LENIENT)
@DisplayName("MailService 단위 테스트")
class MailServiceTest {

    /** 시도 토큰 시각의 저장 정밀도. 표준 스키마(마이크로초)를 쓴다. */
    @org.mockito.Spy
    private nuri.foundation.core.persistence.VendorSqlDialect vendorSql = new nuri.foundation.core.persistence.PostgresqlSqlDialect();

    @InjectMocks
    private MailService mailService;

    @Mock
    private SentMailRepository sentMailRepository;

    @Mock
    private DurableWorkPort durableWork;

    @Mock
    private UserContactService userContactService;

    @Mock
    private nuri.business.service.file.AttachmentAssignmentPolicy attachmentAssignmentPolicy;

    /**
     * 발송메일 조회는 발신자 스코프(IDOR 차단)를 타므로 SecurityContext 가 필요하다.
     * 기본은 <b>관리자</b>로 두고, 스코프 자체를 검증하는 테스트에서만 일반 사용자로 바꾼다.
     */
    private MockedStatic<SecurityUtil> securityUtil;
    private MockedStatic<CryptoUtil> crypto;

    /** 운영에서 설정으로 주입되는 발신 주소({@code nuri.mail.from}). @Value 는 Mockito 가 채우지 않는다. */
    private static final String SYSTEM_SENDER = "no-reply@egov.local";

    @BeforeEach
    void openSecurityUtilMock() {
        crypto = Mockito.mockStatic(CryptoUtil.class);
        crypto.when(() -> CryptoUtil.encrypt(anyString())).thenAnswer(call -> encrypted(call.getArgument(0)));
        securityUtil = Mockito.mockStatic(SecurityUtil.class);
        asAdmin();
        org.springframework.test.util.ReflectionTestUtils.setField(
                mailService, "systemSenderAddress", SYSTEM_SENDER);
    }

    @AfterEach
    void closeSecurityUtilMock() {
        crypto.close();
        if (securityUtil != null) {
            securityUtil.close();
        }
    }

    private void asAdmin() {
        securityUtil.when(() -> SecurityUtil.hasPermission("MAIL_READ_ALL")).thenReturn(true);
        securityUtil.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of("admin"));
    }

    private void asUser(String loginId) {
        securityUtil.when(() -> SecurityUtil.hasPermission("MAIL_READ_ALL")).thenReturn(false);
        securityUtil.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.of(loginId));
        // 실제 가드는 assertOwnerOrPermission 이 담당한다 — 소유자 불일치 시 예외를 던지도록 재현
        securityUtil.when(() -> SecurityUtil.assertOwnerOrPermission(anyString(), anyString()))
                .thenAnswer(inv -> {
                    if (!loginId.equals(inv.getArgument(0))) {
                        throw new nuri.foundation.core.exception.BusinessException(
                                nuri.foundation.core.exception.CommonErrorCode.ACCESS_DENIED);
                    }
                    return null;
                });
    }

    @Test
    @DisplayName("보낸 메일 목록 조회 - 키워드 없음(관리자는 전건 스코프)")
    void getSentMailList_NoKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        SentMail mail = SentMail.builder().emlDsptchSn(1L).emlTtl("Subject").build();
        given(sentMailRepository.searchSentMails(isNull(), eq("1"), isNull(), isNull(), eq(pageable)))
                .willReturn(new PageImpl<>(List.of(mail)));

        Page<SentMailDto> result = mailService.getSentMailList(null, pageable);

        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getEmlDsptchSn()).isEqualTo(1L);
    }

    @Test
    @DisplayName("보낸 메일 상세 조회 - 성공")
    void getSentMail_Success() {
        SentMail mail = SentMail.builder().emlDsptchSn(1L).emlTtl("Subject").build();
        given(sentMailRepository.findById(1L)).willReturn(Optional.of(mail));

        SentMailDto result = mailService.getSentMail(1L);

        assertThat(result.getEmlDsptchSn()).isEqualTo(1L);
    }

    @Test
    @DisplayName("메일 발송 - 성공")
    void sendMail_Success() {
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject")
                .emailCn("Content")
                .dsptchPerson("sender@test.com")
                .recptnPerson("receiver@test.com")
                .build();

        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(1L).build());

        Long emlDsptchSn = mailService.sendMail("user1", dto);

        assertThat(emlDsptchSn).isEqualTo(1L);
        org.mockito.ArgumentCaptor<SentMail> saved = org.mockito.ArgumentCaptor.forClass(SentMail.class);
        verify(sentMailRepository).save(saved.capture());
        assertThat(saved.getValue().getAtchFileSn()).isNull();
        assertEnqueued(1L, "receiver@test.com");
    }

    @Test
    @DisplayName("🚨 메일 첨부는 발송되지 않으므로 지정하면 저장·발송 없이 400 으로 거부한다 (DIP D8)")
    void sendMail_attachmentIsRejectedBeforeAnyDispatch() {
        // 종전에는 첨부 번호를 이력에만 남기고 SMTP 로는 싣지 않았다 — 성공처럼 보이는 실패였다.
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject")
                .emailCn("Content")
                .recptnPerson("receiver@test.com")
                .atchFileSn(101L)
                .build();

        assertThatThrownBy(() -> mailService.sendMail("user1", dto))
                .isInstanceOf(BusinessException.class)
                .satisfies(e -> assertThat(((BusinessException) e).getErrorCode())
                        .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE))
                .hasMessageContaining("첨부");

        verifyNoInteractions(sentMailRepository, durableWork, userContactService);
    }

    @Test
    @DisplayName("이벤트 발송도 첨부를 거부하고, 이력에는 주소가 아니라 수신자 이름을 남긴다 (DIP D8)")
    void sendToResolvedAddress_recordsNameNotAddress() {
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(5L).build());

        Long sn = mailService.sendToResolvedAddress("SANCTIONER_001",
                SentMailDto.builder().sj("제목").emailCn("본문").build(), " hong@egov.com ", "홍길동");

        assertThat(sn).isEqualTo(5L);
        org.mockito.ArgumentCaptor<SentMail> saved = org.mockito.ArgumentCaptor.forClass(SentMail.class);
        verify(sentMailRepository).save(saved.capture());
        assertThat(saved.getValue().getRcvrNm()).isEqualTo("홍길동");
        assertEnqueued(5L, "hong@egov.com");

        // 이름을 모르면 주소를 대신 적지 않는다.
        mailService.sendToResolvedAddress("SANCTIONER_001",
                SentMailDto.builder().sj("제목").emailCn("본문").build(), "kim@egov.com", "  ");
        verify(sentMailRepository, times(2)).save(saved.capture());
        assertThat(saved.getValue().getRcvrNm()).isEqualTo(MailService.UNNAMED_RECIPIENT);

        assertThatThrownBy(() -> mailService.sendToResolvedAddress("SANCTIONER_001",
                SentMailDto.builder().sj("제목").emailCn("본문").atchFileSn(1L).build(), "kim@egov.com", "김"))
                .isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> mailService.sendToResolvedAddress("SANCTIONER_001",
                SentMailDto.builder().sj("제목").emailCn("본문").build(), " ", "김"))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    @DisplayName("[2026-11-25] 의도 키 발송은 처음 키에서만 이력과 발송 작업을 만들고, 같은 키의 다시 요청은 처음 발송 번호를 돌려준다")
    void sendToResolvedAddressOnce_acceptsOncePerIntentKey() {
        java.util.UUID intent = java.util.UUID.fromString("00000000-0000-0000-0000-000000000031");
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(9L).build());
        java.util.Map<java.util.UUID, DurableWork> stored = new java.util.HashMap<>();
        given(durableWork.enqueueOnce(any(), anyString(), any())).willAnswer(call -> stored.computeIfAbsent(
                call.getArgument(0), k -> new DurableWork(k, call.getArgument(1),
                        call.<java.util.function.Supplier<String>>getArgument(2).get())));
        SentMailDto mail = SentMailDto.builder().sj("제목").emailCn("본문").build();

        Long first = mailService.sendToResolvedAddressOnce(intent, "SANCTIONER_001", mail, " hong@egov.com ", "홍길동");
        Long replay = mailService.sendToResolvedAddressOnce(intent, "SANCTIONER_001", mail, " hong@egov.com ", "홍길동");

        assertThat(first).isEqualTo(9L);
        assertThat(replay).isEqualTo(9L);
        verify(sentMailRepository, times(1)).save(any(SentMail.class));
        verify(durableWork, never()).enqueue(any());
        DurableWork work = stored.get(intent);
        assertThat(work.type()).isEqualTo(MailDeliveryWorkHandler.TYPE);
        assertThat(MailDeliveryWorkHandler.intent(work).dispatchId()).isEqualTo(9L);
        assertThat(MailDeliveryWorkHandler.intent(work).encryptedRecipient()).isEqualTo(encrypted("hong@egov.com"));
        assertThat(MailDeliveryWorkHandler.intent(work).from()).isEqualTo(SYSTEM_SENDER);
    }

    @Test
    @DisplayName("[2026-11-25] 같은 키의 처음 접수가 발송을 마쳐 payload 를 비웠어도 다시 요청은 실패하지 않고 새로 접수하지 않는다")
    void sendToResolvedAddressOnce_replayAfterDeliveryDiscardedThePayload() {
        java.util.UUID intent = java.util.UUID.fromString("00000000-0000-0000-0000-000000000033");
        // 발송이 끝나면 작업자는 암호화 주소를 지우려고 payload 를 '{}' 로 비운다(MailDeliveryWorkHandler.discardPayloadOnCompletion).
        given(durableWork.enqueueOnce(eq(intent), eq(MailDeliveryWorkHandler.TYPE), any()))
                .willReturn(new DurableWork(intent, MailDeliveryWorkHandler.TYPE, "{}"));

        Long replay = mailService.sendToResolvedAddressOnce(intent, "SANCTIONER_001",
                SentMailDto.builder().sj("제목").emailCn("본문").build(), "hong@egov.com", "홍길동");

        assertThat(replay).isNull();
        verify(sentMailRepository, never()).save(any(SentMail.class));
    }

    @Test
    @DisplayName("[2026-11-25] 발신자(결재자) 계정이 퇴직·비활성이어도 메일을 접수하고 발신자 칸에는 식별자를 남긴다")
    void sendToResolvedAddressOnce_acceptsWhenTheRequesterIsNoLongerActive() {
        java.util.UUID intent = java.util.UUID.fromString("00000000-0000-0000-0000-000000000034");
        // 발송 대상 해석은 비활성 계정을 거부한다 — 발신자 이름을 그것으로 구하면 접수째 롤백됐다.
        given(userContactService.resolve(any())).willThrow(new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        given(sentMailRepository.save(any(SentMail.class))).willReturn(SentMail.builder().emlDsptchSn(12L).build());
        given(durableWork.enqueueOnce(any(), anyString(), any())).willAnswer(call -> new DurableWork(call.getArgument(0),
                call.getArgument(1), call.<java.util.function.Supplier<String>>getArgument(2).get()));

        Long accepted = mailService.sendToResolvedAddressOnce(intent, "RETIRED_SANCTIONER",
                SentMailDto.builder().sj("제목").emailCn("본문").build(), "hong@egov.com", "홍길동");

        assertThat(accepted).isEqualTo(12L);
        org.mockito.ArgumentCaptor<SentMail> saved = org.mockito.ArgumentCaptor.forClass(SentMail.class);
        verify(sentMailRepository).save(saved.capture());
        assertThat(saved.getValue().getSndptyNm()).isEqualTo("RETIRED_SANCTIONER");
    }

    @Test
    @DisplayName("[2026-11-25] 의도 키 발송도 첨부·빈 주소를 작업 저장 전에 거부한다")
    void sendToResolvedAddressOnce_rejectsInvalidInputBeforeStoringIntent() {
        java.util.UUID intent = java.util.UUID.fromString("00000000-0000-0000-0000-000000000032");

        assertThatThrownBy(() -> mailService.sendToResolvedAddressOnce(intent, "SANCTIONER_001",
                SentMailDto.builder().sj("제목").emailCn("본문").atchFileSn(1L).build(), "kim@egov.com", "김"))
                .isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> mailService.sendToResolvedAddressOnce(intent, "SANCTIONER_001",
                SentMailDto.builder().sj("제목").emailCn("본문").build(), " ", "김"))
                .isInstanceOf(BusinessException.class);
        verifyNoInteractions(durableWork);
        verify(sentMailRepository, never()).save(any(SentMail.class));
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = { "   ", "\t" })
    @DisplayName("메일 발송·이벤트 발송 — 제목 또는 본문이 null/공백이면 저장·발송 전에 400 으로 거부한다")
    void sendMail_rejectsBlankSubjectOrBodyBeforeDispatch(String blank) {
        SentMailDto blankSubject = SentMailDto.builder().sj(blank).emailCn("본문")
                .recptnPerson("receiver@test.com").build();
        SentMailDto blankBody = SentMailDto.builder().sj("제목").emailCn(blank)
                .recptnPerson("receiver@test.com").build();

        for (SentMailDto invalid : List.of(blankSubject, blankBody)) {
            assertThatThrownBy(() -> mailService.sendMail("user1", invalid))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
            assertThatThrownBy(() -> mailService.sendToResolvedAddress("user1", invalid, "receiver@test.com", "수신자"))
                    .isInstanceOf(BusinessException.class)
                    .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        }

        verifyNoInteractions(sentMailRepository, durableWork, userContactService);
    }

    @Test
    @DisplayName("🔐 본문은 발신자 본인에게만 응답한다 — MAIL_READ_ALL 관리자에게도 싣지 않는다 (GAP-DOMAIN-001 ①)")
    void responseCarriesBodyOnlyForSender() {
        SentMail othersMail = SentMail.builder().emlDsptchSn(1L).emlTtl("S").emlCn("남의 본문").build();
        org.springframework.test.util.ReflectionTestUtils.setField(othersMail, "frstRgtrId", "someone");
        given(sentMailRepository.findById(1L)).willReturn(Optional.of(othersMail));
        given(sentMailRepository.searchSentMails(isNull(), any(), any(), isNull(), any()))
                .willReturn(new PageImpl<>(List.of(othersMail)));

        // 관리자(asAdmin 기본)는 조회는 되지만 본문은 비어 있다.
        assertThat(mailService.getSentMail(1L).getEmailCn()).isNull();
        assertThat(mailService.getSentMail(1L).getSj()).isEqualTo("S");
        assertThat(mailService.getSentMailList("1", null, PageRequest.of(0, 10)).getContent())
                .extracting(SentMailDto::getEmailCn).containsOnlyNulls();

        // 발신자 본인은 본문을 받는다.
        asUser("someone");
        given(sentMailRepository.searchSentMails(eq("someone"), any(), any(), isNull(), any()))
                .willReturn(new PageImpl<>(List.of(othersMail)));
        assertThat(mailService.getSentMail(1L).getEmailCn()).isEqualTo("남의 본문");
        assertThat(mailService.getSentMailList("1", null, PageRequest.of(0, 10)).getContent())
                .extracting(SentMailDto::getEmailCn).containsExactly("남의 본문");
    }

    @Test
    @DisplayName("관리자의 본문 검색도 본인 발송으로 제한한다 — 숨긴 본문을 결과와 건수로 추론할 수 없다")
    void getSentMailList_bodySearch_adminScopedToSelf() {
        Pageable pageable = PageRequest.of(0, 1);
        given(sentMailRepository.searchSentMails(nullable(String.class), eq("2"), eq("본문 단서"), isNull(), eq(pageable)))
                .willReturn(Page.empty(pageable));

        mailService.getSentMailList("2", "본문 단서", pageable);

        verify(sentMailRepository).searchSentMails("admin", "2", "본문 단서", null, pageable);
    }

    @Test
    @DisplayName("공백이 붙은 본문 조건(\" 2 \")도 정규화 뒤 본인 발송으로 제한한다")
    void getSentMailList_paddedBodySearch_adminScopedToSelf() {
        Pageable pageable = PageRequest.of(0, 1);
        given(sentMailRepository.searchSentMails(eq("admin"), eq("2"), eq("본문 단서"), isNull(), eq(pageable)))
                .willReturn(Page.empty(pageable));

        mailService.getSentMailList(" 2 ", " 본문 단서 ", pageable);

        verify(sentMailRepository).searchSentMails("admin", "2", "본문 단서", null, pageable);
    }

    @Test
    @DisplayName("일반 사용자는 계속 본인 메일 본문을 검색할 수 있다")
    void getSentMailList_bodySearch_userScopedToSelf() {
        asUser("sender");
        Pageable pageable = PageRequest.of(0, 1);
        given(sentMailRepository.searchSentMails(nullable(String.class), eq("2"), eq("본문 단서"), isNull(), eq(pageable)))
                .willReturn(Page.empty(pageable));

        mailService.getSentMailList("2", "본문 단서", pageable);

        verify(sentMailRepository).searchSentMails("sender", "2", "본문 단서", null, pageable);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"  "})
    @DisplayName("관리자라도 본문 검색의 발신자를 식별할 수 없으면 전건 조회로 바꾸지 않고 거부한다")
    void getSentMailList_bodySearch_requiresNonBlankLoginId(String loginId) {
        securityUtil.when(SecurityUtil::getCurrentLoginId).thenReturn(Optional.ofNullable(loginId));

        assertThatThrownBy(() -> mailService.getSentMailList("2", "본문 단서", PageRequest.of(0, 1)))
                .isInstanceOf(BusinessException.class)
                .satisfies(error -> assertThat(((BusinessException) error).getErrorCode())
                        .isEqualTo(CommonErrorCode.ACCESS_DENIED));

        verifyNoInteractions(sentMailRepository);
    }

    @ParameterizedTest
    @ValueSource(strings = {"1", "3"})
    @DisplayName("관리자의 제목·발신자 검색은 기존 전체 이력 범위를 유지한다")
    void getSentMailList_metadataSearch_keepsAdminScope(String condition) {
        Pageable pageable = PageRequest.of(0, 10);
        given(sentMailRepository.searchSentMails(nullable(String.class), eq(condition), eq("검색어"), isNull(), eq(pageable)))
                .willReturn(Page.empty(pageable));

        mailService.getSentMailList(condition, "검색어", pageable);

        verify(sentMailRepository).searchSentMails(null, condition, "검색어", null, pageable);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"  "})
    @DisplayName("본문 조건이어도 검색어가 없으면 본문을 판정하지 않으므로 관리자 이력 범위를 유지한다")
    void getSentMailList_emptyBodySearch_keepsAdminScope(String keyword) {
        Pageable pageable = PageRequest.of(0, 10);
        given(sentMailRepository.searchSentMails(nullable(String.class), eq("2"), isNull(), isNull(), eq(pageable)))
                .willReturn(Page.empty(pageable));

        mailService.getSentMailList("2", keyword, pageable);

        verify(sentMailRepository).searchSentMails(null, "2", null, null, pageable);
    }

    @Test
    @DisplayName("발신 주소 - 화면이 발신자를 안 보내도 설정된 시스템 주소로 발송한다")
    void sendMail_usesConfiguredSender_whenRequestOmitsIt() {
        // 메일 발송 화면은 발신자 입력이 없어 dsptchPerson 이 항상 null 이었다. 종전 구현은 그 null 을
        // 그대로 SMTP From 으로 넘겨 RealEmailSender 가 NPE 로 죽었고, 3회 재시도 뒤 전건이 실패로 남았다.
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject")
                .emailCn("Content")
                .recptnPerson("receiver@test.com")
                .build();
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(7L).build());

        mailService.sendMail("user1", dto);

        var captor = org.mockito.ArgumentCaptor.forClass(DurableWork.class);
        verify(durableWork).enqueue(captor.capture());
        assertThat(MailDeliveryWorkHandler.intent(captor.getValue()).from()).isEqualTo(SYSTEM_SENDER);
    }

    @Test
    @DisplayName("발신 주소 - 요청 본문이 발신자를 주장해도 SMTP From 은 설정 주소를 쓴다")
    void sendMail_ignoresClaimedSender_forSmtpFrom() {
        // 발신자는 위조 가능한 축이다. 클라이언트가 무엇을 주장하든 실제 발송 주소는 서버가 정한다.
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .dsptchPerson("attacker@evil.test").recptnPerson("receiver@test.com")
                .build();
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(8L).build());

        mailService.sendMail("user1", dto);

        var captor = org.mockito.ArgumentCaptor.forClass(DurableWork.class);
        verify(durableWork).enqueue(captor.capture());
        assertThat(MailDeliveryWorkHandler.intent(captor.getValue()).from()).isEqualTo(SYSTEM_SENDER);
    }

    @Test
    @DisplayName("발신자 이력 - 이름을 찾지 못하면 인증 주체 식별자를 기록한다 (종전에는 전건 공백)")
    void sendMail_recordsAuthenticatedSenderInHistory() {
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .recptnPerson("receiver@test.com")
                .build();
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(9L).build());

        mailService.sendMail("user1", dto);

        org.mockito.ArgumentCaptor<SentMail> saved = org.mockito.ArgumentCaptor.forClass(SentMail.class);
        verify(sentMailRepository).save(saved.capture());
        assertThat(saved.getValue().getSndptyNm()).isEqualTo("user1");
    }

    @Test
    @DisplayName("🚨 발신자 이력 - 인증 주체의 이름을 기록한다, 내부 식별자가 아니다 (DIP V4)")
    void sendMail_recordsSenderNameInHistory() {
        // 인증 주체는 esntlId 다. 종전에는 그 식별자가 발신자 칸에 남아 이력의 발신자 검색이 이름으로 찾지 못했다.
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .recptnPerson("receiver@test.com")
                .build();
        given(userContactService.nameOf("USR_SENDER")).willReturn(Optional.of("홍발신"));
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(11L).build());

        mailService.sendMail("USR_SENDER", dto);

        org.mockito.ArgumentCaptor<SentMail> saved = org.mockito.ArgumentCaptor.forClass(SentMail.class);
        verify(sentMailRepository).save(saved.capture());
        assertThat(saved.getValue().getSndptyNm()).isEqualTo("홍발신");
    }

    @Test
    @DisplayName("발신자 이력 - 인증 주체가 없는 내부 발송은 호출자가 명시한 발신자를 남긴다")
    void sendMail_fallsBackToDeclaredSender_forInternalDispatch() {
        // 제재 알림 등 이벤트 기반 내부 발송에는 로그인 주체가 없다. 그 경우까지 이력이 비지 않게 한다.
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .dsptchPerson("admin@egov.enterprise").recptnPerson("receiver@test.com")
                .build();
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(10L).build());

        mailService.sendMail(null, dto);

        org.mockito.ArgumentCaptor<SentMail> saved = org.mockito.ArgumentCaptor.forClass(SentMail.class);
        verify(sentMailRepository).save(saved.capture());
        assertThat(saved.getValue().getSndptyNm()).isEqualTo("admin@egov.enterprise");
    }

    @Test
    @DisplayName("durable intent 저장 실패는 접수 트랜잭션으로 전파한다")
    void sendMail_durableEnqueueFailurePropagates() {
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .dsptchPerson("sender@test.com").recptnPerson("receiver@test.com")
                .build();
        doThrow(new java.util.concurrent.RejectedExecutionException("full"))
                .when(durableWork).enqueue(any());
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(2L).build());

        assertThatThrownBy(() -> mailService.sendMail("user1", dto))
                .isInstanceOf(java.util.concurrent.RejectedExecutionException.class);
    }

    /*
     * 수신자 피커 공용화 — recipients(esntlId|emlAddr) 계약.
     */
    @Test
    @DisplayName("수신자 목록은 사용자(esntlId)를 서버가 이메일로 해석하고, 수신자마다 발송 이력 1건을 만든다")
    void sendMail_recipients_resolveUsersAndDispatchPerRecipient() {
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .recipients(List.of(
                        MailRecipientDto.builder().esntlId("USR_A").build(),
                        MailRecipientDto.builder().emlAddr("direct@example.com").build(),
                        MailRecipientDto.builder().esntlId("USR_B").build()))
                .build();
        given(userContactService.resolve(List.of("USR_A", "USR_B"))).willReturn(List.of(
                new UserContactService.UserContact("USR_A", "갑", "gap@example.com", null),
                new UserContactService.UserContact("USR_B", "을", "eul@example.com", null)));
        java.util.concurrent.atomic.AtomicLong serial = new java.util.concurrent.atomic.AtomicLong(10L);
        given(sentMailRepository.save(any(SentMail.class)))
                .willAnswer(inv -> SentMail.builder().emlDsptchSn(serial.incrementAndGet()).build());

        Long first = mailService.sendMail("admin", dto);

        assertThat(first).isEqualTo(11L);
        org.mockito.ArgumentCaptor<SentMail> saved = org.mockito.ArgumentCaptor.forClass(SentMail.class);
        verify(sentMailRepository, times(3)).save(saved.capture());
        // 사용자 수신자의 이력 표시값은 이름이다 — 해석된 주소는 저장하지 않는다(DIP D8).
        // 직접 입력한 주소는 발신자가 스스로 친 값이므로 그 주소가 표시값이다.
        assertThat(saved.getAllValues()).extracting(SentMail::getRcvrNm)
                .containsExactly("갑", "direct@example.com", "을");
        assertThat(saved.getAllValues()).extracting(SentMail::getRcvrNm)
                .doesNotContain("gap@example.com", "eul@example.com");
        // [DIP B5 F7] 재발송이 현재 주소를 다시 찾도록 사용자 수신자는 식별자를 남긴다. 직접 입력한 주소는 없다.
        assertThat(saved.getAllValues()).extracting(SentMail::getRcvrId)
                .containsExactly("USR_A", null, "USR_B");
        assertEnqueued(11L, "gap@example.com");
        assertEnqueued(12L, "direct@example.com");
        assertEnqueued(13L, "eul@example.com");
    }

    @Test
    @DisplayName("🚨 등록된 이메일이 없는 사용자가 있으면 이름을 밝히고 전체를 거부한다 — 부분 발송 금지")
    void sendMail_recipients_rejectsUserWithoutEmail() {
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .recipients(List.of(
                        MailRecipientDto.builder().esntlId("USR_A").build(),
                        MailRecipientDto.builder().esntlId("USR_NOMAIL").build()))
                .build();
        given(userContactService.resolve(List.of("USR_A", "USR_NOMAIL"))).willReturn(List.of(
                new UserContactService.UserContact("USR_A", "갑", "gap@example.com", null),
                new UserContactService.UserContact("USR_NOMAIL", "병", null, "01011112222")));

        assertThatThrownBy(() -> mailService.sendMail("admin", dto))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasMessageContaining("병");
        verify(sentMailRepository, never()).save(any(SentMail.class));
        verify(durableWork, never()).enqueue(any());
    }

    @Test
    @DisplayName("발송 결과 조건은 P·S·F·U 만 받는다 — 어휘 밖 값은 빈 목록이 아니라 400 이다")
    void getSentMailList_rejectsUnknownResultCode() {
        assertThatThrownBy(() -> mailService.getSentMailList("1", null, "X", org.springframework.data.domain.PageRequest.of(0, 10)))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasMessage("발송 결과 조건은 P, S, F, U 중 하나여야 합니다.");
        verifyNoInteractions(sentMailRepository);
    }

    @Test
    @DisplayName("이메일이 없는 수신자가 여럿이면 한 번에 모두 밝힌다 — 한 명씩 빼며 다시 보내지 않게 한다")
    void sendMail_recipients_namesEveryUserWithoutEmail() {
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .recipients(List.of(
                        MailRecipientDto.builder().esntlId("USR_B").build(),
                        MailRecipientDto.builder().esntlId("USR_A").build(),
                        MailRecipientDto.builder().esntlId("USR_C").build()))
                .build();
        given(userContactService.resolve(List.of("USR_B", "USR_A", "USR_C"))).willReturn(List.of(
                new UserContactService.UserContact("USR_B", "병", null, null),
                new UserContactService.UserContact("USR_A", "갑", "gap@example.com", null),
                new UserContactService.UserContact("USR_C", "정", null, null)));

        assertThatThrownBy(() -> mailService.sendMail("admin", dto))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasMessage("등록된 이메일 주소가 없는 수신자가 2명 있어 메일을 보낼 수 없습니다: 병, 정. 이 수신자를 빼고 다시 보내 주세요.");
        verify(sentMailRepository, never()).save(any(SentMail.class));
    }

    @Test
    @DisplayName("수신자가 하나도 없거나(둘 다 비움) 한 항목에 사용자와 주소를 함께 주면 거부한다")
    void sendMail_recipients_rejectsEmptyOrAmbiguous() {
        SentMailDto none = SentMailDto.builder().sj("S").emailCn("C").build();
        assertThatThrownBy(() -> mailService.sendMail("admin", none))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasMessageContaining("수신자를 한 명 이상");

        SentMailDto ambiguous = SentMailDto.builder().sj("S").emailCn("C")
                .recipients(List.of(MailRecipientDto.builder().esntlId("USR_A").emlAddr("a@b.c").build()))
                .build();
        assertThatThrownBy(() -> mailService.sendMail("admin", ambiguous))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasMessageContaining("중 하나");
        verify(sentMailRepository, never()).save(any(SentMail.class));
    }

    @Test
    @DisplayName("같은 주소는 한 번만 보내고, 종전 recptnPerson 도 함께 오면 그 주소로 1건 더 보낸다")
    void sendMail_recipients_deduplicatesAndKeepsLegacyField() {
        SentMailDto dto = SentMailDto.builder()
                .sj("Subject").emailCn("Content")
                .recptnPerson("legacy@example.com")
                .recipients(List.of(
                        MailRecipientDto.builder().emlAddr("dup@example.com").build(),
                        MailRecipientDto.builder().emlAddr("dup@example.com").build()))
                .build();
        given(userContactService.resolve(List.of())).willReturn(List.of());
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(1L).build());

        mailService.sendMail("admin", dto);

        org.mockito.ArgumentCaptor<SentMail> saved = org.mockito.ArgumentCaptor.forClass(SentMail.class);
        verify(sentMailRepository, times(2)).save(saved.capture());
        assertThat(saved.getAllValues()).extracting(SentMail::getRcvrNm)
                .containsExactly("dup@example.com", "legacy@example.com");
    }

    @Test
    @DisplayName("메일 삭제")
    void deleteMail() {
        SentMail mail = SentMail.builder().emlDsptchSn(1L).build();
        given(sentMailRepository.findById(1L)).willReturn(Optional.of(mail));

        mailService.deleteMail(1L);

        verify(sentMailRepository).delete(mail);
        org.mockito.Mockito.verifyNoInteractions(attachmentAssignmentPolicy);
    }

    @Test
    @DisplayName("첨부가 남은 옛 메일 이력을 지우면 첨부를 잠그고 행을 지운 뒤, 다른 참조가 없으면 첨부도 거둔다")
    void deleteMail_releasesTheAttachmentItReferenced() {
        SentMail mail = SentMail.builder().emlDsptchSn(2L).atchFileSn(77L).build();
        given(sentMailRepository.findById(2L)).willReturn(Optional.of(mail));

        mailService.deleteMail(2L);

        org.mockito.InOrder order = org.mockito.Mockito.inOrder(attachmentAssignmentPolicy, sentMailRepository);
        order.verify(attachmentAssignmentPolicy).lockForRelease(77L);
        order.verify(sentMailRepository).delete(mail);
        order.verify(sentMailRepository).flush();
        order.verify(attachmentAssignmentPolicy).releaseIfUnreferenced(77L);
    }

    @Test
    @DisplayName("보낸 메일 목록 조회 - 키워드 포함(제목 조건으로 위임)")
    void getSentMailList_WithKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        given(sentMailRepository.searchSentMails(isNull(), eq("1"), eq("key"), isNull(), eq(pageable)))
                .willReturn(Page.empty());

        mailService.getSentMailList("key", pageable);

        // 키워드 전용 오버로드도 스코프가 적용되는 경로(searchSentMails)로 위임되어야 한다.
        verify(sentMailRepository).searchSentMails(isNull(), eq("1"), eq("key"), isNull(), eq(pageable));
    }

    @Test
    @DisplayName("보낸 메일 목록 조회 - 검색 조건 포함")
    void getSentMailList_WithCondition() {
        Pageable pageable = PageRequest.of(0, 10);
        given(sentMailRepository.searchSentMails(nullable(String.class), anyString(), anyString(), isNull(), eq(pageable)))
                .willReturn(Page.empty());

        mailService.getSentMailList("1", "key", pageable);
        mailService.getSentMailList("3", "홍", pageable);

        verify(sentMailRepository).searchSentMails(isNull(), eq("1"), eq("key"), isNull(), eq(pageable));
        verify(sentMailRepository).searchSentMails(isNull(), eq("3"), eq("홍"), isNull(), eq(pageable));
    }

    @ParameterizedTest
    @ValueSource(strings = {"sj", "4", "0"})
    @DisplayName("보낸 메일 목록 조회 - 미지원 searchCondition 은 필터를 무시하지 않고 400 으로 거부한다")
    void getSentMailList_rejectsUnknownSearchCondition(String invalidCondition) {
        assertThatThrownBy(() -> mailService.getSentMailList(invalidCondition, "key", PageRequest.of(0, 10)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verifyNoInteractions(sentMailRepository);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    @DisplayName("보낸 메일 목록 조회 - 검색어만 있고 searchCondition 이 없으면 400 으로 거부한다")
    void getSentMailList_rejectsKeywordWithoutSearchCondition(String missingCondition) {
        assertThatThrownBy(() -> mailService.getSentMailList(missingCondition, "key", PageRequest.of(0, 10)))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);
        verifyNoInteractions(sentMailRepository);
    }

    @Test
    @DisplayName("보낸 메일 목록 조회 - 검색어와 조건이 모두 없으면 정상 조회한다")
    void getSentMailList_allowsNullConditionWithoutKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        given(sentMailRepository.searchSentMails(isNull(), isNull(), isNull(), isNull(), eq(pageable)))
                .willReturn(Page.empty());

        mailService.getSentMailList(null, "   ", null, pageable);

        verify(sentMailRepository).searchSentMails(isNull(), isNull(), isNull(), isNull(), eq(pageable));
    }

    @Test
    @DisplayName("[보안] 일반 사용자 목록 조회는 본인 loginId 로 스코프가 좁혀진다")
    void getSentMailList_normalUser_scopedToSelf() {
        Pageable pageable = PageRequest.of(0, 10);
        asUser("user1");
        given(sentMailRepository.searchSentMails(eq("user1"), anyString(), nullable(String.class), isNull(), eq(pageable)))
                .willReturn(Page.empty());

        mailService.getSentMailList("1", null, pageable);

        // null(전건)이 아니라 반드시 본인 loginId 가 넘어가야 한다 — 발송메일 전건 노출 회귀 가드
        verify(sentMailRepository).searchSentMails(eq("user1"), anyString(), nullable(String.class), isNull(), eq(pageable));
        verify(sentMailRepository, never()).searchSentMails(isNull(), anyString(), nullable(String.class), isNull(),
                any(Pageable.class));
    }

    @Test
    @DisplayName("[보안] 타인의 메일 상세 조회는 ACCESS_DENIED")
    void getSentMail_otherUsersMail_denied() {
        asUser("user1");
        SentMail mail = SentMail.builder().emlDsptchSn(1L).emlTtl("Subject").build();
        mail.setFrstRgtrId("user2");
        given(sentMailRepository.findById(1L)).willReturn(Optional.of(mail));

        assertThatThrownBy(() -> mailService.getSentMail(1L))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class);
    }

    @Test
    @DisplayName("[보안] 타인의 메일 삭제는 ACCESS_DENIED")
    void deleteMail_otherUsersMail_denied() {
        asUser("user1");
        SentMail mail = SentMail.builder().emlDsptchSn(1L).build();
        mail.setFrstRgtrId("user2");
        given(sentMailRepository.findById(1L)).willReturn(Optional.of(mail));

        assertThatThrownBy(() -> mailService.deleteMail(1L))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class);
        verify(sentMailRepository, never()).delete(any(SentMail.class));
    }

    @Test
    @DisplayName("보낸 메일 상세 조회 - 데이터 없음")
    void getSentMail_NotFound() {
        given(sentMailRepository.findById(anyLong())).willReturn(Optional.empty());
        assertThatThrownBy(() -> mailService.getSentMail(999L))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class);
    }

    @Test
    @DisplayName("보낸 메일 목록 조회 - 빈 키워드")
    void getSentMailList_EmptyKeyword() {
        Pageable pageable = PageRequest.of(0, 10);
        SentMail mail = SentMail.builder().emlDsptchSn(1L).emlTtl("Subject").build();
        given(sentMailRepository.searchSentMails(isNull(), eq("1"), isNull(), isNull(), eq(pageable)))
                .willReturn(new PageImpl<>(List.of(mail)));

        Page<SentMailDto> result = mailService.getSentMailList("", pageable);

        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("SentMailDto - null 엔티티 변환")
    void sentMailDto_FromNull() {
        SentMailDto result = SentMailDto.from(null);
        assertThat(result).isNull();
    }

    @Test
    @DisplayName("메일 삭제 - 데이터 없음")
    void deleteMail_NotFound() {
        given(sentMailRepository.findById(anyLong())).willReturn(Optional.empty());
        assertThatThrownBy(() -> mailService.deleteMail(999L))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class);
    }

    @Test
    @DisplayName("[GAP-MAIL-001 ②] 사용자별 시간당 메일 발송 한도를 초과하면 저장·발송 없이 429(C015)로 거부하고 시스템 알림 발송은 영향을 받지 않는다")
    void sendMail_enforcesHourlyUserLimitWithoutBlockingSystemNotifications() {
        asUser("sender-limit");
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("ESNTL_LIMIT_1"));
        mailService.setMailUserRateLimiter(new MailUserRateLimiter(2));
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(21L).build());

        // 잘못된 입력(본문 누락)은 한도를 소모하지 않는다.
        assertThatThrownBy(() -> mailService.sendMail("sender-limit",
                SentMailDto.builder().sj("제목").emailCn("").recptnPerson("a@example.com").build()))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        List<MailRecipientDto> twoRecipients = List.of(
                MailRecipientDto.builder().emlAddr("a@example.com").build(),
                MailRecipientDto.builder().emlAddr("b@example.com").build());
        mailService.sendMail("sender-limit",
                SentMailDto.builder().sj("제목").emailCn("본문").recipients(twoRecipients).build());
        verify(sentMailRepository, times(2)).save(any(SentMail.class));

        // 3번째 발송(한도 2 초과)은 DB 저장·작업 등록 없이 429 거부된다.
        assertThatThrownBy(() -> mailService.sendMail("sender-limit",
                SentMailDto.builder().sj("제목").emailCn("본문").recptnPerson("c@example.com").build()))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode").isEqualTo(CommonErrorCode.TOO_MANY_REQUESTS);
        verify(sentMailRepository, times(2)).save(any(SentMail.class));
        verify(durableWork, times(2)).enqueue(any());

        // 시스템 업무 알림 경로(sendToResolvedAddress)는 사용자 발송 한도에 막히지 않는다.
        mailService.sendToResolvedAddress("ESNTL_LIMIT_1",
                SentMailDto.builder().sj("시스템 알림").emailCn("본문").build(), "notify@example.com", "수신자");
        verify(sentMailRepository, times(3)).save(any(SentMail.class));
    }

    @Test
    @DisplayName("[GAP-MAIL-001 ②] sendMail 중 저장·작업 등록이 실패하면 예약했던 발송 한도를 반환한다")
    void sendMail_releasesReservationWhenEnqueueFails() {
        asUser("sender-rollback");
        securityUtil.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("ESNTL_ROLLBACK_1"));
        mailService.setMailUserRateLimiter(new MailUserRateLimiter(1));
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(31L).build());
        org.mockito.Mockito.doThrow(new IllegalStateException("enqueue error"))
                .when(durableWork).enqueue(any());

        assertThatThrownBy(() -> mailService.sendMail("sender-rollback",
                SentMailDto.builder().sj("제목").emailCn("본문").recptnPerson("a@example.com").build()))
                .isInstanceOf(IllegalStateException.class);

        org.mockito.Mockito.reset(durableWork);
        mailService.sendMail("sender-rollback",
                SentMailDto.builder().sj("제목").emailCn("본문").recptnPerson("b@example.com").build());
        verify(durableWork).enqueue(any());
    }

    @Test
    @DisplayName("같은 이메일 주소는 대소문자가 달라도 한 번만 발송한다")
    void sendMail_deduplicatesRecipientsCaseInsensitively() {
        asUser("sender-dedup");
        given(sentMailRepository.save(any(SentMail.class)))
                .willReturn(SentMail.builder().emlDsptchSn(41L).build());

        mailService.sendMail("sender-dedup", SentMailDto.builder()
                .sj("제목").emailCn("본문")
                .recipients(List.of(
                        MailRecipientDto.builder().emlAddr("User@Example.COM").build(),
                        MailRecipientDto.builder().emlAddr("user@example.com").build()))
                .recptnPerson("USER@example.com")
                .build());

        verify(sentMailRepository, times(1)).save(any(SentMail.class));
        verify(durableWork, times(1)).enqueue(any());
    }
    private static String encrypted(String address) {
        return java.util.Base64.getEncoder().encodeToString(address.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private void assertEnqueued(long id, String address) {
        verify(durableWork).enqueue(org.mockito.ArgumentMatchers.argThat(work -> {
            var intent = MailDeliveryWorkHandler.intent(work);
            return intent.dispatchId() == id && intent.encryptedRecipient().equals(encrypted(address))
                    && intent.from().equals(SYSTEM_SENDER) && !work.payload().contains(address);
        }));
        crypto.verify(() -> CryptoUtil.encrypt(address));
    }

}
