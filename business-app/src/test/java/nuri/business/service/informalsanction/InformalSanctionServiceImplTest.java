package nuri.business.service.informalsanction;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.informalsanction.InformalSanction;
import nuri.business.domain.informalsanction.InformalSanctionRepository;
import nuri.business.domain.informalsanction.SanctionStatus;
import nuri.business.service.code.CommonCodeService;
import nuri.business.service.code.dto.CommonCodeDto;
import nuri.business.service.informalsanction.dto.InformalSanctionDto;
import nuri.business.security.util.SecurityUtil;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.MockedStatic;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("InformalSanctionService 단위 테스트")
class InformalSanctionServiceImplTest {

    @org.mockito.Spy
    nuri.business.service.informalsanction.dto.InformalSanctionMapper informalSanctionMapper = new nuri.business.service.informalsanction.dto.InformalSanctionMapperImpl();

    /** [V2_151] 첨부 할당·대리결재·민감 감사 — 없으면 @InjectMocks 가 null 을 넣어 열람·목록·결정 경로가 NPE 로 끝난다. */
    @org.mockito.Mock private nuri.business.domain.user.repository.UserAbsenceRepository userAbsenceRepository;
    @org.mockito.Mock private nuri.business.service.file.AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    @org.mockito.Mock private nuri.business.service.informalsanction.form.ApprovalForms approvalForms;
    @org.mockito.Mock private nuri.business.service.system.user.UserAbsencePeriodService absencePeriods;
    @org.mockito.Mock private nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;
    @InjectMocks
    private InformalSanctionService informalSanctionService;

    @Mock
    private InformalSanctionRepository informalSanctionRepository;

    @Mock
    private nuri.business.domain.informalsanction.InformalSanctionDetailRepository detailRepository;

    @Mock
    private nuri.business.domain.informalsanction.InformalSanctionHistoryRepository historyRepository;
    @org.mockito.Mock
    private nuri.business.domain.informalsanction.InformalSanctionProcessRepository processRepository;
    /** [D4] 참조자 저장소 — 없으면 @InjectMocks 가 null 을 넣어 열람·목록 경로가 NPE 로 끝난다. */
    @org.mockito.Mock
    private nuri.business.domain.informalsanction.InformalSanctionReferenceRepository referenceRepository;

    @Mock
    private CommonCodeService commonCodeService;

    @Mock
    private ApplicationEventPublisher eventPublisher;

    @Mock
    private nuri.business.domain.user.repository.UserRepository userRepository;
    @org.mockito.Mock
    private ApprovalRecipients approvalRecipients;

    private void activeApprover(String esntlId) {
        given(userRepository.findAllById(any())).willReturn(List.of(nuri.business.domain.user.entity.User.builder()
                .esntlId(esntlId).userId(esntlId).userNm("결재자").pswd("{bcrypt}x").userSttsCd("P").build()));
        // 결재선 검증은 결재자의 결재 권한(APPROVAL_APPROVE)도 본다.
        org.mockito.Mockito.lenient().when(userRepository.findActiveEsntlIdsHoldingPermissionAmong(org.mockito.ArgumentMatchers.eq("APPROVAL_APPROVE"), org.mockito.ArgumentMatchers.anyCollection()))
                .thenAnswer(holdersAmong(List.of(esntlId)));
    }

    private void activeLine(String esntlId) {
        given(detailRepository.findRevision(1L, java.math.BigDecimal.ONE)).willReturn(List.of(
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                1L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, esntlId),
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, true)));
    }

    private void currentHistory(InformalSanction sanction) {
        given(historyRepository.findById(new nuri.business.domain.informalsanction.InformalSanctionHistoryId(
                1L, java.math.BigDecimal.ONE))).willReturn(Optional.of(
                nuri.business.domain.informalsanction.InformalSanctionHistory.create(sanction)));
    }

    private void receivedLine() {
        given(detailRepository.findVisibleForDocuments(any(), eq("user1"))).willReturn(List.of(
                nuri.business.domain.informalsanction.InformalSanctionDetail.create(
                        new nuri.business.domain.informalsanction.InformalSanctionDetailId(
                                1L, java.math.BigDecimal.ONE, java.math.BigDecimal.ONE, "user1"),
                        nuri.business.domain.informalsanction.ApprovalStageKind.APPROVAL, true)));
    }

    private MockedStatic<SecurityUtil> securityUtilMock;

    @BeforeEach
    void setUp() {
        // 알림 받는 사람은 기본으로 모두 있는 계정이다 — 지워진 계정은 그 시험에서만 따로 정한다(2026-11-19 결재 알림 필터).
        org.mockito.Mockito.lenient().when(approvalRecipients.existing(org.mockito.ArgumentMatchers.any())).thenAnswer(call ->
                call.<java.util.Collection<String>>getArgument(0).stream().filter(java.util.Objects::nonNull).distinct().sorted().toList());
        securityUtilMock = mockStatic(SecurityUtil.class, org.mockito.Mockito.CALLS_REAL_METHODS);
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("user1"));
    }

    @AfterEach
    void tearDown() {
        securityUtilMock.close();
    }

    @Test
    @DisplayName("getInformalSanctionList 테스트 - aplcntId 있음")
    void getInformalSanctionList_withAplcntId() {
        Page<InformalSanction> page = new PageImpl<>(List.of(InformalSanction.builder().ifmlAtrzSn(1L)
                .aplcntId("user1").aprvYn("A").build()));
        given(informalSanctionRepository.findSubmitted(eq("user1"), isNull(), isNull(), isNull(), isNull(), any())).willReturn(page);

        Page<InformalSanctionDto> result = informalSanctionService.getInformalSanctionList("user1", PageRequest.of(0, 10));

        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("getInformalSanctionList 테스트 - 신청자 ID 없이는 전체 조회하지 않고 거부")
    void getInformalSanctionList_withoutAplcntId() {
        assertThatThrownBy(() -> informalSanctionService.getInformalSanctionList(null, PageRequest.of(0, 10)))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);

        verify(informalSanctionRepository, never()).findAll(any(PageRequest.class));
    }

    /*
     * [2026-09-02] 대기함은 대기 건만 담는다.
     *
     * 종전에는 대기함과 대시보드 대기 건수가 상태 조건 없는 findByAprvrId 를 썼다. 그래서
     * **이미 승인·반려한 건까지 대기함에 남고 건수에 계속 잡혔다** — 결재자가 아무것도 하지
     * 않아도 줄지 않는 숫자였다. 정작 필터 메서드는 저장소에 이미 선언돼 있었고 호출자가 0이었다.
     */
    @Test
    @DisplayName("getPendingApprovalList 는 신청(A) 상태만 조회한다")
    void getPendingApprovalList_filtersByRequestedState() {
        Page<InformalSanction> page = new PageImpl<>(List.of(InformalSanction.builder().ifmlAtrzSn(1L)
                .aplcntId("applicant").aprvrId("user1").aprvYn("A").build()));
        receivedLine();
        given(informalSanctionRepository.findPending(
                eq("user1"), isNull(), isNull(), isNull(), isNull(), any())).willReturn(page);

        Page<InformalSanctionDto> result =
                informalSanctionService.getPendingApprovalList("user1", PageRequest.of(0, 10));

        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("getInformalSanction 테스트")
    void getInformalSanction() {
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("APP1"));
        InformalSanction entity = InformalSanction.builder()
                .ifmlAtrzSn(1L).taskSeCd("CD1").aplcntId("APP1").aprvrId("APR1").aprvYn("A").build();
        given(informalSanctionRepository.findByIdAndParticipant(1L, "APP1"))
                .willReturn(Optional.of(entity));
        given(commonCodeService.getCodesByGroup("COM075")).willReturn(List.of(new CommonCodeDto("COM075", "CD1", "TaskName", "", "Y")));

        InformalSanctionDto result = informalSanctionService.getInformalSanction(1L, "APP1");

        assertThat(result.getIfmlAtrzSn()).isEqualTo(1L);
        assertThat(result.getTaskSeNm()).isEqualTo("TaskName");
    }

    @Test
    @DisplayName("상세 BOLA 방어 - 제3자는 PK를 알아도 결재 내용을 볼 수 없음")
    void getInformalSanction_foreignParticipantIsHidden() {
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("ATTACKER"));
        InformalSanction foreign = InformalSanction.builder()
                .ifmlAtrzSn(2L).taskSeCd("CD1").aplcntId("OWNER").aprvrId("APPROVER").build();
        // 비스코프 findById로 회귀하면 이 sentinel이 노출되어 테스트가 red가 된다.
        lenient().when(informalSanctionRepository.findById(2L)).thenReturn(Optional.of(foreign));
        given(informalSanctionRepository.findByIdAndParticipant(2L, "ATTACKER"))
                .willReturn(Optional.empty());

        assertThatThrownBy(() -> informalSanctionService.getInformalSanction(2L, "ATTACKER"))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.RESOURCE_NOT_FOUND);

        verify(informalSanctionRepository, never()).findById(2L);
        verifyNoInteractions(commonCodeService);
    }

    @Test
    @DisplayName("registerInformalSanction 테스트 (새로운 ID 생성)")
    void registerInformalSanction() {
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("APP1"));
        InformalSanctionDto dto = new InformalSanctionDto();
        dto.setTaskSeCd("CD1");
        dto.setAplcntId("APP1");
        dto.setAprvrId("APR1");
        activeApprover("APR1");
        // 업무 구분은 COM075 에 등록된 코드여야 저장된다(2026-09-05).
        given(commonCodeService.getCodesByGroup("COM075")).willReturn(List.of(new CommonCodeDto("COM075", "CD1", "TaskName", "", "Y")));
        given(informalSanctionRepository.save(any(InformalSanction.class)))
                .willReturn(InformalSanction.builder().ifmlAtrzSn(1L).build());

        informalSanctionService.registerInformalSanction(dto);

        verify(informalSanctionRepository, times(1)).save(any(InformalSanction.class));
    }

    @Test
    @DisplayName("회수는 W 상태를 남기며 문서를 물리 삭제하지 않는다")
    void deleteInformalSanction_Success() {
        InformalSanction entity = InformalSanction.builder()
                .ifmlAtrzSn(1L)
                .aplcntId("APPLICANT_01")
                .aprvYn("A")
                .build();
                
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        activeLine("APPROVER_01");
        currentHistory(entity);
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("APPLICANT_01"));

        informalSanctionService.deleteInformalSanction(1L, 0);

        assertThat(entity.getAprvYn()).isEqualTo(SanctionStatus.WITHDRAWN.getCode());
        assertThat(entity.getAtrzCycl()).isEqualByComparingTo(java.math.BigDecimal.ONE);
        verify(informalSanctionRepository, never()).delete(any(InformalSanction.class));
    }

    @Test
    @DisplayName("deleteInformalSanction 테스트 - 권한 에러")
    void deleteInformalSanction_AccessDenied() {
        InformalSanction entity = InformalSanction.builder()
                .ifmlAtrzSn(1L)
                .aplcntId("APPLICANT_01")
                .aprvYn("A")
                .build();
                
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("OTHER_USER"));

        assertThatThrownBy(() -> informalSanctionService.deleteInformalSanction(1L, 0))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    @DisplayName("상세에서 읽은 버전 없이 회수하면 입력 오류로 거부하고 문서를 그대로 둔다")
    void deleteInformalSanction_RejectsMissingVersion() {
        InformalSanction entity = InformalSanction.builder()
                .ifmlAtrzSn(1L)
                .aplcntId("APPLICANT_01")
                .aprvYn("A")
                .build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of("APPLICANT_01"));

        assertThatThrownBy(() -> informalSanctionService.deleteInformalSanction(1L, null))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
        assertThat(entity.getAprvYn()).isEqualTo("A");
    }

    @Test
    @DisplayName("비정형 결재 승인 성공 (정상 권한 및 상태)")
    void confirmInformalSanction_Success() {
        String sanctionerId = "SANCTNER_01";
        InformalSanction entity = InformalSanction.builder()
                .ifmlAtrzSn(1L)
                .aplcntId("APPLICANT_01")
                .aprvrId(sanctionerId)
                .aprvYn(SanctionStatus.REQUESTED.getCode())
                .build();
        
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        activeLine(sanctionerId);
        currentHistory(entity);
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of(sanctionerId));

        informalSanctionService.confirmInformalSanction(1L, SanctionStatus.APPROVED.getCode(), null, 0);

        assertThat(entity.getAprvYn()).isEqualTo(SanctionStatus.APPROVED.getCode());
        verify(eventPublisher, times(1)).publishEvent(any(Object.class));
    }

    @Test
    @DisplayName("비정형 결재 반려 성공")
    void confirmInformalSanction_Reject() {
        String sanctionerId = "SANCTNER_01";
        InformalSanction entity = InformalSanction.builder()
                .ifmlAtrzSn(1L)
                .aplcntId("APPLICANT_01")
                .aprvrId(sanctionerId)
                .aprvYn(SanctionStatus.REQUESTED.getCode())
                .build();
        
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        activeLine(sanctionerId);
        currentHistory(entity);
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of(sanctionerId));

        informalSanctionService.confirmInformalSanction(1L, SanctionStatus.REJECTED.getCode(), "Reject Reason", 0);

        assertThat(entity.getAprvYn()).isEqualTo(SanctionStatus.REJECTED.getCode());
        verify(eventPublisher, times(1)).publishEvent(any(Object.class));
    }

    @Test
    @DisplayName("비정형 결재 승인 실패 - 잘못된 상태 코드")
    void confirmInformalSanction_InvalidStatusCode() {
        String sanctionerId = "SANCTNER_01";
        InformalSanction entity = InformalSanction.builder()
                .ifmlAtrzSn(1L)
                .aplcntId("APPLICANT_01")
                .aprvrId(sanctionerId)
                .aprvYn(SanctionStatus.REQUESTED.getCode())
                .build();
        
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        given(informalSanctionRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        activeLine(sanctionerId);
        securityUtilMock.when(SecurityUtil::getCurrentEsntlId).thenReturn(Optional.of(sanctionerId));

        assertThatThrownBy(() -> informalSanctionService.confirmInformalSanction(1L, "UNKNOWN", null, 0))
                .isInstanceOf(BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(CommonErrorCode.INVALID_INPUT_VALUE);
    }

    /** 권한 보유자 조회 스텁 — 실제 저장소처럼 넘긴 후보 가운데 보유자만 돌려준다(후보 인자를 잘못 넘기면 시험이 붉어지게, 2026-11-25 Codex 검토). */
    private static org.mockito.stubbing.Answer<java.util.List<String>> holdersAmong(java.util.Collection<String> holders) {
        return invocation -> {
            java.util.Collection<String> candidates = invocation.getArgument(1);
            return holders.stream().filter(candidates::contains).distinct().sorted().toList();
        };
    }
}
